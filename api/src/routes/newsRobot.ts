/**
 * Страница работы робота новостей — только для `su` (WIKI/Новости — робот, цепочка и промпты).
 *
 * Робот — отдельный процесс на сервере (news-robot/, Python). Его папки
 * подключены к контейнеру API: прогоны и состояние — только для чтения,
 * ящик решений — для записи. API не меняет состояние робота: решение по
 * кандидату в источники или предложенный адрес ложится строкой в
 * inbox.jsonl, и робот применяет её при следующем запуске.
 */
import { paidSearch, searchReport, SearchBlocked } from "../lib/paidSearch.ts";
import { Hono } from "hono";
import { ApiError } from "../lib/errors.ts";
import { require as requirePermission } from "../lib/auth.ts";
import type { AppEnv } from "../lib/http.ts";

import { changeArchiveStatus } from "./entities.ts";
import { sql, transaction } from "../lib/db.ts";
import { loadIntake } from "./entityIntake.ts";
import { selection } from "./newsSelection.ts";
import { editor, recoverEditorQueue } from "./newsEditor.ts";
export const newsRobot = new Hono<AppEnv>();
import { signalRelations } from "./signalRelations.ts";
newsRobot.route("/signal-relations", signalRelations);
newsRobot.route("/selection", selection);
newsRobot.route("/editor", editor);

const ROOT = Deno.env.get("NEWS_ROBOT_DIR") ?? "/news-robot";
const RUN_ID = /^\d{8}-\d{6}$/;
const DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/;
const STORY = /^[a-z0-9][a-z0-9_-]{0,99}$/;

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await Deno.readTextFile(path)) as T;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  }
}

interface Summary {
  id: string;
  finished_at: string;
  since: string;
  status: string;
  llm_note: string | null;
  counts: Record<string, number>;
  source_candidates?: unknown[];
}

newsRobot.get("/runs", async (c) => {
  requirePermission(c.get("principal"), "su");
  const ids: string[] = [];
  try {
    for await (const entry of Deno.readDir(`${ROOT}/out`)) {
      if (entry.isDirectory && RUN_ID.test(entry.name)) ids.push(entry.name);
    }
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return c.json({ items: [], connected: false });
    throw e;
  }
  ids.sort().reverse();
  const items = [];
  for (const id of ids.slice(0, 40)) {
    const s = await readJson<Summary>(`${ROOT}/out/${id}/summary.json`);
    items.push(s
      ? { id, finished_at: s.finished_at, since: s.since, status: s.status, llm_note: s.llm_note, counts: s.counts }
      : { id, status: "идёт или прерван без итога" });
  }
  return c.json({ items, connected: true });
});

newsRobot.get("/runs/:id", async (c) => {
  requirePermission(c.get("principal"), "su");
  const id = c.req.param("id");
  if (!RUN_ID.test(id)) throw new ApiError("validation_failed", "Неверный номер прогона");
  const s = await readJson<Summary>(`${ROOT}/out/${id}/summary.json`);
  if (!s) throw new ApiError("not_found", "Итога прогона нет");
  return c.json(s);
});

/**
 * Журнал прогона с нужной строки и живое состояние: страница опрашивает его,
 * пока прогон идёт (итога summary.json ещё нет).
 */
newsRobot.get("/runs/:id/log", async (c) => {
  requirePermission(c.get("principal"), "su");
  const id = c.req.param("id");
  if (!RUN_ID.test(id)) throw new ApiError("validation_failed", "Неверный номер прогона");
  const from = Math.max(0, Number(c.req.query("from") ?? 0) || 0);
  let lines: string[] = [];
  try {
    lines = (await Deno.readTextFile(`${ROOT}/out/${id}/log.jsonl`)).split("\n").filter((l) => l.trim());
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const items = lines.slice(from, from + 500).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return { msg: l };
    }
  });
  const progress = await readJson<Record<string, unknown>>(`${ROOT}/out/${id}/progress.json`);
  let running = true;
  try {
    await Deno.stat(`${ROOT}/out/${id}/summary.json`);
    running = false;
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return c.json({ items, next: from + items.length, total: lines.length, progress, running });
});

/** Список источников: настройка и состояние обхода (снимок робота .state/sources.json). */
newsRobot.get("/sources", async (c) => {
  requirePermission(c.get("principal"), "su");
  const items = await readJson<unknown[]>(`${ROOT}/state/sources.json`);
  return c.json({ items: items ?? [], connected: items !== null });
});

