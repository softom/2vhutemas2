"""Шаг 5. Неизменяемые версии Досье по явно выбранной версии истории."""

import json
import os
import re
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID

import httpx
from . import dossier_sources as providers, pilot
from .fetch import Fetcher, FetchError
from .signals import ARCHITECT_CREDIT, day, uid, ref

QUESTIONS = {
    pilot.ARCH: "Какая стадия объекта подтверждена бюро и с каким предыдущим проектом её сравнить?",
    pilot.SOFT: "Какие функции доступны в выпущенной версии и подтверждены changelog, лицензией и проверкой совместимости?",
    pilot.SCI: "Какие метод, выборка, измерения и ограничения следуют из доступной версии работы?",
    "88581555-2a26-5a0a-8183-637999ccf6f0": "Какая редакция положения подтверждает сроки, взнос и допуск студентов?",
    "d1a1387c-1daf-54d8-8086-0352820ebc6e": "Какие результаты модели воспроизведены независимо и при каких затратах?",
    "20f97606-107c-55d7-ac71-5e14efa9dc7f": "Что изменилось относительно предыдущей опубликованной версии записи?",
}


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def save(path, obj):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w", encoding="utf8") as f:
        tmp = Path(f.name)
        try:
            json.dump(obj, f, ensure_ascii=False, indent=1)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            f.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        for attempt in range(7):
            try:
                os.replace(tmp, path)
                break
            except PermissionError as exc:
                if getattr(exc, "winerror", None) != 32 or attempt == 6:
                    raise
                time.sleep(0.05 * 2**attempt)
    finally:
        tmp.unlink(missing_ok=True)


@contextmanager
def lock(path):
    with path.open("a+b") as f:
        if os.name == "nt":
            import msvcrt

            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(f, fcntl.LOCK_EX)
        yield


def map_claims(rows):
    evidence, claims, edges = {}, {}, []
    numeric = {}
    polarity = {}
    for row in rows:
        url, loc, text = row["url"], row["locator"], row["text"]
        eid = uid("dossier-evidence", url, loc, text)
        evidence[eid] = dict(uid=eid, url=url, locator=loc, role=row["role"], access=row["access"])
        if not text or row["access"] == "unavailable":
            continue
        for statement in re.split(r"(?<=[.!?])\s+(?=[А-ЯA-ZЁ])", text)[:4]:
            normalized = " ".join(statement.casefold().split()).rstrip(".!?")
            key = uid("claim", normalized)
            claim = claims.setdefault(key, dict(uid=key, text=statement, evidence_uids=[]))
            if eid in claim["evidence_uids"]:
                continue
            stance = row["role"]
            if any(evidence[src]["url"] != url for src in claim["evidence_uids"]) and stance not in (
                "reprint",
                "primary",
            ):
                stance = "supports"
            claim["evidence_uids"].append(eid)
            edges.append(dict(claim_uid=key, evidence_uid=eid, role=stance))
            positive, negations = re.subn(r"\b(?:не|not)\s+", "", normalized)
            if negations <= 1:
                for other, source, other_url, negative in polarity.get(positive, []):
                    if negative != bool(negations) and other_url != url:
                        edges.extend(
                            [
                                dict(claim_uid=key, evidence_uid=source, role="disputes"),
                                dict(claim_uid=other, evidence_uid=eid, role="disputes"),
                            ]
                        )
                polarity.setdefault(positive, []).append((key, eid, url, bool(negations)))
            # Same predicate and unit, different value: flag both readings for review.
            pattern, n = re.subn(
                r"(?<!\w)\d+(?:[.,]\d+)?(?=\s*(?:%|м²|метр|миллион|этаж|million|metre|meter|storey))",
                "{value}",
                normalized,
            )
            if n == 1:
                for other, source, other_url in numeric.get(pattern, []):
                    if other != key and other_url != url:
                        edges.extend(
                            [
                                dict(claim_uid=key, evidence_uid=source, role="disputes"),
                                dict(claim_uid=other, evidence_uid=eid, role="disputes"),
                            ]
                        )
                numeric.setdefault(pattern, []).append((key, eid, url))
    for edge in edges:
        refs = claims[edge["claim_uid"]]["evidence_uids"]
        if edge["evidence_uid"] not in refs:
            refs.append(edge["evidence_uid"])
    return list(evidence.values()), list(claims.values()), edges


