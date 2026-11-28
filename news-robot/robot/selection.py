"""Постоянные редакторские решения и изолированная оценка науки."""
import json
from pathlib import Path

from . import pilot

PROMPT = Path(__file__).resolve().parents[1] / "prompts" / "science_select.md"
CRITERIA = {"novelty": 30, "value": 30, "completeness": 20, "relevance": 20}


def journal(folder):
    for path in sorted(folder.glob("*.json")):
        yield from json.loads(path.read_text(encoding="utf8"))


def rejections(folder):
    for entry in journal(folder):
        event = entry["event"]
        if event["data"]["action"] == "reject":
            yield "rejected", event["operation_uid"], {
                "title": entry["story"]["data"]["summary"],
                "category_uid": entry["story"]["data"]["category_uid"],
                "date": event["at"][:10],
                "reason": event["data"]["reason"],
                "sources": [{"url": s} for s in event["data"]["evidence_snapshot"]
                            if s.startswith(("https://", "http://"))],
            }


def science_examples(folder):
    votes = {}
    for entry in journal(folder):
        story = entry["story"]["data"]
        if story["category_uid"] == pilot.SCI:
            arguments = {a["uid"]: a["text"] for a in story["arguments"]}
            for v in entry["event"]["data"]["votes"]:
                key = v["argument_uid"]
                votes[key] = (entry["event"]["at"], arguments[key], v["vote"])
    return sorted((v for v in votes.values() if v[2] != "unrated"), reverse=True)[:20]


def assess(llm, finding, examples):
    data = finding["data"]
    answer = llm.chat_json("science_select", PROMPT.read_text(encoding="utf8"),
                           json.dumps({"text": data["text"][:16000], "access": data["access"],
                                       "editor_votes": examples}, ensure_ascii=False), max_tokens=1600)
    for key, limit in CRITERIA.items():
        row = answer.get(key)
        if not isinstance(row, dict) or type(row.get("points")) is not int or not 0 <= row["points"] <= limit:
            raise ValueError("Некорректная оценка по критерию " + key)
        if not isinstance(row.get("reason"), str) or not row["reason"].strip():
            raise ValueError("Отсутствует довод по критерию " + key)
    return {key: answer[key] for key in CRITERIA}
