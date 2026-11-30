"""Цепочка робота: сбор → отбор → склейка и ранжирование → статья → факты → текст → сверка.

Каждый этап пишет свой результат в папку прогона out/<run>/, поэтому
прогон можно разобрать по шагам и повторить с любого места. В БД робот
пока ничего не пишет: записи «Новость» появятся после миграции, и тогда
последний шаг станет созданием черновиков через API (WIKI/Новости.md).
"""

from __future__ import annotations

from .editorial import section_profile, category_of
from . import category_prompts

import json
import os
import re
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import yaml

from . import checks, discover, learn, lists, pool, similar
from .article import fetch_article
from .feeds import resolve_feed, Item, NotAFeed, item_id, parse, passes_filters
from .fetch import FetchError, Fetcher
from .llm import LLM, LLMError, NoLLM, prompt
from .state import State

ROOT = Path(__file__).resolve().parent.parent
REPO = ROOT.parent

RANK_DEFAULTS = {
    "trust_weight": 2,        # за каждый балл доверия выше 7
    "per_extra_source": 4,    # за каждое следующее издание той же истории, до трёх
    "students_competition": 10,
    "stale_after_days": 2,
    "stale_penalty": 3,       # за каждый день сверх stale_after_days
    "on_site_penalty": 40,    # такая новость на сайте уже есть (Р-115)
}


def llm_extra(cfg: dict) -> dict:
    """Рассуждение модели — настройка news.llm.reasoning: off, low или пусто (как у модели)."""
    mode = os.environ.get("NEWS_LLM_REASONING") or cfg.get("news.llm.reasoning")
    return {"off": {"reasoning": {"enabled": False}}, "low": {"reasoning": {"effort": "low"}}}.get(mode or "", {})


def log(run: "Run", level: str, stage: str, msg: str, **extra) -> None:
    rec = {"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"), "level": level,
           "run_id": run.id, "stage": stage, "msg": msg, **extra}
    line = json.dumps(rec, ensure_ascii=False)
    print(line)
    with open(run.dir / "log.jsonl", "a", encoding="utf-8") as f:
        f.write(line + "\n")
    # Живое состояние для страницы робота: этап, последнее сообщение, счёт.
    progress = {"run_id": run.id, "stage": stage, "msg": msg, "ts": rec["ts"], "level": level,
                "feeds": len(run.feeds), "items": len(run.items), "candidates": len(run.candidates),
                "news": len(run.news),
                "stages": {"crawl": [len(run.feeds), run.feeds_total],
                           "triage": [run.triage_done, run.triage_total],
                           "write": [run.write_done, run.write_total]}}
    tmp = run.dir / "progress.json.tmp"
    tmp.write_text(json.dumps(progress, ensure_ascii=False), encoding="utf-8")
    tmp.replace(run.dir / "progress.json")


def notify(run: "Run", text: str) -> None:
    """Неудача прогона — уведомлением в Telegram (правило 13), если бот настроен."""
    token, chat = os.environ.get("NEWS_TELEGRAM_BOT_TOKEN"), os.environ.get("NEWS_TELEGRAM_CHAT_ID")
    if not (token and chat):
        log(run, "warn", "notify", "уведомление не настроено", text=text)
        return
    try:
        httpx.post(f"https://api.telegram.org/bot{token}/sendMessage",
                   json={"chat_id": chat, "text": f"Робот новостей Вх², прогон {run.id}\n{text}"}, timeout=20)
    except httpx.HTTPError as e:
        log(run, "error", "notify", "уведомление не отправлено", error=type(e).__name__)


def load_config() -> dict:
    data = yaml.safe_load((REPO / "config" / "project.parameters.yaml").read_text(encoding="utf-8"))
    return {k: v.get("value") for k, v in data["parameters"].items() if k.startswith("news.")}


def all_sources(state: State | None = None) -> list[dict]:
    """Список из sources.yaml и источники, включённые редактором из кандидатов."""
    data = yaml.safe_load((ROOT / "sources.yaml").read_text(encoding="utf-8"))["sources"]
    if state is not None:
        ids = {s["id"] for s in data}
        data += [s for s in state.added_sources() if s["id"] not in ids]
    return [resolve_feed(s) for s in data]


def load_sources(only: list[str] | None, state: State | None = None) -> list[dict]:
    data = all_sources(state)
    if only:
        return [s for s in data if s["id"] in only]
    # Approved HTML sources have a dedicated collector with a persistent polling schedule.
    return [s for s in data if s.get("enabled", True) and not s.get("approved_html")
            and (s.get("feed") or s.get("list_url"))]


@dataclass
class Run:
    id: str
    dir: Path
    since: datetime
    feeds: list[dict] = field(default_factory=list)
    items: list[Item] = field(default_factory=list)
    filtered_out: int = 0
    already_seen: int = 0
    candidates: list[dict] = field(default_factory=list)
    link_domains: list[dict] = field(default_factory=list)
    # Прогресс по этапам для пульта: сколько всего и сколько сделано.
    feeds_total: int = 0
    triage_total: int = 0
    triage_done: int = 0
    write_total: int = 0
    write_done: int = 0
    news: list[dict] = field(default_factory=list)
    llm_note: str | None = None


# ── 1. Сбор ──────────────────────────────────────────────────────────────────