def current_status(headlines, tags, baseline, publications, today, quotes=None):
    """Distinguish a reported change from another article repeating the original claim."""
    later = [p for p in publications if baseline and baseline < (day(p.get("date")) or baseline) <= today]
    later.sort(key=lambda p: p["date"], reverse=True)
    transitions = (
        (r"увол|отставк|отстран|покинул|fired|dismissed|resign|ousted", r"вернул(?:ся|ась|и)|восстановлен|reinstated|reappointed|returns? as"),
        (r"анонс|планирует|представит|запланир|scheduled|planned", r"отмен[её]н|отложен|перенес[её]н|cancelled|canceled|postponed"),
        (r"закрыт|приостанов|closed|suspended", r"возобнов|вновь открыт|reopen|resumed"),
    )
    subject = " ".join(headlines)
    names = [tag for tag in tags if len(tag)>3 and tag.casefold() in subject.casefold()
             and re.search(r"[A-ZА-ЯЁ]",tag)]
    for p in later:
        report = p.get("title") or ""
        quote = (quotes or {}).get(p["url"], "").strip()
        verified_text = report + " " + (p.get("excerpt") or "")
        if len(quote)>=20 and quote.casefold() in verified_text.casefold():
            return dict(state="updated",title=quote,date=p["date"],url=p["url"])
        if not any(name.casefold() in report.casefold() for name in names):
            continue
        if re.search(r"\?|возможно|может|планирует|может ли|may |might |could |plans to|не вернул|не восстанов|not reinstated",report,re.I):
            continue
        if any(re.search(old,subject,re.I) and re.search(new,report,re.I) for old,new in transitions):
            return dict(state="updated",title=report,date=p["date"],url=p["url"])
    return dict(state="needs_review" if later else "unconfirmed",
                candidates=[dict(title=p.get("title"),date=p["date"],url=p["url"]) for p in later])


