import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from robot import findings, openalex


class FindingsTests(unittest.TestCase):
    def test_repeat_change_and_reversion_preserve_versions(self):
        source, actor = uuid4(), uuid4()
        sample = dict(
            url="https://example.org/story?utm_source=x",
            text="A",
            published_at=None,
            media=[],
            urls=[],
            access="abstract_only",
            metadata={"title": "Title"},
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            def write(_):
                return findings.save(root, source, actor, sample)

            with ThreadPoolExecutor(4) as pool:
                self.assertCountEqual(pool.map(write, range(4)), ["created"] + ["unchanged"] * 3)
            sample["url"] = "https://example.org/story"
            sample["text"] = "B"
            self.assertEqual(write(0), "revised")
            sample["text"] = "A"
            self.assertEqual(write(0), "revised")
            records = [
                json.loads(p.read_text(encoding="utf8")) for p in sorted(root.glob("*/*/finding.json"))
            ]
            self.assertEqual([r["version"] for r in records], [1, 2, 3])
            self.assertEqual([r["data"]["text"] for r in records], ["A", "B", "A"])
            self.assertEqual(len({r["uid"] for r in records}), 1)
            self.assertEqual(len({r["operation_uid"] for r in records}), 3)
            self.assertEqual(records[0]["data"]["sha256"], records[2]["data"]["sha256"])

    def test_openalex_oa_is_independent_of_readable_text(self):
        class Api:
            def get(self, url, **kwargs):
                self.url = url
                base = {"open_access": {"is_oa": True}, "publication_date": "2026-11-01"}
                rows = [
                    dict(
                        base,
                        id="https://openalex.org/W1",
                        abstract_inverted_index={"beta": [1], "alpha": [0, 2]},
                    ),
                    dict(base, id="https://openalex.org/W2", abstract_inverted_index=None),
                ]
                return SimpleNamespace(content=json.dumps({"meta": {"count": 2}, "results": rows}).encode())

        api = Api()
        with patch.dict("os.environ", {"OPENALEX_API_KEY": ""}):
            first, second = openalex.works(api, "2095-2635", date(2026, 11, 28), 3)
        self.assertEqual((first["text"], first["access"]), ("alpha beta alpha", "abstract_only"))
        self.assertEqual((second["text"], second["access"]), ("", "unavailable"))
        self.assertIn("2026-10-30", api.url)
        self.assertTrue(second["metadata"]["is_oa"])

    def test_interrupted_batch_can_resume(self):
        sample = dict(
            url="https://example.org/story",
            text="A",
            published_at=None,
            media=[],
            urls=[],
            access="abstract_only",
            metadata={},
        )

        def interrupted(*args):
            yield sample
            raise RuntimeError("interrupted")

        with tempfile.TemporaryDirectory() as tmp:
            root, actor = Path(tmp), uuid4()
            with patch.object(openalex, "works", interrupted), self.assertRaises(RuntimeError):
                findings.collect(root, "openalex:2095-2635", actor)
            with patch.object(openalex, "works", return_value=iter([sample])):
                result = findings.collect(root, "openalex:2095-2635", actor)
            self.assertEqual(result, {"created": 0, "revised": 0, "unchanged": 1})

    def test_cursor_paging_preserves_key_outside_url(self):
        calls = []

        class Api:
            def get(self, url, *, bearer_token):
                calls.append((url, bearer_token))
                ids = range(100) if len(calls) == 1 else [99, 100]
                rows = [{"id": f"https://openalex.org/W{i}"} for i in ids]
                return SimpleNamespace(
                    content=json.dumps(
                        {"meta": {"count": 101, "next_cursor": "next-page"}, "results": rows}
                    ).encode()
                )

        with patch.dict("os.environ", {"OPENALEX_API_KEY": "test-only"}):
            rows = list(openalex.works(Api(), "2095-2635", date(2026, 11, 28), 101))
        self.assertEqual(len(rows), 101)
        self.assertEqual(len(calls), 2)
        self.assertIn("cursor=next-page", calls[1][0])
        self.assertTrue(all(key == "test-only" and key not in url for url, key in calls))
