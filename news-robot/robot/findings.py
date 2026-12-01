"""Ручной сбор Находок v1. Каждый каталог версии публикуется одним rename."""

import hashlib
import json
import re
import tempfile
from datetime import datetime, timezone
from itertools import islice
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from uuid import UUID, uuid5, uuid4

import yaml
from bs4 import BeautifulSoup

from . import feeds, openalex, pilot
from .signals import DIGEST, doi
from .fetch import Fetcher

JOURNALS = {
    "academia-atom": "https://aac.raasn.ru/index.php/aac/gateway/plugin/WebFeedGatewayPlugin/atom",
    "baikal-atom": "https://projectbaikal.com/index.php/pb/gateway/plugin/WebFeedGatewayPlugin/atom",
}
ARXIV = {f"arxiv:{code}": f"https://rss.arxiv.org/rss/{code}" for code in ("cs.GR", "cs.CV", "cs.AI")}
ARCHITECTURE_TERMS = [
    "urban",
    "building design",
    "building information model",
    "architectural design",
    "structural engineering",
    "architectural heritage",
    "3d shape generation",
]
PROJECTS = "https://wowhaus.ru/projects/"


def utcnow():
    return datetime.now(timezone.utc).isoformat()


def http_urls(values, base):
    links = set()
    for value in values:
        if value:
            url = urljoin(base, value)
            if urlsplit(url).scheme in ("https", "http") and urlsplit(url).hostname:
                links.add(feeds.canonical(url))
    return sorted(links)


def save(root, source_uid, actor_uid, sample):
    actor = str(UUID(str(actor_uid)))
    source = UUID(str(source_uid))
    canonical = feeds.canonical(sample["url"])
    if not http_urls([canonical], ""):
        raise ValueError("У находки отсутствует HTTP(S) URL")
    uid = str(uuid5(source, canonical))
    folder = root / uid
    folder.mkdir(parents=True, exist_ok=True)
    at = utcnow()
    text = sample["text"]
    data = dict(
        source_uid=str(source),
        url=canonical,
        text=text,
        published_at=sample["published_at"],
        sha256=hashlib.sha256(text.encode()).hexdigest(),
        access=sample["access"],
        media=http_urls(sample["media"], canonical),
        urls=http_urls(sample["urls"], canonical),
    )
    metadata = sample["metadata"]
    while True:
        latest = max((int(p.name) for p in folder.iterdir() if p.name.isdecimal()), default=0)
        if latest:
            prior = folder / str(latest)
            previous = json.loads((prior / "finding.json").read_text(encoding="utf8"))["data"]
            previous.pop("received_at")
            if (
                previous == data
                and json.loads((prior / "source.json").read_text(encoding="utf8")) == metadata
            ):
                return "unchanged"
        version = latest + 1
        record = dict(
            schema_version=1,
            step=1,
            uid=uid,
            version=version,
            inputs=[],
            actor_uid=actor,
            at=at,
            operation_uid=str(uuid4()),
            data=dict(data, received_at=at),
        )
        with tempfile.TemporaryDirectory(dir=folder, prefix=".writing-") as temp:
            stage = Path(temp) / "record"
            stage.mkdir()
            for name, payload in [("finding.json", record), ("source.json", metadata)]:
                (stage / name).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf8")
            target = folder / str(version)
            try:
                stage.rename(target)
            except OSError:
                if target.is_dir():
                    continue
                raise
        return "created" if version == 1 else "revised"


def feed_samples(fetcher, source, metadata_out=None, *, full_feed=False):
    res = fetcher.get(source["feed"])
    for item in feeds.parse(source, res.content, res.headers, finding=True, metadata=metadata_out):
        if not full_feed and not feeds.passes_filters(source, item):
            continue
        content = feeds.html_text(item.content_html) if item.content_html else ""
        text = content or item.summary
        full = bool(content and source.get("full_text"))
        html = BeautifulSoup(item.content_html or item.summary_html or "", "html.parser")
        metadata = {"title": item.title, "author": item.author, "images": item.images}
        own_doi = next((value for value in map(doi, item.identifiers) if value), None)
        if own_doi:
            metadata["doi"] = own_doi
        if DIGEST.search(item.title):
            entries = []
            for heading in html.select("h2, h3, li"):
                anchor = heading.select_one("a[href]")
                if anchor:
                    title = anchor.get_text(" ", strip=True)
                    links = http_urls([anchor.get("href")], item.url)
                    if len(title) >= 12 and links:
                        entries.append({"title": title, "url": links[0]})
            metadata["digest_entries"] = entries
        yield dict(
            url=item.url,
            text=text,
            published_at=item.published,
            access=("full" if full else "abstract_only") if text else "unavailable",
            media=[im.get("url") for im in item.images] + [im.get("src") for im in html.select("img[src]")],
            urls=[a.get("href") for a in html.select("a[href]")],
            metadata=metadata,
        )


