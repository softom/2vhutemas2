"""Подготовка новостей из стека к публикации (Р-97).

Решение пользователя 2026-10-03: подтверждать на отдельной странице не нужно.
«В стек» — это решение редактора; после него робот переводит и готовит
новость, а в колонке «Публикация» появляется её слот и ссылка на превью.

Запускается каждую минуту (cron, flock): берёт из стека (inbox/queue.json)
истории без готового текста. Если прогон уже перевёл историю, текст берётся
из прогона без запросов к LLM; иначе — полная цепочка: статья → факты →
текст → сверка. Результат — .state/prepared/<история>.json; состояние робота
(state.json) подготовка не меняет, поэтому идёт рядом с прогоном.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from .feeds import Item
from .fetch import Fetcher
from .llm import LLM, LLMError
from .state import State

MAX_ATTEMPTS = 3
NO_MONEY = "на Polza.AI кончились деньги — пополните баланс и нажмите «Повторить»"


def _no_money(e: Exception) -> bool:
    return "INSUFFICIENT_BALANCE" in str(e) or "HTTP 402" in str(e)


def _error(e: Exception) -> str:
    return NO_MONEY if _no_money(e) else f"{type(e).__name__}: {e}"[:300]


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _read(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def _write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def _run_story(run_dir: Path, key: str, root: Path | None = None) -> tuple[dict | None, dict | None]:
    """Кандидат истории и уже написанная новость из прогона или промежуточной БД (.state/pool.json)."""
    summary = _read(run_dir / "summary.json") or {}
    cands = summary.get("candidates") or _read(run_dir / "candidates.json", []) or []
    cand = next((c for c in cands if c.get("story_key") == key), None)
    written = _read(run_dir / "news.json", []) or summary.get("news") or []
    story = next((s for s in written if (s.get("candidate") or {}).get("story_key") == key and s.get("news")), None)
    if cand is None and root is not None:
        pdata = _read(root / ".state" / "pool.json") or {}
        cand = next((c for c in (pdata.get("candidates") or []) if c.get("story_key") == key), None)
    return cand, story


def _pool_items(root: Path) -> dict[str, Item]:
    pdata = _read(root / ".state" / "pool.json") or {}
    return {
        k: Item(**{fk: fv for fk, fv in v.items() if fk in Item.__dataclass_fields__})
        for k, v in (pdata.get("items") or {}).items()
        if isinstance(v, dict) and v.get("id") and v.get("source_id")
    }


def _story_inputs(root: Path, run_id: str, key: str, pipeline):
    run_dir = root / "out" / str(run_id or "")
    cand, _ = _run_story(run_dir, key, root=root)
    items = {d["id"]: Item(**{k: v for k, v in d.items() if k in Item.__dataclass_fields__})
             for d in _read(run_dir / "items.json", []) or []}
    if not items or (cand and cand.get("lead_item") not in items):
        items = {**_pool_items(root), **items}
    sources = {s["id"]: s for s in pipeline.all_sources(State(root / ".state" / "state.json"))}
    return cand, items, sources


ORDER_SOURCE = {"id": "order", "title": "Заказ редактора", "trust": 7}


def _order_inputs(rec: dict):
    """Кандидат и материал заказа хранятся в самой записи подготовки (у заказа нет прогона)."""
    o = rec.get("order") or {}
    item = Item(**{k: v for k, v in (o.get("item") or {}).items() if k in Item.__dataclass_fields__})
    return o.get("candidate"), {item.id: item}, {"order": {**ORDER_SOURCE, **(o.get("source") or {})}}


def retries(root: Path, log) -> None:
    """«Повторить» у новости с ошибкой (inbox/retry/<история>.json).

    Заказ ставится в ящик заказов заново — с теми же темой, ссылками, текстом и указанием;
    новости стека возвращаются попытки, и её берёт обычная очередь перевода.
    """
    rdir = root / "inbox" / "retry"
    for req_path in sorted(rdir.glob("*.json")) if rdir.exists() else []:
        req = _read(req_path) or {}
        req_path.unlink(missing_ok=True)
        key = req.get("story_key", "")
        path = root / ".state" / "prepared" / f"{key}.json"
        rec = _read(path)
        if not rec or rec.get("status") != "ошибка":
            continue
        if rec.get("order"):
            o = rec["order"]
            _write(root / "inbox" / "orders" / f"{key}.json",
                   {"story_key": key, **{k: o.get(k) for k in ("topic", "section", "urls", "text", "note", "position", "by", "at")}})
        else:
            rec.update(status="ждёт", attempts=0, error=None)
            _write(path, rec)
        log("info", "retry", "повтор по просьбе редактора", story=key, by=req.get("by"))


def dismissals(root: Path, log) -> None:
    """«Удалить» у заказа (inbox/dismiss/<история>.json): заказ убирается из списка.

    Запись подготовки остаётся на диске с отметкой dismissed_at — текст и источники не теряются.
    Заказ в стеке или вышедший так не убирается: сначала его снимают со стека.
    """
    ddir = root / "inbox" / "dismiss"
    queued = {q["story_key"] for q in (_read(root / "inbox" / "queue.json") or {}).get("items", [])}
    for req_path in sorted(ddir.glob("*.json")) if ddir.exists() else []:
        req = _read(req_path) or {}
        req_path.unlink(missing_ok=True)
        key = req.get("story_key", "")
        path = root / ".state" / "prepared" / f"{key}.json"
        rec = _read(path)
        if not rec or not rec.get("order") or key in queued or rec.get("publication") == "вышла":
            continue
        rec.update(dismissed_at=now(), dismissed_by=req.get("by"))
        _write(path, rec)
        log("info", "order", "заказ убран из списка", story=key, by=req.get("by"))


def _site_check(root: Path, key: str, story: dict, llm: LLM, log, pipeline) -> None:
    """Сверка заказа с сайтом (Р-115, Р-117): заказ идёт мимо прогона, а в нём и стоит сверка.

    Сравнивается готовый заголовок вместе с лидом: по одной теме заказа сходство с уже вышедшей
    новостью слишком слабое. Заказ не блокируется — редактор видит замечание в превью и решает сам.
    """
    news = story.get("news") or {}
    try:
        from . import similar
        from .publish import Api
        probe = {"story_key": key, "final": 100, "title_ru": f"{news.get('title') or ''}. {news.get('lead') or ''}"}
        found = similar.site([probe], root, pipeline.load_config(), Api(), llm,
                             lambda level, stage, msg, **kw: log(level, stage, msg, **kw)).get(key) or {}
    except Exception as e:  # noqa: BLE001 — без сверки заказ готов как раньше
        log("warn", "order", "сверка с сайтом не удалась", story=key, error=str(e)[:150])
        return
    story["site"] = found
    hit = found.get("news")
    if hit:
        story.setdefault("issues", []).insert(
            0, f"уже на сайте: «{hit.get('title')}» (сходство {round(hit['similarity'] * 100)}%, /entities/{hit.get('slug')}) "
               "— новая новость повторит её; решите, что делать со старой")
    elif found.get("related"):
        near = "; ".join(f"«{h.get('title')}» ({h.get('type_title') or h.get('type')}, {round(h['similarity'] * 100)}%)"
                         for h in found["related"][:3])
        story.setdefault("warnings", []).append(f"на сайте по теме: {near}")


def orders(root: Path, llm: LLM, log, pipeline, fetcher: Fetcher) -> int:
    """«Заказать новость» (Р-104): тема, ссылки, текст и указание редактора → новость-обзор.

    Робот не ищет в интернете — работает по ссылкам редактора. Первая ссылка — главный
    источник, остальные — дополнительные. Результат — обычная подготовленная новость:
    превью, перегенерация, «В стек», слот, публикация.
    """
    odir = root / "inbox" / "orders"
    done = 0
    for req_path in sorted(odir.glob("*.json")) if odir.exists() else []:
        req = _read(req_path) or {}
        req_path.unlink(missing_ok=True)
        key = req.get("story_key", "")
        path = root / ".state" / "prepared" / f"{key}.json"
        urls = req.get("urls") or []
        if not key or (not urls and not req.get("text")):
            continue
        rec = {"story_key": key, "status": "переводится", "started_at": now(), "origin": "заказ редактора",
               "attempts": 1, "order": {"topic": req.get("topic"), "section": req.get("section"), "urls": urls,
                                        "text": req.get("text"), "note": req.get("note"),
                                        "position": req.get("position"), "by": req.get("by"),
                                        "at": req.get("at")}}
        _write(path, rec)
        log("info", "order", "перевод начат", story=key, urls=len(urls))
        main_url = urls[0] if urls else None
        title, summary = req.get("topic") or key, ""
        if main_url:
            try:
                from .lists import _meta
                from bs4 import BeautifulSoup
                page = BeautifulSoup(fetcher.get(main_url).content, "lxml")
                title = _meta(page, "og:title") or (page.title.get_text(strip=True) if page.title else title)
                summary = _meta(page, "og:description") or ""
            except Exception as e:  # noqa: BLE001 — страница не открылась: пишем по остальному
                log("warn", "order", "главная ссылка не открылась", story=key, error=str(e)[:150])
        item = Item(id=f"{key}-main", source_id="order", url=main_url or "", title=title, summary=summary,
                    published=None)
        cand = {"story_key": key, "final": 100, "interest": 100, "title_ru": req.get("topic") or title,
                "topic": req.get("section") or "neurogeneration", "kind": "review", "lead_item": item.id,
                "order_topic": req.get("topic"), "reason": "заказ редактора",
                "sources": [{"source": (main_url or "").split("/")[2] if main_url and "//" in main_url else "редактор",
                             "url": main_url or "", "date": ""}]}
        # Издание для подписей фото — домен главной ссылки, а не «Заказ редактора».
        source = {"title": cand["sources"][0]["source"]}
        rec["order"].update(candidate=cand, source=source,
                            item={k: v for k, v in item.__dict__.items() if k != "content_html"})
        holder = pipeline.Run(id=f"order-{key}", dir=root / "out" / "prepare", since=datetime.now(timezone.utc))
        try:
            if not main_url:
                raise LLMError("нет ссылки — нужен хотя бы один источник")
            story = pipeline.write_story(holder, cand, {item.id: item}, {"order": {**ORDER_SOURCE, **source}}, fetcher, llm,
                                         extra_urls=urls[1:], extra_text=req.get("text") or None,
                                         instructions=req.get("note") or None,
                                         position=req.get("position") or None)
        except Exception as e:  # noqa: BLE001
            rec.update(status="ошибка", error=_error(e), attempts=MAX_ATTEMPTS)
            _write(path, rec)
            log("error", "order", "заказ не выполнен", story=key, error=str(e)[:200])
            continue
        _site_check(root, key, story, llm, log, pipeline)
        rec.update(status="готово", ready_at=now(), story=story)
        _write(path, rec)
        log("info", "order", "новость по заказу готова", story=key, issues=len(story.get("issues", [])))
        done += 1
    return done


def regenerate(root: Path, llm: LLM, log, pipeline, fetcher: Fetcher) -> int:
    """Запросы «Перегенерировать» со страницы превью (inbox/regenerate/<история>.json, Р-101)."""
    rdir = root / "inbox" / "regenerate"
    done = 0
    for req_path in sorted(rdir.glob("*.json")) if rdir.exists() else []:
        req = _read(req_path) or {}
        key = req.get("story_key", "")
        path = root / ".state" / "prepared" / f"{key}.json"
        rec = _read(path)
        if not rec or rec.get("publication") == "вышла":
            req_path.unlink(missing_ok=True)
            continue
        if req.get("request_id") and rec.get("generation_id") == req["request_id"] and rec.get("status") == "готово":
            req_path.unlink(missing_ok=True)
            continue
        if not llm.live:
            log("warn", "regenerate", "LLM не настроена", story=key)
            continue
        if rec.get("order"):
            cand, items, sources = _order_inputs(rec)
        else:
            cand, items, sources = _story_inputs(root, rec.get("run_id"), key, pipeline)
        if cand is None or cand.get("lead_item") not in items:
            rec.update(status="ошибка", error="история не найдена в прогоне — перегенерировать нельзя")
            req_path.unlink(missing_ok=True)
            _write(path, rec)
            continue
        old = rec.get("story") or {}
        notes = [*(old.get("issues") or []), *(old.get("warnings") or [])]
        instructions = "\n".join(f"- {x}" for x in notes)
        if req.get("note"):
            instructions += f"\nУказание редактора: {req['note']}"
        history = rec.get("history", [])
        if old:
            history = (history + [{"at": rec.get("ready_at"), "story": old}])[-5:]
        rec.update(review_required=True, generation_id=req.get("request_id") or req.get("at") or now(), status="переделывается", started_at=now(), history=history, error=None)
        _write(path, rec)
        log("info", "regenerate", "перегенерация начата", story=key, urls=len(req.get("urls") or []))
        holder = pipeline.Run(id=f"regenerate-{key}", dir=root / "out" / "prepare", since=datetime.now(timezone.utc))
        if rec.get("order"):
            # У заказа дополнительные ссылки и текст — из самого заказа и из нового запроса.
            req["urls"] = [*(rec["order"].get("urls") or [])[1:], *(req.get("urls") or [])]
            req["text"] = "\n".join(x for x in (rec["order"].get("text"), req.get("text")) if x)
        try:
            story = pipeline.write_story(holder, cand, items, sources, fetcher, llm, extra_urls=req.get("urls") or [],
                                         extra_text=req.get("text") or None, instructions=instructions or None,
                                         position=(rec.get("order") or {}).get("position") or None)
        except Exception as e:  # noqa: BLE001
            rec.update(status="готово", error=f"перегенерация не удалась: {_error(e)}")
            _write(path, rec)
            req_path.unlink(missing_ok=True)
            log("error", "regenerate", "перегенерация не удалась", story=key, error=str(e)[:200])
            continue
        rec.update(sync_pending=bool(rec.get("entity_id")), status="готово", ready_at=now(), origin="перегенерация по замечаниям", story=story,
                   regenerated_by=req.get("by"), editor_input={k: req.get(k) for k in ("urls", "text", "note")})
        _write(path, rec)
        req_path.unlink(missing_ok=True)
        log("info", "regenerate", "новость перегенерирована", story=key, issues=len(story.get("issues", [])))
        done += 1
    return done


def run(root: Path, llm: LLM, log, pipeline) -> int:
    queue = (_read(root / "inbox" / "queue.json") or {}).get("items", [])
    pdir = root / ".state" / "prepared"
    done = 0
    fetcher: Fetcher | None = Fetcher()
    try:
        from . import editor_writer
        editor_writer.run(root, llm, log)
        from . import entity_intake
        entity_intake.flush(root, log)
        retries(root, log)
        dismissals(root, log)
        done += orders(root, llm, log, pipeline, fetcher)
        done += regenerate(root, llm, log, pipeline, fetcher)
        for q in queue:
            if q.get("editor_order"):
                continue
            key = q["story_key"]
            path = pdir / f"{key}.json"
            rec = _read(path) or {"story_key": key, "attempts": 0}
            if rec.get("status") == "готово":
                continue
            if rec.get("attempts", 0) >= MAX_ATTEMPTS and rec.get("status") != "готово":
                # Три попытки не удались (в том числе прерванные на полпути) — очередь идёт дальше.
                if rec.get("status") != "ошибка":
                    rec.update(status="ошибка", error=rec.get("error") or "три попытки не удались")
                    _write(path, rec)
                continue
            run_dir = root / "out" / str(q.get("run_id") or "")
            cand, story = _run_story(run_dir, key, root=root)
            if story is not None:
                try:
                    _, intake_items, _ = _story_inputs(root, str(q.get('run_id') or ''), key, pipeline)
                    entity_intake.enqueue(root, story, {}, intake_items, log)
                except Exception as e:
                    log('error', 'entity_intake', 'не удалось передать готовую новость в стек сущностей', story=key, error=str(e)[:300])
                rec.update(status="готово", ready_at=now(), origin="прогон", story=story, run_id=q.get("run_id"))
                _write(path, rec)
                log("info", "prepare", "новость готова (из прогона)", story=key)
                done += 1
                continue
            if cand is None:
                rec.update(status="ошибка", error="история не найдена в прогоне", attempts=MAX_ATTEMPTS)
                _write(path, rec)
                log("warn", "prepare", "история не найдена в прогоне", story=key, run=q.get("run_id"))
                continue
            if not llm.live:
                rec.update(status="ждёт", error="LLM не настроена")
                _write(path, rec)
                continue
            rec.update(status="переводится", started_at=now(), attempts=rec.get("attempts", 0) + 1)
            _write(path, rec)
            log("info", "prepare", "перевод начат", story=key)
            items = {d["id"]: Item(**{k: v for k, v in d.items() if k in Item.__dataclass_fields__})
                     for d in _read(run_dir / "items.json", []) or []}
            if not items or cand.get("lead_item") not in items:
                items = {**_pool_items(root), **items}
            if cand.get("lead_item") not in items:
                rec.update(status="ошибка", error="материал истории не сохранён в прогоне", attempts=MAX_ATTEMPTS)
                _write(path, rec)
                continue
            fetcher = fetcher or Fetcher()
            sources = {s["id"]: s for s in pipeline.all_sources(State(root / ".state" / "state.json"))}
            holder = pipeline.Run(id=f"prepare-{key}", dir=root / "out" / "prepare", since=datetime.now(timezone.utc))
            holder.dir.mkdir(parents=True, exist_ok=True)
            try:
                story = pipeline.write_story(holder, cand, items, sources, fetcher, llm)
            except Exception as e:  # noqa: BLE001 — сбой одной новости не держит очередь
                if _no_money(e):
                    # Нет денег — не вина новости: попытку не считаем, остальные не трогаем, через минуту снова.
                    rec.update(status="ждёт", error=NO_MONEY, attempts=rec["attempts"] - 1)
                    _write(path, rec)
                    log("error", "prepare", "нет денег на Polza.AI — перевод ждёт", story=key)
                    break
                rec.update(status="ошибка", error=_error(e))
                _write(path, rec)
                log("error", "prepare", "перевод не удался", story=key, error=f"{type(e).__name__}: {e}"[:200])
                continue
            rec.update(status="готово", ready_at=now(), origin="перевод по стеку", story=story, run_id=q.get("run_id"))
            _write(path, rec)
            log("info", "prepare", "новость готова", story=key, issues=len(story.get("issues", [])))
            done += 1
    finally:
        if fetcher:
            fetcher.close()
    return done
