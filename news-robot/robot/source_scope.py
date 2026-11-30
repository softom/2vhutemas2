"""Публичные адреса источников действующих сборщиков для редакторского экрана."""
from . import approved_feeds, dossier, findings, pilot, pipeline
from .state import State, now


def write(root):
    entries = {}
    state = State(root / ".state/state.json")
    approved = approved_feeds.sources(root, state)
    for source in pipeline.load_sources(None, state=state):
        key = source["id"]
        entries[key] = dict(title=source.get("title") or key,
                            url=source.get("site") or source.get("feed") or source["list_url"],
                            legacy=True)
    for key, source in approved.items():
        entries.setdefault(key, dict(title=source.get("title") or key, url=source.get("site") or source["feed"], legacy=False))
    addresses = {**findings.JOURNALS, "wowhaus": findings.PROJECTS,
                 "modern-construction": "https://modern-construction.ru"}
    titles = {"academia-atom": "Academia. Архитектура и строительство",
              "baikal-atom": "Проект Байкал", "modern-construction": "Современное строительство и архитектура"}
    for key in pilot.CHANNELS:
        if key not in entries:
            url = addresses.get(key)
            if key.startswith("openalex:"):
                url = "https://api.openalex.org/works?filter=primary_location.source.issn:" + key.split(":")[1]
            entries[key] = dict(title=titles.get(key, key), url=url, legacy=False)
    dossier.save(root / ".state/source-scope.json", dict(at=now(), sources=[
        dict(uid=pilot.source_uid(key), pilot=key in pilot.CHANNELS or key in approved, **row) for key,row in entries.items()]))
