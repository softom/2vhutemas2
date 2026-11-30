import json
import tempfile
import unittest
from pathlib import Path
from robot import approved_feeds, discover, pilot, signals
from robot.state import State


class ApprovedSourceTests(unittest.TestCase):
    def test_pending_and_applied_decisions(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "inbox").mkdir()
            inbox = root / "inbox/inbox.jsonl"
            state = State(root / "state.json")
            domain = "journal.example"
            feed = "https://journal.example/feed"
            state.candidates()[domain] = {"domain": domain, "probe": {"feed": feed}}
            for decision in ("once", "reject", "include"):
                inbox.write_text(json.dumps(dict(action="decide", decision=decision, domain=domain, category_uid=pilot.SOFT)))
                self.assertEqual(bool(approved_feeds.sources(root, state)), decision == "include")
            self.assertEqual(approved_feeds.sources(root, state)["journal-example"]["category_uid"], pilot.SOFT)
            discover.apply_inbox(state, inbox, lambda *args, **kwargs: None)
            self.assertEqual(approved_feeds.sources(root, state)["journal-example"]["feed"], feed)

            self.assertEqual(approved_feeds.sources(root, state)["journal-example"]["category_uid"], pilot.SOFT)

    def test_signal_method_and_assigned_category(self):
        channel = "journal-example"
        finding = dict(uid=pilot.source_uid("test-finding"), version=3,
                       data=dict(source_uid=pilot.source_uid(channel), url="https://journal.example/news",
                                 text="Program 2.0 was released.", urls=[], access="abstract_only"))
        meta = dict(title="Program 2.0 release", approved_channel=channel, category_uid=pilot.SOFT)
        rows, reason = signals.extract(finding, meta)
        self.assertIsNone(reason)
        self.assertEqual(rows[0][1]["category_uid"], pilot.SOFT)
        self.assertEqual(rows[0][2]["extraction_method"], "rules")
        result = dict(events=[dict(quote=finding["data"]["text"], event="Вышла версия 2.0",
                                   english="Program 2.0 was released.")])
        rows, _ = signals.extract(finding, meta, result)
        self.assertEqual(rows[0][2]["extraction_method"], "llm")
        self.assertEqual(rows[0][2]["quote"], finding["data"]["text"])
