"""Робот новостей Вх² — запуск прогона и решения по источникам.

    python news-robot/run.py --no-llm                 # только сбор: какие ленты живы, что нового
    python news-robot/run.py                          # вся цепочка; ключ — в POLZA_API_KEY
    python news-robot/run.py --since 2026-09-28 --ignore-seen --top 5

Кандидаты в источники (их находит робот по ссылкам статей или предлагает редактор):

    python news-robot/run.py --candidates             # список на подтверждение
    python news-robot/run.py --propose https://example.com --note "увидел в новости"
    python news-robot/run.py --include example.com    # включить в обход
    python news-robot/run.py --once example.com       # полезен как первоисточник, обходить не нужно
    python news-robot/run.py --reject example.com

Ключ LLM берётся только из окружения (имя — news.llm.api_key_env), модель —
из --model, NEWS_LLM_MODEL или news.llm.model. Без ключа цепочка
останавливается после сбора и сохраняет готовые запросы отбора в out/<прогон>/llm/.
Описание — WIKI/Новости — робот, цепочка и промпты.md.
"""

from __future__ import annotations

import argparse
import os
import sys
from uuid import uuid4
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from robot import discover, learn, pipeline, pool, report  # noqa: E402
from robot.fetch import Fetcher  # noqa: E402
from robot.llm import LLM  # noqa: E402
from robot.state import State  # noqa: E402

ROOT = Path(__file__).resolve().parent


