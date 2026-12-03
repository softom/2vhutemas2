"""Источники шага 5. Платный поиск вызывается только после резервирования бюджета."""

import io
import ipaddress
import json
import os
import re
import socket
from decimal import Decimal, ROUND_CEILING
from urllib.parse import quote, urljoin, urlsplit

import httpx
from bs4 import BeautifulSoup
from . import resonance
from .fetch import FetchError


def public_request(request):
    """Apply to redirects too, including robots.txt requests."""
    host = request.url.host
    if request.url.scheme not in ("http", "https") or request.url.userinfo or not host:
        raise FetchError(str(request.url), "непубличный адрес")
    try:
        addresses = socket.getaddrinfo(host, request.url.port or 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise FetchError(str(request.url), "нет адреса узла") from exc
    if any(not ipaddress.ip_address(row[4][0]).is_global for row in addresses):
        raise FetchError(str(request.url), "непубличный адрес")


def fragment(url, locator, text, role="adds", access="abstract_only"):
    return dict(url=url, locator=locator, text=" ".join(text.split())[:1800], role=role, access=access)


def archive(query):
    api = os.getenv("NEWS_API_BASE", "http://api:8000/api/v1").rstrip("/")
    reply = httpx.get(api + "/search/dossier-context", params={"q": query[:500]}, timeout=35)
    reply.raise_for_status()
    return reply.json()


def project_links(query, items):
    """Уточнить окружение найденного одноимённого объекта по публичным UID."""
    api = os.getenv("NEWS_API_BASE", "http://api:8000/api/v1").rstrip("/")
    def words(title):
        return re.findall(r"\w+", (title or "").casefold().replace("centre", "center"))

    target = words(query)
    result = []
    with httpx.Client(base_url=api + "/", timeout=15) as client:
        for item in items:
            key = int(item["id"])
            response = client.get(f"entities/{key}")
            response.raise_for_status()
            entity = response.json()
            names = [words(entity.get(field)) for field in ("title_ru", "title_en", "title_original")]
            if not any(name == target or (len(name) >= 3 and len(target) == len(name) + 1
                       and any(target[:i] + target[i+1:] == name for i in range(len(target)))) for name in names):
                continue
            response = client.get("links", params={"entity_id": key})
            response.raise_for_status()
            for edge in response.json()["items"][:16]:
                outgoing = str(edge["from_entity_id"]) == str(key)
                own, other = entity["title_ru"], edge["other_title"]
                result.append(dict(id=edge["id"], from_entity_id=edge["from_entity_id"],
                                   to_entity_id=edge["to_entity_id"], role_title=edge["role"],
                                   from_title=own if outgoing else other, to_title=other if outgoing else own))
    return result


def primary_page(url, fetcher):
    from trafilatura import extract

    r = fetcher.get(url)
    if "html" not in r.headers.get("content-type", "").lower():
        return None
    excerpt = extract(r.content, include_comments=False, include_tables=False)
    if not excerpt:
        return None
    return fragment(url, "Первоисточник · доступный фрагмент страницы", excerpt, "primary", "abstract_only")


class SearchBlocked(ValueError):
    pass


def yandex(query, uid, budget_kopecks, tariff_kopecks, purpose="dossier"):
    """Return candidate URLs and the estimated cost of this dispatch in kopecks."""
    api = os.getenv("NEWS_API_BASE", "http://api:8000/api/v1").rstrip("/")
    token = os.getenv("NEWS_ROBOT_TOKEN") or os.environ["VHUTEMAS_TOKEN"]
    response = httpx.post(
        api + "/news-robot/yandex-search",
        json=dict(query=query[:400], uid=str(uid), purpose=purpose,
                  budget_kopecks=budget_kopecks, tariff_kopecks=tariff_kopecks),
        headers={"Authorization": "Bearer " + token},
        timeout=40,
    )
    if response.status_code == 429 and response.json().get("sent") is False:
        raise SearchBlocked("Остановка до отправки")
    response.raise_for_status()
    data = response.json()
    from html import unescape
    return [unescape(d["url"]) for d in data["documents"]], 0 if data["cached"] else tariff_kopecks


def external(root, story, urls):
    found = []
    for path in sorted((root / ".state/resonance").glob("*.json")):
        if path.stem == "index":
            continue
        card = json.loads(path.read_text(encoding="utf8"))
        if card.get("story_key") == story or set(urls).intersection(
            p.get("url") for p in card["publications"]
        ):
            found.extend(p for p in card["publications"] if p.get("check") == "открыта")
    return found


def related_updates(title, tags, cited_urls, originals, fetcher):
    """Look for later coverage on topic pages linked by the original publication."""
    words = {w.casefold() for w in re.findall(r"[a-zA-Zа-яА-ЯёЁ]{4,}", " ".join([title, *sorted(tags)]))}
    sources = list(dict.fromkeys(originals))
    hosts = {urlsplit(u).hostname for u in sources}
    topics = [u for u in cited_urls if urlsplit(u).hostname in hosts
              and re.search(r"/(?:tag|topic|tags|category)/", urlsplit(u).path)
              and any(w in urlsplit(u).path.casefold() for w in words)]
    checked, found = [], []
    for address in list(dict.fromkeys(topics + sources))[:3]:
        try:
            page = fetcher.get(address)
        except (FetchError, httpx.HTTPError, ValueError):
            continue
        checked.append(address)
        soup = BeautifulSoup(page.content, "html.parser")
        for a in soup.select("article a[href], main a[href], h2 a[href], h3 a[href]"):
            link = urljoin(address, a["href"]).split("#")[0]
            text = a.get_text(" ", strip=True).casefold()
            if (urlsplit(link).scheme in {"http", "https"} and link not in sources + topics
                    and any(w in text for w in words) and link not in found):
                found.append(link)
    return {"pages": checked, "candidates": found[:5]}, verified_circle(title, found[:5], fetcher)


def verified_circle(title, urls, fetcher):
    markers = sorted(set(re.findall(r"[^\W\d_]{4,}", title)), key=lambda s: (-len(s), s))[:8]
    if not markers:
        return []
    card = {
        "key": "dossier",
        "markers": markers,
        "publications": [
            {"url": url, "domain": resonance.domain_of(url), "check": "не проверена"}
            for url in dict.fromkeys(urls)
            if url.startswith(("http://", "https://"))
        ],
    }
    resonance.verify(card, fetcher, 5, lambda *args, **kw: None)
    return [p for p in card["publications"] if p["check"] == "открыта"]


def sonar(title, story, cfg, *, status_quotes=None):
    card = {
        "key": story,
        "title": title[:300],
        "check_status": status_quotes is not None,
        "markers": title.split()[:8],
        "publications": [],
        "searches": [],
    }
    resonance.search(card, cfg, {"models": ["perplexity/sonar"]}, lambda *a, **kw: None)
    search = card["searches"][-1]
    if search.get("error"):
        raise ValueError("Резонанс не получил ответ Sonar")
    rub = search.get("cost_rub")
    kopecks = (
        None if rub is None else int((Decimal(str(rub)) * 100).to_integral_value(rounding=ROUND_CEILING))
    )
    if status_quotes is not None:
        status_quotes.update({p["url"]:p["status_quote"] for p in card["publications"] if p.get("status_quote")})
    return [p["url"] for p in card["publications"]], kopecks


def scientific(doi, fetcher, gaps):
    def get(path):
        endpoint = "https://api.openalex.org/works" + ("" if path.startswith("?") else "/")
        response = fetcher.get(endpoint + path)
        return json.loads(response.content)

    work = get("https://doi.org/" + quote(doi, safe="/"))
    result = [
        fragment(
            work["id"],
            "OpenAlex · DOI и библиография",
            f"{work.get('display_name', '')}. DOI {doi}. {work.get('publication_year') or ''}",
            "primary",
            "abstract_only" if work.get("abstract_inverted_index") else "unavailable",
        )
    ]
    words = sorted(
        (pos, word)
        for word, positions in (work.get("abstract_inverted_index") or {}).items()
        for pos in positions
    )
    if words:
        result.append(fragment(work["id"], "OpenAlex · аннотация", " ".join(w for _, w in words), "primary"))
    full = False
    preprint_found = False
    for loc in (loc for loc in work.get("locations", []) if loc.get("is_oa")):
        preprint = loc.get("version") == "submittedVersion"
        url = loc.get("pdf_url") or loc.get("landing_page_url")
        if not url or not url.startswith(("http://", "https://")):
            continue
        if preprint:
            preprint_found = True
            result.append(
                fragment(
                    url, "OpenAlex · открытая авторская версия", work["display_name"], access="unavailable"
                )
            )
        if full:
            continue
        try:
            r = fetcher.get(url)
            if r.content.startswith(b"%PDF-"):
                from pypdf import PdfReader

                reader = PdfReader(io.BytesIO(r.content), strict=False)
                for n, page in enumerate(reader.pages[:4], 1):
                    excerpt = (page.extract_text() or "").strip()
                    if excerpt:
                        result.append(fragment(url, f"OA PDF · стр. {n}", excerpt, "primary", "full"))
                        full = True
            else:
                soup = BeautifulSoup(r.content, "lxml")
                # Landing pages with just a title and abstract do not establish full-text access.
                for section in soup.select("article section, .article-section, .article-body section"):
                    heading = section.find(["h2", "h3"])
                    if heading and re.search(
                        r"method|result|discussion|метод|результат|обсуждение", heading.get_text(), re.I
                    ):
                        para = section.find("p")
                        if para and len(para.get_text(strip=True)) >= 60:
                            result.append(
                                fragment(
                                    url,
                                    heading.get_text(" ", strip=True),
                                    para.get_text(" ", strip=True),
                                    "primary",
                                    "full",
                                )
                            )
                            full = True
        except (FetchError, ValueError, OSError) as e:
            gaps.append("OA-копия не прочитана: " + type(e).__name__)
    if not full:
        gaps.append(
            "Полный научный текст не получен. Проверить метод, выборку и ограничения по первоисточнику."
        )
    if not preprint_found:
        gaps.append("Открытый препринт среди версий этой работы в OpenAlex не найден.")
    work_id = work["id"].rstrip("/").split("/")[-1]
    try:
        for item in get("?filter=cites:" + quote(work_id) + "&per_page=4").get("results", []):
            result.append(
                fragment(
                    item["id"], "OpenAlex · цитирующая работа", item["display_name"], access="unavailable"
                )
            )
    except (FetchError, ValueError):
        gaps.append("Список цитирующих работ недоступен.")
    return result