def crawl(run: Run, sources: list[dict], fetcher: Fetcher, state: State, ignore_seen: bool,
          remember: bool) -> None:
    """remember=False — не запоминать etag: без отбора материалы иначе пропали бы при следующем 304."""
    run.feeds_total = len(sources)
    for src in sources:
        from . import crawl_schedule
        site = crawl_schedule.site_uid(src.get("site") or src.get("feed") or _first(src["list_url"]))
        last = state.feed(src["id"]).get("last_checked")
        if not ignore_seen and datetime.now(timezone.utc) < crawl_schedule.due(
                state.path.parent.parent, site, 24 if src.get("feed") else 168, last, hourly=True):
            continue
        start_pages = fetcher.downloaded
        f = state.feed(src["id"])
        rec = {"id": src["id"], "title": src["title"], "feed": src.get("feed") or _first(src["list_url"]),
               "status": "ok", "items": 0, "new": 0, "newest": None}
        if not src.get("feed"):
            _crawl_list(run, src, rec, fetcher, state, ignore_seen)
            f["downloaded"] = fetcher.downloaded - start_pages
            continue
        try:
            r = fetcher.get(src["feed"], etag=None if ignore_seen else f.get("etag"),
                            modified=None if ignore_seen else f.get("modified"))
            if r.not_modified:
                rec["status"] = "не изменилась"
                state.ok(src["id"], None, None, None)
                run.feeds.append(rec)
                continue
            items = parse(src, r.content, r.headers, metadata=f)
        except NotAFeed as e:
            fails = state.fail(src["id"], str(e))
            rec.update(status=f"ошибка: {e}", fail_count=fails)
            log(run, "warn", "crawl", "источник не прочитан", source=src["id"], error=str(e), fails=fails)
            run.feeds.append(rec)
            continue
        except FetchError as e:
            fails = state.fail(src["id"], e.reason)
            rec.update(status=f"ошибка: {e.reason}", fail_count=fails)
            log(run, "warn", "crawl", "источник не прочитан", source=src["id"], error=e.reason, fails=fails)
            run.feeds.append(rec)
            continue
        finally:
            f["downloaded"] = fetcher.downloaded - start_pages
        rec["items"] = len(items)
        if not items:
            rec["status"] = "лента пуста"
        newest = max((i.published for i in items if i.published), default=None)
        rec["newest"] = newest
        for it in items:
            if it.published and datetime.fromisoformat(it.published) < run.since:
                continue
            if not passes_filters(src, it):
                run.filtered_out += 1
                continue
            if not ignore_seen and state.seen(it.id):
                run.already_seen += 1
                continue
            run.items.append(it)
            rec["new"] += 1
        state.ok(src["id"], r.headers.get("etag") if remember else None,
                 r.headers.get("last-modified") if remember else None, newest)
        run.feeds.append(rec)
        log(run, "info", "crawl", "источник прочитан", source=src["id"], items=len(items), new=rec["new"])
    # Один адрес из двух лент одного издания (Dezeen: архитектура и ИИ) — один материал.
    unique: dict[str, Item] = {}
    for it in run.items:
        unique.setdefault(it.id, it)
    run.items = list(unique.values())


def _first(value):
    return value[0] if isinstance(value, list) else value


def _crawl_list(run: Run, src: dict, rec: dict, fetcher: Fetcher, state: State, ignore_seen: bool) -> None:
    """Источник без ленты: страница-список и разметка самих статей (robot/lists.py)."""
    seen = (lambda _id: False) if ignore_seen else state.seen
    try:
        items, old, count = lists.read(src, fetcher, seen, run.since, limit=src.get("max_pages", 15))
    except FetchError as e:
        fails = state.fail(src["id"], e.reason)
        rec.update(status=f"ошибка: {e.reason}", fail_count=fails)
        log(run, "warn", "crawl", "источник не прочитан", source=src["id"], error=e.reason, fails=fails)
        run.feeds.append(rec)
        return
    # Старые статьи помечаются сразу: иначе каждый прогон заново открывал бы их страницы.
    for url in old:
        state.mark(item_id(url), url, src["id"])
    kept = [it for it in items if passes_filters(src, it)]
    run.filtered_out += len(items) - len(kept)
    run.items.extend(kept)
    newest = max((i.published for i in items if i.published), default=None)
    rec.update(status="список", items=count["links"], new=len(kept), newest=newest)
    state.ok(src["id"], None, None, newest)
    run.feeds.append(rec)
    log(run, "info", "crawl", "список прочитан", source=src["id"], new=len(kept), old=len(old), **count)


# ── 2. Отбор ─────────────────────────────────────────────────────────────────

def seed_examples() -> dict:
    return yaml.safe_load((ROOT / "prompts" / "examples.yaml").read_text(encoding="utf-8"))


_NARROW_3D_RE = re.compile(
    r"gaussian splat|3dgs|splat|облак\w* точек|point cloud|меш\w*|mesh|реконструкц\w* 3d|3d-реконструкц|из одного изображен|из одного снимка|single-image 3d",
    re.I,
)


