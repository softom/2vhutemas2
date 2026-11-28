import json
import tempfile
import unittest
from pathlib import Path

from robot import pilot, selection


class SelectionTests(unittest.TestCase):
    def test_only_explicit_science_votes_calibrate_science(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            entries = []
            for category, vote, key in [(pilot.SCI, "yes", "a"), (pilot.SCI, "unrated", "b"),
                                        ("architecture", "no", "c")]:
                entries.append({"story": {"data": {"category_uid": category, "arguments": [
                    {"uid": key, "text": key}]}}, "event": {"at": "2026-11-28", "data": {
                    "action": "reject", "votes": [{"argument_uid": key, "vote": vote}]}}})
            (folder / "story.json").write_text(json.dumps(entries), encoding="utf8")
            self.assertEqual(selection.science_examples(folder), [("2026-11-28", "a", "yes")])

    def test_science_score_requires_four_bounded_and_explained_marks(self):
        class Fake:
            def chat_json(self, stage, prompt, payload, max_tokens):
                self.stage = stage
                return {key: {"points": maximum, "reason": "Основание из источника"}
                        for key, maximum in selection.CRITERIA.items()}
        fake = Fake()
        result = selection.assess(fake, {"data": {"text": "Аннотация", "access": "abstract_only"}}, [])
        self.assertEqual(fake.stage, "science_select")
        self.assertEqual(sum(row["points"] for row in result.values()), 100)
        result["value"]["points"] = 31
        fake.chat_json = lambda *a, **kw: result
        with self.assertRaises(ValueError):
            selection.assess(fake, {"data": {"text": "", "access": "unavailable"}}, [])
