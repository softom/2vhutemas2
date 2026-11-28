"""Преобразование записей OpenAlex в исходные материалы до классификации."""

import json
import os
import re
from datetime import timedelta
from urllib.parse import urlencode


def works(fetcher, issn, today, limit):
    if not re.fullmatch(r"[0-9]{4}-[0-9]{3}[0-9X]", issn):
        raise ValueError("Неверный формат ISSN")
    key = os.environ.get("OPENALEX_API_KEY")
    params = {
        "filter": f"primary_location.source.issn:{issn},from_publication_date:{today-timedelta(days=29)},to_publication_date:{today}",
        "sort": "publication_date:desc",
        "per_page": min(limit, 100),
    }
    if key:
        params["cursor"] = "*"
    else:
        params["page"] = 1
    seen = set()
    while len(seen) < limit:
        response = fetcher.get("https://api.openalex.org/works?" + urlencode(params), bearer_token=key)
        page = json.loads(response.content)
        results = page["results"]
        previous = len(seen)
        for work in results:
            url = work["id"]
            if url in seen:
                continue
            seen.add(url)
            positions = sorted(
                (pos, word)
                for word, offsets in (work.get("abstract_inverted_index") or {}).items()
                for pos in offsets
            )
            abstract = " ".join(word for _, word in positions)
            location = work.get("primary_location") or {}
            source = location.get("source") or {}
            oa = work.get("open_access") or {}
            links = [work.get("doi"), location.get("landing_page_url"), oa.get("oa_url")]
            metadata = {
                "title": work.get("display_name"),
                "doi": work.get("doi"),
                "openalex_id": url,
                "authors": [(a.get("author") or {}).get("display_name") for a in work.get("authorships", [])],
                "journal": source.get("display_name"),
                "issn": source.get("issn"),
                "is_oa": oa.get("is_oa"),
                "license": location.get("license"),
                "version": location.get("version"),
            }
            # OpenAlex supplies a calendar date, not a publication instant.
            metadata["publication_date"] = work.get("publication_date")
            if work.get("language"):
                metadata["language"] = work["language"]
            yield dict(
                url=url,
                text=abstract,
                access="abstract_only" if abstract else "unavailable",
                published_at=None,
                media=[],
                urls=[v for v in links if v],
                metadata=metadata,
            )
            if len(seen) == limit:
                return
        if not results or len(results) < params["per_page"] or len(seen) == page["meta"]["count"]:
            return
        if len(seen) == previous:
            raise ValueError("OpenAlex повторил страницу результатов")
        if key:
            cursor = page["meta"].get("next_cursor")
            if not cursor:
                return
            params["cursor"] = cursor
        else:
            params["page"] += 1