def _format_example_line(j: dict) -> str:
    title = f"[{category_of(j)}] " + (j.get("title") or j.get("story_key") or "")
    fb = learn.format_claim_feedback(j)
    if j.get("verdict") == "yes":
        parts = []
        if fb["confirmed"]:
            parts.append("верно: " + "; ".join(fb["confirmed"][:2]))
        if fb["refuted"]:
            parts.append("но неверно: " + "; ".join(fb["refuted"][:2]))
        return f"{title} [{'; '.join(parts)}]" if parts else title
    else:
        parts = []
        if fb["refuted"]:
            parts.append("ошибка робота: " + "; ".join(fb["refuted"][:2]))
        if j.get("note"):
            parts.append(str(j["note"]))
        return f"{title} [{'; '.join(parts)}]" if parts else title


def examples_text(state: State | None = None) -> str:
    """Образцы: последние решения редактора (до 20 «да» и 25 «нет») с проверенными доводами и первый блок.
    Решения только по причинам момента (moment_only: «уже была такая тема», «старое») не попадают в список
    постоянных отказов вкуса. Если в свежих отказах больше 5 статей по узкой 3D-реконструкции / сплатам,
    то старые единичные «да» из этой узкой подтемы не дублируются в верхушке примеров."""
    ex = seed_examples()
    chosen, rejected = list(ex["chosen"]), list(ex["rejected"])
    if state is not None:
        recent = sorted(learn.judgments(state), key=lambda j: j["at"], reverse=True)
        rec_no_objs = [j for j in recent if j["verdict"] == "no" and j.get("title") and not j.get("moment_only")]
        rec_yes_objs = [j for j in recent if j["verdict"] == "yes" and j.get("title")]
        narrow_no_count = sum(1 for j in recent[:35] if j["verdict"] == "no" and _NARROW_3D_RE.search(j.get("title") or ""))
        if narrow_no_count >= 5:
            kept_yes = []
            narrow_yes = 0
            for j in rec_yes_objs:
                if _NARROW_3D_RE.search(j.get("title") or ""):
                    if narrow_yes >= 1:
                        continue
                    narrow_yes += 1
                kept_yes.append(j)
            rec_yes_objs = kept_yes
        chosen = [_format_example_line(j) for j in rec_yes_objs[:20]] + chosen
        rejected = [_format_example_line(j) for j in rec_no_objs[:25]] + rejected
    return "\n".join([f"ДА — {t}" for t in chosen[:35]] + [f"НЕТ — {t}" for t in rejected[:45]])


def profile_text(state: State | None = None) -> str:
    learned = (state.data.get("learned") or {}) if state is not None else {}
    if learned.get("profile_text"):
        return section_profile(learned["profile_text"])
    text = (ROOT / "prompts" / "profile_default.md").read_text(encoding="utf-8")
    return "\n".join(ln for ln in text.splitlines() if not ln.startswith("<!--")).strip()


def build_triage_prompt(state: State | None = None) -> str:
    learned = (state.data.get("learned") or {}) if state is not None else {}
    custom_tpl = (learned.get("custom_triage_prompt") or "").strip()
    if custom_tpl:
        return custom_tpl.replace("{{profile}}", profile_text(state)).replace("{{examples}}", examples_text(state))
    return prompt("triage", examples=examples_text(state), profile=profile_text(state))


def triage(run: Run, llm: LLM, sources: dict[str, dict], batch: int, state: State | None = None) -> dict[str, dict]:
    scores: dict[str, dict] = {}
    run.triage_total = len(run.items)
    for i in range(0, len(run.items), batch):
        part = run.items[i:i + batch]
        payload = [{"id": it.id, "source": sources[it.source_id]["title"], "date": (it.published or "")[:10],
                    "republished_from": it.republished_from,
                    "title": it.title, "summary": it.summary[:600], "url": it.url} for it in part]
        user = "Материалы:\n" + json.dumps(payload, ensure_ascii=False, indent=1)
        try:
            result = category_prompts.evaluate(llm, payload, state, profile_text(state), stage="triage")
        except LLMError as e:
            log(run, "error", "triage", "пачка не оценена", error=str(e), first=part[0].id)
            continue
        for rec in result.get("items", []):
            if rec.get("id") in {p.id for p in part}:
                scores[rec["id"]] = rec
        run.triage_done = min(run.triage_total, i + len(part))
        # Промежуточный итог отбора — пульт показывает оценки, не дожидаясь конца.
        by_id = {it.id: it for it in run.items}
        _dump(run.dir / "triage_partial.json", sorted(
            [{**s, "source": sources[by_id[k].source_id]["title"], "url": by_id[k].url, "title": by_id[k].title}
             for k, s in scores.items() if k in by_id], key=lambda s: -(s.get("interest") or 0)))
        log(run, "info", "triage", "пачка оценена", size=len(part), got=len(result.get("items", [])))
    return scores


# ── 3. Склейка и ранжирование ────────────────────────────────────────────────

_ARCH_CONTEXT_RE = re.compile(
    r"architect|building|floor\s*plan|facade|urban|bim|revit|rhino|grasshopper|archicad|здани|архитект|фасад|планировк|интерьер|градостро|конструкц",
    re.I,
)
_NOVELTY_RE = re.compile(
    r"нов\w+|впервые|прорыв|запус\w+|представ\w+|релиз|update|агент\w*|генерац\w+|автоматиз\w*",
    re.I,
)