/** Кандидаты в источники — из текущего состояния робота, а не из последнего прогона. */
newsRobot.get("/candidates", async (c) => {
  requirePermission(c.get("principal"), "su");
  const state = await readJson<{ candidates?: Record<string, unknown>; learned?: Record<string, unknown> }>(
    `${ROOT}/state/state.json`,
  );
  const pending: unknown[] = [];
  try {
    const text = await Deno.readTextFile(`${ROOT}/inbox/inbox.jsonl`);
    for (const line of text.split("\n")) if (line.trim()) pending.push(JSON.parse(line));
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const learned = state?.learned ?? null;
  const categories = await sql`select id, short_title, color from app.news_categories where is_active order by sort_order,id`;
  const history=await readJson<Record<string,{feed?:string;feed_format?:string;checked_at?:string}>>(ROOT+"/state/candidate-probes.json");
  const items=Object.entries(state?.candidates ?? {}).map(([domain,raw])=>{
    const candidate=raw as {probe?:{feed?:string;feed_format?:string;checked_at?:string}};
    const old=history?.[domain];
    if(!candidate.probe || !old)return candidate;
    return {...candidate,probe:{...candidate.probe,checked_at:candidate.probe.checked_at ?? old.checked_at,
      feed_format:candidate.probe.feed_format ?? (candidate.probe.feed===old.feed ? old.feed_format : undefined)}};
  });
  return c.json({ items, pending, learned, categories });
});

/** Решение по кандидату или предложенный адрес — в ящик робота. */
newsRobot.post("/source-schedule/:site", async c=>{
  const principal=requirePermission(c.get("principal"),"su");
  const site=c.req.param("site");
  const scope=await readJson<{sources:{site_uid:string;worker:string}[]}>(ROOT+"/state/source-scope.json");
  const channels=scope?.sources.filter(s=>s.site_uid===site) || [];
  if(!/^[a-f0-9-]{36}$/i.test(site) || !channels.length)throw new ApiError("not_found","Сайт отсутствует в области поиска.");
  const body=await c.req.json().catch(()=>null);
  const hours=body?.hours;
  if(![1,3,6,12,24,48,72,168,336,720].includes(hours) || hours<24 && channels.every(s=>s.worker==="daily"))
    throw new ApiError("validation_failed","Недоступный интервал обхода.");
  const dir=ROOT+"/inbox/source-schedules";
  await Deno.mkdir(dir,{recursive:true});
  const tmp=dir+"/"+crypto.randomUUID()+".tmp";
  const record={site_uid:site,hours,at:new Date().toISOString(),contributor_id:principal.contributorId};
  await Deno.writeTextFile(tmp,JSON.stringify(record));
  await Deno.rename(tmp,dir+"/"+site+".json");
  return c.json(record);
});

newsRobot.post("/story-commands", async c => {
  const principal = requirePermission(c.get("principal"), "edit");
  const b = await c.req.json();
  const uuid = (v:unknown) => typeof v==="string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
  const pair = ["merge","trend"].includes(b.action);
  if (!principal.contributorId || !uuid(b.story) || !Number.isSafeInteger(b.expected) ||
      !(pair || ["split","detach"].includes(b.action)) || !Array.isArray(b.members) ||
      !b.members.every(uuid) || (pair && (!uuid(b.other) || !Number.isSafeInteger(b.other_version))))
    throw new ApiError("validation_failed","Проверьте выбранные истории и сигналы.");
  const operation_uid = crypto.randomUUID();
  const dir = ROOT+"/inbox/story-commands";
  await Deno.mkdir(dir,{recursive:true});
  const path = dir+"/"+operation_uid;
  await Deno.writeTextFile(path+".tmp",JSON.stringify({operation_id:operation_uid,actor:principal.contributorId,
    action:b.action,story:b.story,expected:b.expected,members:b.members,other:b.other,other_version:b.other_version}));
  await Deno.rename(path+".tmp",path+".json");
  return c.json({operation_uid},202);
});

newsRobot.post("/inbox", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const note = typeof body?.note === "string" ? body.note.slice(0, 500) : null;
  let msg: Record<string, unknown>;
  if (body?.action === "decide") {
    const domain = String(body.domain ?? "").toLowerCase();
    if (!DOMAIN.test(domain)) throw new ApiError("validation_failed", "Неверный домен");
    if (!["include", "once", "reject"].includes(String(body.decision))) {
      throw new ApiError("validation_failed", "Решение: include, once или reject");
    }
    if (body.decision === "include") {
      const category=String(body.category_uid ?? "");
      if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(category) ||
          !(await sql`select id from app.news_categories where id=${category}::uuid and is_active`).length)
        throw new ApiError("validation_failed", "Выберите действующую категорию источника.");
      const state = await readJson<{candidates?:Record<string,{probe?:{feed?:string}}>}>(ROOT+"/state/state.json");
      if (!state?.candidates?.[domain]) {
        throw new ApiError("validation_failed", "Кандидат отсутствует в списке источников.");
      }
    }
    msg = { action: "decide", domain, decision: body.decision, category_uid: body.decision === "include" ? body.category_uid : undefined, note };
  } else if (body?.action === "judge") {
    // Решение редактора по истории: «выпустил бы» или «нет» + отметки по доводам робота (Р-93, 2026-11-07).
    const story = String(body.story_key ?? "");
    const run = String(body.run_id ?? "");
    if (!STORY.test(story) || (!RUN_ID.test(run) && run !== "retriage" && run !== "pool")) {
      throw new ApiError("validation_failed", "Неверная история или прогон");
    }
    if (!["yes", "no"].includes(String(body.verdict))) throw new ApiError("validation_failed", "Решение: yes или no");
    const rawClaims = Array.isArray(body.claims) ? body.claims.slice(0, 12) : undefined;
    const claims = rawClaims?.filter((x) => x && typeof x === "object").map((x) => {
      const r = x as Record<string, unknown>;
      return {
        id: String(r.id ?? "").slice(0, 40),
        kind: typeof r.kind === "string" ? r.kind.slice(0, 30) : undefined,
        pole: r.pole === "doubt" ? "doubt" : "for",
        text: typeof r.text === "string" ? r.text.slice(0, 240) : undefined,
        verdict: r.verdict === "true" || r.verdict === true ? "true" : r.verdict === "false" || r.verdict === false ? "false" : undefined,
      };
    });
    const saturated = Boolean(body.saturated);
    const momentReason = typeof body.moment_reason === "string" ? body.moment_reason.slice(0, 40) : null;
    msg = { action: "judge", story_key: story, run_id: run, verdict: body.verdict, note, claims, saturated, moment_reason: momentReason };
  } else if (body?.action === "propose") {
    let url: URL;
    try {
      url = new URL(String(body.url ?? ""));
    } catch {
      throw new ApiError("validation_failed", "Нужен адрес сайта");
    }
    if (!["http:", "https:"].includes(url.protocol)) throw new ApiError("validation_failed", "Нужен адрес http(s)");
    msg = { action: "propose", url: url.toString(), note };
  } else {
    throw new ApiError("validation_failed", "action: decide, judge или propose");
  }
  msg.by = principal.displayName;
  msg.contributor_id = principal.contributorId;
  msg.ts = new Date().toISOString();
  await Deno.writeTextFile(`${ROOT}/inbox/inbox.jsonl`, JSON.stringify(msg) + "\n", { append: true, create: true });
  return c.json({ queued: msg }, 202);
});

// ── Раздел «Робот» сайта: сводка, вид прогона, стек на публикацию (Р-96) ─

type Row = Record<string, unknown>;

async function logLines(id: string): Promise<Row[]> {
  try {
    const text = await Deno.readTextFile(`${ROOT}/out/${id}/log.jsonl`);
    return text.split("\n").filter((l) => l.trim()).flatMap((l) => {
      try {
        return [JSON.parse(l) as Row];
      } catch {
        return [];
      }
    });
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  }
}

/** Начало прогона — время первой строки журнала; без журнала — по номеру. */
async function runStart(id: string): Promise<string> {
  try {
    const file = await Deno.open(`${ROOT}/out/${id}/log.jsonl`);
    const buf = new Uint8Array(400);
    const n = await file.read(buf);
    file.close();
    const ts = /"ts": ?"([^"]+)"/.exec(new TextDecoder().decode(buf.subarray(0, n ?? 0)))?.[1];
    if (ts) return ts;
  } catch {
    // нет журнала — ниже
  }
  return `${id.slice(0, 4)}-${id.slice(4, 6)}-${id.slice(6, 8)}T${id.slice(9, 11)}:${id.slice(11, 13)}:${id.slice(13, 15)}+00:00`;
}

/**
 * Прогоны по времени начала, новые первыми. Номер прогона — местное время машины, где он шёл:
 * перенесённые с машины разработчика — МСК, серверные — UTC, поэтому по номеру сортировать нельзя
 * (догоняющий прогон 2026-10-03 из-за этого не открывался по умолчанию).
 */
