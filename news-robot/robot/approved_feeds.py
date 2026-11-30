"""Одобренные ленты: первый обход при решении, затем раз в час."""
import json
import os
from datetime import datetime, timezone, timedelta
from pathlib import Path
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


def html_samples(fetcher, source):
    page = fetcher.get(source["list_url"])
    links = lists.article_links(source, page.content.decode("utf8", "replace"), page.url)
    for url in links[:20]:
        page = fetcher.get(url)
        soup = BeautifulSoup(page.content, "lxml")
        heading = soup.select_one("h1")
        if not heading:
            continue
        paragraphs = soup.select("article p") or soup.select("main p") or soup.select("body p")
        text = "\n".join(p.get_text(" ", strip=True) for p in paragraphs)
        if text:
            yield dict(url=url, text=text, access="full", published_at=lists._date(soup),
                       urls=[], media=[], metadata={"title": heading.get_text(" ", strip=True)})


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
            if receipt.exists():
                last = dossier.read(receipt)
                if last["feed"] == (source.get("feed") or source["list_url"]) and datetime.fromisoformat(last["next"]) > now:
                    continue
            fetcher = Fetcher()
            counts = dict(created=0, revised=0, unchanged=0)
            try:
                fetcher.client.event_hooks["request"].append(public_request)
                samples = findings.feed_samples if source.get("feed") else html_samples
                for sample in islice(samples(fetcher, source), 20):
                    if source.get("category_uid"):
                        sample["metadata"].update(approved_channel=channel, category_uid=source["category_uid"])
                    outcome = findings.save(root / ".state/findings", uid,
                                            pilot.source_uid("selection-collector"), sample)
                    counts[outcome] += 1
                result = dict(counts=counts)
                delay = 60
            except Exception as exc:
                result = dict(error=type(exc).__name__)
                delay = 15
            finally:
                fetcher.close()
            dossier.save(receipt, dict(feed=source.get("feed") or source["list_url"], at=now.isoformat(),
                                       next=(now+timedelta(minutes=delay)).isoformat(), **result))


if __name__ == "__main__":
    run(Path(os.environ.get("NEWS_ROBOT_HOME", "/robot")))
