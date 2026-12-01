"""Одобренные ленты: первый обход при решении, затем раз в час."""
import json
import os
from datetime import datetime, timezone, timedelta
from pathlib import Path
from uuid import UUID, uuid5
from itertools import islice
from . import crawl_schedule, discover, dossier, findings, lists, pilot
from bs4 import BeautifulSoup
from .dossier_sources import public_request
from .fetch import Fetcher
from .feeds import resolve_feed
from .state import State


def sources(root, state):
    result = {s["id"]: s for s in state.added_sources() if s.get("enabled", True) and (s.get("feed") or s.get("approved_html"))}
    inbox = root / "inbox/inbox.jsonl"
    try:
        lines = inbox.read_text(encoding="utf8").splitlines()
    except FileNotFoundError:
        lines = []
    for line in lines:
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if msg.get("action") != "decide":
            continue
        candidate = state.candidates().get(msg.get("domain"))
        if not candidate:
            continue
        source = discover.to_source(candidate)
        if msg.get("decision") == "include":
            if msg.get("category_uid"):
                source["category_uid"] = msg["category_uid"]
            result[source["id"]] = source
        else:
            result.pop(source["id"], None)
    return {key: resolve_feed(s) for key, s in result.items()}


def html_samples(fetcher, source, seen, pages, finding_root, source_uid):
    page = fetcher.get(source["list_url"])
    pages["lists"] += 1
    links = lists.article_entries(source, page.content.decode("utf8", "replace"), page.url)
    for url, marker in links.items():
        if url not in seen:
            folder = finding_root / str(uuid5(UUID(source_uid), url))
            if (folder / "1" / "finding.json").is_file():
                seen[url] = marker
        if seen.get(url) == marker:
            continue
        if pages["articles"] >= 20:
            break
        page = fetcher.get(url)
        pages["articles"] += 1
        soup = BeautifulSoup(page.content, "lxml")
        heading = soup.select_one("h1")
        if not heading:
            seen[url] = marker
            continue
        paragraphs = soup.select("article p") or soup.select("main p") or soup.select("body p")
        text = "\n".join(p.get_text(" ", strip=True) for p in paragraphs)
        if text:
            yield dict(url=url, text=text, access="full", published_at=lists._date(soup),
                       urls=[], media=[], metadata={"title": heading.get_text(" ", strip=True)})
        seen[url] = marker


def run(root):
    from . import source_scope
    state = State(root / ".state/state.json")
    approved = sources(root, state)
    folder = root / ".state/approved-feed-checks"
    folder.mkdir(parents=True, exist_ok=True)
    with dossier.lock(folder / "run.lock"):
        scope = source_scope.write(root)
        from . import pipeline
        for source in pipeline.load_sources(None, state=state):
            if scope[source["id"]]["full_feed"] and source.get("feed"):
                approved.setdefault(source["id"], source)
        for channel, source in approved.items():
            if channel in pilot.ACTIVE_CHANNELS:
                continue
            uid = pilot.source_uid(channel)
            receipt = folder / (uid + ".json")
            now = datetime.now(timezone.utc)
            last = dossier.read(receipt) if receipt.exists() else {}
            row = scope[channel]
            if crawl_schedule.due(root, row["site_uid"], row["hours"], last.get("at")) > now:
                continue
            fetcher = Fetcher()
            counts = dict(created=0, revised=0, unchanged=0)
            seen = last.get("html_seen", {})
            feed_info = {}
            pages = dict(lists=0, articles=0)
            try:
                fetcher.client.event_hooks["request"].append(public_request)
                samples = (islice(findings.feed_samples(fetcher, source, feed_info, full_feed=row["full_feed"]), None if row["full_feed"] else 20) if source.get("feed") else
                           html_samples(fetcher, source, seen, pages, root / ".state/findings", uid))
                for sample in samples:
                    if source.get("category_uid"):
                        sample["metadata"].update(approved_channel=channel, category_uid=source["category_uid"])
                    outcome = findings.save(root / ".state/findings", uid,
                                            pilot.source_uid("selection-collector"), sample)
                    counts[outcome] += 1
                result = dict(counts=counts)

            except Exception as exc:
                result = dict(error=type(exc).__name__)

            finally:
                fetcher.close()
            next_check = crawl_schedule.due(root, row["site_uid"], row["hours"], now.isoformat())
            result.update(downloaded=fetcher.downloaded, counts=counts, **feed_info)
            if not source.get("feed"):
                result.update(html_seen=seen, pages=pages, interval_minutes=int((next_check-now).total_seconds() // 60))
            dossier.save(receipt, dict(feed=source.get("feed") or source["list_url"], at=now.isoformat(),
                                       next=next_check.isoformat(), **result))


if __name__ == "__main__":
    run(Path(os.environ.get("NEWS_ROBOT_HOME", "/robot")))
