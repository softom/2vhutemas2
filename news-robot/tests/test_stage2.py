import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from uuid import uuid4

from robot import consolidate, findings, pilot


class Stage2Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.actor = str(uuid4())
        self.store = self.root / "stage2"
        self.legacy = self.root / "legacy"
        self.legacy.mkdir()
        self.site = []

    def put(self, channel, url, title, text="", date_value="2026-11-28", links=None, **meta):
        data = dict(
            url=url,
            text=text,
            published_at=date_value + "T12:00:00Z",
            media=[],
            urls=links or [],
            access="abstract_only" if text else "unavailable",
            metadata={"title": title, **meta},
        )
        findings.save(self.root / "findings", pilot.source_uid(channel), self.actor, data)

    def build(self):
        return consolidate.run(
            self.store, self.root / "findings", self.legacy, self.site, self.actor, date(2026, 11, 28)
        )

    def state(self):
        return json.loads((self.store / "stage2.json").read_text(encoding="utf8"))

    def test_event_pair_joins_announcement_and_respects_detach(self):
        for i, title in enumerate(("Nomic автоматизирует черчение", "Nomic подключает Revit", "Выпущен агент DWG")):
            self.put("wowhaus", f"https://news.test/{i}", title, title)
        self.build()
        with consolidate.transaction(self.store) as state:
            a,b,c = sorted(state["evidence"])
            state["evidence"][a]["urls"] = state["evidence"][b]["urls"]
            state["event_pairs"] = [dict(kind="signal",pair=[b,c],versions=[1,1],verdict="same_event")]
            consolidate.consolidate(state,self.actor)
        groups=self.state()["active"]
        self.assertEqual(len(groups),1)
        story=next(iter(groups))
        state=self.state()
        self.assertEqual(set(groups[story]),{a,b,c})
        consolidate.edit(self.store,self.actor,"detach",story,state["stories"][story][-1]["version"],[a])
        with consolidate.transaction(self.store) as state:
            consolidate.consolidate(state,self.actor)
            self.assertEqual(sorted(map(len,state["active"].values())),[1,2])

    def test_three_corpora_and_editor_operations(self):
        title = "Opening of Riverside Music Museum"
        primary = "https://bureau.test/museum"
        self.put("wowhaus", primary, title)
        for i in range(10):
            self.put(
                "stroygaz",
                f"https://paper.test/{i}",
                f"В городе открыли музей номер {i}",
                "Перепечатано с разрешения бюро",
                links=[primary],
            )
        self.put("wowhaus", "https://bureau.test/design", "Представлен проект Riverside Music Museum")
        (self.legacy / "pool.json").write_text(
            json.dumps({"items": {"old": {"title": title, "url": primary}}}), encoding="utf8"
        )
        (self.legacy / "state.json").write_text(
            json.dumps(
                {
                    "judgments": {
                        "old": {
                            "verdict": "no",
                            "title": title,
                            "sources": [{"url": primary}],
                            "note": "review later",
                        }
                    }
                }
            ),
            encoding="utf8",
        )
        self.site = [{"entity_id": 111, "title": title}]
        result = self.build()
        self.assertEqual(result["stories"], 2)
        s = self.state()
        g = max(s["active"], key=lambda g: len(s["active"][g]))
        members = s["active"][g]
        self.assertEqual(len(members), 11)
        story = s["stories"][g][-1]
        self.assertTrue(all(story["data"][c] for c in ("raw", "rejected", "published")))
        self.assertEqual(sum(s["signals"][k][-1]["data"]["source_role"] == "primary" for k in members), 1)
        (self.legacy / "state.json").write_text('{"judgments":{}}')
        self.build()
        self.assertEqual(self.state()["stories"][g], s["stories"][g])
        op = str(uuid4())
        command = (self.store, self.actor, "split", g, story["version"], members[:3])
        new = consolidate.edit(*command, operation_id=op)
        self.assertEqual(new, consolidate.edit(*command, operation_id=op))
        with self.assertRaises(ValueError):
            consolidate.edit(*command)
        self.build()
        s = self.state()
        self.assertEqual(len(s["active"][new["uid"]]), 3)
        detach = consolidate.edit(self.store, self.actor, "detach", new["uid"], new["version"], members[:1])
        s = self.state()
        self.assertEqual(s["active"][detach["uid"]], members[:1])
        consolidate.edit(
            self.store,
            self.actor,
            "merge",
            g,
            s["stories"][g][-1]["version"],
            [],
            detach["uid"],
            detach["version"],
        )
        self.build()
        s = self.state()
        self.assertIn(members[0], s["active"][g])
        self.assertEqual(sum(map(len, s["active"].values())), 12)

    def test_science_window_doi_and_digest(self):
        for channel, url in [
            ("openalex:2095-2635", "https://openalex.org/W1"),
            ("academia-atom", "https://journal.test/1"),
        ]:
            self.put(
                channel,
                url,
                "Два варианта названия",
                doi="https://doi.org/10.1234/AbC",
                date_value="2026-10-15",
            )
        self.put(
            "baikal-atom", "https://journal.test/2", "Old study", doi="10.1234/old", date_value="2026-10-14"
        )
        self.put(
            "aecmag",
            "https://aec.test/digest",
            "Weekly Digest",
            text="- Product One released 1.2\n- Product Two released 2.1",
        )
        self.put("blender", "https://blender.test/1", "Product One released 1.2")
        self.put("blender", "https://blender.test/2", "Product One released 1.3")
        self.put("aecmag", "https://aec.test/noise", "Weekly Digest")
        r = self.build()
        self.assertEqual(r["signals"], 7)
        self.assertEqual(r["active_signals"], 6)
        self.assertEqual(r["stories"], 4)
        self.assertEqual(r["skipped"], {"science_outside_45d": 1, "digest_needs_editor": 1})
        s = self.state()
        self.build()
        self.assertEqual(s, self.state())

    def test_model_quote_and_translation_cache(self):
        self.put("blender", "https://blender.test/one", "Blender releases a new geometry editor")
        self.put("cadmaster", "https://cad.test/two", "В Blender вышел новый редактор геометрии")

        class Model:
            model = "fixture"
            calls = 0

            def chat_json(self, stage, prompt, user, **kwargs):
                title = json.loads(user)["title"]
                self.calls += 1
                return {
                    "events": [
                        {
                            "quote": title,
                            "event": "Blender представил редактор геометрии",
                            "synopsis": "В Blender появился редактор геометрии.",
                            "keywords": ["моделирование", "геометрия"],
                            "interest": 74,
                            "event_date": None,
                        }
                    ]
                }

        model = Model()
        for _ in range(2):
            r = consolidate.run(
                self.store, self.root / "findings", self.legacy, [], self.actor, date(2026, 11, 28), model
            )
            self.assertEqual(r["stories"], 1)
        self.assertEqual(model.calls, 2)
        self.assertTrue(all(e["interest"] == 74 for e in self.state()["evidence"].values()))

    def test_stages_and_publication_followup(self):
        self.put("wowhaus", "https://bureau.test/museum", "Riverside City Museum design proposal")
        self.put("stroygaz", "https://press.test/museum", "Riverside City Museum opening on 2026-11-27")
        self.site = [
            {
                "entity_id": 111,
                "title": "Riverside City Museum design proposal",
                "sources": [{"url": "https://press.test/museum"}],
            }
        ]
        self.assertEqual(self.build()["stories"], 2)
        state = self.state()
        self.assertTrue(any(r[-1]["data"]["event_date"] == "2026-11-27" for r in state["signals"].values()))
        reasons = [a["text"] for rows in state["stories"].values() for a in rows[-1]["data"]["arguments"]]
        self.assertTrue(any("вторую редакцию" in text for text in reasons))

    def test_different_doi_needs_confirmation(self):
        for c, ident in [("academia-atom", "10.1234/preprint"), ("baikal-atom", "10.1234/journal")]:
            self.put(
                c,
                "https://journal.test/" + c,
                "Matching research title about historic urban planning",
                doi=ident,
            )
        self.assertEqual(self.build()["stories"], 2)
        self.assertEqual(len(self.state()["review_pairs"]), 1)
