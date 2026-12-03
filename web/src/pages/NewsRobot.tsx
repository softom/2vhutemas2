/**
 * Раздел «Робот» — только `su` (Р-92…Р-94, Р-96).
 *
 * Робот новостей — отдельный процесс на сервере (news-robot/). Здесь
 * редактор видит его работу и управляет ею. Четыре блока: сбор, классификатор,
 * редактор и расширение источников. Старые адреса разделов сохранены. Подразделы:
 * обзор (прогресс этапов, обучение), новости (отбор, перевод, ранжирование),
 * стек на публикацию (слоты выхода по дням), сайты мониторинга,
 * рекомендации к добавлению, журнал. Пока прогон идёт, страница
 * обновляется каждые три секунды.
 *
 * Решения «да / нет» и по сайтам уходят роботу в ящик и применяются при
 * следующем запуске; стек принадлежит редактору и меняется сразу.
 */
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  request,
  api,
  type RobotClaim,
  type RobotHealth,
  type RobotLearned,
  type RobotLogLine,
  type RobotOverview,
  type RobotPreparedFull,
  type RobotRunView,
  type RobotSourceCandidate,
  type RobotSourceRow,
  type RobotResonance,
  type RobotResonanceCard,
  type RobotSiteHit,
  type RobotStory,
} from "../api";

import { ROBOT_BLOCKS, RobotBlockNav, RobotDashboard, CollectionResult, ClassificationResult } from "./robotBlocks";
import { NEWS_CATEGORIES, CATEGORY_NAMES, newsCategory, VALUE_REASONS, splitProfile, joinProfile } from "./newsCategories";
import { PositiveReason } from "./PositiveReason";
import { CategoryClassifier } from "./CategoryClassifier";
const TOPIC: Record<string, string> = { architecture: "Архитектура", neurogeneration: "Нейрогенерация", software: "ПО" };
const KIND: Record<string, string> = {
  building: "здание", material: "материал", tool: "инструмент", competition: "конкурс", education: "образование",
  award: "премия", research: "исследование", event: "событие", business: "бизнес", policy: "политика", other: "прочее",
};
const STAGE: Record<string, string> = {
  run: "прогон", inbox: "решения", learn: "обучение", crawl: "сбор", triage: "отбор LLM", write: "текст",
  discover: "источники", notify: "уведомление",
};
const RECOMMEND: Record<string, string> = { include: "включить", once: "разово", skip: "не нужен" };
const LINK_KIND: Record<string, string> = { primary: "первоисточник", news_portal: "издание", research: "исследование" };
const OPEN = new Set(["новый", "ждёт решения"]);

function when(iso?: string | null) {
  return iso ? new Date(iso).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }) : "—";
}

export function NewsRobot({ allowed }: { allowed: boolean }) {
  const { section = "", key } = useParams();
  const [ov, setOv] = useState<RobotOverview | null>(null);
  const [health, setHealth] = useState<RobotHealth | null>(null);
  const [run, setRun] = useState<RobotRunView | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const preparing = useRef(false);
  const refreshVersion = useRef(0);

  const refresh = useCallback(async () => {
    clearTimeout(timer.current);
    const version = ++refreshVersion.current;
    let running = false;
    try {
      const [o, h] = await Promise.all([api.robotOverview(), api.robotHealth().catch(() => null)]);
      if (version !== refreshVersion.current) return;
      setOv(o);
      setHealth(h);
      preparing.current = Boolean(o.retriage_queued || o.retriage_status?.running)
        || o.queue.items.some((i) => !["готово", "ошибка"].includes(o.prepared[i.story_key]?.status ?? ""))
        || Object.values(o.prepared).some((p) => Boolean(p.cover?.pending)
          || ["промпт готовится", "генерируется"].includes(p.cover?.status ?? ""));
      const id = runId ?? o.runs[0]?.id ?? null;
      if (id && id !== runId) setRunId(id);
      if (id) {
        const r = await api.robotRunView(id);
        if (version !== refreshVersion.current) return;
        setRun(r);
        running = r.running;
      }
      setError(null);
    } catch (e) {
      if (version !== refreshVersion.current) return;
      setError((e as Error).message);
    }
    // Идёт прогон или в стеке есть новость в переводе — обновляем часто.
    timer.current = setTimeout(refresh, running || preparing.current ? 3000 : 20000);
  }, [runId]);

  useEffect(() => {
    if (!allowed) return;
    refresh();
    return () => { ++refreshVersion.current; clearTimeout(timer.current); };
  }, [allowed, refresh]);

  if (!allowed) return <p className="error">Раздел робота доступен только суперпользователю.</p>;

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) setStatus(done);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <section className="robot">
      <h1>Робот новостей</h1>
      <Link to="/robot/selection">Выбор новостей</Link>
      <RobotBlockNav section={section} />
      {ov && section === "classify" && <CategoryClassifier ov={ov} run={run} act={act} />}
      <div className="robot-toolbar">
        <Link to="/robot" aria-current={section === "" ? "page" : undefined}>Обзор блоков</Link>
        {ov && ov.runs.length > 0 && (
          <select value={runId ?? ""} onChange={(e) => setRunId(e.target.value)} aria-label="Прогон">
            {ov.runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.started_at ? new Date(r.started_at).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " МСК" : r.id}
                {r.done ? "" : " — идёт"}
              </option>
            ))}
          </select>
        )}
      </div>
      {health && <details className="robot-service"><summary>Состояние служб</summary><Health h={health} /></details>}
      {error && <p className="error">{error}</p>}
      {status && <p className="notice">{status}</p>}
      {ov && !ov.connected && <p className="notice">Папки робота на сервере не подключены к API.</p>}
      {ov && run && ["", "collect"].includes(section) && <Progress ov={ov} run={run} />}
      {ov && section === "" && <RobotDashboard ov={ov} run={run} />}
      {ov && section === "collect" && <CollectionResult run={run} />}
      {ov && section === "classify" && <>
        <details className="block"><summary>Обучение и точность доводов</summary><Learning learned={ov.learned} /></details>
      </>}
      {ov && run && section === "news" && <News ov={ov} run={run} act={act} />}
      {ov && !run && section === "news" && <p className="notice">Кандидаты появятся после первого прогона. Вы можете <Link to="/robot/orders">заказать новость</Link>.</p>}
      {ov && section === "orders" && <Orders ov={ov} act={act} />}
      {section === "resonance" && <Resonance />}
      {ov && section === "stack" && <Stack ov={ov} act={act} />}
      {ov && section === "sites" && <Sites ov={ov} run={run} />}

      {run && section === "log" && <LogView key={run.id} runId={run.id} live={run.running} />}
      {ov && section === "preview" && key && <Preview storyKey={key} ov={ov} />}
      {!ov && !error && <p role="status">Загружаем пульт…</p>}
      {section !== "" && !ROBOT_BLOCKS.some((b) => (b.sections as readonly string[]).includes(section)) &&
        <p className="notice">Такого раздела нет. <Link to="/robot">Открыть обзор блоков</Link></p>}
      {ov && !ov.runs.length && <p className="notice">Прогонов пока не было.</p>}
    </section>
  );
}

type Act = (fn: () => Promise<unknown>, done?: string) => Promise<void>;

function ago(s: number | null | undefined) {
  if (s == null) return "—";
  if (s < 90) return `${s} с назад`;
  if (s < 5400) return `${Math.round(s / 60)} мин назад`;
  return `${Math.round(s / 3600)} ч назад`;
}

