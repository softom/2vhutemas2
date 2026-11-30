"""Публичные адреса источников действующих сборщиков для редакторского экрана."""
from . import dossier, findings, pilot, pipeline
from .state import State, now


def write(root):
    entries = {}
    for source in pipeline.load_sources(None, state=State(root / ".state/state.json")):
        key = source["id"]
        entries[key] = dict(title=source.get("title") or key,
                            url=source.get("site") or source.get("feed") or source["list_url"],
                            legacy=True)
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
        dict(uid=pilot.source_uid(key), pilot=key in pilot.CHANNELS, **row) for key,row in entries.items()]))
