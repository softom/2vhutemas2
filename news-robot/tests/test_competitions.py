import unittest
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from robot import competitions, consolidate, pilot
from robot.fetch import Response


class ContestTests(unittest.TestCase):
    def test_deadline_revision_reopens_same_official_page(self):
        url = "https://architecturecompetitions.com/example/"
        actor = pilot.source_uid("contest-test")
        with TemporaryDirectory() as tmp, patch.object(competitions, "Fetcher") as client:
            root = Path(tmp)
            store = root / "findings"
            def collect(day):
                html = (f"<h1>Design competition</h1>Closing date for registration 1 May 2027 "
                        f"Closing date for project submission {day} May 2027")
                client.return_value.get.return_value = Response(url, 200, {}, html.encode())
                return competitions.collect(url, store, actor)

            def run():
                return consolidate.run(root / "stage2", store, root / "legacy", [], actor,
                                       today=date(2027, 5, 19))

            self.assertEqual(collect(18), "created")
            self.assertEqual(run()["stories"], 0)
            self.assertEqual(collect(22), "revised")
            self.assertEqual(collect(22), "unchanged")
            self.assertEqual(run()["stories"], 1)
