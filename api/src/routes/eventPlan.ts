import { Hono } from "hono";
import { require as requirePermission } from "../lib/auth.ts";
import { sql } from "../lib/db.ts";
import { ApiError } from "../lib/errors.ts";
import type { AppEnv } from "../lib/http.ts";

const inbox = (Deno.env.get("NEWS_ROBOT_DIR") ?? "/news-robot") + "/inbox";
const entries = inbox + "/event-plan";
type Item = {entity_uid: string | null; title: string; date: string; time: string; source: string};
type QueueEntry = {date: string; time: string; title?: string; story_key: string; editor_order?: string; release?: {data?: {entity_uid?: number}}};
async function readFile<T>(path: string, fallback: T): Promise<T> {
  try { return JSON.parse(await Deno.readTextFile(path)); }
  catch (error) { if (error instanceof Deno.errors.NotFound) return fallback; throw error; }
}

export const eventPlan = new Hono<AppEnv>();
eventPlan.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "private, no-store");
});
eventPlan.get("/", async c => {
  requirePermission(c.get("principal"), "su");
  const queue = await readFile<{items: QueueEntry[]}>(inbox + "/queue.json", {items: []});
  const items: Item[] = queue.items.map(q => ({
    title: q.title || q.story_key, date: q.date, time: q.time,
    entity_uid: q.release?.data?.entity_uid ? String(q.release.data.entity_uid) : null,
    source: q.editor_order ? "Редакционный конвейер" : "Стек новостей",
  }));
  try {
    for await (const file of Deno.readDir(entries)) {
      if (!file.isFile || !file.name.endsWith(".json")) continue;
      const item = await readFile<Item | null>(entries + "/" + file.name, null);
      if (item) items.push(item);
    }
  } catch (error) { if (!(error instanceof Deno.errors.NotFound)) throw error; }
  items.sort((a,b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
  return c.json({items});
});
eventPlan.post("/entities", async c => {
  const principal = requirePermission(c.get("principal"), "publish");
  const input = await c.req.json().catch(() => null);
  const uid = String(input?.entity_uid ?? ""), date = String(input?.date ?? ""), time = String(input?.time ?? "");
  if (!/^[1-9]\d{0,15}$/.test(uid) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
    throw new ApiError("validation_failed", "Укажите UID сущности, дату и время по Москве");
  const [entity] = await sql<{title_ru:string}>`select title_ru from app.entities where id=${uid} and status <> 'archived'`;
  if (!entity) throw new ApiError("not_found", "Сущность не найдена");
  await Deno.mkdir(entries, {recursive:true});
  const target = entries + "/" + uid + "_" + date + "_" + time.replace(":","") + ".json";
  const temporary = await Deno.makeTempFile({dir:entries});
  try {
    const item = {entity_uid:uid, title:entity.title_ru || uid, date, time, source:"Сущность", actor_uid:String(principal.contributorId), added_at:new Date().toISOString()};
    await Deno.writeTextFile(temporary, JSON.stringify(item));
    try { await Deno.link(temporary,target); }
    catch (error) { if (error instanceof Deno.errors.AlreadyExists) return c.json(await readFile(target,null)); throw error; }
    return c.json(item,201);
  } finally { await Deno.remove(temporary); }
});