def build_claims(c: dict, s: dict | None = None, sat: dict | None = None) -> list[dict]:
    """Собирает проверяемые доводы «за» и сомнения для претендента:
    - доводы вкуса от LLM (arch_value, novelty) и сомнения по сути (doubt);
    - доводы и сомнения момента от самого робота (freshness, resonance, students, saturation)."""
    s = s or {}
    claims: list[dict] = []

    # 1. Доводы «за» от LLM (или из reason, если история оценена до появления поля claims)
    raw_claims = s.get("claims") or c.get("llm_claims") or []
    if isinstance(raw_claims, list) and raw_claims:
        for idx, rc in enumerate(raw_claims[:3]):
            if not isinstance(rc, dict) or not rc.get("text"):
                continue
            k = rc.get("kind") if rc.get("kind") in ("arch_value", "novelty") else "arch_value"
            claims.append({
                "id": f"{k}_{idx}",
                "kind": k,
                "pole": "for",
                "by": "llm",
                "text": str(rc["text"]).strip(),
            })
    else:
        reason = (s.get("reason") or c.get("reason") or "").strip()
        if reason:
            parts = [p.strip() for p in re.split(r"\s+[—–]\s+|;\s+", reason) if len(p.strip()) >= 8]
            if len(parts) >= 2:
                k0 = "novelty" if _NOVELTY_RE.search(parts[0]) else "arch_value"
                k1 = "arch_value" if k0 == "novelty" else ("novelty" if _NOVELTY_RE.search(parts[1]) else "arch_value")
                claims.append({"id": f"{k0}_0", "kind": k0, "pole": "for", "by": "llm", "text": parts[0]})
                claims.append({"id": f"{k1}_1", "kind": k1, "pole": "for", "by": "llm", "text": parts[1]})
            else:
                k0 = "novelty" if _NOVELTY_RE.search(reason) and c.get("kind") in ("tool", "research") else "arch_value"
                claims.append({"id": f"{k0}_0", "kind": k0, "pole": "for", "by": "llm", "text": reason})

    # 2. Доводы «за» от робота (факты момента)
    age = c.get("age_days")
    repub = c.get("republished_from")
    if not repub and isinstance(age, int) and age <= 2:
        when = "сегодня" if age <= 0 else ("вчера" if age == 1 else "2 дня назад")
        claims.append({
            "id": "freshness",
            "kind": "freshness",
            "pole": "for",
            "by": "robot",
            "text": f"Свежее: вышло {when} ({c.get('first_date') or ''})".rstrip(" ()"),
        })
    src_n = c.get("sources_total") or len(c.get("sources") or [])
    if src_n >= 2:
        claims.append({
            "id": "resonance",
            "kind": "resonance",
            "pole": "for",
            "by": "robot",
            "text": f"Резонанс: тему подхватили {src_n} изд.",
        })
    if c.get("competition") and c.get("students_eligible"):
        claims.append({
            "id": "students",
            "kind": "students",
            "pole": "for",
            "by": "robot",
            "text": "Конкурс открыт для студентов",
        })

    # 3. Сомнения от LLM
    raw_doubts = s.get("doubts") or c.get("llm_doubts") or []
    if isinstance(raw_doubts, list):
        for idx, d in enumerate(raw_doubts[:2]):
            txt = (d.get("text") if isinstance(d, dict) else str(d or "")).strip()
            if txt:
                claims.append({
                    "id": f"doubt_{idx}",
                    "kind": "doubt",
                    "pole": "doubt",
                    "by": "llm",
                    "text": txt,
                })

    combined = f"{c.get('title_ru') or ''} {c.get('reason') or ''}"
    if _NARROW_3D_RE.search(combined) and not _ARCH_CONTEXT_RE.search(combined):
        if not any(cl["kind"] == "doubt" for cl in claims):
            claims.append({
                "id": "doubt_narrow3d",
                "kind": "doubt",
                "pole": "doubt",
                "by": "robot",
                "text": "Узкотехнический 3D/CV-препринт без прямого архитектурного применения",
            })

    # 4. Сомнения момента от робота (давность, насыщение темы по векторам)
    if repub:
        claims.append({
            "id": "freshness_stale",
            "kind": "freshness",
            "pole": "doubt",
            "by": "robot",
            "text": f"Перепечатка старого материала (оригинал от {repub})",
        })
    elif isinstance(age, int) and age >= 5:
        claims.append({
            "id": "freshness_stale",
            "kind": "freshness",
            "pole": "doubt",
            "by": "robot",
            "text": f"Не свежее: прошло {age} дн. с публикации",
        })

    if sat:
        sim_n = sat.get("similar_14d") or 0
        rej_n = sat.get("rejected_similar") or 0
        sat_n = sat.get("saturated_hits") or 0
        if sat_n >= 1 or rej_n >= 2 or sim_n >= 3:
            ex = sat.get("examples") or []
            ex_tail = f" (напр., «{ex[0]}»)" if ex else ""
            claims.append({
                "id": "saturation",
                "kind": "saturation",
                "pole": "doubt",
                "by": "robot",
                "text": f"Похожих за 14 дней: {max(sim_n, rej_n)}, из них ваших «нет»: {rej_n}{ex_tail}",
            })

    return claims