async function runIds(): Promise<string[]> {
  const ids: string[] = [];
  try {
    for await (const entry of Deno.readDir(`${ROOT}/out`)) {
      if (!entry.isDirectory || !RUN_ID.test(entry.name)) continue;
      // Папка без журнала — прогон, упавший до первой строки; в списке и в «Состоянии» он только путает.
      try {
        if ((await Deno.stat(`${ROOT}/out/${entry.name}/log.jsonl`)).size > 0) ids.push(entry.name);
      } catch {
        // журнала нет
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const starts = await Promise.all(ids.map(async (id) => [id, new Date(await runStart(id)).getTime()] as const));
  return starts.sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** Слоты выхода — news.release.slots проекта; время московское. */
const SLOTS = (Deno.env.get("NEWS_RELEASE_SLOTS") ?? "09:30,13:00,18:00").split(",").map((s) => s.trim());
const QUEUE = () => `${ROOT}/inbox/queue.json`;

interface QueueItem {
  story_key: string;
  run_id?: string;
  title?: string;
  topic?: string;
  final?: number;
  url?: string;
  date: string;
  time: string;
  approved_revision_id?: string;
  approved_generation?: string;
  keep_manual_revision?: string;
  added_at: string;
  by?: string;
}

function moscowNow(): Date {
  return new Date(Date.now() + 3 * 3600 * 1000);
}

async function readQueue() {
  const stored = await readJson<{ items: QueueItem[] }>(QUEUE());
  const today = moscowNow();
  // Две недели вперёд: три слота в день, четырёх дней хватило на один вечер отбора (2026-10-03).
  const days = Array.from({ length: 15 }, (_, i) => new Date(today.getTime() + i * 86400000).toISOString().slice(0, 10));
  return { items: stored?.items ?? [], times: SLOTS, days };
}

/** Сводка раздела: прогоны, сайты, рекомендации, решения, выученное, стек. */
newsRobot.get("/overview", async (c) => {
  requirePermission(c.get("principal"), "su");
  const ids = await runIds();
  const runs = [];
  for (const id of ids.slice(0, 30)) {
    let done = true;
    try {
      await Deno.stat(`${ROOT}/out/${id}/summary.json`);
    } catch {
      done = false;
    }
    runs.push({ id, done, started_at: await runStart(id) });
  }
  const state = await readJson<
    { candidates?: Record<string, Row>; judgments?: Record<string, Row>; learned?: Row }
  >(`${ROOT}/state/state.json`);
  const pending: Row[] = [];
  try {
    for (const line of (await Deno.readTextFile(`${ROOT}/inbox/inbox.jsonl`)).split("\n")) {
      if (line.trim()) pending.push(JSON.parse(line));
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const open = (s: unknown) => s === "новый" || s === "ждёт решения";
  const candidates = Object.values(state?.candidates ?? {}).sort((a, b) =>
    Number(!open(a.status)) - Number(!open(b.status)) || Number(b.count ?? 0) - Number(a.count ?? 0)
  );
  const learned = { ...(state?.learned ?? {}) };
  delete learned.history;
  const promptView = await readJson<Row>(`${ROOT}/state/triage_prompt.json`);
  const retriageStatus = await readJson<Row>(`${ROOT}/state/retriage_status.json`);
  const retriageQueued = (await readJson<Row>(`${ROOT}/inbox/retriage.json`)) !== null;
  return c.json({
    connected: state !== null || runs.length > 0,
    runs,
    sources: (await readJson<Row[]>(`${ROOT}/state/sources.json`)) ?? [],
    candidates,
    judged: Object.fromEntries(Object.entries(state?.judgments ?? {}).map(([k, v]) => [k, v.verdict])),
    judged_details: Object.fromEntries(Object.entries(state?.judgments ?? {}).map(([k, v]) => [k, {
      verdict: v.verdict,
      claims: v.claims ?? [],
      saturated: Boolean(v.saturated),
      moment_reason: v.moment_reason ?? null,
      note: v.note ?? null,
    }])),
    pending,
    learned,
    prompt_view: promptView,
    retriage_status: retriageStatus,
    retriage_queued: retriageQueued,
    queue: await readQueue(),
    prepared: await preparedIndex(),
    orders_pending: await pendingOrders(),
  });
});

/**
 * Изменение промпта отбора (train) и переоценка промежуточной БД новостей за 30 дней.
 * Кладёт запрос в inbox/retriage.json; минутное задание робота берёт его в течение минуты.
 */
newsRobot.post("/retriage", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Row | null;
  const allowedCategories = ["architecture", "software", "ai", "competitions", "site", "knowledge"];
  const category = typeof body?.category === "string" ? body.category : undefined;
  if (category !== undefined && !allowedCategories.includes(category)) throw new ApiError("validation_failed", "Неизвестная категория");
  const categoryPrompt = typeof body?.category_prompt === "string" ? body.category_prompt : undefined;
  const categoryProfile = typeof body?.category_profile === "string" ? body.category_profile : undefined;
  if ((categoryPrompt !== undefined || categoryProfile !== undefined) && !category) throw new ApiError("validation_failed", "Укажите категорию");
  if (categoryPrompt !== undefined && (!categoryPrompt.trim() || categoryPrompt.length > 20000 || !categoryPrompt.includes("{{profile}}") || !categoryPrompt.includes("{{examples}}"))) throw new ApiError("validation_failed", "Промпт должен содержать {{profile}} и {{examples}} и быть не длиннее 20000 символов");
  if (categoryProfile !== undefined && categoryProfile.length > 12000) throw new ApiError("validation_failed", "Профиль слишком длинный");
  const profileText = typeof body?.profile_text === "string" ? body.profile_text.slice(0, 12000) : undefined;
  const triageTemplate = typeof body?.triage_template === "string" ? body.profile_only ? undefined : body.triage_template.slice(0, 20000) : undefined;
  const mode = body?.mode === "all" ? "all" : "unjudged";
  const recalibrate = Boolean(body?.recalibrate);
  const promptOnly = Boolean(body?.prompt_only);
  const req = {
    category, category_prompt: categoryPrompt, category_profile: categoryProfile,
    profile_text: profileText,
    triage_template: triageTemplate,
    mode,
    recalibrate,
    prompt_only: promptOnly,
    by: principal.displayName,
    at: new Date().toISOString(),
  };
  await Deno.writeTextFile(`${ROOT}/inbox/retriage.json`, JSON.stringify(req, null, 1));
  return c.json({ queued: req }, 202);
});

/**
 * Подготовка к публикации (Р-97): «В стек» → робот переводит и готовит новость →
 * в колонке «Публикация» слот и ссылка на превью. Файлы — .state/prepared/<история>.json.
 */
/** Запросы обложек, ещё не взятые роботом: история → {action, at} (Р-107, таймер на странице). */
async function pendingCovers(): Promise<Record<string, Row>> {
  const map: Record<string, Row> = {};
  try {
    for await (const entry of Deno.readDir(`${ROOT}/inbox/covers`)) {
      if (!entry.isFile || !entry.name.endsWith(".json")) continue;
      const r = await readJson<Row>(`${ROOT}/inbox/covers/${entry.name}`);
      if (r) map[String(r.story_key)] = { action: r.action, at: r.at };
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return map;
}

async function preparedIndex(): Promise<Record<string, Row>> {
  const index: Record<string, Row> = {};
  const covers = await pendingCovers();
  try {
    for await (const entry of Deno.readDir(`${ROOT}/state/prepared`)) {
      if (!entry.isFile || !entry.name.endsWith(".json")) continue;
      const rec = await readJson<Row & { story?: { news?: { title?: string }; issues?: string[]; warnings?: string[] } }>(
        `${ROOT}/state/prepared/${entry.name}`,
      );
      if (!rec) continue;
      index[String(rec.story_key)] = {
        status: rec.status, ready_at: rec.ready_at, started_at: rec.started_at, error: rec.error,
        origin: rec.origin, title: rec.story?.news?.title, publication: rec.publication,
        dismissed: Boolean(rec.dismissed_at),
        cover: rec.cover || covers[String(rec.story_key)] ? {
          status: (rec.cover as Row | undefined)?.status, started_at: (rec.cover as Row | undefined)?.started_at,
          pending: covers[String(rec.story_key)],
        } : undefined,
        order: rec.order ? { topic: (rec.order as Row).topic, section: (rec.order as Row).section,
          by: (rec.order as Row).by, at: (rec.order as Row).at } : undefined,
        // Замечания и предупреждения, кроме «фото без автора» и «перепечатка» — они видны в превью.
        issues: [...(rec.story?.issues ?? []), ...(rec.story?.warnings ?? [])]
          .filter((x) => !x.startsWith("фото без автора") && !x.startsWith("перепечатка")),
      };
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return index;
}

newsRobot.get("/prepared/:key", async (c) => {
  requirePermission(c.get("principal"), "su");
  const key = c.req.param("key");
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная история");
  const rec = await readJson<Row>(`${ROOT}/state/prepared/${key}.json`);
  if (!rec) throw new ApiError("not_found", "Новость ещё не подготовлена");
  if (rec.entity_id && rec.review_required) {
    const [row] = await sql`select working_revision_id from app.entities where id=${Number(rec.entity_id)}`;
    rec.review_revision_id = row?.working_revision_id;
  }
  const pending = (await pendingCovers())[key];
  if (pending) rec.cover = { ...((rec.cover as Row) ?? {}), pending };
  return c.json(rec);
});

/** Вид прогона: итог, а пока его нет — собранное из журнала и промежуточных файлов робота. */
newsRobot.get("/runs/:id/view", async (c) => {
  requirePermission(c.get("principal"), "su");
  const id = c.req.param("id");
  if (!RUN_ID.test(id)) throw new ApiError("validation_failed", "Неверный номер прогона");
  const dir = `${ROOT}/out/${id}`;
  const summary = await readJson<Row & { feeds: Row[]; candidates: Row[]; news: Row[] }>(`${dir}/summary.json`);
  const log = await logLines(id);
  const progress = await readJson<{ stages?: Record<string, [number, number]> }>(`${dir}/progress.json`);
  const sources = (await readJson<Row[]>(`${ROOT}/state/sources.json`)) ?? [];
  const titles = Object.fromEntries(sources.map((s) => [s.id, s.title]));
  const start = log.find((r) => r.msg === "старт") ?? {};
  const feeds = summary?.feeds ?? log.filter((r) => r.stage === "crawl" && r.source).map((r) => ({
    id: r.source,
    title: titles[String(r.source)] ?? r.source,
    status: r.error ? `ошибка: ${r.error}` : "ok",
    items: r.items ?? 0,
    new: r.new ?? 0,
  }));
  const candidates = summary?.candidates ?? (await readJson<Row[]>(`${dir}/candidates.json`)) ?? [];
  const partial = candidates.length ? [] : (await readJson<Row[]>(`${dir}/triage_partial.json`)) ?? [];
  const news = summary?.news ?? ((await readJson<Row[]>(`${dir}/news.json`)) ?? []).map((s) => ({
    candidate: s.candidate,
    news: s.news,
    issues: s.issues ?? [],
    warnings: s.warnings ?? [],
  }));
  const items = ((await readJson<unknown[]>(`${dir}/items.json`)) ?? []).length;
  const batches = log.filter((r) => r.stage === "triage" && String(r.msg).startsWith("пачка"));
  const written = log.filter((r) => r.stage === "write").length;
  const stages = progress?.stages ?? {
    crawl: [feeds.length, Number(start.sources ?? feeds.length)],
    triage: [batches.reduce((n, r) => n + Number(r.size ?? 0), 0), items],
    write: [written, Math.max(written, news.length)],
  };
  const last = log[log.length - 1] ?? {};
  return c.json({
    id,
    running: summary === null,
    status: summary?.status ?? "идёт",
    since: summary?.since ?? start.since,
    llm_note: summary?.llm_note ?? null,
    last: { ts: last.ts, stage: last.stage, msg: last.msg },
    stages,
    items,
    feeds,
    candidates,
    partial,
    news,
    link_domains: summary?.link_domains ?? [],
    errors: log.filter((r) => r.level === "warn" || r.level === "error").slice(-30),
  });
});

/** Стек на публикацию: слоты выхода по дням. Стек принадлежит редактору (WIKI/Новости.md, раздел 5). */
// The robot takes the same advisory file lock while committing a release.
for (const route of ["/queue", "/regenerate"]) {
  newsRobot.use(route, async (_c, next) => {
    const file = await Deno.open(`${ROOT}/inbox/release.lock`, {create:true, write:true});
    try { await file.lock(true); await recoverEditorQueue(); await next(); } finally { file.close(); }
  });
}
newsRobot.post("/queue", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  requirePermission(principal, "publish");
  const body = await c.req.json().catch(() => null) as Row | null;
  const q = await readQueue();
  const key = String(body?.story_key ?? "");
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная история");
  // Вышедшая новость закреплена: её не переносят, не снимают и не сдвигают обменом (2026-10-05:
  // обмен с уже вышедшей Levanger увёл её в стеке на другой день, а Astra вышла в прошедший слот).
  const published = async (k: string) =>
    (await readJson<Row>(`${ROOT}/state/prepared/${k}.json`))?.publication === "вышла";
  const prepared = await readJson<Row>(`${ROOT}/state/prepared/${key}.json`);
  const entityId = Number(prepared?.entity_id);
  if (q.items.some(i => i.story_key === key && "editor_order" in i) ||
      (body?.swap_with && q.items.some(i => i.story_key === body.swap_with && "editor_order" in i)))
    throw new ApiError("version_conflict", "Откройте Досье и Анализ редактора для этой редакции");
  if (body?.action === "approve") {
    const item = q.items.find(i => i.story_key === key);
    const [row] = await sql`select working_revision_id,status from app.entities where id=${entityId || 0}`;
    if (!item || !body.revision_id || row?.working_revision_id !== body.revision_id ||
        row.status !== "draft" || body.generation_id !== prepared?.generation_id ||
        (prepared?.sync_pending && !(body.keep_manual === true && prepared.publication_error)))
      throw new ApiError("version_conflict", "Обновите превью черновика");
    item.approved_generation = prepared?.generation_id as string | undefined;
    item.keep_manual_revision = body.keep_manual === true ? String(body.revision_id) : undefined;
    item.approved_revision_id = String(body.revision_id);
  } else if (body?.action === "add") {
    throw new ApiError("version_conflict", "Постановка в Стек доступна после просмотра в Досье и Анализе редактора");
  } else if (body?.action === "move") {
    const date = String(body.date ?? ""), time = String(body.time ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !q.times.includes(time)) {
      throw new ApiError("validation_failed", "Время — только из слотов выхода");
    }
    const mine = q.items.find((i) => i.story_key === key);
    if (!mine) throw new ApiError("not_found", "Истории нет в стеке");
    if (await published(key)) throw new ApiError("validation_failed", "Новость уже вышла — её слот не меняется");
    // В слоте может быть несколько новостей. Обмен — только если явно указана новость, с которой меняемся,
    // и она ещё не вышла; иначе новость встаёт в слот рядом с остальными.
    const swapKey = typeof body.swap_with === "string" ? body.swap_with : null;
    const other = swapKey ? q.items.find((i) => i.story_key === swapKey && i.date === date && i.time === time) : undefined;
    if (other) {
      if (await published(other.story_key)) throw new ApiError("validation_failed", "С вышедшей новостью меняться нельзя");
      [other.date, other.time] = [mine.date, mine.time];
    }
    [mine.date, mine.time] = [date, time];
  } else if (body?.action === "remove") {
    if (await published(key)) throw new ApiError("validation_failed", "Новость уже вышла — снять её со стека нельзя");
    if (entityId && q.items.some(i => i.story_key === key)) {
      requirePermission(principal, "create_delete");
      await transaction(principal.contributorId, tx => changeArchiveStatus(tx,entityId,principal.contributorId,"archive",undefined,true));
    }
    q.items = q.items.filter((i) => i.story_key !== key);
  } else {
    throw new ApiError("validation_failed", "action: add, move или remove");
  }
  q.items.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  const tmp = `${QUEUE()}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify({ items: q.items }, null, 1));
  await Deno.rename(tmp, QUEUE());
  return c.json(await readQueue());
});

/**
 * «Перегенерировать с учётом замечаний» (Р-101): замечания прошлой версии, указание редактора,
 * его ссылки (дополнительные источники текста и фото) и текст. Робот берёт запрос в течение минуты.
 */
newsRobot.post("/regenerate", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Row | null;
  const key = String(body?.story_key ?? "");
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная история");
  const prepared = await readJson<Row>(`${ROOT}/state/prepared/${key}.json`);
  if (!prepared) throw new ApiError("not_found", "Новость ещё не подготовлена");
  if (prepared.publication === "вышла" || prepared.status === "переделывается" ||
      await readJson<Row>(`${ROOT}/inbox/regenerate/${key}.json`))
    throw new ApiError("version_conflict", "Проверьте состояние выпуска перед повторным запросом");
  const raw = typeof body?.input === "string" ? body.input.slice(0, 20000) : "";
  const urls: string[] = [];
  const text: string[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (/^https?:\/\/\S+$/.test(t) && urls.length < 5) urls.push(t);
    else text.push(t);
  }
  const note = typeof body?.note === "string" ? body.note.slice(0, 2000) : "";
  const req = { request_id: crypto.randomUUID(), story_key: key, urls, text: text.join("\n"), note, by: principal.displayName, at: new Date().toISOString() };
  await Deno.mkdir(`${ROOT}/inbox/regenerate`, { recursive: true });
  await Deno.writeTextFile(`${ROOT}/inbox/regenerate/${key}.tmp`, JSON.stringify(req));
  await Deno.rename(`${ROOT}/inbox/regenerate/${key}.tmp`, `${ROOT}/inbox/regenerate/${key}.json`);
  return c.json({ queued: req }, 202);
});

/**
 * «Повторить» у новости с ошибкой: заказ выполняется заново с теми же данными,
 * новость стека снова идёт в перевод. Робот берёт запрос в течение минуты.
 */
newsRobot.post("/retry", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Row | null;
  const key = String(body?.story_key ?? "");
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная история");
  const rec = await readJson<Row>(`${ROOT}/state/prepared/${key}.json`);
  if (rec?.status !== "ошибка") throw new ApiError("validation_failed", "Повторять нечего: ошибки у новости нет");
  const req = { story_key: key, by: principal.displayName, at: new Date().toISOString() };
  await Deno.mkdir(`${ROOT}/inbox/retry`, { recursive: true });
  await Deno.writeTextFile(`${ROOT}/inbox/retry/${key}.json`, JSON.stringify(req));
  return c.json({ queued: req }, 202);
});

/**
 * Состояние робота (Р-103): идёт ли сбор, что делает минутное задание, как работает LLM.
 * Источники — журнал последнего прогона, .state/heartbeat.json, .state/llm_calls.jsonl.
 */
newsRobot.get("/health", async (c) => {
  requirePermission(c.get("principal"), "su");
  const now = Date.now();
  const ids = await runIds();
  const lastId = ids[0];
  let crawl: Row = { state: "нет прогонов" };
  if (lastId) {
    const log = await logLines(lastId);
    const last = log[log.length - 1] ?? {};
    const done = (await readJson<Row>(`${ROOT}/out/${lastId}/summary.json`)) !== null;
    const lastTs = last.ts ? new Date(String(last.ts)).getTime() : 0;
    const progress = await readJson<Row>(`${ROOT}/out/${lastId}/progress.json`);
    crawl = {
      run_id: lastId, started_at: await runStart(lastId), last_at: last.ts ?? null,
      state: done ? "ждёт расписания" : now - lastTs < 10 * 60000 ? "идёт" : "прерван или завис",
      stage: last.stage ?? null, msg: last.msg ?? null, stages: progress?.stages ?? null,
    };
  }
  // Следующий плановый прогон — 04:00 UTC (07:00 МСК), news.crawl.schedule.
  const next = new Date();
  next.setUTCHours(4, 0, 0, 0);
  if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
  crawl.next_at = next.toISOString();

  const beat = await readJson<{ ts: string; doing: string }>(`${ROOT}/state/heartbeat.json`);
  const beatAge = beat ? Math.round((now - new Date(beat.ts).getTime()) / 1000) : null;
  const worker = {
    last_at: beat?.ts ?? null, age_s: beatAge, doing: beat?.doing ?? null,
    state: beatAge === null ? "ещё не запускалось" : beatAge < 180 ? "работает" : "не отвечает",
  };

  const calls: Row[] = [];
  try {
    const text = await Deno.readTextFile(`${ROOT}/state/llm_calls.jsonl`);
    for (const line of text.split("\n").slice(-3000)) {
      if (!line.trim()) continue;
      try {
        calls.push(JSON.parse(line));
      } catch {
        // битая строка журнала — пропускаем
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const day = calls.filter((x) => now - new Date(String(x.ts)).getTime() < 86400000);
  const lastCall = calls[calls.length - 1] ?? null;
  const lastCallAge = lastCall ? Math.round((now - new Date(String(lastCall.ts)).getTime()) / 1000) : null;
  const llm = {
    model: lastCall?.model ?? null, last: lastCall, age_s: lastCallAge,
    state: !lastCall ? "вызовов ещё не было" : lastCall.ok === false ? "ошибка последнего вызова" : "отвечает",
    day: {
      calls: day.length, errors: day.filter((x) => x.ok === false).length,
      prompt_tokens: day.reduce((n, x) => n + Number(x.prompt_tokens ?? 0), 0),
      completion_tokens: day.reduce((n, x) => n + Number(x.completion_tokens ?? 0), 0),
    },
    recent: calls.slice(-15).reverse(),
  };
  return c.json({ now: new Date(now).toISOString(), crawl, worker, llm });
});

/**
 * «Заказать новость» (Р-104): тема, раздел, ссылки и текст редактора, указание, позиция редакции (Р-116).
 * Робот возьмёт заказ в течение минуты; новость появится в разделе «Новости» строкой заказа.
 */
newsRobot.post("/order", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Row | null;
  const topic = typeof body?.topic === "string" ? body.topic.trim().slice(0, 200) : "";
  if (!topic) throw new ApiError("validation_failed", "Нужна тема: о чём новость");
  const section = ["architecture", "neurogeneration", "software"].includes(String(body?.section))
    ? String(body?.section) : "neurogeneration";
  const urls: string[] = [];
  const text: string[] = [];
  for (const line of String(body?.input ?? "").slice(0, 20000).split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (/^https?:\/\/\S+$/.test(t) && urls.length < 6) urls.push(t);
    else text.push(t);
  }
  if (!urls.length) throw new ApiError("validation_failed", "Нужна хотя бы одна ссылка: робот пишет по источникам, а не по памяти");
  const translit: Record<string, string> = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i",
    й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts",
    ч: "ch", ш: "sh", щ: "shch", ы: "y", э: "e", ю: "yu", я: "ya" };
  const base = [...topic.toLowerCase()].map((ch) => translit[ch] ?? ch).join("").replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 60) || "zakaz";
  const key = `zakaz-${base}-${crypto.randomUUID().slice(0, 4)}`;
  const note = typeof body?.note === "string" ? body.note.slice(0, 2000) : "";
  const position = typeof body?.position === "string" ? body.position.trim().slice(0, 3000) : "";
  const req = { story_key: key, topic, section, urls, text: text.join("\n"), note, position, by: principal.displayName,
    at: new Date().toISOString() };
  await Deno.mkdir(`${ROOT}/inbox/orders`, { recursive: true });
  await Deno.writeTextFile(`${ROOT}/inbox/orders/${key}.json`, JSON.stringify(req));
  return c.json({ queued: req }, 202);
});

/**
 * «Удалить» у заказа: готовая новость по заказу, которая не нужна, убирается из списка.
 * Запись подготовки робот оставляет на диске с отметкой — текст не теряется.
 */
newsRobot.post("/order-dismiss", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Row | null;
  const key = String(body?.story_key ?? "");
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная история");
  const rec = await readJson<Row>(`${ROOT}/state/prepared/${key}.json`);
  if (!rec?.order) throw new ApiError("not_found", "Такого заказа нет");
  if ((await readQueue()).items.some((i) => i.story_key === key) || rec.publication === "вышла") {
    throw new ApiError("validation_failed", "Заказ в стеке или вышел — сначала снимите его со стека");
  }
  const req = { story_key: key, by: principal.displayName, at: new Date().toISOString() };
  await Deno.mkdir(`${ROOT}/inbox/dismiss`, { recursive: true });
  await Deno.writeTextFile(`${ROOT}/inbox/dismiss/${key}.json`, JSON.stringify(req));
  return c.json({ queued: req }, 202);
});

/**
 * Линия «Резонанс» (Р-118): карточки историй — круг изданий, охват по дням, оттенки —
 * и издания круга по всем карточкам. Читает то, что пишет робот; запросы — в ящик.
 */
newsRobot.get("/resonance", async (c) => {
  requirePermission(c.get("principal"), "su");
  const cards: Row[] = [];
  try {
    for await (const entry of Deno.readDir(`${ROOT}/state/resonance`)) {
      if (!entry.isFile || !entry.name.endsWith(".json") || entry.name === "index.json") continue;
      const card = await readJson<Row>(`${ROOT}/state/resonance/${entry.name}`);
      if (card) cards.push(card);
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  cards.sort((a, b) => String(b.opened_at ?? "").localeCompare(String(a.opened_at ?? "")));
  const pending: Row[] = [];
  try {
    for await (const entry of Deno.readDir(`${ROOT}/inbox/resonance`)) {
      const req = entry.isFile ? await readJson<Row>(`${ROOT}/inbox/resonance/${entry.name}`) : null;
      if (req) pending.push(req);
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const index = await readJson<Row>(`${ROOT}/state/resonance/index.json`);
  return c.json({ cards, pending, outlets: index?.outlets ?? [], proposed: index?.proposed ?? [] });
});

newsRobot.post("/resonance", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Row | null;
  const action = String(body?.action ?? "");
  if (!["open", "refresh", "close"].includes(action)) throw new ApiError("validation_failed", "action: open, refresh или close");
  let key = String(body?.key ?? "");
  const req: Row = { action, by: principal.displayName, at: new Date().toISOString() };
  if (action === "open") {
    const title = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
    const markers = String(body?.markers ?? "").split(/[,\n]/).map((m) => m.trim().slice(0, 60)).filter(Boolean).slice(0, 8);
    if (!title) throw new ApiError("validation_failed", "Нужна история: о чём она");
    if (markers.length < 2) throw new ApiError("validation_failed", "Нужно хотя бы два маркера — названия и имена, по которым историю узнают");
    const story = String(body?.story_key ?? "");
    if (story && !STORY.test(story)) throw new ApiError("validation_failed", "Неверная история");
    key = story || `rez-${markers[0].toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "istoriya"}-${crypto.randomUUID().slice(0, 4)}`;
    Object.assign(req, { title, markers, story_key: story || null });
  }
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная карточка");
  req.key = key;
  await Deno.mkdir(`${ROOT}/inbox/resonance`, { recursive: true });
  await Deno.writeTextFile(`${ROOT}/inbox/resonance/${key}-${action}.json`, JSON.stringify(req));
  return c.json({ queued: req }, 202);
});

/** Заказы, ещё не взятые роботом (ящик inbox/orders). */
async function pendingOrders(): Promise<Row[]> {
  const list: Row[] = [];
  try {
    for await (const entry of Deno.readDir(`${ROOT}/inbox/orders`)) {
      if (entry.isFile && entry.name.endsWith(".json")) {
        const r = await readJson<Row>(`${ROOT}/inbox/orders/${entry.name}`);
        if (r) list.push(r);
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return list;
}

/**
 * Истории из всех прогонов за последние дни, одна строка на историю (Р-105).
 * Пользователь 2026-10-05: «в списке были новые новости, а старые исчезли… просмотренные стоит скрывать».
 * Повтор истории в нескольких прогонах — одна строка из самого свежего прогона.
 */
newsRobot.get("/stories", async (c) => {
  requirePermission(c.get("principal"), "su");
  // Новости старше месяца (30 дней) удаляются из БД для оценки.
  const days = Math.min(30, Math.max(1, Number(c.req.query("days") ?? 30) || 30));
  const since = Date.now() - days * 86400000;
  const isFreshEnough = (cand: Row, fallbackIso?: string) => {
    const srcDates = Array.isArray(cand.sources)
      ? (cand.sources as Row[]).map((s) => String(s.date ?? "")).filter(Boolean).sort()
      : [];
    const first = String(cand.republished_from ?? cand.first_date ?? srcDates[0] ?? fallbackIso ?? "");
    if (!first) return true;
    const t = new Date(first.length === 10 ? `${first}T00:00:00Z` : first).getTime();
    return Number.isNaN(t) || t >= since;
  };
  // Повторы и сверка с сайтом (Р-115): робот пишет .state/similar.json — какая история повторяет
  // какую и что на сайте уже есть. Повтор в списке не показывается: его издания уходят главной истории.
  const similar = await readJson<{ aliases?: Record<string, { to: string; title?: string }>; site?: Record<string, Row> }>(
    `${ROOT}/state/similar.json`);
  const aliases = similar?.aliases ?? {};
  const canonicalKey = (key: string) => {
    const seen = new Set<string>(); let target = key;
    while (aliases[target]?.to && !seen.has(target)) { seen.add(target); target = aliases[target].to; }
    return seen.has(target) ? key : target;
  };
  const pool = await readJson<{ updated_at?: string; candidates?: Row[]; written_keys?: string[] }>(`${ROOT}/state/pool.json`);
  const poolUpdated = pool?.updated_at ? new Date(pool.updated_at).getTime() : 0;
  const hasPool = Array.isArray(pool?.candidates) && pool!.candidates!.length > 0;
  const seen = new Set<string>();
  const items: Row[] = [];
  const repeats = new Map<string, Row[]>();

  // 1. Если после обновления промежуточной БД (.state/pool.json) прошёл новый прогон, берём его истории первыми;
  //    если pool.json ещё не создан — читаем прогоны за окно days.
  for (const id of await runIds()) {
    const started = await runStart(id);
    const startedMs = new Date(started).getTime();
    if (startedMs < since) break;
    if (hasPool && startedMs <= poolUpdated) break;
    const dir = `${ROOT}/out/${id}`;
    const summary = await readJson<{ candidates?: Row[]; news?: Row[] }>(`${dir}/summary.json`);
    const cands = summary?.candidates ?? (await readJson<Row[]>(`${dir}/candidates.json`)) ?? [];
    const written = new Set(
      (summary?.news ?? (await readJson<Row[]>(`${dir}/news.json`)) ?? [])
        .filter((n) => n.news).map((n) => String((n.candidate as Row)?.story_key)),
    );
    for (const cand of cands) {
      if (!isFreshEnough(cand, started)) continue;
      const key = String(cand.story_key);
      if (seen.has(key)) continue;
      seen.add(key);
      const resolved = canonicalKey(key);
      const main = resolved !== key ? resolved : null;
      if (main) {
        repeats.set(main, [...(repeats.get(main) ?? []), { ...cand, run_id: id, run_started: started, written: written.has(key) }]);
        continue;
      }
      items.push({ ...cand, run_id: id, run_started: started, written: written.has(key), site: similar?.site?.[key] ?? cand.site });
    }
  }

  // 2. Промежуточная база новостей за 30 дней (.state/pool.json), включая переоценённые новым промптом истории.
  if (hasPool) {
    const writtenSet = new Set(pool?.written_keys ?? []);
    for (const cand of pool!.candidates!) {
      if (!isFreshEnough(cand, pool?.updated_at)) continue;
      const key = String(cand.story_key);
      if (seen.has(key)) continue;
      seen.add(key);
      const runId = String(cand.run_id || "pool");
      const isWritten = Boolean(cand.written) || writtenSet.has(key);
      const resolved = canonicalKey(key);
      const main = resolved !== key ? resolved : null;
      if (main) {
        repeats.set(main, [...(repeats.get(main) ?? []), { ...cand, run_id: runId, written: isWritten }]);
        continue;
      }
      items.push({
        ...cand,
        run_id: runId,
        written: isWritten,
        site: similar?.site?.[key] ?? cand.site,
      });
    }
  }

  const shown = new Set(items.map((i) => String(i.story_key)));
  for (const [main, list] of repeats) {
    const item = items.find((i) => i.story_key === main);
    if (item) {
      item.repeats = list.map((r) => ({ title_ru: r.title_ru, sources: r.sources }));
      const sources: Row[] = [...(Array.isArray(item.sources) ? item.sources : []), ...list.flatMap(r => Array.isArray(r.sources) ? r.sources : [])];
      const mergedSources = [...new Map(sources.map(s => [s.url, s])).values()];
      item.sources = mergedSources;
      item.sources_total = new Set(mergedSources.map((s: Row) => { try { return new URL(String(s.url)).hostname.replace(/^www\./, ""); } catch { return s.source; } })).size;
      item.publications_total = mergedSources.length;
    } else if (!shown.has(main)) {
      // Главная история старше окна: показываем самый свежий её повтор под его собственным ключом.
      const [first, ...rest] = list;
      items.push({ ...first, site: similar?.site?.[main] ?? similar?.site?.[String(first.story_key)] ?? first.site,
        repeats: rest.map((r) => ({ title_ru: r.title_ru, sources: r.sources })) });
    }
  }
  for (const it of items) {
    if (!Array.isArray(it.claims) || it.claims.length === 0) {
      const cl: Row[] = [];
      const reason = String(it.reason ?? "").trim();
      if (reason) {
        const parts = reason.split(/\s+[—–]\s+|;\s+/).map((p) => p.trim()).filter((p) => p.length >= 8);
        if (parts.length >= 2) {
          cl.push({ id: "arch_value_0", kind: "arch_value", pole: "for", by: "llm", text: parts[0] });
          cl.push({ id: "novelty_1", kind: "novelty", pole: "for", by: "llm", text: parts[1] });
        } else {
          cl.push({ id: "arch_value_0", kind: "arch_value", pole: "for", by: "llm", text: reason });
        }
      }
      const age = typeof it.age_days === "number" ? it.age_days : null;
      const repub = it.republished_from ? String(it.republished_from) : null;
      if (!repub && age !== null && age <= 2) {
        cl.push({ id: "freshness", kind: "freshness", pole: "for", by: "robot",
          text: `Свежее: вышло ${age <= 0 ? "сегодня" : age === 1 ? "вчера" : "2 дня назад"}` });
      }
      const srcN = Number(it.sources_total ?? (Array.isArray(it.sources) ? it.sources.length : 0));
      if (srcN >= 2) {
        cl.push({ id: "resonance", kind: "resonance", pole: "for", by: "robot", text: `Резонанс: тему подхватили ${srcN} изд.` });
      }
      if (it.competition && it.students_eligible) {
        cl.push({ id: "students", kind: "students", pole: "for", by: "robot", text: "Конкурс открыт для студентов" });
      }
      if (repub) {
        cl.push({ id: "freshness_stale", kind: "freshness", pole: "doubt", by: "robot", text: `Перепечатка старого материала (от ${repub})` });
      } else if (age !== null && age >= 5) {
        cl.push({ id: "freshness_stale", kind: "freshness", pole: "doubt", by: "robot", text: `Не свежее: прошло ${age} дн.` });
      }
      it.claims = cl;
    }
  }
  return c.json({ items, days });
});

/**
 * Обложка, созданная ИИ (Р-107): draft — LLM готовит промпт со стилем Анненкова,
 * generate — генерация по промпту редактора (Polza.AI), apply — поставить обложкой.
 */
newsRobot.post("/cover", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const body = await c.req.json().catch(() => null) as Row | null;
  const key = String(body?.story_key ?? "");
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная история");
  const action = String(body?.action ?? "");
  if (!["draft", "generate", "apply"].includes(action)) throw new ApiError("validation_failed", "action: draft, generate или apply");
  if (!(await readJson<Row>(`${ROOT}/state/prepared/${key}.json`))) throw new ApiError("not_found", "Новость не подготовлена");
  const req: Row = { story_key: key, action, by: principal.displayName, at: new Date().toISOString() };
  if (action === "draft" && typeof body?.style === "string" && /^(group:)?[a-z_]{2,40}$/.test(body.style)) {
    req.style = body.style;
  }
  if (action === "generate") {
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
    if (!prompt) throw new ApiError("validation_failed", "Нужен промпт");
    req.prompt = prompt;
    if (typeof body?.model === "string" && /^[a-z0-9./-]{3,80}$/.test(body.model)) req.model = body.model;
  }
  if (action === "apply") {
    if (typeof body?.file !== "string" || !/^[a-z0-9_-]+-\d+\.(png|jpg)$/.test(body.file)) {
      throw new ApiError("validation_failed", "Неверный вариант");
    }
    req.file = body.file;
  }
  await Deno.mkdir(`${ROOT}/inbox/covers`, { recursive: true });
  await Deno.writeTextFile(`${ROOT}/inbox/covers/${key}-${Date.now()}.json`, JSON.stringify(req));
  return c.json({ queued: req }, 202);
});

/**
 * Готовая обложка из файла редактора: PNG или JPEG до 15 МБ, подпись, автор, адрес источника.
 * Файл и запрос кладутся в ящик робота; он делает файл вариантом и ставит обложкой.
 */
newsRobot.post("/cover-upload", async (c) => {
  const principal = requirePermission(c.get("principal"), "su");
  const form = await c.req.parseBody().catch(() => null);
  const key = String(form?.story_key ?? "");
  if (!STORY.test(key)) throw new ApiError("validation_failed", "Неверная история");
  if (!(await readJson<Row>(`${ROOT}/state/prepared/${key}.json`))) throw new ApiError("not_found", "Новость не подготовлена");
  const file = form?.file;
  if (!(file instanceof File)) throw new ApiError("validation_failed", "Нужен файл обложки");
  if (file.size > 15 * 1024 * 1024) throw new ApiError("validation_failed", "Файл больше 15 МБ");
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Вид файла — по его началу, а не по имени.
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!png && !jpg) throw new ApiError("validation_failed", "Обложка — файл PNG или JPEG");
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const sourceUrl = text(form?.source_url, 500);
  if (sourceUrl && !/^https?:\/\/\S+$/.test(sourceUrl)) throw new ApiError("validation_failed", "Адрес источника — ссылка http(s)");
  const stamp = Date.now();
  const upload = `upload-${key}-${stamp}.${png ? "png" : "jpg"}`;
  const req = { story_key: key, action: "upload", upload, name: file.name.slice(0, 200), caption: text(form?.caption, 500),
    author: text(form?.author, 200), source_url: sourceUrl, by: principal.displayName, at: new Date().toISOString() };
  await Deno.mkdir(`${ROOT}/inbox/covers`, { recursive: true });
  await Deno.writeFile(`${ROOT}/inbox/covers/${upload}`, bytes);
  await Deno.writeTextFile(`${ROOT}/inbox/covers/${key}-${stamp}.json`, JSON.stringify(req));
  return c.json({ queued: req }, 202);
});

/** Файл варианта обложки для превью (только su). */
newsRobot.get("/covers/:file", async (c) => {
  requirePermission(c.get("principal"), "su");
  const file = c.req.param("file");
  if (!/^[a-z0-9_-]+-\d+\.(png|jpg)$/.test(file)) throw new ApiError("validation_failed", "Неверный файл");
  try {
    const data = await Deno.readFile(`${ROOT}/state/covers/${file}`);
    return new Response(data, { headers: { "content-type": file.endsWith(".png") ? "image/png" : "image/jpeg",
      "cache-control": "private, max-age=3600" } });
  } catch {
    throw new ApiError("not_found", "Нет такого варианта");
  }
});

/** Круг художников для обложек (Р-108): группы и художники; снимок пишет робот. */
newsRobot.get("/cover-styles", async (c) => {
  requirePermission(c.get("principal"), "su");
  return c.json((await readJson<Row>(`${ROOT}/state/cover_styles.json`)) ?? { groups: [] });
});


type IntakeRaw = Record<string, any>;
async function storyIntakeId(key:string):Promise<string>{
 const namespace='6ba7b8119dad11d180b400c04fd430c8';
 const prefix=Uint8Array.from(namespace.match(/../g)!,v=>parseInt(v,16));
 const name=new TextEncoder().encode('https://2vhutemas.ru/news-story/'+key);
 const input=new Uint8Array(prefix.length+name.length);input.set(prefix);input.set(name,prefix.length);
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-1',input)).slice(0,16);bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
 const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
/** Dossier input: raw descriptions and media stay attached to their own source. */
newsRobot.get("/intake-seed/:key", async c => {
 requirePermission(c.get("principal"), "su");
 const key=c.req.param("key"); if(!STORY.test(key)) throw new ApiError("validation_failed","Некорректный ключ истории");
 const pool=await readJson<IntakeRaw>(`${ROOT}/state/pool.json`);
 const aliases=(await readJson<IntakeRaw>(`${ROOT}/state/similar.json`))?.aliases ?? {};
 const canonical=(key:string)=>{const seen=new Set<string>();while(aliases[key]?.to && !seen.has(key)){seen.add(key);key=aliases[key].to;}return key;};
 const target=canonical(key);
 const intakeId=await storyIntakeId(target);
 if((await sql`select id from app.entity_intake where id=${intakeId}`).length)return c.json(await loadIntake(sql,intakeId));
 const candidates=(pool?.candidates ?? []).filter((x:IntakeRaw)=>canonical(String(x.story_key))===target);
 const sources: IntakeRaw[]=[];const urls=new Set<string>();const originalRuns=new Map<string,IntakeRaw[]>();
 for(const [id,score] of Object.entries(pool?.scores ?? {}) as [string,IntakeRaw][]){
  if(canonical(String(score.story_key))!==target) continue;
  let raw=pool?.items?.[id];if(!raw || urls.has(raw.url))continue;urls.add(raw.url);
  const run=String(raw.run_id||"");
  if(RUN_ID.test(run)) {
   if(!originalRuns.has(run)) originalRuns.set(run,(await readJson<IntakeRaw[]>(`${ROOT}/out/${run}/items.json`))||[]);
   const original=originalRuns.get(run)!.find(x=>x.id===id && x.url===raw.url);
   if(original)raw={...raw,summary:original.summary||raw.summary,images:raw.images?.length?raw.images:(original.images||[])};
  }
  sources.push({id:crypto.randomUUID(),url:raw.url||"",title:raw.title||"Источник",description:raw.summary||"Описание ещё не получено. Требуется проверка источника.",author:raw.author||"",publisher:candidates.flatMap((c:IntakeRaw)=>c.sources||[]).find((s:IntakeRaw)=>s.url===raw.url)?.source||"",published_at:String(raw.published||"").slice(0,10)||null,
   media:(raw.images||[]).filter((m:IntakeRaw)=>/^https?:\/\//.test(m.url||"")).map((m:IntakeRaw)=>({id:crypto.randomUUID(),url:m.url,caption:m.caption||m.alt||"",author:"",kind:"image",status:"link",media_entity_id:null,error:""}))});
 }
 for(const candidate of candidates) for(const src of candidate.sources||[]){if(urls.has(src.url))continue;urls.add(src.url);sources.push({id:crypto.randomUUID(),url:src.url,title:src.title||src.source||"Источник",publisher:src.source||"",description:"Описание ещё не получено. Требуется проверка источника.",author:"",published_at:src.date||null,media:[]});}
 if(!sources.length)throw new ApiError("not_found","Материалы истории не найдены в промежуточной базе");
 return c.json({id:intakeId,title:candidates[0]?.title_ru||sources[0].title,description:"Материалы из новостей. Авторство, типологию и связи необходимо проверить по источникам.",status:"proposed",reason:"",target_entity_id:null,version:0,sources});
});

newsRobot.post("/yandex-search", async c => {
  requirePermission(c.get("principal"), "edit");
  const input = await c.req.json();
  if (!["dossier","signal"].includes(input.purpose)) throw new ApiError("validation_failed","Неизвестная цель");
  try {
    const result = await paidSearch({purpose:input.purpose,uid:input.uid,query:input.query,
      budget:input.budget_kopecks,tariff:input.tariff_kopecks});
    return c.json(result);
  } catch (e) {
    if (e instanceof SearchBlocked) return c.json({sent:false,error:e.message},429);
    throw e;
  }
});
newsRobot.get("/yandex-search/report", async c => {
  requirePermission(c.get("principal"), "edit");
  const from=c.req.query("from")||"", to=c.req.query("to")||"";
  if (!(Date.parse(from)<Date.parse(to))) throw new ApiError("validation_failed","Проверьте границы периода");
  return c.json({items:await searchReport(new Date(from).toISOString(), new Date(to).toISOString())});
});
