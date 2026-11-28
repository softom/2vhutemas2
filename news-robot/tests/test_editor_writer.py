import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

from robot import dossier, editor_writer


class EditorWriterTests(unittest.TestCase):
    def setUp(self):
        u = lambda: str(uuid4())
        self.order, self.actor, self.source = u(), u(), u()
        self.claim = {"uid": u(), "text": "Обследованы 12 зданий.", "evidence_uids": [self.source]}
        self.evidence = {
            "uid": self.source,
            "url": "https://example.org/p",
            "locator": "Стр. 2",
            "access": "full",
            "role": "primary",
        }
        self.analysis = {
            "uid": u(),
            "operation_uid": u(),
            "version": 1,
            "inputs": [{"uid": u(), "version": 1}],
            "data": {"claims": [self.claim["uid"]], "outcome": "write", "angle": "Метод", "notes": []},
        }
        self.bundle = {
            "record": {
                "uid": self.analysis["inputs"][0]["uid"],
                "version": 1,
                "data": {"claims": [self.claim], "evidence": [self.evidence], "gaps": []},
            },
            "fragments": [{**self.evidence, "text": self.claim["text"]}],
        }
        self.news = {"title": "Результаты обследования", "lead": "Обследованы 12 зданий.", "paragraphs": []}
        self.ok = {"verdict": "ok", "unsupported": [], "distorted": [], "evaluative": []}

    def test_science_and_independent_verification(self):
        model = Mock()
        model.chat_json.side_effect = [self.news, self.ok]
        self.assertEqual(editor_writer.write(model, self.bundle, self.analysis, True), self.news)
        self.assertIn("препринт", model.chat_json.call_args_list[0].args[1])
        self.assertEqual(model.chat_json.call_args_list[1].args[0], "dossier_verify")

    def test_number_and_unsupported_fact_stop_generation(self):
        model = Mock()
        model.chat_json.side_effect = [{**self.news, "lead": "Обследовано 120 зданий."}]
        with self.assertRaises(ValueError):
            editor_writer.write(model, self.bundle, self.analysis, False)
        model.chat_json.side_effect = [self.news, {**self.ok, "unsupported": ["Не установлено авторство"]}]
        with self.assertRaises(ValueError):
            editor_writer.write(model, self.bundle, self.analysis, False)

    def test_refresh_appends_analysis_reference_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            story = str(uuid4())
            source = root / "inbox/selection-memory" / (story + ".json")
            source.parent.mkdir(parents=True)
            source.write_text(
                json.dumps([{"event": {"operation_uid": self.order, "data": {"action": "dossier"}}}])
            )
            folder = root / ".state/dossiers" / self.order
            folder.mkdir(parents=True)
            (folder / "1.json").write_text(json.dumps(self.bundle))
            self.analysis["data"].update(outcome="collect_more", notes=["Проверить метод"])
            states = root / "inbox/news-editor"
            states.mkdir()
            (states / (self.order + ".json")).write_text(json.dumps({"analyses": [self.analysis]}))
            output = {
                "record": {
                    "uid": self.bundle["record"]["uid"],
                    "version": 2,
                    "inputs": [],
                    "data": {"questions": []},
                }
            }
            with patch.object(dossier, "build", return_value=output):
                self.assertEqual(len(dossier.run(root, self.actor)), 1)
                self.assertEqual(dossier.run(root, self.actor), [])
            self.assertEqual(
                dossier.read(folder / "2.json")["record"]["inputs"], [dossier.ref(self.analysis)]
            )
            self.assertEqual(dossier.read(folder / "1.json"), self.bundle)