def bureau_samples(fetcher):
    response = fetcher.get(PROJECTS)
    soup = BeautifulSoup(response.content, "html.parser")
    seen = set()
    for a in soup.select("a[href]"):
        url = feeds.canonical(urljoin(response.url, a["href"]))
        parts = urlsplit(url)
        if (
            parts.hostname != "wowhaus.ru"
            or not re.fullmatch(r"/project/[\w-]+/?", parts.path)
            or url in seen
        ):
            continue
        seen.add(url)
        page = fetcher.get(url)
        doc = BeautifulSoup(page.content, "html.parser")
        title = doc.select_one("h1") or doc.title
        desc = doc.select_one('meta[property="og:description"],meta[name="description"]')
        text = (desc.get("content") or "").strip() if desc else ""
        sections = doc.select("article.project-info .project-info__text")
        description = "\n\n".join(t for el in sections if (t := el.get_text(" ", strip=True)))
        access = "full" if description else "abstract_only" if text else "unavailable"
        image = doc.select_one('meta[property="og:image"]')
        media = [im.get("src") for im in doc.select("article.project-info img[src]")]
        if image:
            media.append(image.get("content"))
        links = [a.get("href") for el in sections for a in el.select("a[href]")]
        yield dict(
            url=url,
            text=description or text,
            published_at=None,
            media=media,
            urls=links,
            access=access,
            metadata={"title": title.get_text(" ", strip=True) if title else None},
        )


def modern_construction(fetcher):
    base = "https://modern-construction.ru"
    index = BeautifulSoup(fetcher.get(base + "/").content, "html.parser")
    paths = dict.fromkeys(a["href"] for a in index.select("a[href]")
                          if re.fullmatch(r"/archive/[^/]+/10\.\d+/[\w.-]+", a["href"]))
    if not paths:
        raise ValueError("Издатель не вернул ссылки на статьи")
    for path in paths:
        url = base + path
        doc = BeautifulSoup(fetcher.get(url).content, "html.parser")
        fields = {m["name"]: m["content"] for m in doc.select("meta[name][content]")}
        descriptions = [m["content"] for m in doc.select('meta[name="DC.Description"][content]')]
        abstract = next((v for v in descriptions if re.search("[А-Яа-я]", v)), next(iter(descriptions), ""))
        pdf = fields.get("citation_pdf_url")
        yield dict(url=url, text=abstract, published_at=None, media=[], urls=[pdf] if pdf else [],
                   access="abstract_only" if abstract else "unavailable",
                   metadata=dict(title=fields["citation_title"], doi=fields["citation_doi"],
                                 language=fields.get("DC.Language"),
                                 publication_date=fields["DC.Date.issued"], license=fields.get("DC.Rights"),
                                 journal=fields.get("citation_journal_title"),
                                 authors=[m["content"] for m in doc.select('meta[name="citation_author"][content]')]))


def collect(root, channel, actor_uid, limit=100, store=None, report=None, full_feed=False):
    if limit < 1:
        raise ValueError("Лимит должен быть положительным")
    actor_uid = UUID(str(actor_uid))
    source_uid = pilot.source_uid(channel)
    fetcher = Fetcher()
    counts = dict(created=0, revised=0, unchanged=0)
    try:
        if channel.startswith("openalex:"):
            samples = openalex.works(
                fetcher, channel.split(":", 1)[1], datetime.now(timezone.utc).date(), limit
            )
        elif channel == "wowhaus":
            samples = bureau_samples(fetcher)
        elif channel == "modern-construction":
            samples = modern_construction(fetcher)
        else:
            sources = yaml.safe_load((root / "sources.yaml").read_text(encoding="utf8"))["sources"]
            sources.extend({"id": key, "feed": url} for key, url in JOURNALS.items())
            sources.extend(
                {"id": key, "feed": url, "keywords": ARCHITECTURE_TERMS} for key, url in ARXIV.items()
            )
            source = next((s for s in sources if s["id"] == channel and s.get("feed")), None)
            if source is None:
                raise ValueError("Неизвестная лента: " + channel)
            samples = feed_samples(fetcher, source, report, full_feed=full_feed)
            if report is not None:
                report["feed"] = source["feed"]
        for sample in islice(samples, None if full_feed else limit):
            result = save(store or root / ".state" / "findings", source_uid, actor_uid, sample)
            counts[result] += 1
        return counts
    finally:
        if report is not None:
            report.update(downloaded=fetcher.downloaded, counts=counts)
        fetcher.close()