def rank(run: Run, scores: dict[str, dict], sources: dict[str, dict], weights: dict,
         state: State | None = None) -> list[dict]:
    stories: dict[str, dict] = {}
    for it in run.items:
        s = scores.get(it.id)
        if not s or not s.get("relevant"):
            continue
        key = s.get("story_key") or it.id
        st = stories.setdefault(key, {"story_key": key, "items": [], "score": s})
        st["items"].append(it)
        if (s.get("interest") or 0) > (st["score"].get("interest") or 0):
            st["score"] = s
    now = datetime.now(timezone.utc)
    vec_store = {}
    vf = ROOT / ".state" / "story_vectors.json"
    if vf.exists():
        try:
            vec_store = json.loads(vf.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            vec_store = {}
    result = []
    for st in stories.values():
        s, items = st["score"], st["items"]
        interest = int(s.get("interest") or 0)
        trust = max(sources[i.source_id].get("trust", 5) for i in items)
        # Перепечатка стареет с даты первой публикации, а не с даты в ленте (Р-98).
        dated = [datetime.fromisoformat(i.republished_from + "T00:00:00+00:00") if i.republished_from
                 else datetime.fromisoformat(i.published) for i in items if i.published or i.republished_from]
        age = (now - min(dated)).days if dated else 0
        final = interest
        final += (trust - 7) * weights["trust_weight"]
        final += min(len({i.source_id for i in items}) - 1, 3) * weights["per_extra_source"]
        if s.get("competition") and s.get("students_eligible"):
            final += weights["students_competition"]
        stale = max(0, age - weights["stale_after_days"]) * weights["stale_penalty"]
        final -= stale
        # Главный материал истории — из самого надёжного издания.
        lead = max(items, key=lambda i: (sources[i.source_id].get("trust", 5), len(i.summary)))
        title_ru = s.get("title_ru") or lead.title
        combined_text = f"{title_ru} {lead.title} {s.get('reason') or ''}"
        is_arxiv = all(i.source_id.startswith("arxiv") for i in items)
        # Защита от потока узкотехнических препринтов (облака точек, меши, сплаты и т.д.) без прямой архитектурной сути
        if _NARROW_3D_RE.search(combined_text) and not _ARCH_CONTEXT_RE.search(combined_text):
            final -= 25 if is_arxiv else 15
        cand = {
            "story_key": st["story_key"], "final": max(0, min(100, final)), "interest": interest,
            "title_ru": title_ru, "topic": s.get("topic"), "kind": s.get("kind"), "category": category_of(s),
            "competition": bool(s.get("competition")), "students_eligible": s.get("students_eligible"),
            "reason": s.get("reason"), "lead_item": lead.id,
            "republished_from": next((i.republished_from for i in items if i.republished_from), None),
            "first_date": min(dated).date().isoformat() if dated else None, "age_days": age, "stale": stale,
            "sources": [{"source": sources[i.source_id]["title"], "url": i.url, "title": i.title,
                         "date": (i.published or "")[:10]} for i in items],
            "_score_obj": s,
        }
        result.append(cand)
    if state is not None:
        # Повторение истории за неделю: издания, подхватившие её в прошлых прогонах, тоже считаются.
        learn.track_stories(state, result)
        learned = state.data.get("learned") or {}
        for c in result:
            run_n = len({s["source"] for s in c["sources"]})
            earlier = min(max(c.get("sources_total", run_n) - run_n, 0), max(0, 3 - (run_n - 1)))
            c["adjust"] = learn.apply(c, learned)
            sat = learn.saturation_info(c["story_key"], state, ROOT, vec_store)
            c["saturation_penalty"] = sat.get("penalty") or 0
            c["final"] = max(0, min(100, c["final"] + earlier * weights["per_extra_source"] + c["adjust"] - c["saturation_penalty"]))
            c["claims"] = build_claims(c, c.pop("_score_obj", None), sat)
    else:
        for c in result:
            c["claims"] = build_claims(c, c.pop("_score_obj", None), None)
    result.sort(key=lambda c: c["final"], reverse=True)
    return result


# ── 4–6. Статья → факты → текст → сверка ─────────────────────────────────────

def write_story(run: Run, cand: dict, items: dict[str, Item], sources: dict[str, dict],
                fetcher: Fetcher, llm: LLM, extra_urls: list[str] | None = None, extra_text: str | None = None,
                instructions: str | None = None, position: str | None = None) -> dict:
    """Новость по истории. extra_urls, extra_text, instructions — материалы и указания редактора
    при перегенерации (Р-101): дополнительные источники текста и фото, его текст, замечания к прошлой версии.
    position — позиция редакции (Р-116): отдельный абзац после текста, мимо фактов и сверки."""
    it = items[cand["lead_item"]]
    src = sources[it.source_id]
    art = fetch_article(fetcher, it, bool(src.get("full_text")))
    for url in extra_urls or []:
        extra = fetch_article(fetcher, Item(id="extra", source_id=it.source_id, url=url, title=url, summary="",
                                            published=None), False)
        art["text"] += f"\n\nДополнительный источник (указал редактор): {url}\n{extra['text']}"
        art["images"] = art["images"] + extra["images"]
        art["links"] = art["links"] + [{"url": url, "domain": url.split("/")[2] if "//" in url else url,
                                        "text": "указал редактор", "context": ""}] + extra["links"]
        art["warnings"] += [f"{url}: {w}" for w in extra["warnings"]]
    if extra_text:
        art["text"] += "\n\nМатериал от редактора (сведения верны, их можно использовать как факты):\n" + extra_text
    meta = {"издание": src["title"], "адрес": it.url, "дата": (it.published or "")[:10],
            "заголовок": it.title, "автор": it.author or art.get("author"), "откуда текст": art["text_origin"],
            "производитель о своём продукте": bool(src.get("vendor"))}
    article = (json.dumps(meta, ensure_ascii=False) + "\n\nТекст статьи:\n" + art["text"]
               + "\n\nФотографии:\n" + json.dumps(art["images"], ensure_ascii=False, indent=1)
               + "\n\nСсылки из статьи:\n" + json.dumps(art["links"], ensure_ascii=False, indent=1))
    story = {"candidate": cand, "source": meta, "warnings": list(art["warnings"])}
    facts = llm.chat_json("facts", prompt("facts", article=article), "Выпиши факты.", max_tokens=16000)
    if src.get("vendor"):
        facts["vendor_claims"] = True
    story["facts"] = facts
    story["raw_links"] = art["links"]
    # Интервью — если так решил отбор, если первоисточник — интервью, лекция, подкаст или
    # видео-беседа, или если это сказано в заголовке (Р-98: отбор мог пройти до правила).
    work = facts.get("primary_work") or {}
    said = re.search(r"interview|in conversation|talks? (?:to|with)|интервью|беседа|разговор", f"{it.title} {work.get('title', '')}", re.I)
    genre = "review" if cand.get("kind") == "review" else "interview" if (cand.get("kind") == "interview" or work.get("kind") in ("interview", "lecture", "podcast")
                            or (work.get("kind") == "video" and facts.get("quotes")) or said) else "news"
    story["genre"] = genre
    if art.get("republished_from"):
        facts["republished_from"] = art["republished_from"]
    genre_rules = (ROOT / "prompts" / f"genre_{genre}.md").read_text(encoding="utf-8")
    if cand.get("order_topic"):
        genre_rules += f"\n\nТема заказа: {cand['order_topic']}"
    if position:
        genre_rules += ("\n\nПосле текста отдельным абзацем пойдёт мнение редакции — его пишет редактор. "
                        "Не пересказывай и не предвосхищай его: новость — только факты.")
    write_sys = prompt("write", source_title=src["title"], source_url=it.url, source_date=meta["дата"],
                       facts=json.dumps(facts, ensure_ascii=False, indent=1), genre_rules=genre_rules)
    ask = "Напиши новость."
    if instructions:
        ask += "\n\nЭто новая версия. Устрани замечания к прошлой версии и учти указания редактора:\n" + instructions
    news = llm.chat_json("write", write_sys, ask, max_tokens=12000)
    verdict = llm.chat_json("verify", prompt("verify", facts=json.dumps(facts, ensure_ascii=False),
                                             news=json.dumps(news, ensure_ascii=False)),
                            "Проверь новость.", max_tokens=8000)
    if verdict.get("verdict") == "fix":
        fix = "Исправь новость. Замечания проверки:\n" + json.dumps(verdict, ensure_ascii=False, indent=1)
        news = llm.chat_json("rewrite", write_sys, fix, max_tokens=12000)
        verdict = llm.chat_json("verify", prompt("verify", facts=json.dumps(facts, ensure_ascii=False),
                                                 news=json.dumps(news, ensure_ascii=False)),
                                "Проверь новость.", max_tokens=8000)
    story["news"] = news
    story["verify"] = verdict
    story["issues"] = checks.check(news, facts, art["text"], genre)
    hard = [x for x in story["issues"] if x.startswith("интервью:") or x.startswith("цитата не найдена")]
    if hard:
        fix = "Исправь новость. Нарушены правила:\n" + "\n".join(hard)
        news = llm.chat_json("rewrite", write_sys, fix, max_tokens=12000)
        story["news"] = news
        story["issues"] = checks.check(news, facts, art["text"], genre)
    if position:
        # Позиция редакции (Р-116): LLM только вычитывает текст редактора; в факты и сверку он не идёт.
        try:
            edited = llm.chat_json("opinion", prompt("opinion", position=position, news=json.dumps(
                {k: news.get(k) for k in ("title", "lead", "paragraphs")}, ensure_ascii=False)),
                "Вычитай мнение редакции.", max_tokens=4000)
            news["opinion"] = (edited.get("text") or "").strip() or position.strip()
            story["warnings"] += [f"мнение редакции: {w}" for w in edited.get("warnings") or []]
        except Exception as e:  # noqa: BLE001 — вычитка не удалась: мнение редактора не теряем
            news["opinion"] = position.strip()
            story["warnings"].append(f"мнение редакции не вычитано ({str(e)[:120]}) — стоит текст редактора как есть")
    from . import entity_intake
    try:
        entity_intake.enqueue(ROOT, story, art, items,
                              lambda level, stage, message, **kw: log(run, level, stage, message, **kw))
    except Exception as e:
        story['warnings'].append('Материалы не переданы в стек сущностей: '+str(e)[:160])
        log(run, 'error', 'entity_intake', 'не удалось сохранить задание', error=str(e)[:300])
    return story


# ── Внешние ссылки → кандидаты в источники ───────────────────────────────────

def link_domains(news: list[dict], sources: dict[str, dict]) -> list[dict]:
    """Домены, на которые ссылаются статьи: первоисточники и другие издания.

    Издание, которого нет в sources.yaml и на которое ссылаются как на
    первоисточник или соседнюю новость, — кандидат в список источников.
    """
    known = {urlsplit(s.get("site") or "").netloc.removeprefix("www.") for s in sources.values()}
    stats: dict[str, dict] = {}
    for st in news:
        for link in (st.get("facts") or {}).get("links") or []:
            kind = link.get("kind")
            if kind not in ("primary", "news_portal", "research"):
                continue
            domain = urlsplit(link.get("url", "")).netloc.removeprefix("www.")
            if not domain:
                continue
            d = stats.setdefault(domain, {"domain": domain, "count": 0, "kinds": {}, "examples": [],
                                          "known": domain in known})
            d["count"] += 1
            d["kinds"][kind] = d["kinds"].get(kind, 0) + 1
            if len(d["examples"]) < 3:
                d["examples"].append({"url": link["url"], "about": link.get("about"),
                                      "story": st["candidate"]["story_key"]})
    return sorted(stats.values(), key=lambda d: (d["known"], -d["count"]))


# ── Прогон ───────────────────────────────────────────────────────────────────

def run(args) -> Run:
    cfg = load_config()
    since = (datetime.fromisoformat(args.since).replace(tzinfo=timezone.utc) if args.since
             else datetime.now(timezone.utc) - timedelta(hours=args.hours))
    run_id = datetime.now().strftime("%Y%m%d-%H%M%S")
    out = Path(args.out) / run_id
    out.mkdir(parents=True, exist_ok=True)
    r = Run(id=run_id, dir=out, since=since)
    state = State(ROOT / ".state" / "state.json")
    src_list = load_sources(args.sources, state)
    sources = {s["id"]: s for s in all_sources(state)}
    fetcher = Fetcher(delay=args.delay)
    llm = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
              args.model or os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
              cfg.get("news.llm.api_key_env") or "POLZA_API_KEY", out / "llm",
              token_limit=args.token_limit, extra=llm_extra(cfg))
    log(r, "info", "run", "старт", since=since.isoformat(), sources=len(src_list), llm=llm.live)
    status = "ok"
    try:
        applied = discover.apply_inbox(state, ROOT / "inbox" / "inbox.jsonl",
                                       lambda lvl, st, msg, **kw: log(r, lvl, st, msg, **kw))
        if applied:
            # Сразу на диск: иначе до конца прогона решений нет ни в ящике, ни в состоянии,
            # и на странице «Да / Нет» выглядят потерянными (2026-10-03).
            state.save()
            log(r, "info", "inbox", "решения со страницы применены", count=applied)
            src_list = load_sources(args.sources, state)
            sources = {s["id"]: s for s in all_sources(state)}
        learn.calibrate(state, llm, seed_examples(), lambda lvl, st, msg, **kw: log(r, lvl, st, msg, **kw),
                        min_new=args.learn_min_new, default_profile=profile_text(None))
        crawl(r, src_list, fetcher, state, args.ignore_seen, remember=llm.live and not args.no_llm)
        _dump(out / "items.json", [i.to_dict() for i in r.items])
        log(r, "info", "crawl", "сбор закончен", new=len(r.items), filtered=r.filtered_out, seen=r.already_seen)
        failed = [f for f in r.feeds if f["status"].startswith("ошибка") and f.get("fail_count", 0) >= 3]
        if failed:
            notify(r, "Источники молчат 3 прогона подряд: " + ", ".join(f["id"] for f in failed))
        if args.no_llm or not r.items:
            r.llm_note = "LLM не вызывалась (--no-llm)" if args.no_llm else "новых материалов нет"
            return r
        try:
            scores = triage(r, llm, sources, args.batch, state)
        except NoLLM:
            r.llm_note = ("Ключа или модели нет: запросы отбора сохранены в llm/ — "
                          "их можно отправить вручную. Остальные этапы ждут ответа.")
            log(r, "warn", "triage", r.llm_note)
            return r
        weights = {k: (cfg.get(f"news.rank.{k}") if cfg.get(f"news.rank.{k}") is not None else v)
                   for k, v in RANK_DEFAULTS.items()}
        if args.stale_penalty is not None:
            weights["stale_penalty"] = args.stale_penalty
        learned_w = ((state.data.get("learned") or {}).get("adjustments") or {}).get("per_extra_source")
        if learned_w is not None:
            weights["per_extra_source"] = learned_w
        slog = lambda lvl, st, msg, **kw: log(r, lvl, st, msg, **kw)  # noqa: E731
        # Повторы: история, уже известная по прошлым прогонам или другому изданию, получает её ключ (Р-115).
        similar.unify(scores, r.items, ROOT, cfg, llm, slog)
        r.candidates = rank(r, scores, sources, weights, state)
        # Сверка с сайтом: вышедшая новость — вниз списка, близкие записи — редактору для сведения.
        from .publish import Api
        similar.site(r.candidates, ROOT, cfg, Api(), llm, slog)
        for c in r.candidates:
            if (c.get("site") or {}).get("news"):
                c["final"] = max(0, c["final"] - weights["on_site_penalty"])
        r.candidates.sort(key=lambda c: c["final"], reverse=True)
        _dump(out / "candidates.json", r.candidates)
        for it in r.items:
            if it.id in scores:
                state.mark(it.id, it.url, it.source_id)
        by_id = {i.id: i for i in r.items}
        # Лучшие по общему списку и по каждой теме: архитектурных изданий больше, и без этого
        # ИИ и ПО не доходили до перевода (Р-100).
        eligible = [c for c in r.candidates if c["interest"] >= args.threshold
                    and not (c.get("site") or {}).get("news")]
        chosen = eligible[:args.top]
        for topic in ("architecture", "neurogeneration", "software"):
            chosen += [c for c in eligible if c.get("topic") == topic and c not in chosen][:args.per_topic]
        r.write_total = len(chosen)
        for cand in chosen:
            try:
                story = write_story(r, cand, by_id, sources, fetcher, llm)
                r.news.append(story)
                r.write_done += 1
                _dump(out / "news.json", r.news)
                log(r, "info", "write", "новость написана", story=cand["story_key"], issues=len(story["issues"]))
            except LLMError as e:
                r.write_done += 1
                log(r, "error", "write", "новость не написана", story=cand["story_key"], error=str(e))
        _dump(out / "news.json", r.news)
        written_keys = {st["candidate"]["story_key"] for st in r.news if st.get("news") and st.get("candidate")}
        pool.ingest_run(ROOT, r.id, r.items, scores, r.candidates, written_keys, sources)
        r.link_domains = link_domains(r.news, sources)
        _dump(out / "link_domains.json", r.link_domains)
        added = state.add_link_candidates(r.link_domains)
        checked = discover.refresh(state, fetcher, llm, limit=args.probe_limit,
                                   log=lambda lvl, st, msg, **kw: log(r, lvl, st, msg, **kw))
        log(r, "info", "discover", "кандидаты в источники", new=added, checked=checked)
        r.llm_note = (f"LLM: {llm.model}, вызовов {llm.used['calls']}, "
                      f"токенов {llm.used['prompt']} + {llm.used['completion']}")
        return r
    except Exception as e:
        status = f"прерван: {type(e).__name__}: {e}"
        log(r, "error", "run", "прогон прерван", error=f"{type(e).__name__}: {e}")
        notify(r, f"Прогон прерван: {type(e).__name__}: {e}")
        raise
    finally:
        state.save()
        fetcher.close()
        write_sources_snapshot(state)
        pool.write_prompt_snapshot(ROOT, state, sys.modules[__name__])
        _dump(out / "summary.json", summary(r, status, state))
        log(r, "info", "run", "конец", status=status)


