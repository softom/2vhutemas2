import json
import tempfile
import unittest
from pathlib import Path
from robot import approved_feeds, discover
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
                inbox.write_text(json.dumps(dict(action="decide", decision=decision, domain=domain)))
                self.assertEqual(bool(approved_feeds.sources(root, state)), decision == "include")
            discover.apply_inbox(state, inbox, lambda *args, **kwargs: None)
            self.assertEqual(approved_feeds.sources(root, state)["journal-example"]["feed"], feed)