def load_env(path: Path) -> None:
    """Секреты робота — из news-robot/.env (вне Git); окружение процесса главнее."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())


load_env(ROOT / ".env")


def candidates_command(args) -> int:
    state = State(ROOT / ".state" / "state.json")
    try:
        applied = discover.apply_inbox(state, ROOT / "inbox" / "inbox.jsonl", lambda *a, **k: print(*a, k))
        if applied:
            print(f"Со страницы применено решений: {applied}")
        if args.propose:
            cfg = pipeline.load_config()
            llm = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
                      args.model or os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
                      cfg.get("news.llm.api_key_env") or "POLZA_API_KEY", ROOT / "out" / "proposals" / "llm",
                      token_limit=20_000)
            fetcher = Fetcher(delay=args.delay)
            c = state.propose(args.propose, discover.domain_of(args.propose), args.note)
            discover.refresh(state, fetcher, llm, limit=1, log=lambda *a, **k: None)
            fetcher.close()
            print_candidate(c)
            if not llm.live:
                print("  оценки LLM нет: ключ или модель не заданы")
        for decision, domain in (("включён", args.include), ("разово", args.once), ("отклонён", args.reject)):
            if not domain:
                continue
            domain = discover.domain_of(domain)
            if domain not in state.candidates():
                print(f"Кандидата {domain} нет. Сначала --propose.")
                return 1
            source = discover.to_source(state.candidates()[domain]) if decision == "включён" else None
            c = state.decide(domain, decision, source, args.note)
            print(f"{domain}: {decision}" + (f" → источник {source['id']}" + ("" if source.get("feed") else
                  " (ленты нет — выключен до шаблона адресов)") if source else ""))
        if args.candidates:
            items = sorted(state.candidates().values(), key=lambda c: (c.get("status") != "ждёт решения", -c.get("count", 0)))
            if not items:
                print("Кандидатов пока нет.")
            for c in items:
                print_candidate(c)
    finally:
        state.save()
        pipeline.write_sources_snapshot(state)
    return 0


def prepare_command(args) -> int:
    import json as _json
    from datetime import datetime as _dt, timezone as _tz
    from robot import prepare
    cfg = pipeline.load_config()
    logdir = ROOT / "out" / "prepare"
    logdir.mkdir(parents=True, exist_ok=True)
    llm = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
              args.model or os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
              cfg.get("news.llm.api_key_env") or "POLZA_API_KEY", logdir / "llm",
              token_limit=300_000, extra=pipeline.llm_extra(cfg))

    def log(level, stage, msg, **extra):
        rec = {"ts": _dt.now(_tz.utc).isoformat(timespec="seconds"), "level": level, "stage": stage, "msg": msg, **extra}
        with open(logdir / "log.jsonl", "a", encoding="utf-8") as f:
            f.write(_json.dumps(rec, ensure_ascii=False) + chr(10))
        print(_json.dumps(rec, ensure_ascii=False))

    def beat(doing: str) -> None:
        """Пульс минутного задания для панели «Состояние» (Р-103)."""
        try:
            (ROOT / ".state").mkdir(exist_ok=True)
            (ROOT / ".state" / "heartbeat.json").write_text(_json.dumps(
                {"ts": _dt.now(_tz.utc).isoformat(timespec="seconds"), "doing": doing}, ensure_ascii=False),
                encoding="utf-8")
        except OSError:
            pass

    def logged(level, stage, msg, **extra):
        log(level, stage, msg, **extra)
        if msg in ("перевод начат", "перегенерация начата"):
            beat(f"{msg}: {extra.get('story')}")

    # Переоценка промежуточной базы (30 дней) по запросу со страницы, применение свежих оценок ДА/НЕТ и обновление снимка промпта
    try:
        inbox_file = ROOT / "inbox" / "inbox.jsonl"
        if inbox_file.exists():
            st = State(ROOT / ".state" / "state.json")
            applied = discover.apply_inbox(st, inbox_file, logged)
            if applied:
                st.save()
                pool.rerank_pool(ROOT, st, pipeline)
                pool.write_prompt_snapshot(ROOT, st, pipeline)
        pool.run_retriage(ROOT, llm, logged, pipeline, beat=beat)
        if not pool.prompt_snapshot_path(ROOT).exists():
            st = State(ROOT / ".state" / "state.json")
            pdata = pool.load(ROOT)
            if not pdata.get("items"):
                sources = {s["id"]: s for s in pipeline.all_sources(st)}
                pool.bootstrap_from_runs(ROOT, pdata, sources=sources, days=pool.WINDOW_DAYS)
                pool.save(ROOT, pdata)
            pool.write_prompt_snapshot(ROOT, st, pipeline)
    except Exception as e:  # noqa: BLE001
        log("error", "retriage", "ошибка переоценки базы", error=f"{type(e).__name__}: {e}"[:200])

    beat("проверяет стек")
    from robot import cover, publish as _publish
    beat("обложки")
    cover.run(ROOT, llm, logged, _publish.Api())
    prepare.run(ROOT, llm, logged, pipeline)
    # Линия «Резонанс» (Р-118): круг изданий по маркерам историй, оттенки.
    from robot import resonance
    beat("резонанс: круг изданий")
    try:
        resonance.run(ROOT, cfg, llm, logged)
    except Exception as e:  # noqa: BLE001 — сбой линии не останавливает стек и публикатор
        log("error", "resonance", "линия не отработала", error=f"{type(e).__name__}: {e}"[:200])
    # Публикатор (Р-102): черновики «Новость», слоты, выход в слот.
    from robot import publish
    beat("публикатор: черновики и слоты")
    only = set(args.publish_now) if args.publish_now and args.publish_now != ["all"] else None
    publish.run(ROOT, log, now_all=args.publish_now is not None, only=only, llm=llm)
    if args.actor_uid:
        from robot import dossier
        try:
            for output in dossier.run(ROOT, args.actor_uid):
                log("info", "dossier", "Досье собрано", **output)
        except Exception as e:
            log("error", "dossier", "Ошибка сборки Досье", error=type(e).__name__)
    beat("ждёт следующей минуты")
    return 0


def learn_command(args) -> int:
    import json as _json
    state = State(ROOT / ".state" / "state.json")
    try:
        if args.judge:
            run_id, story, verdict = args.judge
            summary_path = ROOT / "out" / run_id / "summary.json"
            summary = _json.loads(summary_path.read_text(encoding="utf-8")) if summary_path.exists() else None
            j = learn.record(state, summary, story, verdict, "командная строка", args.note)
            print(f"{story}: {verdict} · {j.get('title') or 'история не найдена в итоге прогона — признаков нет'}")
        if args.calibrate:
            cfg = pipeline.load_config()
            llm = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
                      args.model or os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
                      cfg.get("news.llm.api_key_env") or "POLZA_API_KEY", ROOT / "out" / "calibration" / "llm",
                      token_limit=60_000, extra=pipeline.llm_extra(cfg))
            entry = learn.calibrate(state, llm, pipeline.seed_examples(), lambda *a, **k: print(*a, k), force=True,
                                    default_profile=pipeline.profile_text(None))
            print(_json.dumps({k: v for k, v in entry.items() if k != "profile"}, ensure_ascii=False, indent=1))
            if entry.get("profile"):
                print("\nПрофиль вкуса:\n" + entry["profile"].get("profile_text", ""))
            elif not llm.live:
                print("\nПрофиль вкуса не обновлён: ключ или модель LLM не заданы. Поправки по статистике посчитаны.")
    finally:
        state.save()
        pool.write_prompt_snapshot(ROOT, state, pipeline)
    return 0


def print_candidate(c: dict) -> None:
    p, a = c.get("probe") or {}, c.get("assessment") or {}
    kinds = ", ".join(f"{k} {v}" for k, v in c.get("kinds", {}).items())
    print(f"\n{c['domain']} — {c.get('status')}" + (f" · предложил редактор" if c.get("proposed_by") == "editor" else
                                                      f" · ссылок {c.get('count', 0)} ({kinds})"))
    if p:
        print(f"  {p.get('title') or ''} · язык {p.get('lang') or '?'} · лента {p.get('feed') or 'нет'}"
              f" · {p.get('per_week', 0)} в неделю" + (f" · {p['note']}" if p.get("note") else ""))
        for t in p.get("samples", [])[:3]:
            print(f"    — {t}")
    if a:
        print(f"  LLM: {a.get('recommend')} · {a.get('kind')} · темы {', '.join(a.get('topics') or [])}"
              f" · доверие {a.get('trust')} — {a.get('reason')}")
    for ex in c.get("examples", [])[:2]:
        print(f"  ссылка: {ex.get('about') or ''} {ex.get('url')}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Робот новостей Вх²")
    ap.add_argument("--since", help="брать материалы с даты (ГГГГ-ММ-ДД), по умолчанию — за --hours")
    ap.add_argument("--hours", type=int, default=48, help="окно сбора, часов (по умолчанию 48)")
    ap.add_argument("--sources", nargs="*", help="только эти источники (id из sources.yaml)")
    ap.add_argument("--no-llm", action="store_true", help="только сбор и фильтры, без LLM")
    ap.add_argument("--ignore-seen", action="store_true", help="не пропускать уже виденные материалы")
    ap.add_argument("--model", help="модель LLM (перекрывает настройку)")
    ap.add_argument("--batch", type=int, default=15, help="материалов в одном запросе отбора")
    ap.add_argument("--top", type=int, default=6, help="сколько лучших историй довести до текста")
    ap.add_argument("--per-topic", type=int, default=2, help="и сколько лучших по каждой теме сверх того")
    ap.add_argument("--stale-penalty", type=int, help="штраф за день давности (для догоняющего прогона — 0)")
    ap.add_argument("--threshold", type=int, default=50, help="минимальный интерес для текста")
    ap.add_argument("--token-limit", type=int, default=400_000, help="предел токенов на прогон")
    ap.add_argument("--probe-limit", type=int, default=5, help="сколько новых кандидатов в источники проверять за прогон")
    ap.add_argument("--delay", type=float, default=2.0, help="пауза между запросами к одному сайту, с")
    ap.add_argument("--learn-min-new", type=int, default=15, help="новых решений редактора для калибровки")
    ap.add_argument("--calibrate", action="store_true", help="пересчитать поправки и профиль вкуса сейчас")
    ap.add_argument("--judge", nargs=3, metavar=("ПРОГОН", "ИСТОРИЯ", "yes|no"), help="решение по истории")
    ap.add_argument("--out", default=str(ROOT / "out"), help="папка прогонов")
    g = ap.add_argument_group("кандидаты в источники")
    g.add_argument("--candidates", action="store_true", help="показать кандидатов")
    g.add_argument("--propose", metavar="URL", help="предложить сайт: проверить и оценить")
    g.add_argument("--include", metavar="ДОМЕН", help="включить кандидата в обход")
    g.add_argument("--once", metavar="ДОМЕН", help="полезен разово, в обход не включать")
    g.add_argument("--reject", metavar="ДОМЕН", help="отклонить кандидата")
    g.add_argument("--note", help="пояснение к предложению или решению")
    ap.add_argument("--publish-now", nargs="*", metavar="ИСТОРИЯ",
                    help="с --prepare: опубликовать готовое сейчас, не дожидаясь слота (all — всё готовое в стеке)")
    ap.add_argument("--dedupe", action="store_true",
                    help="пройти по прогонам за две недели: повторы историй и сверка с сайтом (Р-115)")
    ap.add_argument("--retriage", action="store_true",
                    help="переоценить промежуточную базу новостей за 30 дней текущим промптом отбора")
    ap.add_argument("--prepare", action="store_true",
                    help="подготовить новости из стека: перевод, текст, сверка (cron каждую минуту)")
    ap.add_argument("--findings", metavar="CHANNEL", help="Разовый сбор Находок v1: ID ленты, wowhaus или openalex:ISSN")
    ap.add_argument("--actor-uid", default=os.environ.get("NEWS_ROBOT_ACTOR_UID"), help="UID исполнителя шага 1")
    ap.add_argument("--finding-limit", type=int, default=100)
    ap.add_argument("--finding-store", type=Path, help="Каталог версий (по умолчанию .state/findings)")
    ap.add_argument("--contest-url", help="Разовый сбор официальной страницы конкурса Buildner")
    ap.add_argument("--signal-llm", action="store_true", help="Извлечь события и сравнимые переводы штатной моделью")
    ap.add_argument("--science-select", action="store_true", help="Оценить новые научные материалы при --signals")
    ap.add_argument("--signals", action="store_true", help="Шаги 2–3 по последним версиям Находок")
    ap.add_argument("--stage2-dir", type=Path, default=ROOT / ".state" / "stage2")
    ap.add_argument("--dossiers", action="store_true", help="Собрать Досье по решениям редактора")
    ap.add_argument("--refresh-dossier", action="store_true", help="Повторный добор для --dossiers --story-uid")
    ap.add_argument("--legacy-state", type=Path, default=ROOT / ".state")
    ap.add_argument("--published-snapshot", type=Path, help="Копия каталога опубликованных новостей (JSON)")
    ap.add_argument("--story-list", action="store_true", help="UID, версии и состав активных историй")
    ap.add_argument("--story-action", choices=("merge","split","detach"))
    ap.add_argument("--story-uid")
    ap.add_argument("--story-version", type=int)
    ap.add_argument("--member-uid", action="append", default=[])
    ap.add_argument("--other-story")
    ap.add_argument("--other-version", type=int)
    ap.add_argument("--operation-uid")
    args = ap.parse_args()
    if args.contest_url:
        from robot.competitions import collect
        if not args.actor_uid:
            ap.error("Требуется UID исполнителя")
        print(collect(args.contest_url, args.finding_store or ROOT / ".state/findings", args.actor_uid))
        return 0
    if args.dossiers:
        from robot import dossier
        if not args.actor_uid:
            ap.error("Требуется UID исполнителя")
        print(dossier.run(ROOT, args.actor_uid, args.story_uid, args.refresh_dossier))
        return 0
    if args.story_list:
        import json
        from robot import corpora
        state=corpora.read(args.stage2_dir/"stage2.json",{})
        rows=[]
        for key,members in state.get("active",{}).items():
            if args.story_uid and key!=args.story_uid:
                continue
            current=state["stories"][key][-1]
            rows.append({"uid":key,"version":current["version"],"summary":current["data"]["summary"],
                         "signals":[{"uid":m,"event":state["evidence"][m]["title"]} for m in members],
                         "rejected":current["data"]["rejected"],"published":current["data"]["published"]})
        print(json.dumps({"stories":rows,"review_pairs":state.get("review_pairs",[])},ensure_ascii=False))
        return 0
    if args.signals or args.story_action:
        import json
        from robot import consolidate, corpora
        if not args.actor_uid:
            ap.error("Требуется UID исполнителя")
        if args.story_action:
            result = consolidate.edit(args.stage2_dir,args.actor_uid,args.story_action,args.story_uid,
                                      args.story_version,args.member_uid,args.other_story,args.other_version,args.operation_uid)
        else:
            site = (json.loads(args.published_snapshot.read_text(encoding="utf8")) if args.published_snapshot else
                    corpora.public_news(os.environ.get("NEWS_API_BASE","http://api:8000/api/v1")))
            llm = None
            if args.signal_llm or args.science_select:
                cfg = pipeline.load_config()
                llm = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
                          args.model or os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
                          cfg.get("news.llm.api_key_env") or "POLZA_API_KEY", args.stage2_dir / "llm" / str(uuid4()),
                          token_limit=300_000, extra=pipeline.llm_extra(cfg))
                if not llm.live:
                    ap.error("Для --signal-llm требуется настроенная модель и ключ")
            result = consolidate.run(args.stage2_dir,args.finding_store or ROOT/".state"/"findings",
                                     args.legacy_state,site,args.actor_uid,llm=llm if args.signal_llm else None,
                                     science_llm=llm if args.science_select else None)
        print(json.dumps(result,ensure_ascii=False))
        return 0
    if args.findings:
        from robot.findings import collect
        if not args.actor_uid:
            ap.error("Укажите --actor-uid или NEWS_ROBOT_ACTOR_UID")
        if args.findings == "approved":
            from robot.pilot import ACTIVE_CHANNELS
            failed = False
            for channel in ACTIVE_CHANNELS:
                try:
                    print(channel, collect(ROOT, channel, args.actor_uid, args.finding_limit, args.finding_store))
                except Exception as error:
                    print(channel, type(error).__name__, file=sys.stderr)
                    failed = True
            return int(failed)
        print(collect(ROOT, args.findings, args.actor_uid, args.finding_limit, args.finding_store))
        return 0

    if args.candidates or args.propose or args.include or args.once or args.reject:
        return candidates_command(args)
    if args.retriage:
        cfg = pipeline.load_config()
        llm = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
                  args.model or os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
                  cfg.get("news.llm.api_key_env") or "POLZA_API_KEY", ROOT / "out" / "prepare" / "llm",
                  token_limit=300_000, extra=pipeline.llm_extra(cfg))
        pool.run_retriage(ROOT, llm, lambda lvl, st, msg, **kw: print(lvl, st, msg, kw), pipeline,
                          force_request={"recalibrate": bool(args.calibrate), "mode": "unjudged"})
        return 0
    if args.calibrate or args.judge:
        return learn_command(args)
    if args.prepare:
        return prepare_command(args)
    if args.dedupe:
        from robot import publish, similar
        cfg = pipeline.load_config()
        llm = LLM(cfg.get("news.llm.base_url") or "https://api.polza.ai/api/v1",
                  args.model or os.environ.get("NEWS_LLM_MODEL") or cfg.get("news.llm.model"),
                  cfg.get("news.llm.api_key_env") or "POLZA_API_KEY", ROOT / "out" / "prepare" / "llm",
                  token_limit=120_000, extra=pipeline.llm_extra(cfg))
        print(similar.backfill(ROOT, cfg, publish.Api(), llm,
                               lambda lvl, st, msg, **kw: print(lvl, st, msg, kw)))
        return 0

    run = pipeline.run(args)
    path = run.dir / "report.html"
    path.write_text(report.build(run), encoding="utf-8")
    print(f"\nОтчёт: {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
