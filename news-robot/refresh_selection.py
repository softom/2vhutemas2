"""Refresh the editor queue from approved channels without changing the legacy pool."""
import os
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

from robot import consolidate, corpora, dossier, findings, pilot


def main():
    root = Path(os.environ.get("NEWS_ROBOT_HOME", "/robot"))
    state = root / ".state"
    actor = os.environ.get("NEWS_ROBOT_ACTOR_UID") or str(
        uuid5(NAMESPACE_URL, "https://2vhutemas.ru/news/actors/selection-collector")
    )
    from robot import source_scope
    source_scope.write(root)
    successful = 0
    for channel in pilot.CHANNELS:
        try:
            counts = findings.collect(root, channel, actor, limit=20)
        except Exception as exc:
            print(channel, type(exc).__name__, flush=True)
            continue
        successful += 1
        print(channel, counts, flush=True)
    if not successful:
        raise RuntimeError("Не удалось прочитать ни один пилотный канал")
    published = corpora.public_news(os.environ.get("NEWS_API_BASE", "http://api:8000/api/v1"))
    print(consolidate.run(state / "stage2", state / "findings", state, published, actor))
    for record in dossier.run(root, actor):
        print("Досье", record, flush=True)


if __name__ == "__main__":
    main()
