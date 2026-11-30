"""Одобренные ленты: первый обход при решении, затем раз в час."""
import json
import os
from datetime import datetime, timezone, timedelta
from pathlib import Path
from uuid import UUID, uuid5
from itertools import islice
from . import discover, dossier, findings, lists, pilot
from bs4 import BeautifulSoup
from .dossier_sources import public_request
from .fetch import Fetcher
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
    return result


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
        source_scope.write(root)
        for channel, source in approved.items():
            if channel in pilot.CHANNELS:
                continue
            uid = pilot.source_uid(channel)
            receipt = folder / (uid + ".json")
            now = datetime.now(timezone.utc)
            last = dossier.read(receipt) if receipt.exists() else {}
            if last:
                if last["feed"] == (source.get("feed") or source["list_url"]) and datetime.fromisoformat(last["next"]) > now:
                    continue
            fetcher = Fetcher()
            counts = dict(created=0, revised=0, unchanged=0)
            seen = last.get("html_seen", {})
            feed_info = {}
            pages = dict(lists=0, articles=0)
            try:
                fetcher.client.event_hooks["request"].append(public_request)
                samples = (islice(findings.feed_samples(fetcher, source, feed_info), 20) if source.get("feed") else
                           html_samples(fetcher, source, seen, pages, root / ".state/findings", uid))
                for sample in samples:
                    if source.get("category_uid"):
                        sample["metadata"].update(approved_channel=channel, category_uid=source["category_uid"])
                    outcome = findings.save(root / ".state/findings", uid,
                                            pilot.source_uid("selection-collector"), sample)
                    counts[outcome] += 1
                result = dict(counts=counts)
                delay = 60
                if not source.get("feed") and last.get("html_seen") and not pages["articles"]:
                    delay = min(7 * 24 * 60, 2 * last.get("interval_minutes", 60))
            except Exception as exc:
                result = dict(error=type(exc).__name__)
                delay = 15 if source.get("feed") else 60
            finally:
                fetcher.close()
            result.update(downloaded=fetcher.downloaded, counts=counts, **feed_info)
            if not source.get("feed"):
                result.update(html_seen=seen, pages=pages, interval_minutes=delay)
            dossier.save(receipt, dict(feed=source.get("feed") or source["list_url"], at=now.isoformat(),
                                       next=(now+timedelta(minutes=delay)).isoformat(), **result))


if __name__ == "__main__":
    run(Path(os.environ.get("NEWS_ROBOT_HOME", "/robot")))