/** Панель «Состояние» (Р-103): работает ли сбор, минутное задание и LLM — и чем заняты. */
function Health({ h }: { h: RobotHealth }) {
  const at = (iso?: string | null) => iso ? new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
  const ok = (good: boolean) => ({ color: good ? "#2f6f3e" : "var(--accent)" });
  const c = h.crawl, w = h.worker, l = h.llm;
  return (
    <div className="robot-bars">
      <div className="block robot-bar">
        <h3>Сбор — «червяк»</h3>
        <p style={ok(c.state !== "прерван или завис")}><b>{c.state}</b></p>
        <p className="hint">
          {c.state === "идёт" ? <>{STAGE[c.stage ?? ""] ?? c.stage}: {c.msg} · {at(c.last_at)}</> : <>последний прогон {at(c.started_at)}</>}
          <br />следующий по расписанию: {at(c.next_at)}
        </p>
      </div>
      <div className="block robot-bar">
        <h3>Подготовка и публикатор</h3>
        <p style={ok(w.state === "работает")}><b>{w.state}</b> <span className="hint">· {ago(w.age_s)}</span></p>
        <p className="hint">{w.doing ?? "—"}<br />каждую минуту: перевод по стеку, черновики, выход в слот</p>
      </div>
      <div className="block robot-bar">
        <h3>LLM — {l.model ?? "DeepSeek"} через Polza.AI</h3>
        <p style={ok(l.state === "отвечает")}><b>{l.state}</b> <span className="hint">· последний вызов {ago(l.age_s)}</span></p>
        <p className="hint">
          {l.last ? <>{l.last.stage}{l.last.where ? ` (${l.last.where})` : ""} · {Math.round((l.last.ms ?? 0) / 1000)} с{l.last.error ? ` · ${l.last.error}` : ""}<br /></> : null}
          за сутки: вызовов {l.day.calls}, ошибок {l.day.errors}, токенов {l.day.prompt_tokens + l.day.completion_tokens}
        </p>
        {l.recent.length > 0 && (
          <details>
            <summary className="hint">последние вызовы</summary>
            <ul className="hint">
              {l.recent.map((x, i) => (
                <li key={i} style={x.ok ? undefined : { color: "var(--accent)" }}>
                  {at(x.ts)} · {x.stage} · {Math.round((x.ms ?? 0) / 1000)} с{x.ok ? "" : ` · ${x.error ?? "обрезан"}`}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

function Bar({ title, done, total, sub }: { title: string; done: number; total: number; sub: string }) {
  const pct = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div className="block robot-bar">
      <h3>{title}</h3>
      <p><b>{done}</b> <span className="hint">/ {total}</span></p>
      <div className={`robot-meter${total && done >= total ? " done" : ""}`}><i style={{ width: `${pct}%` }} /></div>
      <p className="hint">{sub}</p>
    </div>
  );
}

function Progress({ ov, run }: { ov: RobotOverview; run: RobotRunView }) {
  const st = run.stages ?? {};
  const [cd, ct] = st.crawl ?? [0, 0], [td, tt] = st.triage ?? [0, 0], [wd, wt] = st.write ?? [0, 0];
  const failed = run.feeds.filter((f) => f.status.startsWith("ошибка")).length;
  const q = ov.queue;
  return (
    <>
      <div className="robot-bars">
        <Bar title="Сайты — сбор" done={cd} total={ct} sub={`новых материалов ${run.items}${failed ? ` · ошибок ${failed}` : ""}`} />
        <Bar title="Отбор и ранжирование" done={td} total={tt} sub={`историй после склейки ${run.candidates.length || "—"}`} />
        <Bar title="Перевод — тексты" done={wd} total={wt} sub={`готово ${run.news.filter((n) => n.news).length}`} />
        <Bar title="Стек на публикацию" done={q.items.length} total={q.days.length * q.times.length}
          sub={`${q.days.length} дня × ${q.times.join(", ")}`} />
      </div>
      <p className="hint">
        {run.running
          ? <><b>Идёт прогон.</b> {STAGE[run.last.stage ?? ""] ?? run.last.stage}: {run.last.msg} · {(run.last.ts ?? "").slice(11, 19)} UTC · обновляется каждые 3 с</>
          : <>Прогон {run.id} закончен: {run.status}. {run.llm_note}</>}
      </p>
    </>
  );
}

const CLAIM_KIND_LABEL: Record<string, string> = {
  arch_value: "ценность",
  novelty: "новизна",
  freshness: "свежесть",
  resonance: "резонанс",
  students: "студентам",
  saturation: "насыщение",
  doubt: "сомнение",
};

function defaultClaimsForStory(c: RobotStory): RobotClaim[] {
  if (Array.isArray(c.claims) && c.claims.length > 0) return c.claims;
  const list: RobotClaim[] = [];
  if (c.reason) {
    list.push({ id: "arch_value_0", kind: "arch_value", pole: "for", by: "llm", text: c.reason });
  }
  if (!c.republished_from && typeof c.age_days === "number" && c.age_days <= 2) {
    list.push({
      id: "freshness",
      kind: "freshness",
      pole: "for",
      by: "robot",
      text: `Свежее: вышло ${c.age_days <= 0 ? "сегодня" : c.age_days === 1 ? "вчера" : "2 дня назад"}`,
    });
  }
  if (c.sources.length >= 2) {
    list.push({
      id: "resonance",
      kind: "resonance",
      pole: "for",
      by: "robot",
      text: `Резонанс: ${c.sources.length} изд.`,
    });
  }
  return list;
}

function News({ ov, run, act }: { ov: RobotOverview; run: RobotRunView; act: Act }) {
  const inStack = new Set(ov.queue.items.map((i) => i.story_key));
  const pendingVerdict = Object.fromEntries(ov.pending.filter((p) => p.action === "judge" && p.story_key)
    .map((p) => [p.story_key!, p.verdict]));
  // Истории из промежуточной БД за 30 дней (новости старше месяца удаляются из БД для оценки).
  type Row = RobotStory & { partial?: boolean; run_id?: string; run_started?: string; written?: boolean };
  const [stories, setStories] = useState<Row[] | null>(null);
  useEffect(() => {
    api.robotStories(30).then((r) => setStories(r.items)).catch(() => setStories(null));
  }, [run.id, run.candidates.length, ov.queue.items.length, ov.retriage_status?.finished_at, ov.prompt_view?.updated_at]);
  const runRows: Row[] = run.candidates.length ? run.candidates : run.partial.map((p) => ({
    story_key: p.story_key ?? p.id ?? "", final: p.interest ?? 0, interest: p.interest ?? 0, title_ru: p.title_ru ?? p.title ?? "",
    topic: p.topic, kind: p.kind, reason: p.reason, competition: p.competition,
    sources: [{ source: p.source ?? "", url: p.url ?? "" }], partial: true,
  }));
  const allRows: Row[] = (stories ?? runRows).slice().sort((a, b) => b.final - a.final);
  // Просмотрена — есть ваше «Да / Нет» или история в стеке. Тронутые за этот заход остаются в списке,
  // пока редактор на странице: можно нажать следующую кнопку или передумать (2026-10-05).
  const [stay, setStay] = useState<Set<string>>(new Set());
  const keep = (key: string) => setStay((s0) => (s0.has(key) ? s0 : new Set(s0).add(key)));
  const reviewed = (c: Row) => !stay.has(c.story_key)
    && (Boolean(ov.judged[c.story_key] ?? pendingVerdict[c.story_key]) || inStack.has(c.story_key)
      // Такая новость на сайте уже есть (Р-115) — смотреть её второй раз незачем.
      || Boolean(c.site?.news));
  const [view, setView] = useState<"new" | "seen" | "all">("new");
  const rows = allRows.filter((c) => view === "all" || (view === "new" ? !reviewed(c) : reviewed(c)));
  const [topic, setTopic] = useState("");
  const [page, setPage] = useState(0);
  const pageSize = 30;
  // Ответ — прямо в строке: сообщение вверху страницы из середины таблицы не видно.
  const [rowNote, setRowNote] = useState<Record<string, string>>({});
  // Отметки редактора по доводам робота (story_key -> { claim_id -> "true" | "false" }), «уже была такая тема» и своя причина.
  const [claimMarks, setClaimMarks] = useState<Record<string, Record<string, "true" | "false">>>({});
  const [satMarks, setSatMarks] = useState<Record<string, boolean>>({});
  const [customNotes, setCustomNotes] = useState<Record<string, string>>({});
  const [positiveReasons, setPositiveReasons] = useState<Record<string, string>>({});
  const [askWhyNo, setAskWhyNo] = useState<Record<string, boolean>>({});

  const getStoryMarks = (c: Row): Record<string, "true" | "false"> => {
    if (claimMarks[c.story_key]) return claimMarks[c.story_key];
    const saved = ov.judged_details?.[c.story_key]?.claims;
    if (!saved?.length) return {};
    const m: Record<string, "true" | "false"> = {};
    for (const cl of saved) {
      if (cl.id && (cl.verdict === "true" || cl.verdict === "false")) m[cl.id] = cl.verdict;
    }
    return m;
  };
  const isStorySaturated = (key: string): boolean =>
    satMarks[key] !== undefined ? satMarks[key] : Boolean(ov.judged_details?.[key]?.saturated);

  const sendJudge = (
    c: Row,
    verdict: "yes" | "no",
    overrideMarks?: Record<string, "true" | "false">,
    overrideSat?: boolean,
    momentReason?: string | null,
    overrideNote?: string,
    explicitReason?: string,
  ) => {
    const key = c.story_key;
    keep(key);
    setAskWhyNo((p) => ({ ...p, [key]: false }));
    const marks = overrideMarks ?? getStoryMarks(c);
    const sat = overrideSat !== undefined ? overrideSat : isStorySaturated(key);
    const noteText = (overrideNote !== undefined ? overrideNote : (customNotes[key] ?? ov.judged_details?.[key]?.note ?? "")).trim() || undefined;
    const selectedReason = verdict === "yes" ? explicitReason ?? positiveReasons[key] : undefined;
    const baseClaims = [...defaultClaimsForStory(c), ...((selectedReason || verdict === "no") ? [] : (ov.judged_details?.[key]?.claims ?? []).filter(cl => cl.id.startsWith("editor_") && !defaultClaimsForStory(c).some(b => b.id === cl.id)))];
    const payloadClaims: RobotClaim[] = baseClaims.map((cl) => {
      let cv: "true" | "false" | null = marks[cl.id] ?? (cl.id.startsWith("editor_") ? cl.verdict ?? null : null);
      if (!cv && sat && cl.kind === "saturation") cv = "true";
      if (!cv && sat && cl.kind === "novelty") cv = "false";
      return { ...cl, verdict: cv };
    });
    if (selectedReason) payloadClaims.push({ id: `editor_${newsCategory(c)}_value`, kind: "arch_value", pole: "for", text: `[${CATEGORY_NAMES[newsCategory(c)] ?? "Без категории"}] ${selectedReason}`, verdict: "true" });
    return act(() =>
      api.robotInbox({
        action: "judge",
        run_id: c.run_id ?? run.id,
        story_key: key,
        verdict,
        note: noteText,
        claims: payloadClaims,
        saturated: sat,
        moment_reason: momentReason ?? (sat ? "saturated" : null),
      }),
    );
  };

  const toggleClaimMark = (c: Row, claim: RobotClaim, mark: "true" | "false") => {
    const key = c.story_key;
    keep(key);
    const cur = getStoryMarks(c);
    const nextVal = cur[claim.id] === mark ? undefined : mark;
    const nextMarks: Record<string, "true" | "false"> = { ...cur };
    if (nextVal) nextMarks[claim.id] = nextVal;
    else delete nextMarks[claim.id];
    setClaimMarks((prev) => ({ ...prev, [key]: nextMarks }));
    const nextSat = claim.kind === "saturation" ? nextVal === "true" : isStorySaturated(key);
    if (claim.kind === "saturation") setSatMarks((prev) => ({ ...prev, [key]: nextSat }));

    const curVerdict = ov.judged[key] ?? pendingVerdict[key];
    // Если редактор нажал «Нет» и система спросила «где робот ошибся?», отметка неверного довода или верного сомнения сразу отправляет «Нет».
    if (askWhyNo[key] && ((claim.pole === "for" && nextVal === "false") || (claim.pole === "doubt" && nextVal === "true"))) {
      void sendJudge(c, "no", nextMarks, nextSat);
    } else if (curVerdict === "yes" || curVerdict === "no") {
      void sendJudge(c, curVerdict, nextMarks, nextSat);
    }
  };

  const clickYes = async (c: Row, reason: string) => {
    const note = (customNotes[c.story_key] ?? ov.judged_details?.[c.story_key]?.note ?? "").trim();
    const selected = reason === "custom" ? note : reason;
    if (!selected) { setRowNote(r => ({ ...r, [c.story_key]: "Укажите свою причину в поле слева." })); return; }
    setPositiveReasons(p => ({ ...p, [c.story_key]: selected }));
    const marks = getStoryMarks(c);
    setRowNote(r => ({ ...r, [c.story_key]: "" }));
    await sendJudge(c, "yes", marks, undefined, null, note || undefined, selected);
  };

  const clickNo = (c: Row) => {
    const key = c.story_key;
    keep(key);
    const marks = getStoryMarks(c);
    const sat = isStorySaturated(key);
    const note = (customNotes[key] ?? "").trim();
    const baseClaims = defaultClaimsForStory(c);
    const hasReason =
      sat ||
      Boolean(note) ||
      baseClaims.some((cl) => (cl.pole === "for" && marks[cl.id] === "false") || (cl.pole === "doubt" && marks[cl.id] === "true"));
    if (hasReason) {
      void sendJudge(c, "no", marks, sat);
    } else {
      setAskWhyNo((prev) => ({ ...prev, [key]: true }));
    }
  };

  const quickNoReason = (c: Row, reasonCode: "saturated" | "not_arch" | "weak_arch" | "stale") => {
    const key = c.story_key;
    const baseClaims = defaultClaimsForStory(c);
    const nextMarks: Record<string, "true" | "false"> = { ...getStoryMarks(c) };
    let nextSat = isStorySaturated(key);
    if (reasonCode === "saturated") {
      nextSat = true;
      setSatMarks((prev) => ({ ...prev, [key]: true }));
      for (const cl of baseClaims) {
        if (cl.kind === "saturation") nextMarks[cl.id] = "true";
        if (cl.kind === "novelty") nextMarks[cl.id] = "false";
      }
    } else if (reasonCode === "not_arch" || reasonCode === "weak_arch") {
      for (const cl of baseClaims) {
        if (cl.kind === "arch_value" || cl.kind === "novelty") nextMarks[cl.id] = "false";
        if (cl.kind === "doubt") nextMarks[cl.id] = "true";
      }
    } else if (reasonCode === "stale") {
      for (const cl of baseClaims) {
        if (cl.kind === "freshness") nextMarks[cl.id] = cl.pole === "for" ? "false" : "true";
      }
    }
    setClaimMarks((prev) => ({ ...prev, [key]: nextMarks }));
    void sendJudge(c, "no", nextMarks, nextSat, reasonCode);
  };

  const written = new Set([...run.news.map((n) => n.candidate.story_key),
    ...allRows.filter((c) => c.written).map((c) => c.story_key)]);
  const counts = rows.reduce<Record<string, number>>((m, c) => ({ ...m, [newsCategory(c)]: (m[newsCategory(c)] ?? 0) + 1 }), {});
  const categoryOptions = [...NEWS_CATEGORIES, ["unclassified", "Без категории"]] as readonly (readonly [string, string])[];
  const shownRows = (topic ? rows.filter(c => newsCategory(c) === topic) : rows).slice().sort((a, b) => categoryOptions.findIndex(([id]) => id === newsCategory(a)) - categoryOptions.findIndex(([id]) => id === newsCategory(b)));
  const pageCount = Math.max(1, Math.ceil(shownRows.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const visibleRows = shownRows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const pager = <nav className="robot-toolbar" aria-label="Страницы кандидатов">
    <button type="button" className="ghost" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Предыдущие</button>
    <span>Страница {currentPage + 1} из {pageCount} · Всего {shownRows.length}</span>
    <button type="button" className="ghost" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>Следующие</button>
  </nav>;
  return (
    <>
      <h2>Стек кандидатов</h2>
      <p className="hint">
        Промежуточная БД собранных новостей за последние 30 дней (новости старше месяца удаляются из базы автоматически).
        Оценивайте не просто тему, а <b>доводы робота</b> (✓ верно / ✗ неверно): так робот учится рассуждениям и отделяет вкус от временного насыщения темы («уже была такая тема»).
      </p>
      <p className="hint"><Link to="/robot/classify">Настройки классификатора и переоценка →</Link></p>
      <div className="robot-tabs filters">
        {([["new", "Непросмотренные"], ["seen", "Просмотренные"], ["all", "Все"]] as const).map(([code, title]) => (
          <a key={code} href="#" className={view === code ? "active" : undefined}
            onClick={(e) => { e.preventDefault(); setView(code); setPage(0); }}>
            {title} ({allRows.filter((c) => code === "all" || (code === "new" ? !reviewed(c) : reviewed(c))).length})
          </a>
        ))}
      </div>
      <div className="robot-tabs filters">
        {[["", "Все категории"], ...categoryOptions].map(([code, title]) => (
          <a key={code} href="#" className={topic === code ? "active" : undefined}
            onClick={(e) => { e.preventDefault(); setTopic(code); setPage(0); }}>
            {title} ({code ? counts[code] ?? 0 : rows.length})
          </a>
        ))}
      </div>
      {pager}
      {rows.length === 0 ? <p className="hint">{run.running ? "Отбор ещё не начался." : "Отбора в этом прогоне не было."}</p> : (
        <table className="grid-table">
          <thead><tr><th>#</th><th>Оценка</th><th title="Возраст истории / сколько раз её повторили другие издания и прогоны / насколько она близка к записям сайта">Свежесть / повтор / связь</th><th>Тема</th><th>Новость</th><th>Доводы и сомнения робота</th><th>Причина положительной оценки</th><th>Стек</th><th>Публикация</th></tr></thead>
          <tbody>
            {visibleRows.map((c, i) => {
              const v = ov.judged[c.story_key] ?? pendingVerdict[c.story_key];
              const claimsList = defaultClaimsForStory(c);
              const forClaims = claimsList.filter((cl) => cl.pole === "for");
              const doubtClaims = claimsList.filter((cl) => cl.pole === "doubt");
              const marks = getStoryMarks(c);
              const sat = isStorySaturated(c.story_key);
              const noteVal = customNotes[c.story_key] ?? ov.judged_details?.[c.story_key]?.note ?? "";
              return (
                <Fragment key={c.story_key || i}>
                {(i === 0 || newsCategory(visibleRows[i - 1]) !== newsCategory(c)) && <tr className="robot-category-heading"><th colSpan={9}>{CATEGORY_NAMES[newsCategory(c)] ?? "Без категории"}</th></tr>}
                <tr>
                  <td>{currentPage * pageSize + i + 1}</td>
                  <td>
                    <b>{c.final}</b>
                    {!c.partial && <><br /><span className="hint">LLM {c.interest}</span></>}
                    {Boolean(c.saturation_penalty) && <><br /><span className="error" title="Временный штраф за насыщение темы">насыщ. −{c.saturation_penalty}</span></>}
                  </td>
                  <td><Freshness c={c} /><Similarity c={c} /></td>
                  <td>{CATEGORY_NAMES[newsCategory(c)] ?? "Без категории"}<br /><span className="hint">{KIND[c.kind ?? ""] ?? c.kind}{c.competition ? " · конкурс" : ""}</span></td>
                  <td>
                    {ov.prepared[c.story_key]?.status === "готово" && inStack.has(c.story_key)
                      ? <Link to={`/robot/preview/${c.story_key}`}><b>{ov.prepared[c.story_key].title || c.title_ru}</b></Link>
                      : c.title_ru}
                    {written.has(c.story_key) && <span className="hint"> · переведено</span>}<br />
                    {c.sources.map((s) => <a className="hint" key={s.url} href={s.url} target="_blank" rel="noreferrer">{s.source} </a>)}
                    {(c.repeats ?? []).length > 0 && (
                      <details className="hint">
                        <summary>повторы: {c.repeats!.length}</summary>
                        {c.repeats!.map((r, n) => <div key={n}>{r.title_ru}{" — "}
                          {r.sources.map((s) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer">{s.source} </a>)}</div>)}
                      </details>
                    )}
                    {c.site?.news && <div className="error">уже на сайте: <SiteHit hit={c.site.news} /></div>}
                    {(c.site?.related ?? []).length > 0 && (
                      <div className="hint">на сайте по теме: {c.site!.related.map((h, n) => (
                        <span key={h.id}>{n > 0 && " · "}<SiteHit hit={h} /></span>))}</div>
                    )}
                  </td>
                  <td style={{ minWidth: "20rem" }}>
                    {forClaims.length > 0 && (
                      <div style={{ marginBottom: doubtClaims.length ? "0.35rem" : "0.2rem" }}>
                        <div className="hint" style={{ fontSize: "0.78em" }}>Почему робот выбрал:</div>
                        {forClaims.map((cl) => {
                          const m = marks[cl.id] ?? (v === "yes" ? "true" : undefined);
                          return (
                            <div key={cl.id} style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "0.35rem", margin: "0.15rem 0", fontSize: "0.88em" }}>
                              <span style={m === "false" ? { textDecoration: "line-through", opacity: 0.7 } : undefined}>
                                • {cl.text}{" "}
                                <span className="hint" style={{ fontSize: "0.85em" }}>[{CLAIM_KIND_LABEL[cl.kind] ?? cl.kind}]</span>
                              </span>
                              {!c.partial && (
                                <span style={{ whiteSpace: "nowrap" }}>
                                  <button
                                    type="button"
                                    className={m === "true" ? undefined : "ghost"}
                                    style={{ padding: "0.05rem 0.35rem", fontSize: "0.8em" }}
                                    title="Довод верен"
                                    onClick={() => toggleClaimMark(c, cl, "true")}
                                  >✓</button>{" "}
                                  <button
                                    type="button"
                                    className={m === "false" ? undefined : "ghost"}
                                    style={{ padding: "0.05rem 0.35rem", fontSize: "0.8em", ...(m === "false" ? { background: "var(--accent)", borderColor: "var(--accent)" } : {}) }}
                                    title="Довод ошибочен"
                                    onClick={() => toggleClaimMark(c, cl, "false")}
                                  >✗</button>
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {doubtClaims.length > 0 && (
                      <div style={{ marginBottom: "0.25rem" }}>
                        <div className="hint" style={{ fontSize: "0.78em" }}>Сомнения робота:</div>
                        {doubtClaims.map((cl) => {
                          const m = marks[cl.id];
                          return (
                            <div key={cl.id} style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "0.35rem", margin: "0.15rem 0", fontSize: "0.88em" }}>
                              <span className={m === "true" ? "error" : "hint"}>
                                ⚠ {cl.text}{" "}
                                <span className="hint" style={{ fontSize: "0.85em" }}>[{CLAIM_KIND_LABEL[cl.kind] ?? cl.kind}]</span>
                              </span>
                              {!c.partial && (
                                <span style={{ whiteSpace: "nowrap" }}>
                                  <button
                                    type="button"
                                    className={m === "true" ? undefined : "ghost"}
                                    style={{ padding: "0.05rem 0.35rem", fontSize: "0.8em" }}
                                    title="Сомнение справедливо (это действительно минус)"
                                    onClick={() => toggleClaimMark(c, cl, "true")}
                                  >✓</button>{" "}
                                  <button
                                    type="button"
                                    className={m === "false" ? undefined : "ghost"}
                                    style={{ padding: "0.05rem 0.35rem", fontSize: "0.8em" }}
                                    title="Сомнение напрасно"
                                    onClick={() => toggleClaimMark(c, cl, "false")}
                                  >✗</button>
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {!c.partial && (
                      <div style={{ marginTop: "0.25rem", display: "flex", flexWrap: "wrap", gap: "0.25rem", alignItems: "center" }}>
                        <button
                          type="button"
                          className={sat ? undefined : "ghost"}
                          style={{ padding: "0.1rem 0.45rem", fontSize: "0.78em" }}
                          title="Тема хорошая, но похожих новостей сейчас слишком много: временно приглушить похожие истории на 3 недели, не портя профиль вкуса"
                          onClick={() => quickNoReason(c, "saturated")}
                        >
                          {sat ? "✓ Уже была такая тема" : "Уже была такая тема"}
                        </button>
                        <input
                          style={{ fontSize: "0.8em", padding: "0.1rem 0.35rem", flex: 1, minWidth: "8rem" }}
                          placeholder="+ своя причина (Enter)"
                          value={noteVal}
                          onChange={(e) => setCustomNotes((p) => ({ ...p, [c.story_key]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && (v === "yes" || v === "no" || askWhyNo[c.story_key])) {
                              void sendJudge(c, v === "yes" ? "yes" : "no", undefined, undefined, null, (e.target as HTMLInputElement).value);
                            }
                          }}
                        />
                      </div>
                    )}
                    {askWhyNo[c.story_key] && (
                      <div className="block" style={{ marginTop: "0.35rem", padding: "0.4rem 0.55rem", fontSize: "0.83em" }}>
                        <div><b>Где робот ошибся?</b> <span className="hint">(отметьте ✗ у довода выше или выберите в 1 клик):</span></div>
                        <div style={{ marginTop: "0.25rem", display: "flex", flexWrap: "wrap", gap: "0.25rem" }}>
                          <button type="button" className="ghost" style={{ padding: "0.1rem 0.45rem", fontSize: "0.9em" }} onClick={() => quickNoReason(c, "saturated")}>
                            Уже была такая тема
                          </button>
                          <button type="button" className="ghost" style={{ padding: "0.1rem 0.45rem", fontSize: "0.9em" }} onClick={() => quickNoReason(c, "not_arch")}>
                            Не для архитектора / узкотехнично
                          </button>
                          <button type="button" className="ghost" style={{ padding: "0.1rem 0.45rem", fontSize: "0.9em" }} onClick={() => quickNoReason(c, "weak_arch")}>
                            Слабая архитектура / рядовое
                          </button>
                          <button type="button" className="ghost" style={{ padding: "0.1rem 0.45rem", fontSize: "0.9em" }} onClick={() => quickNoReason(c, "stale")}>
                            Старое / неактуально
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                  <td>{!c.partial && <>
                    <PositiveReason title={c.title_ru} reasons={VALUE_REASONS[newsCategory(c)]} initialNote={noteVal} judged={v === "yes"} submit={reason => clickYes(c, reason)} />
                    {ov.judged_details?.[c.story_key]?.claims?.filter(cl => cl.id.startsWith("editor_")).map(cl => <p className="hint" key={cl.id}>{cl.text}</p>)}
                    <button type="button" className={v === "no" ? undefined : "ghost"} onClick={() => clickNo(c)}>Нет</button>
                  </>}</td>
                  <td>{!c.partial && (inStack.has(c.story_key) ? <span className="hint">в стеке</span>
                    : <Link to="/robot/selection">К выбору новости</Link>)}
                    {rowNote[c.story_key] && <div className="error">{rowNote[c.story_key]}</div>}</td>
                  <td><Publication storyKey={c.story_key} ov={ov} />{!c.partial && <Link to={`/entity-intake/new?story=${encodeURIComponent(c.story_key)}`}>В каталог</Link>}</td>
                </tr></Fragment>
              );
            })}
          </tbody>
        </table>
      )}
      {pager}
      <details className="robot-prepared">
        <summary>Тексты, подготовленные в выбранном прогоне ({run.news.length})</summary>
      <h2>Переведено заранее</h2>
      <p className="hint">Лучшие истории прогона робот переводит сам; остальные — после «В стек». Готовая новость открывается по заголовку в таблице.</p>
      {run.news.length === 0 && <p className="hint">{run.running ? "Тексты появятся по мере готовности." : "В этом прогоне текстов нет."}</p>}
      {run.news.map((s) => {
        const n = s.news ?? {}, img = n.images?.[0];
        const cand = run.candidates.find((c) => c.story_key === s.candidate.story_key);
        return (
          <details className="block" key={s.candidate.story_key}>
            <summary><b>{n.title ?? s.candidate.story_key}</b> <span className="hint">· оценка {s.candidate.final}
              {s.issues.length ? ` · замечаний ${s.issues.length}` : ""}</span></summary>
            {img && <figure><img src={img.url} alt="" loading="lazy" style={{ maxWidth: "100%" }} /><figcaption className="hint">{img.caption}</figcaption></figure>}
            <p><b>{n.lead}</b></p>
            {n.paragraphs?.map((p, i) => <p key={i}>{p}</p>)}
            {n.more && <p className="hint">{n.more}</p>}
            {[...s.issues, ...s.warnings].map((x, i) => <p className="error" key={i}>{x}</p>)}
            <p>{inStack.has(s.candidate.story_key) ? <span className="hint">в стеке</span>
              : cand && <Link to="/robot/selection">К выбору новости</Link>}</p>
          </details>
        );
      })}
      </details>
    </>
  );
}

/**
 * «Заказать новость» (Р-104): тема, раздел, ссылки и текст, указание — робот пишет новость-обзор
 * по ссылкам редактора; дальше обычный путь: превью, перегенерация, «В стек», слот, публикация.
 */
function Orders({ ov, act }: { ov: RobotOverview; act: Act }) {
  const [form, setForm] = useState({ topic: "", section: "neurogeneration", input: "", note: "", position: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const inStack = new Set(ov.queue.items.map((i) => i.story_key));
  // Заказ в стеке или вышедший живёт в разделе «Стек»; удалённый — убран редактором (2026-10-12).
  const [gone, setGone] = useState<Set<string>>(new Set());
  const dismiss = async (key: string) => {
    if (!window.confirm("Убрать заказ из списка? В стек он уже не попадёт.")) return;
    try {
      await api.robotOrderDismiss(key);
      setGone((g) => new Set(g).add(key));
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const done = Object.entries(ov.prepared).filter(([key, p]) => p.order && !p.dismissed && p.publication !== "вышла"
    && !inStack.has(key) && !gone.has(key)).sort((a, b) =>
    String(b[1].order?.at ?? "").localeCompare(String(a[1].order?.at ?? "")));
  const send = async () => {
    if (!form.topic.trim()) return setMsg("Нужна тема: о чём новость");
    if (!/https?:\/\/\S+/.test(form.input)) return setMsg("Нужна хотя бы одна ссылка — робот пишет по источникам");
    try {
      await api.robotOrder(form);
      setMsg("Заказ передан роботу: он возьмёт его в течение минуты, перевод занимает около минуты.");
      setForm({ ...form, topic: "", input: "", note: "", position: "" });
      await act(async () => {});
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <>
      <h2>Заказать новость</h2>
      <div className="block">
        <p className="hint">
          О чём робот не писал — сервис, программа, событие. Робот не ищет в интернете: он откроет ваши ссылки
          (первая — главный источник), возьмёт оттуда факты и фото и напишет новость по тем же правилам.
        </p>
        <div className="row">
          <input style={{ flex: 3 }} placeholder="Тема: сервис FORMAS.AI для архитекторов" value={form.topic}
            onChange={(e) => setForm({ ...form, topic: e.target.value })} />
          <select value={form.section} onChange={(e) => setForm({ ...form, section: e.target.value })}>
            <option value="architecture">Архитектура</option>
            <option value="neurogeneration">Нейрогенерация</option>
            <option value="software">Архитектурное ПО</option>
          </select>
        </div>
        <textarea rows={4} style={{ width: "100%" }} value={form.input} onChange={(e) => setForm({ ...form, input: e.target.value })}
          placeholder={"https://formas.ai — ссылки, каждая с новой строки\nили текст: факты, цены, что важно"} />
        <input style={{ width: "100%" }} placeholder="Что важно в новости (необязательно)" value={form.note}
          onChange={(e) => setForm({ ...form, note: e.target.value })} />
        <textarea rows={3} style={{ width: "100%" }} value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })}
          placeholder={"Позиция редакции (необязательно): ваше мнение о событии.\nВыйдет отдельным абзацем «Мнение редакции» после текста; робот только вычитает его, смысл не меняет"} />
        <p><button type="button" onClick={send}>Заказать</button> {msg && <span className="hint">{msg}</span>}</p>
      </div>
      {((ov.orders_pending ?? []).length > 0 || done.length > 0) && (
        <table className="grid-table">
          <thead><tr><th>Заказ</th><th>Раздел</th><th>Состояние</th><th>Стек</th><th /></tr></thead>
          <tbody>
            {(ov.orders_pending ?? []).map((o) => (
              <tr key={o.story_key}><td>{o.topic}</td><td>{TOPIC[o.section] ?? o.section}</td>
                <td className="hint">ждёт робота</td><td /><td /></tr>
            ))}
            {done.map(([key, p]) => (
              <tr key={key}>
                <td>{p.status === "готово" ? <Link to={`/robot/preview/${key}`}><b>{p.title || p.order?.topic}</b></Link> : p.order?.topic}
                  <br /><span className="hint">{p.order?.topic}{p.order?.by ? ` · ${p.order.by}` : ""}</span></td>
                <td>{TOPIC[p.order?.section ?? ""] ?? p.order?.section}</td>
                <td className={p.status === "ошибка" ? "error" : "hint"}>{p.status === "ошибка" ? `ошибка: ${p.error}` : p.status}
                  {p.status === "ошибка" && <Retry storyKey={key} />}</td>
                <td>{p.status === "готово" && <Link to="/robot/selection">К выбору новости</Link>}</td>
                <td>{["готово", "ошибка"].includes(p.status) && <button type="button" className="ghost" onClick={() => dismiss(key)}>Удалить</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/**
 * Свежесть истории: когда впервые опубликована, сколько ей дней сегодня и сколько баллов
 * робот снял за давность в день прогона. У прежних прогонов дата — самая ранняя из изданий.
 */
function Freshness({ c }: { c: RobotStory }) {
  const dates = c.sources.map((s) => s.date).filter((d): d is string => Boolean(d)).sort();
  const first = c.republished_from ?? c.first_date ?? dates[0];
  if (!first) return <span className="hint">—</span>;
  const days = Math.max(0, Math.floor((Date.now() - new Date(`${first}T00:00:00Z`).getTime()) / 86400000));
  const day = new Date(`${first}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  return (
    <>
      <span className={days > 4 ? "error" : undefined}>{days === 0 ? "сегодня" : days === 1 ? "вчера" : `${days} дн.`}</span>
      <br /><span className="hint">{day}{c.republished_from ? " · перепечатка" : ""}{c.stale ? ` · −${c.stale}` : ""}</span>
    </>
  );
}

/**
 * Повторимость и связанность — то, что посчитано по векторам (Р-115): сколько повторов истории
 * склеено с ней и наибольшее сходство с записью сайта. «—» у связи: с сайтом история не сверялась.
 */
function Similarity({ c }: { c: RobotStory }) {
  const repeats = c.repeats?.length ?? 0;
  const hits = [...(c.site?.news ? [c.site.news] : []), ...(c.site?.related ?? [])];
  const best = hits.reduce<RobotSiteHit | null>((m, h) => (!m || h.similarity > m.similarity ? h : m), null);
  return (
    <div className="hint">
      <span title="Повторимость: сколько раз историю повторили другие издания и прогоны">
        / повт. {repeats ? <b>{repeats}</b> : 0}</span>
      <br />
      <span title={best ? `Связанность: ближе всего на сайте — ${best.title} (${best.type_title})`
        : c.site ? "Связанность: близких записей на сайте нет" : "Связанность: с сайтом не сверялась (оценка ниже 40)"}>
        / связь {best ? <b className={c.site?.news ? "error" : undefined}>{Math.round(best.similarity * 100)}%</b> : c.site ? "нет" : "—"}</span>
    </div>
  );
}

/** Запись сайта, близкая к истории (Р-115): название, тип и сходство по смыслу. */
function SiteHit({ hit }: { hit: RobotSiteHit }) {
  return (
    <>
      <a href={`/entities/${hit.id}`} target="_blank" rel="noreferrer">{hit.title}</a>
      {" "}<span className="hint">({hit.type_title}{hit.status === "draft" ? ", черновик" : ""}, {Math.round(hit.similarity * 100)}%)</span>
    </>
  );
}

/** «Повторить» у новости с ошибкой: робот берёт запрос в течение минуты. */
function Retry({ storyKey }: { storyKey: string }) {
  const [state, setState] = useState<string | null>(null);
  if (state) return <span className="hint"> {state}</span>;
  return (
    <button type="button" className="ghost" onClick={async () => {
      try {
        await api.robotRetry(storyKey);
        setState("передано роботу — возьмёт в течение минуты");
      } catch (e) {
        setState((e as Error).message);
      }
    }}>Повторить</button>
  );
}

/**
 * Колонка «Публикация» (Р-97): после «В стек» робот переводит и готовит новость;
 * когда готово — слот выхода, а заголовок ведёт к превью.
 */
function Publication({ storyKey, ov, slot = true }: { storyKey: string; ov: RobotOverview; slot?: boolean }) {
  const q = ov.queue.items.find((i) => i.story_key === storyKey);
  if (!q) return null;
  const p = ov.prepared[storyKey];
  const day = new Date(`${q.date}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  const place = slot ? `${day}, ${q.time} · ` : "";
  if (!p || p.status === "новый" || p.status === "ждёт") return <span className="hint">{place}ждёт перевода</span>;
  if (p.status === "переводится") return <span className="hint">{place}переводится…</span>;
  if (p.status === "переделывается") return <span className="hint">{place}переделывается…</span>;
  if (p.status === "ошибка") return <span className="error">{place}ошибка: {p.error} <Retry storyKey={storyKey} /></span>;
  const issues = p.issues ?? [];
  return (
    <span className="robot-pub">
      {slot && <span className="hint">{place.replace(/ · $/, "")}</span>}
      <Link to={`/robot/preview/${storyKey}`}>готово — превью</Link>
      {issues.length > 0 && (
        <span className="robot-issues" tabIndex={0}>
          замечаний: {issues.length}
          <span className="robot-issues-pop" role="tooltip">
            {issues.map((x, i) => <span key={i}>{x}</span>)}
            <Link to={`/robot/preview/${storyKey}`}>Перегенерировать →</Link>
          </span>
        </span>
      )}
    </span>
  );
}

const COVER_MODELS: [string, string][] = [
  ["google/gemini-3-pro-image-preview", "Gemini 3 Pro Image (Nano Banana Pro)"],
  ["google/gemini-3.1-flash-image", "Gemini 3.1 Flash Image — быстрее"],
  ["black-forest-labs/flux.2-pro", "FLUX.2 Pro"],
  ["openai/gpt-image-1.5", "GPT Image 1.5"],
];

/**
 * Картинка варианта обложки — маршрут только для su, грузим с токеном.
 * Щелчок — во весь экран (закрыть: щелчок или Esc), 2026-10-05.
 */
function CoverImage({ file, caption }: { file: string; caption?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    api.robotCoverImage(file).then((u) => { url = u; setSrc(u); }).catch(() => setSrc(null));
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [file]);
  useEffect(() => {
    if (!full) return;
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") setFull(false); };
    globalThis.addEventListener("keydown", close);
    return () => globalThis.removeEventListener("keydown", close);
  }, [full]);
  if (!src) return <p className="hint">загружаем…</p>;
  return (
    <>
      <img src={src} alt="" title="Открыть во весь экран" style={{ width: "100%", display: "block", cursor: "zoom-in" }}
        onClick={() => setFull(true)} />
      {full && (
        <div className="robot-lightbox" role="dialog" aria-label="Обложка во весь экран" onClick={() => setFull(false)}>
          <img src={src} alt="" />
          {caption && <p>{caption}</p>}
        </div>
      )}
    </>
  );
}

/**
 * «Создать обложку» (Р-107): LLM готовит промпт в стиле графики Анненкова к «Двенадцати» Блока,
 * редактор правит, генерация через Polza.AI, «Поставить обложкой» — первой иллюстрацией новости.
 * Для новостей о зданиях обложки не генерируются — там свои снимки.
 */
function CoverBlock({ storyKey, rec, onSent }: { storyKey: string; rec: RobotPreparedFull; onSent: () => void }) {
  const cover = rec.cover ?? {};
  const [promptText, setPromptText] = useState(cover.prompt ?? "");
  const [model, setModel] = useState(cover.model ?? COVER_MODELS[0][0]);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (cover.prompt) setPromptText(cover.prompt); }, [cover.prompt]);
  // Круг художников (Р-108): выбор при заказе — художник или вся группа («выберет LLM»).
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof api.robotCoverStyles>>["groups"]>([]);
  const [style, setStyle] = useState("group:montage");
  useEffect(() => { api.robotCoverStyles().then((r) => setGroups(r.groups)).catch(() => {}); }, []);
  const styleInfo = groups.flatMap((g) => g.artists.map((a) => ({ ...a, group: g.title }))).find((a) => a.key === style);
  const styleGroup = groups.find((g) => `group:${g.key}` === style);
  const stylePicker = (
    <div className="row">
      <label className="hint">Стиль</label>
      <select value={style} onChange={(e) => setStyle(e.target.value)}>
        {groups.map((g) => (
          <optgroup key={g.key} label={`${g.title} — ${g.task ?? ""}`}>
            <option value={`group:${g.key}`}>{g.title}: выберет LLM по новости</option>
            {g.artists.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}
          </optgroup>
        ))}
      </select>
      <span className="hint">
        {styleInfo ? `${styleInfo.years ?? ""} · ${styleInfo.take ?? ""}` : styleGroup ? `${styleGroup.artists.map((a) => a.name).join(", ")}` : ""}
      </span>
    </div>
  );
  // Работа идёт, пока запрос в очереди у робота или робот над ним работает; состояние — с сервера,
  // поэтому переживает обновление страницы (2026-10-05).
  const working = cover.status === "промпт готовится" || cover.status === "генерируется";
  const busy = Boolean(cover.pending) || working;
  const since = cover.pending?.at ?? (working ? cover.started_at : undefined);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const elapsed = since ? Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 1000)) : 0;
  void tick;
  const phase = cover.pending
    ? (cover.pending.action === "upload" ? "в очереди у робота — ставим загруженный файл обложкой" : cover.pending.action === "generate" ? "в очереди у робота — затем модель рисует" : cover.pending.action === "apply"
      ? "в очереди у робота — ставим обложкой" : "в очереди у робота — затем LLM пишет промпт")
    : cover.status === "генерируется" ? "модель рисует" : "LLM пишет промпт";
  const expected = cover.pending?.action === "generate" || cover.status === "генерируется" ? "обычно 1–3 минуты" : "обычно 1–2 минуты";
  const send = async (body: Parameters<typeof api.robotCover>[0], _note: string) => {
    try {
      await api.robotCover(body);
      setMsg(null);
      onSent();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  // Готовая обложка из файла (2026-10-12): файл, подпись, автор — и сразу обложкой.
  const [upload, setUpload] = useState<{ file: File | null; caption: string; author: string; source_url: string }>(
    { file: null, caption: "", author: "", source_url: "" });
  const sendFile = async () => {
    if (!upload.file) return setMsg("Выберите файл обложки — PNG или JPEG");
    const form = new FormData();
    form.set("story_key", storyKey);
    form.set("file", upload.file);
    form.set("caption", upload.caption);
    form.set("author", upload.author);
    form.set("source_url", upload.source_url);
    try {
      await api.robotCoverUpload(form);
      setMsg(null);
      setUpload({ file: null, caption: "", author: "", source_url: "" });
      onSent();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <div className="block">
      <h3>Обложка</h3>
      <p className="hint">
        Для новостей без своих снимков — конференция, вебинар, сервис, событие. Иллюстрации продолжают вёрстку 1920-х:
        выберите художника или группу (тогда художника подберёт LLM). Наш красный — во всех стилях.
        Подпись: «Иллюстрация создана ИИ для Вх²».
      </p>
      {busy && (
        <p className="notice">
          {phase} · идёт {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")} ({expected}) — страница обновится сама
        </p>
      )}
      {!busy && cover.status && <p className={cover.status === "ошибка" ? "error" : "hint"}>
        Состояние: {cover.status}{cover.error ? ` — ${cover.error}` : ""}</p>}
      {!cover.prompt && !busy && (
        <>
          {stylePicker}
          <button type="button" onClick={() => send({ story_key: storyKey, action: "draft", style },
            "LLM готовит промпт — он появится здесь в течение минуты.")}>Создать обложку</button>
        </>
      )}
      {cover.prompt && (
        <>
          {cover.idea_ru && <p><b>Идея:</b> {cover.idea_ru}</p>}
          {cover.style_name && <p className="hint">Стиль: {cover.style_name}</p>}
          <label className="hint">Промпт для модели (можно править)</label>
          <textarea rows={6} style={{ width: "100%" }} value={promptText} onChange={(e) => setPromptText(e.target.value)} />
          <div className="row">
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              {COVER_MODELS.map(([code, title]) => <option key={code} value={code}>{title}</option>)}
            </select>
            <button type="button" disabled={busy} onClick={() => send({ story_key: storyKey, action: "generate", prompt: promptText, model },
              "Отправлено в генерацию — вариант появится здесь через минуту-две.")}>
              {(cover.variants ?? []).length ? "Ещё вариант" : "Сгенерировать"}
            </button>
          </div>
          {stylePicker}
          <button type="button" className="ghost" disabled={busy} onClick={() => send({ story_key: storyKey, action: "draft", style },
            "LLM готовит новый промпт.")}>Новый промпт в этом стиле</button>
        </>
      )}
      <details open={!cover.prompt}>
        <summary>Загрузить готовую обложку из файла</summary>
        <p className="hint">PNG или JPEG до 15 МБ. Файл сразу встанет обложкой — первой иллюстрацией новости.</p>
        <div className="row">
          <input key={upload.file ? "has" : "none"} type="file" accept="image/png,image/jpeg"
            onChange={(e) => setUpload({ ...upload, file: e.target.files?.[0] ?? null })} />
          {upload.file && <span className="hint">{upload.file.name}</span>}
        </div>
        <input style={{ width: "100%" }} placeholder="Подпись: что на картинке" value={upload.caption}
          onChange={(e) => setUpload({ ...upload, caption: e.target.value })} />
        <div className="row">
          <input style={{ flex: 1 }} placeholder="Автор или правообладатель" value={upload.author}
            onChange={(e) => setUpload({ ...upload, author: e.target.value })} />
          <input style={{ flex: 1 }} placeholder="Адрес источника (необязательно)" value={upload.source_url}
            onChange={(e) => setUpload({ ...upload, source_url: e.target.value })} />
        </div>
        <button type="button" disabled={busy || !upload.file} onClick={sendFile}>Загрузить обложку</button>
      </details>
      {(cover.variants ?? []).length > 0 && (
        <div className="robot-covers">
          {(cover.variants ?? []).slice().reverse().map((v) => (
            <figure key={v.file} className={cover.chosen === v.file ? "chosen" : undefined}>
              <CoverImage file={v.file} caption={v.uploaded ? `файл редактора${v.caption ? ` · ${v.caption}` : ""}`
                : `${v.model.split("/").pop()} · ${v.prompt.slice(0, 220)}…`} />
              <figcaption className="hint">
                {v.uploaded ? `файл${v.author ? ` · ${v.author}` : " · без автора"}` : v.model.split("/").pop()} · {new Date(v.at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}
                {cover.chosen === v.file
                  ? <> · <b>обложка{cover.applied_at ? "" : " (встанет при создании записи)"}</b></>
                  : <> · <button type="button" className="ghost" onClick={() => send({ story_key: storyKey, action: "apply", file: v.file },
                    "Ставим обложкой — в течение минуты она станет первой иллюстрацией новости.")}>Поставить обложкой</button></>}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {msg && <p className="hint">{msg}</p>}
    </div>
  );
}

/** Превью подготовленной новости — так, как она выйдет на сайте. */
function Preview({ storyKey, ov }: { storyKey: string; ov: RobotOverview }) {
  const [rec, setRec] = useState<RobotPreparedFull | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const status = ov.prepared[storyKey]?.status;
  // Перезагружаем превью, когда робот закончил переделку (статус меняется в сводке раздела).
  useEffect(() => {
    api.robotPrepared(storyKey).then(setRec).catch((e) => setErr((e as Error).message));
  }, [storyKey, ov.prepared[storyKey]?.ready_at, ov.prepared[storyKey]?.cover?.status,
    ov.prepared[storyKey]?.cover?.pending?.at]);
  const regenerate = async () => {
    setSent("отправляем…");
    try {
      await api.robotRegenerate({ story_key: storyKey, input, note });
      setSent("Запрос передан роботу: он возьмёт его в течение минуты, превью обновится само.");
      setInput("");
      setNote("");
    } catch (e) {
      setSent((e as Error).message);
    }
  };
  const q = ov.queue.items.find((i) => i.story_key === storyKey);
  if (err) return <p className="error">{err}</p>;
  if (!rec) return <p className="notice">Загружаем превью…</p>;
  const n = rec.story?.news ?? {};
  const sources = rec.story?.candidate?.sources ?? [];
  const issues = [...(rec.story?.issues ?? []), ...(rec.story?.warnings ?? [])];
  return (
    <article className="robot-preview">
      <p className="hint">
        <Link to="/robot/news">← к отбору</Link>
        {q && ` · выход ${new Date(`${q.date}T12:00:00`).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}, ${q.time}`}
        {rec.ready_at && ` · подготовлено ${new Date(rec.ready_at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}`}
      </p>
      <h2>{n.title}</h2>
      {rec.entity_id ? <div className="block">
        <Link className="button" style={{ borderRadius: 0 }} to={`/entities/${rec.entity_id}/edit`}>Редактировать текст</Link>
        <p className="hint">Откроется редактор записи: можно дописать абзац и сохранить правки без перегенерации. Ниже показана версия робота; актуальный текст — в редакторе записи.</p>
      </div> : <p className="hint">Редактор текста станет доступен после создания черновика записи. <button type="button" className="ghost" onClick={() => api.robotPrepared(storyKey).then(setRec).catch(e => setErr(e.message))}>Проверить готовность черновика</button></p>}

      {q && rec.review_required && rec.publication !== "вышла" && <div className="block">
        <p>{rec.publication_error || (rec.sync_pending ? "Ожидается обновление черновика." : "Проверьте текст и иллюстрации в карточке записи перед выпуском.")}</p>
        <button type="button" onClick={() => api.robotPrepared(storyKey).then(setRec).catch(e => setErr(e.message))}>Обновить версию</button>
        {rec.review_revision_id && (!rec.sync_pending || rec.publication_error) && <button type="button" onClick={() =>
          api.robotQueue({action:"approve", story_key:storyKey, revision_id:rec.review_revision_id, generation_id:rec.generation_id, keep_manual:Boolean(rec.sync_pending)})
            .then(() => setSent("Редакция утверждена")).catch(e => setErr(e.message))}>{rec.sync_pending ? "Оставить и утвердить авторский черновик" : "Утвердить просмотренную редакцию"}</button>}
      </div>}
      {rec.cover?.chosen && (
        <figure>
          <div style={{ maxWidth: 720 }}><CoverImage file={rec.cover.chosen} caption="Обложка новости" /></div>
          <figcaption className="hint">Обложка: иллюстрация создана ИИ ({(rec.cover.variants ?? []).find((v) => v.file === rec.cover?.chosen)?.model.split("/").pop()}) для Вх²</figcaption>
        </figure>
      )}
      {n.images?.[0] && (
        <figure><img src={n.images[0].url} alt="" style={{ maxWidth: "100%" }} /><figcaption className="hint">{n.images[0].caption}</figcaption></figure>
      )}
      <p><b>{n.lead}</b></p>
      {n.paragraphs?.map((p, i) => <p key={i}>{p}</p>)}
      {n.opinion && <p><b>Мнение редакции.</b> {n.opinion}</p>}
      {n.images?.slice(1).map((im) => (
        <figure key={im.url}><img src={im.url} alt="" style={{ maxWidth: "100%" }} loading="lazy" /><figcaption className="hint">{im.caption}</figcaption></figure>
      ))}
      {n.more && <p className="hint">{n.more}</p>}
      <p className="hint">
        Первоисточник: {sources.map((src, i) => (
          <span key={src.url}>{i ? " · " : ""}<a href={src.url} target="_blank" rel="noreferrer">{src.source}{src.date ? `, ${src.date}` : ""}</a></span>
        ))}
        {(n.sources ?? []).filter((x) => x.url && !sources.some((src) => src.url === x.url)).map((x) => (
          <span key={x.url}> · <a href={x.url} target="_blank" rel="noreferrer">{x.title || x.url}</a></span>
        ))}
      </p>
      {n.mentions?.length ? <p className="hint">Упоминания: {n.mentions.map((m) => m.name).join(" · ")}</p> : null}
      {issues.length > 0 && (
        <div className="block">
          <h3>Замечания проверки</h3>
          {issues.map((x, i) => <p className="error" key={i}>{x}</p>)}
        </div>
      )}
      <CoverBlock storyKey={storyKey} rec={rec} onSent={() => api.robotPrepared(storyKey).then(setRec).catch(() => {})} />
      <div className="block">
        <h3>Переделать</h3>
        {status === "переделывается" || status === "переводится" ? (
          <p className="notice">Робот переделывает новость…</p>
        ) : (
          <>
            <p className="hint">
              Робот передаст LLM замечания проверки и ваше указание и напишет новость заново. Ссылки (каждая с новой строки)
              он откроет как дополнительные источники текста и фото; остальной текст возьмёт как материал от редактора.
            </p>
            <label className="hint">Добавить ссылку или текст</label>
            <textarea rows={5} style={{ width: "100%" }} value={input} onChange={(e) => setInput(e.target.value)}
              placeholder={"https://… — откуда взять медиа и текст\nили сам текст: факты, подписи, уточнения"} />
            <label className="hint">Что исправить (необязательно)</label>
            <input style={{ width: "100%" }} value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="Например: короче; без перечня проектов; фото с фасада" />
            <p><button type="button" onClick={regenerate}>Перегенерировать с учётом замечаний</button></p>
          </>
        )}
        {sent && <p className="hint">{sent}</p>}
        {rec.origin && <p className="hint">Эта версия: {rec.origin}{rec.ready_at ? `, ${new Date(rec.ready_at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}` : ""}.</p>}
      </div>
    </article>
  );
}

export type PlanEntity = {entity_uid:string; title:string; date:string; time:string; source:string};
export function Stack({ ov, act, entities = [] }: { ov: RobotOverview; act: Act; entities?: PlanEntity[] }) {
  const q = ov.queue;
  // В слоте может быть несколько новостей (2026-10-05).
  const bySlot: Record<string, typeof q.items> = {};
  for (const i of q.items) (bySlot[`${i.date} ${i.time}`] ??= []).push(i);
  const nowMsk = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
  const isOut = (k: string) => ov.prepared[k]?.publication === "вышла";
  const options = q.days.flatMap((d) => q.times.map((t) => `${d} ${t}`));
  const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("ru-RU", { weekday: "short", day: "numeric", month: "long" });
  const shown = q.days.filter((d, i) => i < 7 || q.items.some((it) => it.date === d) || entities.some(it => it.date === d));
  const later = q.items.filter((i) => !q.days.includes(i.date));
  // Перетаскивание — как у изображений записи (AttachedMedia): ручка «⠿», слот подсвечивается.
  // Сброс на занятый слот меняет новости местами — это делает сервер (POST /queue, move).
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // Бросить на слот — встать в слот рядом; бросить на новость — поменяться с ней местами.
  const drop = (slot: string, swapWith?: string) => {
    const key = dragged;
    setDragged(null);
    setOver(null);
    if (!key || (bySlot[slot] ?? []).some((i) => i.story_key === key && !swapWith)) return;
    const [date, time] = slot.split(" ");
    act(() => api.robotQueue({ action: "move", story_key: key, date, time, ...(swapWith ? { swap_with: swapWith } : {}) }));
  };
  return (
    <>
      <p className="hint">
        Слоты выхода — {q.times.join(", ")} по Москве. «В стек» в разделе «Новости» ставит историю в ближайший свободный слот;
        здесь её можно перетащить за «⠿»: на слот — встанет рядом с другими (в слоте может быть несколько новостей), на новость — поменяется с ней местами; выбрать слот из списка или снять. Вышедшие новости закреплены. Выпускать по стеку будет планировщик — пока это план.
      </p>
      <div className="robot-days">
        {shown.map((d) => (
          <div className="block" key={d}>
            <h3>{dayName(d)}</h3>
            {Array.from(new Set([...q.times, ...entities.filter(it => it.date === d).map(it => it.time)])).sort().map((t) => {
              const slot = `${d} ${t}`;
              const items = bySlot[slot] ?? [];
              const past = slot <= nowMsk;
              return (
                <div
                  className={`robot-slot${over === slot ? " drop-target" : ""}`}
                  key={t}
                  onDragOver={(event) => {
                    if (dragged === null || !q.times.includes(t)) return;
                    event.preventDefault();
                    setOver(slot);
                  }}
                  onDragLeave={() => setOver((current) => (current === slot ? null : current))}
                  onDrop={(event) => {
                    event.preventDefault();
                    drop(slot);
                  }}
                >
                  <span className="hint">{t}{past && " · время прошло — новость выйдет сразу"}</span>
                  {items.length === 0 && !entities.some(it => it.date === d && it.time === t) && <div className="hint">свободно</div>}
                  {entities.filter(it => it.date === d && it.time === t).map(it => <div className="robot-slot-item" key={it.entity_uid}><Link to={"/entities/"+it.entity_uid}>{it.title}</Link></div>)}
                  {items.map((it) => {
                    if(it.editor_order)return <div key={it.story_key} className="robot-slot-item"><Link to={"/robot/dossier/"+it.editor_order}>{it.title}</Link><div className="hint">{it.release?.data.status==="published"?"Вышла":"Просмотренная редакция"} · {it.by}</div></div>;
                    const out = isOut(it.story_key);
                    return (
                      <div key={it.story_key}
                        className={`robot-slot-item${dragged === it.story_key ? " dragging" : ""}`}
                        onDragOver={(event) => {
                          if (dragged === null || dragged === it.story_key || out) return;
                          event.preventDefault();
                          event.stopPropagation();
                          setOver(`${slot}|${it.story_key}`);
                        }}
                        onDrop={(event) => {
                          if (out) return;
                          event.preventDefault();
                          event.stopPropagation();
                          drop(slot, it.story_key);
                        }}
                        style={over === `${slot}|${it.story_key}` ? { outline: "1px dashed var(--accent)" } : undefined}
                      >
                        {!out && (
                          <span
                            className="drag-handle"
                            title="Перетащите: на слот — встанет рядом; на новость — поменяются местами"
                            draggable
                            onDragStart={(event) => {
                              setDragged(it.story_key);
                              event.dataTransfer.effectAllowed = "move";
                              event.dataTransfer.setData("text/plain", it.story_key);
                            }}
                            onDragEnd={() => {
                              setDragged(null);
                              setOver(null);
                            }}
                          >
                            ⠿
                          </span>
                        )}
                        <div>{ov.prepared[it.story_key]?.status === "готово"
                          ? <Link to={`/robot/preview/${it.story_key}`}>{ov.prepared[it.story_key].title || it.title}</Link> : it.title}</div>
                        <div><Publication storyKey={it.story_key} ov={ov} slot={false} />
                          {out ? <b> · вышла</b> : ov.prepared[it.story_key]?.status === "готово" &&
                            <> · <Link to={`/robot/preview/${it.story_key}`}>обложка</Link></>}</div>
                        <div className="hint">{TOPIC[it.topic ?? ""] ?? ""}{it.final != null ? ` · оценка ${it.final}` : ""}{it.by ? ` · ${it.by}` : ""}</div>
                        {!out && (
                          <>
                            <select value={`${d} ${t}`} onChange={(e) => {
                              const [date, time] = e.target.value.split(" ");
                              act(() => api.robotQueue({ action: "move", story_key: it.story_key, date, time }));
                            }}>
                              {options.map((o) => <option key={o}>{o}</option>)}
                            </select>{" "}
                            <button type="button" className="ghost" onClick={() => act(() => api.robotQueue({ action: "remove", story_key: it.story_key }))}>Снять</button>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {entities.filter(it => !q.days.includes(it.date)).map(it => <p key={it.entity_uid+it.date+it.time}>{it.date} {it.time} · <Link to={"/entities/"+it.entity_uid}>{it.title}</Link></p>)}
      {later.length > 0 && <p className="hint">Позже: {later.map((i) => `${i.date} ${i.time} — ${i.title}`).join("; ")}</p>}
    </>
  );
}

function Sites({ ov, run }: { ov: RobotOverview; run: RobotRunView | null }) {
  const thisRun = Object.fromEntries((run?.feeds ?? []).map((f) => [f.id, f]));
  const groups: [string, string][] = [["architecture", "Архитектура"], ["neurogeneration", "Нейрогенерация"], ["software", "Архитектурное ПО"]];
  const on = ov.sources.filter((s) => s.enabled).length;
  if (!ov.sources.length) return <p className="notice">Робот ещё не прислал список — он появится после первого прогона на сервере.</p>;
  return (
    <>
      <p className="hint">Включено {on} из {ov.sources.length}. Список — news-robot/sources.yaml и сайты, включённые из рекомендаций.</p>
      {groups.map(([code, title]) => {
        const g = ov.sources.filter((s) => (s.topics ?? [])[0] === code);
        return (
          <details key={code} open={code === "architecture"}>
            <summary><b>{title}</b> <span className="hint">{g.filter((s) => s.enabled).length} из {g.length}</span></summary>
            <table className="grid-table">
              <thead><tr><th>Сайт</th><th>Как читаем</th><th>Доверие</th><th>Этот прогон</th><th>Свежий</th><th>Состояние</th></tr></thead>
              <tbody>{g.map((s) => <SiteRow key={s.id} s={s} f={thisRun[s.id]} running={!!run?.running} />)}</tbody>
            </table>
          </details>
        );
      })}
    </>
  );
}

function SiteRow({ s, f, running }: { s: RobotSourceRow; f?: RobotRunView["feeds"][number]; running: boolean }) {
  const list = Array.isArray(s.list_url) ? s.list_url[0] : s.list_url;
  return (
    <tr style={s.enabled ? undefined : { opacity: 0.6 }}>
      <td><a href={s.site ?? s.feed ?? list ?? "#"} target="_blank" rel="noreferrer">{s.title}</a>
        <span className="hint"> {s.lang}{s.vendor ? " · производитель" : ""}{s.origin === "редактор" ? " · добавлен вами" : ""}</span></td>
      <td className="hint">{s.feed ? <a href={s.feed} target="_blank" rel="noreferrer">лента</a> : list ? "страница-список" : "—"}
        {Object.keys(s.filters ?? {}).length ? " · фильтр" : ""}</td>
      <td>{s.trust ?? "—"}</td>
      <td>{!s.enabled ? "—" : f ? (f.status.startsWith("ошибка") ? <span className="error">{f.status}</span> : <>{f.items} · новых <b>{f.new}</b></>)
        : running ? <span className="hint">ждёт</span> : "—"}</td>
      <td className="hint">{(s.last_item ?? "").slice(0, 10) || "—"}</td>
      <td className={s.fail_count ? "error" : "hint"}>
        {!s.enabled ? `выключен${s.note ? `: ${s.note}` : ""}` : s.fail_count ? `ошибка ×${s.fail_count}: ${s.last_error ?? ""}`
          : s.last_checked ? `прочитан ${when(s.last_checked)}` : "ещё не обходили"}
      </td>
    </tr>
  );
}

/**
 * Линия «Резонанс» (Р-118, Р-119): по маркерам истории робот ищет, кто о ней написал, сам открывает
 * каждую страницу и сводит оттенки — сырьё для разбора и мнения редакции, а не готовая новость.
 */
function Resonance() {
  const [data, setData] = useState<RobotResonance | null>(null);
  const [form, setForm] = useState({ title: "", markers: "", story_key: "" });
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.robotResonance().then(setData).catch((e) => setMsg((e as Error).message));
  const busy = !!data && (data.pending.length > 0 || data.cards.some((c) => c.status === "идёт"
    && (!c.searched_at || (c.reach?.unchecked ?? 0) > 0)));
  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (!busy) return;
    const t = window.setInterval(load, 5000);
    return () => window.clearInterval(t);
  }, [busy]);
  const send = async (body: Parameters<typeof api.robotResonanceSend>[0], done: string) => {
    try {
      await api.robotResonanceSend(body);
      setMsg(done);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const open = () => send({ action: "open", ...form }, "Карточка передана роботу: поиск начнётся в течение минуты.")
    .then(() => setForm({ title: "", markers: "", story_key: "" }));
  return (
    <>
      <p className="hint">
        Кто ещё написал об истории и что к ней добавил. Робот спрашивает поисковые модели по маркерам, сам открывает
        каждую найденную страницу (адрес и дата из поиска — заявка, а не факт) и сводит оттенки. Карточка обновляется
        раз в сутки в течение недели. Это сырьё для разбора и мнения редакции.
      </p>
      <div className="block">
        <h3>Открыть карточку истории</h3>
        <input style={{ width: "100%" }} placeholder="История: открытые аналоги программ Adobe, написанные ИИ" value={form.title}
          onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <input style={{ width: "100%" }} placeholder="Маркеры через запятую — названия и имена: ArtCraft, PhotoCraft, Brandon Thomas" value={form.markers}
          onChange={(e) => setForm({ ...form, markers: e.target.value })} />
        <input style={{ width: "100%" }} placeholder="Ключ нашей новости об этом (необязательно) — оттенки посчитаются от неё" value={form.story_key}
          onChange={(e) => setForm({ ...form, story_key: e.target.value.trim() })} />
        <p><button type="button" onClick={open}>Искать круг</button> {msg && <span className="hint">{msg}</span>}</p>
      </div>
      {data?.pending.map((p) => <p className="notice" key={p.key + p.action}>Ждёт робота: {p.title ?? p.key} ({p.action})</p>)}
      {data && data.cards.length === 0 && data.pending.length === 0 && <p className="notice">Карточек пока нет.</p>}
      {data?.cards.map((c) => <ResonanceCard key={c.key} c={c} send={send} />)}
      {data && data.outlets.length > 0 && (
        <div className="block">
          <h3>Издания круга</h3>
          <p className="hint">Издание, встретившееся в двух историях и не входящее в обход, робот предлагает в разделе «Источники».</p>
          <table className="table">
            <thead><tr><th>Издание</th><th>Историй</th><th>В обходе</th></tr></thead>
            <tbody>
              {data.outlets.map((o) => (
                <tr key={o.domain}><td>{o.outlet} <span className="hint">{o.domain}</span></td><td>{o.stories.length}</td>
                  <td>{o.in_sources ? "да" : data.proposed.includes(o.domain) ? "предложено" : "нет"}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function ResonanceCard({ c, send }: {
  c: RobotResonanceCard;
  send: (body: Parameters<typeof api.robotResonanceSend>[0], done: string) => Promise<void>;
}) {
  const ok = c.publications.filter((p) => p.check === "открыта")
    .sort((a, b) => String(a.date ?? a.claimed_date ?? "9").localeCompare(String(b.date ?? b.claimed_date ?? "9")));
  const rest = c.publications.filter((p) => p.check !== "открыта");
  const cost = c.searches.reduce((sum, s) => sum + Number(s.cost_rub ?? 0), 0);
  const days = Object.entries(c.reach?.by_day ?? {});
  const top = Math.max(1, ...days.map(([, n]) => n));
  return (
    <div className="block">
      <h3>{c.title}</h3>
      <p className="hint">
        {c.markers.join(" · ")} · {c.status} · открыта {when(c.opened_at)}
        {c.searched_at ? " · поиск " + when(c.searched_at) : " · поиск ещё не шёл"}
        {cost > 0 ? " · потрачено " + cost.toFixed(2) + " ₽" : ""}
      </p>
      {c.reach && (
        <p>
          <b>{c.reach.outlets}</b> изданий{c.reach.langs.length ? " · языки: " + c.reach.langs.join(", ") : ""}
          {c.reach.unchecked ? " · проверяется ещё " + c.reach.unchecked : ""}
        </p>
      )}
      {days.length > 0 && (
        <table className="table"><tbody>
          {days.map(([day, n]) => (
            <tr key={day}><td style={{ width: 110 }}>{day}</td>
              <td><span style={{ display: "inline-block", height: 10, width: (n / top) * 60 + "%", background: "currentColor", opacity: 0.5 }} /> {n}</td></tr>
          ))}
        </tbody></table>
      )}
      {c.shades && (
        <>
          {c.shades.summary && <p>{c.shades.summary}</p>}
          <h4>Оттенки</h4>
          <ul>
            {c.shades.shades.map((s, i) => (
              <li key={i}><b>{s.theme}</b>{s.new ? " (у нас этого нет)" : ""}. {s.what} <span className="hint">— {s.outlets.join(", ")}</span></li>
            ))}
          </ul>
          {c.shades.questions.length > 0 && (
            <>
              <h4>Вопросы для мнения редакции</h4>
              <ul>{c.shades.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
            </>
          )}
        </>
      )}
      <details>
        <summary>Публикации: открыто {ok.length}, не подтверждено {rest.length}</summary>
        <table className="table">
          <thead><tr><th>Дата</th><th>Издание</th><th>Что добавило</th></tr></thead>
          <tbody>
            {ok.map((p) => (
              <tr key={p.url}>
                <td>{p.date ?? (p.claimed_date ? p.claimed_date + "?" : "—")}</td>
                <td><a href={p.url} target="_blank" rel="noreferrer">{p.outlet}</a>{p.lang ? <span className="hint"> {p.lang}</span> : null}</td>
                <td>{p.angle}<br /><span className="hint">{p.title}</span></td>
              </tr>
            ))}
            {rest.map((p) => (
              <tr key={p.url}>
                <td className="hint">{p.claimed_date ?? "—"}</td>
                <td><a href={p.url} target="_blank" rel="noreferrer">{p.outlet}</a></td>
                <td className="hint">{p.check}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">Дата с вопросом — из ответа поиска, на странице её не нашлось.</p>
      </details>
      <p>
        {c.status === "идёт"
          ? <><button type="button" className="ghost" onClick={() => send({ action: "refresh", key: c.key }, "Повторный поиск запрошен.")}>Искать ещё</button>{" "}
            <button type="button" className="ghost" onClick={() => send({ action: "close", key: c.key }, "Карточка закрыта.")}>Закрыть</button></>
          : <button type="button" className="ghost" onClick={() => send({ action: "refresh", key: c.key }, "Карточка открыта снова, поиск запрошен.")}>Открыть снова</button>}
      </p>
    </div>
  );
}

type SourceCategory = {id:string; short_title:string; color:string};
type RecommendationData = Pick<RobotOverview,"candidates"|"pending"> & {categories:SourceCategory[]};
export function SourceRecommendations() {
  const [data,setData] = useState<RecommendationData|null>(null);
  const [message,setMessage] = useState("");
  const reload = useCallback(async () => {
    const response = await request<{items:RobotOverview["candidates"];pending:RobotOverview["pending"];categories:SourceCategory[]}>("/news-robot/candidates");
    setData({candidates:response.items,pending:response.pending,categories:response.categories});
  },[]);
  useEffect(()=>{reload().catch(e=>setMessage(String(e)));},[reload]);
  const act:Act = async(fn,done)=>{
    try {await fn();setMessage(done || "Сохранено");await reload();}
    catch(e){setMessage(String(e));}
  };
  return <section className="robot"><h2>Предложения источников</h2>{message && <p role="status">{message}</p>}
    {data ? <Recs ov={data} act={act}/> : !message && <p>Загрузка предложений…</p>}</section>;
}

function SiteLink({url}:{url:string}) {
  return /^https?:\/\//i.test(url) ? <a href={url} target="_blank" rel="noopener noreferrer">{url}</a> : <>{url}</>;
}

function Recs({ ov, act }: { ov: RecommendationData; act: Act }) {
  const [proposal, setProposal] = useState({ url: "", note: "" });
  const [err, setErr] = useState<string | null>(null);
  const queued = new Set(ov.pending.filter((p) => p.action === "decide").map((p) => p.domain));
  const proposed = ov.pending.filter((p) => p.action === "propose");
  const open = ov.candidates.filter((c) => OPEN.has(c.status));
  const decided = ov.candidates.filter((c) => !OPEN.has(c.status));
  const decide = (domain: string, decision: "include" | "once" | "reject", category_uid?:string) =>
    act(() => api.robotInbox({ action: "decide", domain, decision, category_uid }), `Решение по ${domain} передано роботу — применится при следующем запуске.`);
  return (
    <>
      <p className="hint">
        Робот находит издания по ссылкам статей (первоисточники и другие издания), проверяет у них ленту, robots.txt
        и частоту, LLM оценивает, подходит ли сайт. Включаете вы.
      </p>
      <div className="block">
        <h3>Предложить сайт</h3>
        <div className="row">
          <input style={{ flex: 2 }} placeholder="https://archi.ru" value={proposal.url}
            onChange={(e) => { setProposal({ ...proposal, url: e.target.value }); setErr(null); }} />
          <input style={{ flex: 2 }} placeholder="Почему: где увидели, что там ценного" value={proposal.note}
            onChange={(e) => setProposal({ ...proposal, note: e.target.value })} />
          <button type="button" onClick={() => {
            if (!/^https?:\/\/\S+\.\S+/.test(proposal.url.trim())) return setErr("Нужен адрес сайта, например https://archi.ru");
            act(() => api.robotInbox({ action: "propose", url: proposal.url.trim(), note: proposal.note || undefined }),
              "Сайт передан роботу: он найдёт ленту, проверит robots.txt и оценит издание при следующем запуске.")
              .then(() => setProposal({ url: "", note: "" }));
          }}>Проверить</button>
        </div>
        {err && <p className="error">{err}</p>}
        {proposed.length > 0 && <p className="hint">Ждут проверки роботом: {proposed.map((p,i) => <span key={i}>{i>0 && ", "}<SiteLink url={p.url || ""}/></span>)}</p>}
      </div>
      <details><summary>Кандидаты на рассмотрение ({open.length})</summary>
      {open.length === 0 && <p className="notice">Рекомендаций, ждущих решения, нет.</p>}
      {open.map((c) => <RecCard key={c.domain} c={c} categories={ov.categories} queued={queued.has(c.domain)} queuedCategory={[...ov.pending].reverse().find(p=>p.action==="decide" && p.domain===c.domain)?.category_uid} decide={decide} />)}
      </details>
      {decided.length > 0 && (
        <details>
          <summary>Решённые ({decided.length})</summary>
          <table className="grid-table">
            <thead><tr><th>Сайт</th><th>Решение</th><th>Когда</th><th>Пояснение</th></tr></thead>
            <tbody>{decided.map((c) => (
              <tr key={c.domain}><td><SiteLink url={"https://"+c.domain}/></td><td>{c.status}</td><td>{when(c.decided_at)}</td><td>{c.decision_note}</td></tr>
            ))}</tbody>
          </table>
        </details>
      )}
    </>
  );
}

function RecCard({ c, queued, queuedCategory, decide, categories }: {
  c: RobotSourceCandidate; queued: boolean; queuedCategory?:string; categories:SourceCategory[]; decide: (d: string, x: "include" | "once" | "reject", category?:string) => void;
}) {
  const [category,setCategory]=useState("");
  const p = c.probe, a = c.assessment;
  const selected = categories.find(item=>item.id===(queued ? queuedCategory : category));
  const color = selected && /^#[a-f0-9]{6}$/i.test(selected.color) ? selected.color : undefined;
  return (
    <div className="block" style={color ? {borderInlineStart:"5px solid "+color} : undefined}>
      <div className="row">
        <h3 style={{ flex: 1 }}>{p?.title || c.domain} <span className="hint"><SiteLink url={"https://"+c.domain}/></span> {p?.feed && /^https?:\/\//i.test(p.feed) && (p.feed_format==="RSS" || p.feed_format==="Atom") &&
            <a href={p.feed} target="_blank" rel="noopener noreferrer"><img src={"/feed-"+p.feed_format.toLowerCase()+".svg"} width={54} height={22} alt={p.feed_format}/></a>}</h3>
        {queued ? <span className="hint">решение в очереди{selected && " · "+selected.short_title}</span> : <>
          <label>Категория сигналов <select style={color ? {borderBottom:"3px solid "+color} : undefined} value={category} onChange={e=>setCategory(e.target.value)}>
            <option value="">Выберите категорию</option>
            {categories.map(x=><option key={x.id} value={x.id}>{x.short_title}</option>)}
          </select></label>
          <button type="button" onClick={() => decide(c.domain, "include",category)} disabled={!category} title={category ? "Сохранить категорию и включить источник" : "Выберите категорию"}>Включить в сбор Находок</button>
          <button type="button" className="ghost" onClick={() => decide(c.domain, "once")}>Разово</button>
          <button type="button" className="ghost" onClick={() => decide(c.domain, "reject")}>Отклонить</button>
        </>}
      </div>
      <p className="hint">
        {c.proposed_by === "editor" ? `Предложили вы${c.note ? `: ${c.note}` : ""}`
          : `Ссылок из статей: ${c.count ?? 0} (${Object.entries(c.kinds ?? {}).map(([k, v]) => `${LINK_KIND[k] ?? k} ${v}`).join(", ")})`}
        {p ? ` · ${p.per_week ?? 0} в неделю · язык ${p.lang ?? "?"}${p.feed ? "" : " · сбор по ссылкам на публикации со страницы сайта"}` : " · робот ещё не проверял"}
      </p>
      <p className="hint">Проверен: {p?.checked_at ? when(p.checked_at) : "—"} · Следующий обход: после включения · Скачано страниц: {p?.downloaded ?? "—"} · Новых Находок: —</p>
      {a && <p>LLM: <b>{RECOMMEND[a.recommend ?? ""] ?? a.recommend}</b>
        {a.topics?.length ? ` · ${a.topics.map((t) => TOPIC[t] ?? t).join(", ")}` : ""}
        {a.trust !== undefined ? ` · доверие ${a.trust}` : ""} — {a.reason}</p>}
      {p?.samples?.length ? <ul className="hint">{p.samples.slice(0, 4).map((t) => <li key={t}>{t}</li>)}</ul> : null}
      {c.examples?.slice(0, 2).map((x) => (
        <p className="hint" key={x.url}>Ссылка: <a href={x.url} target="_blank" rel="noreferrer">{x.about || x.url}</a></p>
      ))}
    </div>
  );
}

function Learning({ learned }: { learned: RobotLearned | null }) {
  const a = learned?.adjustments;
  if (!a) {
    return (
      <p className="hint">
        Отмечайте истории в разделе «Редактор»: причину положительной оценки или «Нет» и проверяйте доводы робота (✓ / ✗). Когда наберётся 15 решений,
        робот пересчитает поправки ранжирования и через LLM обновит описание вашего вкуса.
      </p>
    );
  }
  const sign = (n: number) => (n > 0 ? `+${n}` : String(n));
  const cstats = a.claims;
  const claimRows = Object.entries(cstats?.by_kind ?? {});
  return (
    <>
      <p className="hint">
        Решений всего: {a.n_total ?? a.n} (по вкусу: {a.n}
        {cstats?.moment_only_count ? `, только по моменту «уже было / старое» без влияния на профиль вкуса: ${cstats.moment_only_count}` : ""})
        {" "}· выбрано в среднем {Math.round(a.base_rate * 100)}%
        {a.per_extra_source != null && ` · каждое следующее издание той же истории: ${sign(a.per_extra_source)} к оценке`}
      </p>
      {Object.keys(a.kind).length > 0 && (
        <p>Поправки по виду материала: {Object.entries(a.kind).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${KIND[k] ?? k} ${sign(v)}`).join(" · ")}</p>
      )}
      {cstats && (
        <div className="block" style={{ marginBottom: "0.75rem" }}>
          <h3>Доводы робота и насыщение тем</h3>
          <p className="hint">
            Историй с оценёнными доводами: <b>{cstats.judged_with_claims}</b>
            {" "}· активных насыщенных тем («уже была такая тема», штраф 21 день): <b>{cstats.saturated_active_count}</b>
          </p>
          {claimRows.some(([, r]) => r.total > 0) && (
            <table className="grid-table" style={{ marginTop: "0.4rem" }}>
              <thead>
                <tr><th>Вид довода</th><th>Кто пишет</th><th>Подтверждено (✓)</th><th>Опровергнуто (✗)</th><th>Точность</th></tr>
              </thead>
              <tbody>
                {claimRows.map(([k, r]) => (
                  <tr key={k}>
                    <td>{r.label}</td>
                    <td className="hint">{r.by === "robot" ? "робот (факты / векторы)" : "LLM (суть)"}</td>
                    <td>{r.confirmed}</td>
                    <td>{r.refuted}</td>
                    <td>{r.accuracy != null ? <b>{Math.round(r.accuracy * 100)}%</b> : <span className="hint">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {(cstats.saturated_active?.length ?? 0) > 0 && (
            <details style={{ marginTop: "0.4rem" }}>
              <summary className="hint">Сейчас приглушены как «уже была такая тема» ({cstats.saturated_active!.length})</summary>
              <ul className="hint">
                {cstats.saturated_active!.map((s) => (
                  <li key={s.story_key}>{s.title} ({s.at.slice(0, 10)})</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {learned?.profile_text && (
        <div className="block">
          <h3>Ваш вкус — так его видит LLM</h3>
          <p style={{ whiteSpace: "pre-line" }}>{learned.profile_text}</p>
        </div>
      )}
    </>
  );
}

/**
 * Наглядность отбора: полный промпт train (triage), промежуточная БД за 30 дней и переоценка базы новым промптом.
 */
function TrainPromptBox({ ov, act, defaultOpen = false }: { ov: RobotOverview; act: Act; defaultOpen?: boolean }) {
  const pv = ov.prompt_view;
  const rs = ov.retriage_status;
  const busy = Boolean(ov.retriage_queued || rs?.running);
  const [profileText, setProfileText] = useState(pv?.profile_text ?? ov.learned?.profile_text ?? "");
  const [template, setTemplate] = useState(pv?.template ?? "");
  const [mode, setMode] = useState<"unjudged" | "all">("unjudged");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (pv?.profile_text && !profileText) setProfileText(pv.profile_text);
    if (pv?.template && !template) setTemplate(pv.template);
  }, [pv?.profile_text, pv?.template]);

  const submit = async (opts: { recalibrate?: boolean; prompt_only?: boolean }) => {
    setMsg("отправляем запрос роботу…");
    try {
      await api.robotRetriage({
        profile_text: profileText.trim() || undefined,
        triage_template: template.trim() || undefined,
        mode,
        recalibrate: opts.recalibrate,
        prompt_only: opts.prompt_only,
      });
      setMsg(opts.prompt_only
        ? "Промпт передан роботу — обновится в течение минуты."
        : "Запрос передан роботу: он начнёт переоценку базы в течение минуты.");
      await act(async () => {});
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const pool = pv?.pool;
  return (
    <details className="block" open={defaultOpen || busy}>
      <summary>
        <b>Промпт отбора (train) и промежуточная база за 30 дней</b>
        {pool && (
          <span className="hint">
            {" "}· в БД за {pool.window_days} дн.: материалов {pool.items_count}, историй {pool.candidates_count}
            {pool.pruned_count ? `, удалено старше месяца ${pool.pruned_count}` : ""}
            {pool.last_retriage_at ? ` · переоценка ${when(pool.last_retriage_at)}` : ""}
          </span>
        )}
        {busy && <span style={{ color: "var(--accent)" }}> · идёт переоценка…</span>}
      </summary>
      {busy && (
        <p className="notice">
          <b>{rs?.running ? `${rs.stage ?? "Переоценка базы"}: ${rs.done ?? 0} / ${rs.total ?? "—"}` : "Запрос в очереди у робота (возьмёт в течение минуты)…"}</b>
        </p>
      )}
      {rs && !rs.running && rs.finished_at && (
        <p className="hint">
          Последняя операция ({when(rs.finished_at)}): {rs.error ? <span className="error">{rs.error}</span> : `${rs.stage ?? "готово"}, оценено материалов: ${rs.done ?? 0}, историй в пуле: ${rs.candidates ?? pool?.candidates_count ?? "—"}`}
        </p>
      )}
      <p className="hint">
        Собранные из лент новости хранятся в промежуточной базе 30 дней (материалы старше месяца удаляются автоматически).
        Вы можете прочитать полный промпт отбора (train), изменить профиль вкуса или шаблон промпта и переоценить базу новостей.
      </p>
      {pv?.full_prompt && (
        <details style={{ marginBottom: "0.75rem" }}>
          <summary><b>Прочитать полный промпт train целиком (как его получает LLM)</b></summary>
          <pre className="robot-log" style={{ whiteSpace: "pre-wrap", maxHeight: "28rem" }}>{pv.full_prompt}</pre>
        </details>
      )}
      <h4>Критерии по категориям (блок «{"{{profile}}"}»)</h4>
      <p className="hint">Общие правила действуют для всех; правила категории — только для неё. Изменения сохраняются кнопками ниже.</p>
      {splitProfile(profileText).map((part, index) => <details key={index} className="block">
        <summary><b>{part.title}</b></summary>
        <textarea aria-label={`Критерии: ${part.title}`} rows={6} style={{ width: "100%" }} value={part.body}
          onChange={e => { const sections = splitProfile(profileText); sections[index] = { ...part, body: e.target.value }; setProfileText(joinProfile(sections)); }} />
      </details>)}
      <details style={{ marginTop: "0.5rem", marginBottom: "0.75rem" }}>
        <summary className="hint">Шаблон системного промпта train (triage.md, содержит {"{{profile}}"} и {"{{examples}}"})</summary>
        {splitProfile(template).map((part, index) => <details key={index} className="block">
          <summary>{part.title}</summary>
          <textarea aria-label={`Раздел промпта: ${part.title}`} rows={8} style={{ width: "100%", fontFamily: "monospace" }} value={part.body}
            onChange={e => { const sections = splitProfile(template); sections[index] = { ...part, body: e.target.value }; setTemplate(joinProfile(sections)); }} />
        </details>)}
        {pv?.default_template && template !== pv.default_template && (
          <p><button type="button" className="ghost" onClick={() => setTemplate(pv.default_template!)}>Вернуть исходный шаблон промпта</button></p>
        )}
      </details>
      <p className="hint">
        <label>
          <input type="checkbox" checked={mode === "all"} onChange={(e) => setMode(e.target.checked ? "all" : "unjudged")} />{" "}
          переоценить все материалы за 30 дней (включая уже отмеченные вами «Да / Нет»; по умолчанию переоцениваются только непросмотренные)
        </label>
      </p>
      <p>
        <button type="button" disabled={busy} onClick={() => submit({ recalibrate: false, prompt_only: false })}>
          Сохранить промпт и переоценить базу
        </button>{" "}
        <button type="button" className="ghost" disabled={busy} onClick={() => submit({ recalibrate: true, prompt_only: false })}>
          Пересчитать профиль по решениям (+/−) и переоценить базу
        </button>{" "}
        <button type="button" className="ghost" disabled={busy} onClick={() => submit({ prompt_only: true })}>
          Только сохранить промпт
        </button>
        {msg && <span className="hint"> · {msg}</span>}
      </p>
    </details>
  );
}

/** Журнал прогона: пока прогон идёт, дочитывается каждые три секунды. */
function LogView({ runId, live }: { runId: string; live: boolean }) {
  const [lines, setLines] = useState<RobotLogLine[]>([]);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const box = useRef<HTMLPreElement>(null);

  useEffect(() => {
    let next = 0;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pull = async () => {
      try {
        const r = await api.robotLog(runId, next);
        if (!alive) return;
        next = r.next;
        if (r.items.length) setLines((old) => [...old, ...r.items].slice(-2000));
        if (r.running || r.items.length === 500) timer = setTimeout(pull, r.items.length === 500 ? 0 : 3000);
      } catch {
        if (alive && live) timer = setTimeout(pull, 10000);
      }
    };
    pull();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [runId, live]);

  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines]);

  const shown = onlyProblems ? lines.filter((l) => l.level === "warn" || l.level === "error") : lines;
  return (
    <>
      <label className="hint">
        <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> только предупреждения и ошибки
      </label>
      <pre ref={box} className="robot-log">
        {shown.slice(-400).map((l, i) => {
          const { ts, level, stage, msg, run_id: _run, ...rest } = l;
          const extra = Object.entries(rest).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(" ");
          return (
            <div key={i} className={level === "error" ? "error" : undefined} style={level === "warn" ? { color: "#8a5a00" } : undefined}>
              {(ts ?? "").slice(11, 19)} {STAGE[stage ?? ""] ?? stage}: {msg} <span className="hint">{extra}</span>
            </div>
          );
        })}
      </pre>
    </>
  );
}