def build(root, entry, actor, version, folder, fetcher):
    event, story = entry["event"], entry["story"]
    title = story["data"]["summary"]
    category = story["data"]["category_uid"]
    rows, gaps, dois = [], [], set()
    cited_urls = []
    author_pages = {}
    archive_ids = set()
    state_path = root / ".state/stage2/stage2.json"
    state = read(state_path) if state_path.exists() else {}
    signals = state.get("signals", {})
    urls = [s for s in event["data"]["evidence_snapshot"] if s.startswith(("http://", "https://"))]
    source_signals = []
    priorities, dates, tags = [], [], set()
    for sr in story["inputs"]:
        signal = next((s for s in signals.get(sr["uid"], []) if s["version"] == sr["version"]), None)
        if not signal:
            gaps.append("Версия сигнала недоступна: " + sr["uid"])
            continue
        data = signal["data"]
        priorities.append(data.get("interest") or 0)
        tags.update(data.get("keywords") or [])
        origin = dict(**ref(signal), title=signal["data"]["event"], findings=[])
        source_signals.append(origin)
        if signal["data"].get("doi"):
            dois.add(signal["data"]["doi"])
        for src in signal["inputs"]:
            path = (
                root / ".state/findings" / str(UUID(src["uid"])) / str(int(src["version"])) / "finding.json"
            )
            finding_ref = dict(src)
            origin["findings"].append(finding_ref)
            if path.exists():
                d = read(path)["data"]
                finding_ref["url"] = d["url"]
                published = day(d.get("published_at")) or day(state.get("evidence",{}).get(sr["uid"],{}).get("date"))
                if published:
                    dates.append(published)
                cited_urls.extend(d.get("urls", []))
                role = signal["data"]["source_role"]
                locator = f"Находка {src['uid']} v{src['version']}"
                if category == pilot.ARCH and ARCHITECT_CREDIT.search(d["text"][:600]):
                    role = "reprint"
                    locator += " · описание предоставлено архитекторами"
                review = root / "inbox/source-attribution" / str(UUID(src["uid"])) / (str(int(src["version"])) + ".json")
                if review.is_file():
                    attribution = read(review)
                    if attribution["role"] not in {"primary", "reprint"} or not attribution["basis"].strip():
                        raise ValueError("Неполное редакционное подтверждение происхождения")
                    role = attribution["role"]
                    locator += " · " + attribution["basis"]
                    original = attribution.get("author_page")
                    if original and role == "reprint":
                        author_pages[original] = attribution["basis"]
                rows.append(
                    providers.fragment(
                        d["url"],
                        locator,
                        d["text"],
                        role,
                        d["access"],
                    )
                )
            else:
                gaps.append(f"Текст Находки {src['uid']} v{src['version']} отсутствует.")
    for url, basis in author_pages.items():
        if any(r["url"] == url and r["role"] == "primary" and r["text"] for r in rows):
            continue
        try:
            page = providers.primary_page(url, fetcher)
        except (FetchError, ValueError, httpx.HTTPError):
            page = None
        rows.append(page or providers.fragment(url, "Страница автора · " + basis, "", "primary", "unavailable"))
    for url in urls:
        if not any(r["url"] == url for r in rows):
            rows.append(providers.fragment(url, "Ссылка в решении редактора", "", "unknown", "unavailable"))
    if category != pilot.SCI and not any(r["role"] == "primary" and r["text"] for r in rows):
        for sr in story["inputs"]:
            source = state.get("evidence", {}).get(sr["uid"], {})
            primary = next((u for u in source.get("urls", []) if u in urls), None)
            if source.get("role") == "primary" and primary:
                try:
                    page = providers.primary_page(primary, fetcher)
                    if page:
                        rows.append(page)
                        break
                except (FetchError, ValueError):
                    gaps.append("Официальная страница недоступна: " + primary)
    archive = {"items": [], "links": []}
    try:
        archive_title = title
        project_label = None
        if category == pilot.ARCH:
            for sr in story["inputs"]:
                signal = next((s for s in signals.get(sr["uid"], []) if s["version"] == sr["version"]), None)
                label = signal["data"]["event"] if signal else ""
                project, separator, bureau = label.partition(" / ")
                if separator and project.strip() and bureau.strip():
                    archive_title = project.strip()
                    project_label = label
                    break
        archive = providers.archive(archive_title)
        for query in dict.fromkeys((title, project_label)):
            if not query or query == archive_title:
                continue
            expanded = providers.archive(query)
            for field in ("items", "links"):
                seen = {str(row["id"]) for row in archive[field]}
                archive[field].extend(row for row in expanded[field] if str(row["id"]) not in seen)
        if project_label:
            try:
                extra_links = providers.project_links(archive_title, archive["items"])
                known_links = {str(row["id"]) for row in archive["links"]}
                for link in extra_links:
                    if str(link["id"]) not in known_links:
                        archive["links"].append(link)
                        known_links.add(str(link["id"]))
            except (httpx.HTTPError, ValueError) as exc:
                gaps.append("Окружение объекта недоступно: " + type(exc).__name__)
        for hit in archive["items"]:
            key = int(hit["id"])
            archive_ids.add(key)
            loc = f"Архив Вх² · редакция {hit['revision_uid']} · блок {hit.get('block_id') or 'карточка'}"
            rows.append(
                providers.fragment(
                    f"https://2vhutemas.ru/entities/{key}",
                    loc,
                    hit["snippet"].replace("\ue000", "").replace("\ue001", ""),
                )
            )
        for link in archive["links"]:
            a, b = int(link["from_entity_id"]), int(link["to_entity_id"])
            archive_ids.update((a, b))
            rows.append(
                providers.fragment(
                    f"https://2vhutemas.ru/entities/{a}",
                    "Связь Вх² " + str(link["id"]),
                    f"{link['from_title']} — {link['role_title'] or 'связь'} — {link['to_title']}",
                )
            )
    except (httpx.HTTPError, ValueError) as e:
        gaps.append("Архив Вх² недоступен: " + type(e).__name__)
    if not archive_ids:
        gaps.append("Связанные записи Вх² не установлены.")
    pubs = providers.external(root, story["uid"], urls)
    if category != pilot.SCI:
        linked = [u for u in cited_urls if u not in urls and u not in {p["url"] for p in pubs}]
        pubs.extend(providers.verified_circle(title, linked[:5], fetcher))
    tariff = int(os.getenv("NEWS_YANDEX_QUERY_KOPECKS") or 0)
    recommendation = root / "inbox/story-recommendations" / (story["uid"] + ".json")
    recommended = recommendation.exists() and read(recommendation).get("story") == story["uid"]
    high_priority = recommended or max(priorities, default=0) >= 80
    status_lookup = None
    if recommended:
        status_lookup, candidates = providers.related_updates(title, tags, cited_urls, urls, fetcher)
        pubs.extend(candidates)
    baseline = max(dates,default=None)
    query = title
    if high_priority:
        after = " после " + baseline.isoformat() if baseline else ""
        query += " — первоисточник и последующие изменения статуса" + after + ", последние подтверждённые сведения"
    ledger = folder / "yandex.json"
    sonar_path = folder / "sonar.json"
    sonar_charge = read(sonar_path) if sonar_path.exists() else {}
    budget = event["data"]["budget_kopecks"]
    search_allowance = budget - sonar_charge.get("kopecks", 0)
    if (
        not ledger.exists()
        and 0 < tariff <= search_allowance
        and (os.getenv("NEWS_ROBOT_TOKEN") or os.getenv("VHUTEMAS_TOKEN"))
    ):
        # A timeout after dispatch can be billable. Keep the reservation across retries.
        save(ledger, {"kopecks": tariff, "status": "unconfirmed"})
        try:
            found, estimated = providers.yandex(query, event["uid"], search_allowance, tariff)
            save(ledger, {"kopecks": estimated, "status": "received", "urls": found})
        except providers.SearchBlocked as e:
            ledger.unlink(missing_ok=True)
            gaps.append(str(e))
        except (httpx.HTTPError, ValueError, SyntaxError) as e:
            gaps.append("Яндекс не вернул выдачу: " + type(e).__name__)
    charge = read(ledger) if ledger.exists() else {}
    if charge.get("status") == "received":
        pubs.extend(providers.verified_circle(title, charge["urls"], fetcher))
    elif charge:
        gaps.append("Расход Яндекса зарезервирован; сверить ответ и списание перед повтором.")
    else:
        gaps.append("Яндекс не запрошен: проверьте бюджет, тариф и параметры доступа.")
    ceiling = int(os.getenv("NEWS_SONAR_MAX_KOPECKS") or 0)
    if not sonar_charge and 0 < ceiling <= budget - charge.get("kopecks", 0):
        from .pipeline import load_config

        cfg = load_config()
        if os.getenv(cfg.get("news.llm.api_key_env") or "POLZA_API_KEY"):
            sonar_charge = {"kopecks": ceiling, "status": "unconfirmed"}
            save(sonar_path, sonar_charge)
            try:
                quotes = {}
                found, actual = providers.sonar(query, story["uid"], cfg, status_quotes=quotes if high_priority else None)
                sonar_charge = {
                    "kopecks": ceiling if actual is None else actual,
                    "urls": found, "status_quotes": quotes,
                    "status": "reserved" if actual is None else "received",
                }
                save(sonar_path, sonar_charge)
            except (httpx.HTTPError, ValueError):
                pass
    if sonar_charge:
        pubs.extend(providers.verified_circle(title, sonar_charge.get("urls", []), fetcher))
        if sonar_charge["status"] != "received":
            gaps.append("Для Sonar требуется сверка фактической стоимости с резервом.")
    spent = charge.get("kopecks", 0) + sonar_charge.get("kopecks", 0)
    if spent > budget:
        gaps.append("Списание превысило настроенный верхний тариф. Требуется сверка тарифа.")
    for p in pubs:
        rows.append(
            providers.fragment(
                p["url"],
                "Резонанс · проверенная страница · " + (p.get("title") or p["url"]),
                p.get("excerpt") or p.get("title") or "",
            )
        )
    status = None
    if high_priority:
        status = current_status([s["title"] for s in source_signals], tags, baseline, pubs, datetime.now(timezone.utc).date(), sonar_charge.get("status_quotes"))
        if status["state"]=="updated":
            rows.insert(0,providers.fragment(status["url"], "Обновление статуса · "+status["date"], status["title"]))
        else:
            gaps.append("Статус требует сверки: более позднее изменение не подтверждено.")
    if not pubs:
        gaps.append("Независимые публикации внешнего круга не подтверждены.")
    if category == pilot.SCI:
        if not dois:
            gaps.append("DOI не установлен; требуется библиографическая сверка.")
        for doi in sorted(dois):
            try:
                rows.extend(providers.scientific(doi, fetcher, gaps))
            except (FetchError, ValueError, OSError) as e:
                gaps.append("OpenAlex недоступен: " + type(e).__name__)
    evidence, claims, edges = map_claims(rows)
    if not any(r["role"] == "primary" and r["access"] != "unavailable" for r in rows):
        gaps.append("Первичный документ не прочитан.")
    questions = [QUESTIONS[category]]
    if any(e["role"] == "disputes" for e in edges):
        questions.append("Какая версия, дата или методика объясняет расхождение отмеченных фрагментов?")
    record = dict(
        schema_version=1,
        step=5,
        uid=uid("dossier", event["operation_uid"]),
        version=version,
        inputs=[ref(event)],
        actor_uid=actor,
        at=datetime.now(timezone.utc).isoformat(),
        operation_uid=uid("build", event["operation_uid"], version),
        data=dict(
            current_status=status,
            status_lookup=status_lookup,
            source_signals=source_signals,
            archive_uids=sorted(archive_ids),
            evidence=evidence,
            claims=claims,
            gaps=list(dict.fromkeys(gaps)),
            questions=questions,
            spent_kopecks=spent,
        ),
    )
    return dict(
        record=record,
        claim_map=edges,
        archive=archive,
        fragments=rows,
        costs={"yandex": charge, "sonar": sonar_charge},
    )


