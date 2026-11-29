import base64
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

import httpx
from robot import dossier, dossier_sources as sources, pilot


class DossierTests(unittest.TestCase):
    def test_project_name_resolves_published_edges_without_bureau_suffix(self):
        def serve(request):
            if request.url.path.endswith("/entities/7"):
                return httpx.Response(200, json={"title_ru": "Центр", "title_en": "Example Centre"})
            self.assertEqual(request.url.params["entity_id"], "7")
            return httpx.Response(200, json={"items": [dict(id=9, from_entity_id=8, to_entity_id=7,
                                                           role="author", other_title="Бюро")]})

        client = httpx.Client(base_url="https://example.test/api/", transport=httpx.MockTransport(serve))
        with patch.object(sources.httpx, "Client", return_value=client):
            links = sources.project_links("Example Center", [{"id": 7}])
        self.assertEqual([(row["from_title"], row["to_title"]) for row in links], [("Бюро", "Центр")])

    def test_unavailable_author_page_cannot_supply_a_claim(self):
        rows = [sources.fragment("https://author.test/a", "Страница автора", "", "primary", "unavailable"),
                sources.fragment("https://journal.test/a", "Описание архитекторов", "A project.", "reprint")]
        evidence, claims, edges = dossier.map_claims(rows)
        self.assertEqual(len(evidence), 2)
        self.assertEqual(len(claims), 1)
        self.assertEqual([edge["role"] for edge in edges], ["reprint"])

    def test_sonar_uses_only_remaining_budget(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            actor = str(uuid4())
            story = dict(uid=actor, inputs=[], data=dict(summary="Музей", category_uid=pilot.ARCH))
            event = dict(
                uid=actor,
                version=1,
                operation_uid=str(uuid4()),
                data=dict(evidence_snapshot=[], budget_kopecks=9),
            )
            dossier.save(root / "yandex.json", {"kopecks": 5, "status": "received", "urls": []})
            with (
                patch.dict(os.environ, {"NEWS_SONAR_MAX_KOPECKS": "5", "POLZA_API_KEY": "fixture"}),
                patch.object(sources, "archive", return_value={"items": [], "links": []}),
                patch.object(sources, "sonar", return_value=([], 2)) as sonar,
                patch("robot.pipeline.load_config", return_value={}),
            ):

                def build():
                    return dossier.build(root, dict(story=story, event=event), actor, 1, root, Mock())

                self.assertEqual(build()["record"]["data"]["spent_kopecks"], 5)
                sonar.assert_not_called()
                event["data"]["budget_kopecks"] = 10
                for _ in range(2):
                    self.assertEqual(build()["record"]["data"]["spent_kopecks"], 7)
                sonar.assert_called_once()

    def test_numeric_disagreement_keeps_both_sources(self):
        rows = [
            sources.fragment("https://bureau.test/a", "§1", "Площадь здания составила 120 м².", "primary"),
            sources.fragment("https://paper.test/b", "§2", "Площадь здания составила 140 м²."),
            sources.fragment("https://news.test/c", "§3", "Площадь здания составила 120 м².", "reprint"),
        ]
        ev, claims, edges = dossier.map_claims(rows)
        self.assertEqual(len(ev), 3)
        self.assertEqual(len(claims), 2)
        self.assertIn("disputes", {e["role"] for e in edges})
        self.assertNotIn("supports", {e["role"] for e in edges})
        self.assertTrue(all(len(c["evidence_uids"]) >= 2 for c in claims))

    def test_unconfirmed_paid_request_survives_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "order"
            folder.mkdir()
            actor = str(uuid4())
            event = dict(
                uid=actor,
                version=2,
                operation_uid=str(uuid4()),
                data=dict(evidence_snapshot=[], budget_kopecks=9),
            )
            story = dict(uid=str(uuid4()), inputs=[], data=dict(summary="История", category_uid=pilot.ARCH))
            with (
                patch.dict(
                    os.environ,
                    {
                        "YANDEX_API_KEY": "fixture",
                        "YANDEX_FOLDER_ID": "fixture",
                        "NEWS_YANDEX_QUERY_KOPECKS": "9",
                    },
                ),
                patch.object(sources, "archive", return_value={"items": [], "links": []}),
                patch.object(sources, "yandex", side_effect=httpx.ReadTimeout("timeout")) as search,
            ):
                for v in (1, 2):
                    bundle = dossier.build(root, dict(story=story, event=event), actor, v, folder, Mock())
                    self.assertEqual(bundle["costs"]["yandex"]["status"], "unconfirmed")
                    self.assertEqual(bundle["record"]["data"]["spent_kopecks"], 9)
                self.assertEqual(search.call_count, 1)

    def test_yandex_xml_is_verified_before_use(self):
        response = Mock()
        response.json.return_value = {
            "rawData": base64.b64encode(
                b"<response><doc><url>https://press.test/a</url></doc></response>"
            ).decode()
        }
        with (
            patch.dict(os.environ, {"YANDEX_API_KEY": "fixture", "YANDEX_FOLDER_ID": "fixture"}),
            patch.object(httpx, "post", return_value=response) as post,
        ):
            urls = sources.yandex("Museum Riverside")
        self.assertEqual(post.call_args.kwargs["json"]["query"]["searchType"], "SEARCH_TYPE_RU")
        fetcher = Mock()
        fetcher.get.return_value.content = b'<html><title>Museum Riverside</title><meta name="description" content="Museum Riverside opened today"><body>Museum Riverside</body></html>'
        self.assertEqual(
            sources.verified_circle("Museum Riverside", urls, fetcher)[0]["excerpt"],
            "Museum Riverside opened today",
        )

    def test_oa_preprint_and_citation(self):
        work = dict(
            id="https://openalex.org/W123",
            display_name="Museum",
            locations=[
                dict(is_oa=False, pdf_url="https://closed.test/pdf"),
                dict(is_oa=True, version="submittedVersion", landing_page_url="https://open.test/preprint"),
            ],
            abstract_inverted_index={"Abstract": [0]},
        )

        def get(url):
            if url.endswith("/preprint"):
                return Mock(
                    content=b"<article><section><h2>Methods</h2><p>We measured and compared the thermal performance of twenty buildings across two seasons.</p></section></article>"
                )
            if "?filter=cites:" in url:
                return Mock(
                    content=json.dumps(
                        {"results": [dict(id="https://openalex.org/W456", display_name="Citing work")]}
                    ).encode()
                )
            return Mock(content=json.dumps(work).encode())

        fetcher = Mock()
        fetcher.get.side_effect = get
        rows = sources.scientific("10.1234/example", fetcher, [])
        self.assertTrue(any(r["access"] == "full" and r["locator"] == "Methods" for r in rows))
        self.assertTrue(any("цитирующая" in r["locator"] for r in rows))
        self.assertTrue(any("авторская версия" in r["locator"] for r in rows))
        self.assertFalse(any("closed.test" in str(c) for c in fetcher.get.call_args_list))
