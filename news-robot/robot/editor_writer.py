"""Письмо и независимая сверка по зафиксированному анализу. Платные попытки ограничены резервом."""

import json
import os
import re
from uuid import UUID

from . import dossier, pilot
from .llm import PROMPTS, prompt


def write(llm, bundle, analysis, science):
    data = bundle["record"]["data"]
    selected = [next(c for c in data["claims"] if c["uid"] == key) for key in analysis["data"]["claims"]]
    ids = {e for c in selected for e in c["evidence_uids"]}
    evidence = [e for e in data["evidence"] if e["uid"] in ids]
    locators = {(e["url"], e["locator"]) for e in evidence}
    facts = json.dumps(
        {
            "claims": selected,
            "evidence": evidence,
            "fragments": [f for f in bundle["fragments"] if (f["url"], f["locator"]) in locators],
            "gaps": data["gaps"],
        },
        ensure_ascii=False,
    )
    profile = (PROMPTS / ("science_write.md" if science else "write.md")).read_text(encoding="utf8")
    proposal = llm.chat_json(
        "dossier_write",
        profile,
        json.dumps(
            {
                "facts": json.loads(facts),
                "angle": analysis["data"]["angle"],
                "notes": analysis["data"]["notes"],
            },
            ensure_ascii=False,
        ),
        max_tokens=2800,
    )
    title, lead, paragraphs = (proposal.get(k) for k in ("title", "lead", "paragraphs"))
    if not isinstance(paragraphs, list) or not all(
        isinstance(s, str) and s.strip() for s in [title, lead, *paragraphs]
    ):
        raise ValueError("Некорректная структура новости")
    news = dict(title=title, lead=lead, paragraphs=paragraphs)
    text = json.dumps(news, ensure_ascii=False)
    grounded = " ".join(f["text"] for f in json.loads(facts)["fragments"])
    numbers = lambda s: set(re.findall(r"\d+(?:[.,]\d+)*", s.replace(",", ".")))
    if numbers(text) - numbers(grounded):
        raise ValueError("В новости появились числа вне свидетельств")
    verdict = llm.chat_json(
        "dossier_verify",
        prompt("verify", facts=facts, news=text),
        "Сверь каждое утверждение.",
        max_tokens=2000,
    )
    if verdict.get("verdict") != "ok" or any(
        verdict.get(k) != [] for k in ("unsupported", "distorted", "evaluative")
    ):
        raise ValueError("Сверка отклонила редакцию")
    return news


def run(root, llm, log):
    for state_path in sorted((root / "inbox/news-editor").glob("*.json")):
        state = dossier.read(state_path)
        analysis = state["analyses"][-1] if state.get("analyses") else None
        if not analysis or analysis["data"]["outcome"] != "write":
            continue
        order = str(UUID(state_path.stem))
        folder = root / ".state/dossiers" / order
        version = analysis["inputs"][0]["version"]
        output = folder / ("writing-" + str(UUID(analysis["operation_uid"])) + ".json")
        ceiling = int(os.getenv("NEWS_WRITE_VERIFY_MAX_KOPECKS") or 0)
        if output.exists() or not 0 < ceiling <= state.get("writing_budget", 0) or not llm.live:
            continue
        with dossier.lock(folder / "build.lock"):
            if output.exists():
                continue
            bundle = dossier.read(folder / f"{version}.json")
            # Reserve both calls before contacting the provider. Never repeat an uncertain paid attempt.
            result = {
                "status": "reserved",
                "reserve_kopecks": ceiling,
                "analysis": dossier.ref(analysis),
                "dossier": dossier.ref(bundle["record"]),
            }
            dossier.save(output, result)
            try:
                news = write(llm, bundle, analysis, state.get("category_uid") == pilot.SCI)
                result.update(status="passed", news=news)
            except Exception as exc:
                result.update(status="failed", error=type(exc).__name__)
                log("warn", "dossier_verify", "Редакция не прошла письмо или сверку", order=order)
            dossier.save(output, result)