def run(root, actor, story_uid=None, refresh=False):
    actor = str(UUID(actor))
    if refresh and not story_uid:
        raise ValueError("Для повторного добора укажите UID истории")
    inbox = root / "inbox/selection-memory"
    paths = [inbox / (str(UUID(story_uid)) + ".json")] if story_uid else sorted(inbox.glob("*.json"))
    completed, failures = [], []
    for path in paths:
        try:
            result = build_selected(root, path, actor, refresh)
            if result:
                completed.append(result)
        except (OSError, ValueError, KeyError, RuntimeError) as exc:
            failures.append(f"{path.stem}: {type(exc).__name__}")
    if failures:
        raise RuntimeError("Не собраны Досье: " + ", ".join(failures))
    return completed


def build_selected(root, path, actor, refresh):
    entry = read(path)[-1]
    event = entry["event"]
    if event["data"]["action"] != "dossier":
        return None
    folder = root / ".state/dossiers" / str(UUID(event["operation_uid"]))
    folder.mkdir(parents=True, exist_ok=True)
    with lock(folder / "build.lock"):
        if read(path)[-1]["event"]["operation_uid"] != event["operation_uid"]:
            return None
        versions = [int(p.stem) for p in folder.glob("*.json") if p.stem.isdecimal()]
        editorial = root / "inbox/news-editor" / (event["operation_uid"] + ".json")
        state = read(editorial) if editorial.exists() else {}
        analysis = (state.get("analyses") or [None])[-1]
        collect = (analysis and analysis["data"]["outcome"] == "collect_more" and versions
                   and analysis["inputs"][0]["version"] == max(versions))
        if versions and not refresh and not collect:
            return None
        fetcher = Fetcher()
        try:
            fetcher.client.event_hooks["request"].append(providers.public_request)
            version = max(versions, default=0) + 1
            result = build(root, entry, actor, version, folder, fetcher)
            previous = read(folder / f"{max(versions)}.json") if versions else {}
            additions = previous.get("editor_fragments", [])[:]
            if collect:
                result["record"]["inputs"].append(ref(analysis))
                supplement = state.get("supplements", {}).get(analysis["operation_uid"])
                if supplement:
                    url = supplement["url"]
                    if supplement["pdf"]:
                        from pypdf import PdfReader
                        pdf = root / "inbox/editor-pdf" / (str(UUID(analysis["operation_uid"])) + ".pdf")
                        for n, page in enumerate(PdfReader(pdf).pages[:12], 1):
                            text = (page.extract_text() or "").strip()
                            if text:
                                additions.append(providers.fragment(url, f"PDF редакции · страница {n}", text, "adds", "full"))
                    else:
                        try:
                            row = providers.primary_page(url, fetcher)
                            if row:
                                additions.append({**row, "role": "adds"})
                        except (FetchError, ValueError):
                            result["record"]["data"]["gaps"].append("Дополнительный источник не прочитан: " + url)
                result["record"]["data"]["questions"].extend(analysis["data"]["notes"])
            if additions:
                result["editor_fragments"] = additions
                result["fragments"].extend(additions)
                evidence, claims, result["claim_map"] = map_claims(result["fragments"])
                result["record"]["data"].update(evidence=evidence, claims=claims)
            save(folder / f"{version}.json", result)
            return ref(result["record"])
        finally:
            fetcher.close()
