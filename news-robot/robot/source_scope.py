"""Публичные адреса источников действующих сборщиков для редакторского экрана."""
from . import crawl_schedule, approved_feeds, dossier, findings, pilot, pipeline
from .state import State, now
from urllib.parse import urlsplit


def write(root):
    entries = {}
    state = State(root / ".state/state.json")
    approved = approved_feeds.sources(root, state)
    for source in pipeline.load_sources(None, state=state):
        key = source["id"]
        entries[key] = dict(title=source.get("title") or key,
                            url=source.get("site") or source.get("feed") or source["list_url"],
                            legacy=True, legacy_check={k: state.feed(key).get(k) for k in ("last_checked", "last_error", "downloaded", "feed_format")}, feed=source.get("feed"), feed_format=source.get("feed_format"))
    for key, source in approved.items():
        entries.setdefault(key, dict(title=source.get("title") or key, url=source.get("site") or source["feed"], legacy=False))
        candidate = state.candidates().get(urlsplit(source.get("site") or source.get("feed") or "").hostname)
        if candidate:
            probe = candidate.get("probe") or {}
            entries[key].update(feed=source.get("feed"), feed_format=source.get("feed_format") or probe.get("feed_format"))
    addresses = {**findings.JOURNALS, "wowhaus": findings.PROJECTS,
                 "modern-construction": "https://modern-construction.ru"}
    titles = {"academia-atom": "Academia. Архитектура и строительство",
              "baikal-atom": "Проект Байкал", "modern-construction": "Современное строительство и архитектура"}
    for key in pilot.ACTIVE_CHANNELS:
        if key not in entries:
            url = addresses.get(key)
            if key.startswith("openalex:"):
                titles[key] = "OpenAlex · ISSN " + key.split(":", 1)[1]
                url = "https://api.openalex.org/works?filter=primary_location.source.issn:" + key.split(":")[1]
            entries[key] = dict(title=titles.get(key, key), url=url, legacy=False)
    for key, row in entries.items():
        feed = row.get("feed") or findings.JOURNALS.get(key) or findings.ARXIV.get(key)
        if feed:
            row["feed"] = feed
        row["access_method"] = "api" if key.startswith("openalex:") else "feed" if feed else "html"
        row["worker"] = "hourly" if key in pilot.ACTIVE_CHANNELS else "approved" if key in approved else "daily"
        row["site_uid"] = crawl_schedule.site_uid(row["url"])
        row["hours"] = (1 if key in approved or key in pilot.ACTIVE_CHANNELS else 24) if feed else 168
    dossier.save(root / ".state/source-scope.json", dict(at=now(), sources=[
        dict(uid=pilot.source_uid(key), pilot=key in pilot.ACTIVE_CHANNELS or key in approved, **row) for key,row in entries.items()]))
    return entries
