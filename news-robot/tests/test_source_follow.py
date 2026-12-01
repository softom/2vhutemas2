import unittest
from unittest.mock import patch

from robot.source_follow import known


class ArchiveMatchTests(unittest.TestCase):
    def setUp(self):
        self.state = {
            "evidence": {"first": {"urls": ["https://organizer.test/results"]}},
            "signals": {"first": [{"data": {"event": "Победители премии"}}]},
        }
        self.origin = {"event": "Архитекторы получили награды"}

    def compare(self, url, domain, relation):
        result = {"first": {"relation": relation, "reason": "Сопоставление"}}
        with patch("robot.source_follow.decide", return_value=result):
            return known(self.state, self.origin, domain, url, None, "original")

    def test_exact_url_reuses_signal_even_for_different_event(self):
        self.assertIn("first", self.compare("https://organizer.test/results", "organizer.test", "different"))

    def test_distinct_url_and_matching_meaning_reuses_signal(self):
        self.assertIn("first", self.compare(None, "organizer.test", "supports"))

    def test_unrelated_event_on_same_site_does_not_block_fetch(self):
        self.assertFalse(self.compare(None, "organizer.test", "different"))

    def test_another_publisher_does_not_match_by_title_alone(self):
        self.assertFalse(self.compare(None, "other.test", "supports"))
