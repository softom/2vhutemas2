"""Источники шага 5. Платный поиск вызывается только после резервирования бюджета."""

import base64
import io
import ipaddress
import json
import os
import re
import socket
from decimal import Decimal, ROUND_CEILING
from urllib.parse import quote
from xml.etree import ElementTree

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


def yandex(query):
    body = {
        "query": {"searchType": "SEARCH_TYPE_RU", "queryText": query[:400]},
        "folderId": os.environ["YANDEX_FOLDER_ID"],
        "responseFormat": "FORMAT_XML",
        "groupSpec": {"groupMode": "GROUP_MODE_DEEP", "groupsOnPage": 5, "docsInGroup": 1},
        "maxPassages": 2,
    }
    response = httpx.post(
        "https://searchapi.api.cloud.yandex.net/v2/web/search",
        json=body,
        headers={"Authorization": "Api-Key " + os.environ["YANDEX_API_KEY"]},
        timeout=25,
    )
    response.raise_for_status()
    root = ElementTree.fromstring(base64.b64decode(response.json()["rawData"]))
    if root.find(".//error") is not None:
        raise ValueError("Яндекс вернул ошибку поиска")
    return [d.findtext("url") for d in root.iter("doc") if d.findtext("url")]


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


def sonar(title, story, cfg):
    card = {
        "key": story,
        "title": title[:300],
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
