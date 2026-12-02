import { domainRegistry, sourceRating } from "../lib/sourceAuthority.ts";
import { pipelinePage } from "./newsPipeline.ts";
import { Hono } from "hono";
import type { AppEnv } from "../lib/http.ts";
import { require as permit } from "../lib/auth.ts";
import { ApiError } from "../lib/errors.ts";
import { sql } from "../lib/db.ts";
import { loadIntake } from "./entityIntake.ts";

const root = Deno.env.get("NEWS_ROBOT_DIR") ?? "/news-robot";
const stage = root + "/state/stage2";
const memory = root + "/inbox/selection-memory";
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
interface Argument {
  uid: string;
  text: string;
}
interface Story {
  inputs: {uid:string;version:number}[];
  uid: string;
  version: number;
  data: { category_uid: string; summary: string; arguments: Argument[] };
}
interface Science {
  shelf: string;
  is_oa: boolean | null;
}
interface State {
  active: Record<string, string[]>;
  stories: Record<string, Story[]>;
  evidence: Record<string, { title: string; access: string; urls: string[]; doi: string | null }>;
  signals: Record<string, { data: { science?: Science } }[]>;
}
interface Vote {
  argument_uid: string;
  vote: "yes" | "no" | "unrated";
}
interface Decision {
  action: "dossier" | "watch" | "reject";
  reason: string;
  revisit_when: string | null;
  votes: Vote[];
  to_catalog: boolean;
}
interface Event {
  schema_version: 1;
  step: 4;
  uid: string;
  version: number;
  actor_uid: string;
  at: string;
  operation_uid: string;
  inputs: { uid: string; version: number }[];
  data: Decision & { evidence_snapshot: string[]; budget_kopecks: number };
}
interface Entry {
  event: Event;
  story: Story;
  request: string;
}
async function read<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await Deno.readTextFile(file));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return fallback;
    throw e;
  }
}
function current(state: State, id: string) {
  const story = state.stories[id].at(-1)!;
  const sources = state.active[id].map((key) => ({
    ...state.evidence[key],
    signalUid:key,
    science: state.signals[key].at(-1)?.data.science,
  }));
  return { story, sources };
}
export const selection = new Hono<AppEnv>();
selection.use("*", async (c, next) => {
  permit(c.get("principal"), "edit");
  await next();
});
selection.post("/feed-policy", async c => {
  const urls:unknown=await c.req.json();
  if(!Array.isArray(urls) || !urls.every(url=>typeof url==="string"))
    throw new ApiError("validation_failed","Ожидался список адресов источников");
  const registry=await domainRegistry();
  return c.json(urls.filter(url=>sourceRating({url},[],registry).weight===1));
});
selection.get("/pipeline/:step", async c => {
  c.header("Cache-Control","private, no-store");
  const html=await pipelinePage(c.req.param("step"),new URL(c.req.url).searchParams, c.get("principal")?.permissions.has("su"));
  if(html===null)throw new ApiError("not_found","Раздел не найден");
  return c.json({html});
});
selection.get("/dossier/:operation", async c => {
  const op = c.req.param("operation");
  if (!uuid.test(op)) throw new ApiError("validation_failed","Некорректный UID решения.");
  const dir = root + "/state/dossiers/" + op;
  const versions: number[] = [];
  try {
    for await (const entry of Deno.readDir(dir)) {
      if (entry.isFile && /^[1-9]\d*\.json$/.test(entry.name)) versions.push(Number(entry.name.split(".")[0]));
    }
  } catch (e) { if (!(e instanceof Deno.errors.NotFound)) throw e; }
  const v = c.req.query("version");
  const version = v === undefined ? Math.max(...versions) : Number(v);
  if (!versions.includes(version)) throw new ApiError("not_found","Версия Досье пока недоступна.");
  c.header("Cache-Control","private, no-store");
  return c.json(await read(dir + "/" + version + ".json", null));
});
export async function selectionCardsHtml() {
  const state = await read<State | null>(stage + "/stage2.json", null);
  const escape = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const cards = Object.keys(state?.active ?? {}).map((id) => {
    const { story, sources } = current(state!, id);
    return "<details><summary>" + escape(story.data.summary) + "</summary><ul>" +
      sources.map((s) =>
        "<li>" + escape(s.title) + " · " + escape(s.science?.shelf ?? "") + " · " +
        escape(s.access) + "</li>"
      ).join("") +
      "</ul><ul>" + story.data.arguments.map((a) => "<li>" + escape(a.text) + "</li>").join("") +
      "</ul></details>";
  });
  return cards.join("") || (state ? "<p>В очереди пока нет историй.</p>" : "<p>Очередь ещё не сформирована.</p>");
}
selection.get("/preview", async (c) => {
  c.header("Cache-Control", "private, no-store");
  return c.html(
    '<!doctype html><html lang="ru"><meta charset="utf-8"><title>Выбор новостей</title><main><h1>Выбор новостей</h1>' +
      await selectionCardsHtml() + "</main></html>",
  );
});
selection.post("/visibility/:id", async c => {
  const actor=permit(c.get("principal"),"edit").contributorId;
  const id=c.req.param("id"), body=await c.req.json();
  if(!uuid.test(id) || typeof body.hidden!=="boolean")throw new ApiError("validation_failed","Некорректная команда видимости");
  const state=await read<State|null>(stage+"/stage2.json",null);
  if(!state?.active[id] || state.stories[id].at(-1)?.version!==body.version)
    throw new ApiError("validation_failed","История изменилась. Обновите страницу.");
  const dir=root+"/inbox/story-hidden", path=dir+"/"+id+".json";
  if(body.hidden){
    await Deno.mkdir(dir,{recursive:true});
    const tmp=dir+"/"+crypto.randomUUID()+".tmp";
    await Deno.writeTextFile(tmp,JSON.stringify({story:id,version:body.version,actor,at:new Date().toISOString()}));
    await Deno.rename(tmp,path);
  }else{
    try{await Deno.remove(path);}catch(e){if(!(e instanceof Deno.errors.NotFound))throw e;}
  }
  return c.json({hidden:body.hidden});
});
selection.post("/recommend/:id", async c => {
  const actor = permit(c.get("principal"), "edit").contributorId;
  const id = c.req.param("id");
  const body = await c.req.json();
  const state = await read<State|null>(stage+"/stage2.json",null);
  if(!uuid.test(id) || !state?.active[id] || state.stories[id].at(-1)?.version!==body.version)
    throw new ApiError("validation_failed","История изменилась. Обновите страницу.");
  const dir=root+"/inbox/story-recommendations";
  await Deno.mkdir(dir,{recursive:true});
  const path=dir+"/"+id+".json";
  const tmp=dir+"/"+crypto.randomUUID()+".tmp";
  await Deno.writeTextFile(tmp,JSON.stringify({story:id,version:body.version,actor,at:new Date().toISOString()}));
  try { await Deno.link(tmp,path); } catch(e){if(!(e instanceof Deno.errors.AlreadyExists))throw e;} finally {await Deno.remove(tmp);}
  return c.json({recommended:true});
});
selection.get("/", async (c) => {
  const categories =
    await sql`select id,short_title,color from app.news_categories where is_active order by sort_order,id`;
  const state = await read<State | null>(stage + "/stage2.json", null);
  const summaries=await read<Record<string,{inputs:Story["inputs"];summary:string}>>(stage+"/story-summaries.json",{});
  const rows = await Promise.all(
    Object.keys(state?.active ?? {}).map(async (id) => ({
      ...current(state!, id),
      synopsis: summaries[id] && JSON.stringify(summaries[id].inputs)===JSON.stringify(state!.stories[id].at(-1)!.inputs)
        ? summaries[id].summary : undefined,
      recommended: !!await read(root+"/inbox/story-recommendations/"+id+".json",null),
      history: (await read<Entry[]>(memory + "/" + id + ".json", [])).map((x) => x.event),
    })),
  );
  c.header("Cache-Control", "private, no-store");
  rows.sort((a,b)=>Number(b.recommended)-Number(a.recommended));
  return c.json({ categories, rows, queueReady: state !== null });
});
selection.get("/history", async (c) => {
  const rows: Entry[] = [];
  try {
    for await (const f of Deno.readDir(memory)) {
      if (f.isFile && uuid.test(f.name.slice(0, -5)) && f.name.endsWith(".json")) {
        rows.push(...await read<Entry[]>(memory + "/" + f.name, []));
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  return c.json(
    rows.map(({ story, event }) => ({ story, event })).sort((a, b) =>
      b.event.at.localeCompare(a.event.at)
    ),
  );
});
selection.get("/catalog/:id", async (c) => {
  const id = c.req.param("id");
  if (!uuid.test(id)) throw new ApiError("validation_failed", "Некорректный UID истории.");
  const entry = (await read<Entry[]>(memory + "/" + id + ".json", [])).at(-1);
  if (!entry?.event.data.to_catalog) {
    throw new ApiError("not_found", "История не отмечена для каталога.");
  }
  const intakeId = entry.event.uid;
  if ((await sql`select id from app.entity_intake where id=${intakeId}`).length) {
    return c.json(await loadIntake(sql, intakeId));
  }
  const sources = entry.event.data.evidence_snapshot.filter((s) => /^https?:\/\//i.test(s)).map(
    (url) => ({
      id: crypto.randomUUID(),
      url,
      title: entry.story.data.summary,
      description: "Требуется проверка источника.",
      author: "",
      publisher: "",
      published_at: null,
      media: [],
    }),
  );
  return c.json({
    id: intakeId,
    title: entry.story.data.summary,
    description: entry.event.data.reason,
    status: "proposed",
    reason: "",
    target_entity_id: null,
    version: 0,
    sources,
  });
});
selection.post("/:id", async (c) => {
  const id = c.req.param("id");
  const actor = permit(c.get("principal"), "edit").contributorId;
  const b = await c.req.json().catch(() => null);
  const invalid = () =>
    new ApiError(
      "validation_failed",
      "Проверьте действие, обоснование, оценки и условие пересмотра.",
    );
  if (
    !uuid.test(id) || !b || typeof b.operation_uid !== "string" || !uuid.test(b.operation_uid) || !Number.isInteger(b.version) ||
    !Number.isInteger(b.previous) ||
    !["watch", "reject", "dossier"].includes(b.action) || typeof b.reason !== "string" ||
    !b.reason.trim() || b.reason.length > 4000 ||
    (b.action === "watch" &&
      (typeof b.revisit_when !== "string" || !b.revisit_when.trim() ||
        b.revisit_when.length > 2000)) ||
    typeof b.to_catalog !== "boolean" || !Array.isArray(b.votes) || b.votes.some((v: Vote) =>
      !v || !uuid.test(v.argument_uid) || !["yes", "no", "unrated"].includes(v.vote)
    ) ||
    new Set(b.votes.map((v: Vote) =>
        v.argument_uid
      )).size !== b.votes.length
  ) throw invalid();
  const data: Decision = {
    action: b.action,
    reason: b.reason.trim(),
    revisit_when: b.action === "watch" ? b.revisit_when.trim() : null,
    votes: b.votes.map((v: Vote) => ({ argument_uid: v.argument_uid, vote: v.vote })),
    to_catalog: b.to_catalog,
  };
  const budget = b.budget_kopecks ?? 0;
  if (!Number.isSafeInteger(budget) || budget < 0 || (data.action !== "dossier" && budget !== 0)) throw invalid();
  const request = JSON.stringify(budget ? [actor, b.version, b.previous, data, budget] : [actor, b.version, b.previous, data]);
  await Deno.mkdir(memory, { recursive: true });
  using lock = await Deno.open(memory + "/" + id + ".lock", {
    read: true,
    write: true,
    create: true,
  });
  await lock.lock(true);
  const path = memory + "/" + id + ".json";
  const entries = await read<Entry[]>(path, []);
  const repeated = entries.find((x) => x.event.operation_uid === b.operation_uid);
  if (repeated) {
    if (repeated.request !== request) {
      throw new ApiError("version_conflict", "UID операции уже использован.");
    }
    return c.json(repeated.event);
  }
  using sourceLock = await Deno.open(stage + "/stage2.lock");
  await sourceLock.lock(false);
  const state = await read<State | null>(stage + "/stage2.json", null);
  if (!state?.active[id]) throw new ApiError("not_found", "История вышла из активной ленты.");
  const { story, sources } = current(state, id);
  if (story.version !== b.version || entries.length !== b.previous) {
    throw new ApiError("version_conflict", "История изменилась. Обновите выбор.");
  }
  if (data.votes.some((v) => !story.data.arguments.some((a) => a.uid === v.argument_uid))) {
    throw invalid();
  }
  const event: Event = {
    schema_version: 1,
    step: 4,
    uid: entries[0]?.event.uid ?? crypto.randomUUID(),
    version: entries.length + 1,
    actor_uid: actor,
    at: new Date().toISOString(),
    operation_uid: b.operation_uid,
    inputs: [{ uid: id, version: story.version }],
    data: {
      ...data,
      evidence_snapshot: [
        ...new Set(
          [story.data.summary, ...sources.flatMap((s) => [s.title, ...s.urls])].filter(Boolean),
        ),
      ],
      budget_kopecks: budget,
    },
  };
  const tmp = await Deno.makeTempFile({ dir: memory });
  try {
    {
      using f = await Deno.open(tmp, { write: true });
      const bytes = new TextEncoder().encode(
        JSON.stringify([...entries, { event, story, request }]),
      );
      let offset = 0;
      while (offset < bytes.length) offset += await f.write(bytes.subarray(offset));
      await f.sync();
    }
    await Deno.rename(tmp, path);
  } finally {
    await Deno.remove(tmp).catch((e) => {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    });
  }
  return c.json(event, 201);
});
