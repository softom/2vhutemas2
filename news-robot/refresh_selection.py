"""Refresh the editor queue from approved channels without changing the legacy pool."""
import os
from datetime import datetime, timezone, timedelta
from pathlib import Path
from uuid import NAMESPACE_URL, uuid4, uuid5

from robot import consolidate, corpora, dossier, findings, pilot


def apply_story_commands(root):
    folder = root / "inbox" / "story-commands"
    for path in sorted(folder.glob("*.json"), key=lambda p: p.stat().st_mtime):
        if path.name.endswith(".result.json") or path.with_suffix(".result.json").exists():
            continue
        command = dossier.read(path)
        try:
            result = consolidate.edit(root / ".state" / "stage2", **command)
        except ValueError as exc:
            result = {"error": str(exc)}
        dossier.save(path.with_suffix(".result.json"), result)


def main():
    root = Path(os.environ.get("NEWS_ROBOT_HOME", "/robot"))
    state = root / ".state"
    actor = os.environ.get("NEWS_ROBOT_ACTOR_UID") or str(
        uuid5(NAMESPACE_URL, "https://2vhutemas.ru/news/actors/selection-collector")
    )
    apply_story_commands(root)
    from robot import source_scope
    from robot import crawl_schedule
    scope = source_scope.write(root)
    attempted = 0
    successful = 0
    for channel in pilot.ACTIVE_CHANNELS:
        row = scope[channel]
        receipt = state / "pilot-checks" / (pilot.source_uid(channel) + ".json")
        last = dossier.read(receipt).get("at") if receipt.exists() else None
        if datetime.now(timezone.utc) < crawl_schedule.due(root, row["site_uid"], row["hours"], last, hourly=True):
            continue
        attempted += 1
        report = {}
        try:
            counts = findings.collect(root, channel, actor, limit=20, report=report, full_feed=row.get("full_feed", False))
        except Exception as exc:
            report["error"] = type(exc).__name__
            print(channel, type(exc).__name__, flush=True)
            continue
        finally:
            at = datetime.now(timezone.utc)
            report.update(at=at.isoformat(), next=(at.replace(minute=0, second=0, microsecond=0)+timedelta(hours=1)).isoformat())
            folder = state / "pilot-checks"
            folder.mkdir(exist_ok=True)
            dossier.save(folder / (pilot.source_uid(channel) + ".json"), report)
        successful += 1
        print(channel, counts, flush=True)
    if attempted and not successful:
        raise RuntimeError("Не удалось прочитать ни один пилотный канал")
    published = corpora.public_news(os.environ.get("NEWS_API_BASE", "http://api:8000/api/v1"))
    from robot import pipeline
    from robot.llm import LLM
    cfg = pipeline.load_config()
    model = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
                os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
                cfg.get("news.llm.api_key_env") or "POLZA_API_KEY",
                state / "stage2" / "llm" / str(uuid4()), token_limit=300_000,
                extra=pipeline.llm_extra(cfg))
    limit = int(os.environ.get("NEWS_SIGNAL_CALLS_PER_RUN", "5"))
    print(consolidate.run(state / "stage2", state / "findings", state, published, actor,
                          llm=model if model.live else None, require_llm=True, max_signal_calls=limit))
    from robot import signal_relations
    for record in dossier.run(root, actor):
        print("Досье", record, flush=True)
    signal_relations.refresh(root)


if __name__ == "__main__":
    main()
