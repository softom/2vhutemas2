"""Три корпуса шага 3. Живые реестры читаются без изменения."""

import json
import math
import re
from collections import Counter, defaultdict

import httpx
from .feeds import canonical
from .signals import day, doi, event_stage, uid, VERSION
from . import pilot

STOP = set("news the and for that this with from новости для как что это при под над или".split())


def terms(title):
    return Counter(x for x in re.findall(r"[\w]+", (title or "").casefold()) if len(x) > 1 and x not in STOP)


def vector(title):
    counts = terms(title)
    norm = math.sqrt(sum(x * x for x in counts.values())) or 1
    return {k: v / norm for k, v in counts.items()}


def read(path, default):
    try:
        return json.loads(path.read_text(encoding="utf8"))
    except FileNotFoundError:
        return default


def public_news(base):
    pages = []
    params = {"type": "news", "limit": 100}
    seen = set()
    with httpx.Client(timeout=30) as client:
        while True:
            response = client.get(base.rstrip("/") + "/entities", params=params)
            response.raise_for_status()
            page = response.json()
            for row in page["items"]:
                pages.append({"entity_id": row["id"], "title": row["title_ru"], "slug": row.get("slug")})
            cursor = page.get("next_cursor")
            if not cursor:
                return pages
            if cursor in seen:
                raise ValueError("Повтор курсора архива публикаций")
            seen.add(cursor)
            params["cursor"] = cursor


def legacy_rows(state_dir, site):
    pool = read(state_dir / "pool.json", {})
    for key, item in pool.get("items", {}).items():
        yield "raw", uid("pool", key), {
            "title": item.get("title"),
            "url": item.get("url"),
            "date": item.get("published"),
            "legacy_uid": key,
        }
    candidates = {c["story_key"]: c for c in pool.get("candidates", [])}
    for key, j in read(state_dir / "state.json", {}).get("judgments", {}).items():
        if j.get("verdict") == "no":
            enriched = {**candidates.get(j.get("story_key", key), {}), **j}
            if not isinstance(enriched.get("sources"), list):
                enriched["source_count"] = enriched.get("sources")
                enriched["sources"] = candidates.get(j.get("story_key", key), {}).get("sources", [])
            yield "rejected", uid("rejection", key), enriched
    prepared = {}
    for path in sorted((state_dir / "prepared").glob("*.json")):
        row = read(path, {})
        if row.get("publication") == "вышла" and row.get("entity_id"):
            cand = (row.get("story") or {}).get("candidate") or {}
            news = (row.get("story") or {}).get("news") or {}
            prepared[str(row["entity_id"])] = dict(
                title=news.get("title") or cand.get("title_ru"),
                sources=cand.get("sources") or [],
                story_key=row.get("story_key"),
                entity_id=row["entity_id"],
                published_revision_id=row.get("published_revision_id"),
            )
    for row in site:
        key = str(row["entity_id"])
        prepared[key] = {**prepared.get(key, {}), **row}
    for key, row in prepared.items():
        yield "published", uid("published", key), row


def evidence(row):
    sources = [v for v in row.get("sources") or [] if isinstance(v, dict)]
    urls = {
        canonical(u)
        for u in [row.get("url"), *(s.get("url") for s in sources)]
        if isinstance(u, str) and u.startswith(("http://", "https://"))
    }
    titles = list(
        dict.fromkeys(
            x for x in [row.get("title"), row.get("title_ru"), *(s.get("title") for s in sources)] if x
        )
    )
    return {
        "titles": titles,
        "category": row.get("category_uid"),
        "urls": sorted(urls),
        "doi": doi(row.get("doi")) or next((doi(u) for u in sorted(urls) if doi(u)), None),
        "date": row.get("date") or row.get("first_date"),
    }


def compare(a, b, *, review=False):
    category = a["category"]
    if b.get("category") and category != b["category"]:
        return None
    if a.get("doi") and b.get("doi"):
        if a["doi"] == b["doi"]:
            return "DOI"
        if not review:
            return None
    if a.get("stage") and b.get("stage") and a["stage"] != b["stage"]:
        return None
    if (
        category == pilot.SOFT
        and a.get("versions")
        and b.get("versions")
        and set(a["versions"]) != set(b["versions"])
    ):
        return None
    if set(a.get("primary_refs", [])).intersection(b.get("primary_refs", [])):
        return "общий первоисточник"
    if set(a["urls"]).intersection(b["urls"]):
        return "адрес публикации"
    if (b.get("role") == "primary" and set(a.get("cites", [])).intersection(b["urls"])) or (
        a.get("role") == "primary" and set(b.get("cites", [])).intersection(a["urls"])
    ):
        # A link in an ordinary bibliography is not evidence of the same event.
        if "reprint" in (a.get("role"), b.get("role")):
            return "указанный первоисточник"
    if category == pilot.SCI and b.get("category") == pilot.SCI and not review:
        return None
    ad, bd = day(a.get("date")), day(b.get("date"))
    if ad and bd and abs((ad - bd).days) > 45:
        return None
    if review and a.get("synopsis") and b.get("synopsis"):
        tags = {t.casefold() for t in a.get("keywords", [])} & {t.casefold() for t in b.get("keywords", [])}
        if len(tags) >= 2 and len(terms(a["synopsis"]).keys() & terms(b["synopsis"]).keys()) >= 4:
            return "совпадают ключевые слова и детали события"
    vectors = [vector(t) for t in a.get("titles") or [a["title"]]]
    for title in b.get("titles") or [b.get("title", "")]:
        stage = event_stage(title, category)
        if a.get("stage") and stage and stage != a["stage"]:
            continue
        versions = VERSION.findall(title)
        if category == pilot.SOFT and versions and a.get("versions") and set(versions) != set(a["versions"]):
            continue
        vb = vector(title)
        for va in vectors:
            shared = va.keys() & vb.keys()
            if len(shared) >= 3 and va == vb:
                return "совпадающий заголовок"
            if len(shared) >= 5 and sum(va[k] * vb[k] for k in shared) >= 0.91:
                return "близкий заголовок"
    return None


class Index:
    def __init__(self, entries):
        self.entries = entries
        self.keys = defaultdict(set)
        for key, e in entries.items():
            for token in self.tokens(e):
                self.keys[token].add(key)

    @staticmethod
    def tokens(e):
        yield from (("url", u) for u in e.get("urls", []) + e.get("cites", []))
        for tag in e.get("keywords", []):
            yield ("tag", tag.casefold())
        if e.get("doi"):
            yield ("doi", e["doi"])
        for title in e.get("titles") or [e.get("title", "")]:
            yield from (("word", w) for w in terms(title))

    def matches(self, e, published=False, review=False):
        keys = set()
        for token in self.tokens(e):
            keys.update(self.keys.get(token, ()))
        result = []
        for k in sorted(keys):
            item = self.entries[k]
            reason = compare(e, item, review=review)
            if published and e.get("stage"):
                for title in item.get("titles", []):
                    old_stage = event_stage(title, e["category"])
                    if not old_stage or old_stage == e["stage"]:
                        continue
                    overlap = set(terms(e["title"])) & set(terms(title))
                    if set(e["urls"]).intersection(item["urls"]) or len(overlap) >= 4:
                        reason = "развитие события: проверить вторую редакцию"
                        break
            if reason:
                result.append((k, reason))
        return result