def sources_snapshot(state: State) -> list[dict]:
    """Список источников для страницы робота: настройка и состояние обхода каждого."""
    rows = []
    added = {s["id"] for s in state.added_sources()}
    for s in all_sources(state):
        f = state.data.get("feeds", {}).get(s["id"], {})
        rows.append({
            "id": s["id"], "title": s.get("title"), "site": s.get("site"), "feed": s.get("feed"),
            "list_url": s.get("list_url"), "lang": s.get("lang"), "topics": s.get("topics", []),
            "trust": s.get("trust"), "enabled": s.get("enabled", True), "vendor": bool(s.get("vendor")),
            "filters": {k: s[k] for k in ("path", "keywords", "link_pattern") if s.get(k)},
            "note": s.get("note"), "origin": "редактор" if s["id"] in added else "список",
            "last_checked": f.get("last_checked"), "last_item": f.get("last_item"),
            "fail_count": f.get("fail_count", 0), "last_error": f.get("last_error"),
        })
    return rows


def write_sources_snapshot(state: State) -> None:
    path = ROOT / ".state" / "sources.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(sources_snapshot(state), ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def summary(r: Run, status: str, state: State) -> dict:
    """Итог прогона для страницы робота (SU): то же, что report.html, но данными."""
    return {
        "id": r.id, "finished_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "since": r.since.isoformat(), "status": status, "llm_note": r.llm_note,
        "counts": {"feeds": len(r.feeds), "feeds_failed": sum(1 for f in r.feeds if f["status"].startswith("ошибка")),
                   "items": len(r.items), "filtered": r.filtered_out, "seen": r.already_seen,
                   "candidates": len(r.candidates), "news": len(r.news)},
        "feeds": r.feeds,
        "candidates": r.candidates[:60],
        "news": [{"candidate": st["candidate"], "news": st.get("news"), "issues": st.get("issues", []),
                  "warnings": st.get("warnings", []), "verify": st.get("verify")} for st in r.news],
        "link_domains": r.link_domains,
        "learned": {k: v for k, v in (state.data.get("learned") or {}).items() if k != "history"},
        "agreement": learn.agreement(learn.judgments(state)),
        "judged": {j["story_key"]: j["verdict"] for j in learn.judgments(state)},
        "source_candidates": sorted(state.candidates().values(),
                                    key=lambda c: (c.get("status") != "ждёт решения", -c.get("count", 0))),
    }


def _dump(path: Path, data) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
