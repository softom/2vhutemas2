import { Hono } from "hono";
import type { AppEnv } from "../lib/http.ts";
import { require as permit } from "../lib/auth.ts";
import { ApiError } from "../lib/errors.ts";
import { sql, transaction, type Tx } from "../lib/db.ts";
import { publishOwnerRevision } from "../lib/ownedVersions.ts";
import { writeIndicators, writeText } from "./indicators.ts";
import { loadIntake } from "./entityIntake.ts";

const root = Deno.env.get("NEWS_ROBOT_DIR") ?? "/news-robot";
const inbox = root + "/inbox";
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const conflict = (msg: string) => new ApiError("version_conflict", msg);
const invalid = (msg: string) => new ApiError("validation_failed", msg);
interface Ref {
  uid: string;
  version: number;
}
interface Stage<T> extends Ref {
  schema_version: 1;
  step: number;
  at: string;
  actor_uid: string;
  operation_uid: string;
  inputs: Ref[];
  data: T;
}
interface Evidence {
  uid: string;
  url: string;
  locator: string;
  role: string;
  access: string;
}
interface Claim {
  uid: string;
  text: string;
  evidence_uids: string[];
}
interface Bundle {
  record: Stage<{ claims: Claim[]; evidence: Evidence[]; questions: string[]; gaps: string[] }>;
  claim_map: { claim_uid: string; evidence_uid: string; role: string }[];
  fragments: { url: string; locator: string; text: string }[];
}
interface Analysis {
  outcome: "write" | "collect_more" | "hold";
  angle: string;
  opinion: string | null;
  claims: string[];
  notes: string[];
}
interface News {
  entity_uid: number;
  revision_uid: string;
  title: string;
  media_uids: string[];
  link_uids: number[];
  verify: "passed";
  review: "approved" | "pending";
  reviewer_uid: string | null;
}
interface Slot {
  entity_uid: number;
  revision_uid: string;
  status: "scheduled" | "withdrawn" | "published";
  slot_at: string;
  published_revision_uid: string | null;
}
interface State {
  decision_uid?: string;
  category_uid?: string;
  writing_budget?: number;
  supplements?: Record<string, { url: string; pdf: boolean }>;
  analyses: Stage<Analysis>[];
  news: Stage<News>[];
  history: Stage<Slot>[];
  slot: string;
  seen?: { token: string; actor: string; revision: string; digest: string };
  approved?: string;
  operations: Record<string, string>;
}
interface QueueItem {
  story_key: string;
  date: string;
  time: string;
  editor_order?: string;
  release?: Stage<Slot>;
  [k: string]: unknown;
}
const ref = (v: Ref) => ({ uid: v.uid, version: v.version });
function event<T>(
  step: number,
  prior: Stage<T> | undefined,
  actor: string,
  operation: string,
  inputs: Ref[],
  data: T,
): Stage<T> {
  return {
    schema_version: 1,
    step,
    uid: prior?.uid ?? crypto.randomUUID(),
    version: (prior?.version ?? 0) + 1,
    actor_uid: actor,
    operation_uid: operation,
    at: new Date().toISOString(),
    inputs: inputs.map(ref),
    data,
  };
}
async function json<T>(path: string, otherwise: T): Promise<T> {
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return otherwise;
    throw e;
  }
}
async function save(path: string, value: unknown) {
  const tmp = await Deno.makeTempFile({ dir: path.slice(0, path.lastIndexOf("/")) });
  try {
    await Deno.writeTextFile(tmp, JSON.stringify(value));
    await Deno.rename(tmp, path);
  } finally {
    await Deno.remove(tmp).catch((e) => {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    });
  }
}
export async function readEditorBundle(id: string) {
  if (!uuid.test(id)) throw invalid("Некорректный UID заказа");
  const dir = root + "/state/dossiers/" + id;
  let version = 0;
  try {
    for await (const f of Deno.readDir(dir)) {
      if (f.isFile && /^\d+\.json$/.test(f.name)) {
        version = Math.max(version, Number(f.name.split(".")[0]));
      }
    }
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
  const bundle = await json<Bundle | null>(dir + "/" + version + ".json", null);
  if (!bundle) throw new ApiError("not_found", "Досье ещё не собрано");
  return bundle;
}
const pathFor = (id: string) => inbox + "/news-editor/" + id + ".json";
const readState = (id: string) =>
  json<State>(pathFor(id), { analyses: [], news: [], history: [], slot: "", operations: {} });
const queue = () => json<{ items: QueueItem[] }>(inbox + "/queue.json", { items: [] });
const latest = <T>(a: T[]) => a.at(-1);
const same = (a: Ref | undefined, b: Ref) => a?.uid === b.uid && a.version === b.version;
function requireCurrent(s: State, b: Bundle) {
  const a = latest(s.analyses), n = latest(s.news);
  if (
    !n || !a || a.data.outcome !== "write" || !same(n.inputs[0], b.record) || !same(n.inputs[1], a)
  ) throw conflict("Требуется генерация по текущим Досье и Анализу.");
  return n;
}
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
interface Written {
  title: string;
  lead: string;
  paragraphs: string[];
}
function compose(b: Bundle, a: Analysis, category: string, written?: Written) {
  const blocks: {
    type: string;
    content: unknown[];
    props: Record<string, unknown>;
    children: unknown[];
    id: string;
  }[] = [];
  function paragraph(text: string, url?: string) {
    const chunk = { type: "text", text, styles: {} };
    blocks.push({
      id: crypto.randomUUID(),
      type: "paragraph",
      props: {},
      children: [],
      content: url ? [{ type: "link", href: url, content: [chunk] }] : [chunk],
    });
  }
  const used = new Map<string, Evidence>();
  const chosen = a.claims.map((id) => b.record.data.claims.find((x) => x.uid === id));
  if (!chosen.length) throw invalid("Выберите утверждения для новости");
  for (const claim of chosen) {
    if (!claim) throw conflict("Утверждение отсутствует в Досье");
    const sources = b.record.data.evidence.filter((e) =>
      claim.evidence_uids.includes(e.uid) && e.access !== "unavailable" &&
      b.fragments.some((f) =>
        f.url === e.url && f.locator === e.locator && norm(f.text).includes(norm(claim.text))
      )
    );
    if (!sources.length) throw invalid("Сверка не нашла фрагмент для утверждения: " + claim.text);
    if (b.claim_map.some((x) => x.claim_uid === claim.uid && x.role === "disputes")) {
      throw invalid("Для спорного утверждения нужен добор и уточнение формулировки");
    }
    if (!written) paragraph(claim.text);
    for (const e of sources) used.set(e.uid, e);
  }
  if (written) {
    paragraph(written.lead);
    for (const p of written.paragraphs) paragraph(p);
  }
  if (
    category === "a3d47d57-d5e8-5adc-86c9-0b6a53b42a9a" &&
    b.record.data.evidence.some((e) => e.role === "primary" && e.access === "abstract_only") &&
    !b.record.data.evidence.some((e) => e.role === "primary" && e.access === "full")
  ) paragraph("Исследование представлено по аннотации.");
  if (a.opinion) paragraph("Мнение редакции. " + a.opinion);
  for (const e of used.values()) paragraph(e.locator, e.url);
  const title = norm(chosen[0]!.text).split(/(?<=[.!?])\s/)[0];
  return { title: written?.title ?? title, blocks };
}
async function manifest(tx: Tx, id: number) {
  const [row] = await tx<
    { revision: string; title: string; body: unknown; status: string; published: string | null }
  >`
    select e.working_revision_id as revision,e.title_ru as title,r.snapshot->'body_json' as body,e.status,e.published_revision_id as published
    from app.entities e join app.revisions r on r.id=e.working_revision_id where e.id=${id} for update of e`;
  if (!row || row.status === "archived") throw conflict("Черновик снят или отсутствует");
  const links = await tx<
    {
      id: string;
      revision: string;
      other: string;
      title: string;
      asset: string | null;
      target_revision: string;
      caption: unknown;
      files: unknown;
      credit: Record<string, string> | null;
    }
  >`
    select l.id::text,l.working_revision_id as revision,l.note,l.sort_order,l.is_primary,l.role_id,l.status,t.id::text as other,t.title_ru as title,
      t.working_revision_id as target_revision,ma.id::text as asset,lr.snapshot->'body_json' as caption,
      (select jsonb_agg(f.id order by f.id) from app.media_files f where f.asset_id=ma.id and f.is_current) as files,
      (select jsonb_object_agg(p.code,v.text_value order by i.sort_order,v.sort_order) from app.indicators i
        join app.indicator_values v on v.indicator_id=i.id join app.parameters p on p.id=v.parameter_id
        where i.entity_id=ma.entity_id and p.code in ('image_author','rights_holder','image_source_url','license','source_caption')) as credit
    from app.links l join app.entities t on t.id=case when l.from_entity_id=${id} then l.to_entity_id else l.from_entity_id end
    left join app.media_assets ma on ma.entity_id=t.id and ma.archived_at is null
    left join app.revisions lr on lr.id=l.working_revision_id
    where l.status<>'archived' and (l.from_entity_id=${id} or l.to_entity_id=${id}) order by l.sort_order,l.id for share of t`;
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([row.revision, row.title, row.body, links])),
  );
  return {
    ...row,
    id,
    links,
    digest: Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join(""),
  };
}
async function draft(
  tx: Tx,
  actor: string,
  b: Bundle,
  a: Analysis,
  n: Stage<News> | undefined,
  slot: string,
  op: string,
  category: string,
  signature: string,
  written?: Written,
) {
  const generated = compose(b, a, category, written);
  const slug = "news-d-" + b.record.inputs[0].uid;
  let [existing] = await tx<
    {
      id: string;
      revision: string;
      material: string;
      snapshot: { editor_operation?: string; editor_signature?: string };
    }
  >`
    select e.id::text,e.working_revision_id as revision,m.id as material,r.snapshot from app.entities e
    join app.materials m on m.entity_id=e.id join app.revisions r on r.id=e.working_revision_id
    where e.id=${
    n?.data.entity_uid ?? 0
  } or exists(select from app.revisions first where first.material_id=m.id
      and first.snapshot->>'editor_decision_uid'=${b.record.inputs[0].uid}) for update of e`;
  if (existing?.snapshot.editor_operation === op) {
    if (existing.snapshot.editor_signature !== signature) {
      throw conflict("Содержимое операции генерации изменилось");
    }
    return manifest(tx, Number(existing.id));
  }
  if (existing && (!n || existing.revision !== n.data.revision_uid)) {
    throw conflict("Рабочая редакция изменена. Ручные правки сохранены.");
  }
  let id: number, material: string;
  if (existing) {
    id = Number(existing.id);
    material = existing.material;
    await tx`update app.entities set title_ru=${generated.title} where id=${id}`;
    const [y, month, d] = slot.slice(0, 10).split("-").map(Number);
    await tx`update app.indicator_values v set date_start_year=${y},date_start_month=${month},date_start_day=${d}
      from app.indicators i,app.parameters p where i.id=v.indicator_id and i.entity_id=${id} and p.id=v.parameter_id and p.code='news_release'`;
    await tx`update app.indicator_values v set text_value=${
      slot.slice(11)
    } from app.indicators i,app.parameters p
      where i.id=v.indicator_id and i.entity_id=${id} and p.id=v.parameter_id and p.code='news_release_time'`;
  } else {
    const [e] =
      await tx`insert into app.entities(type_id,slug,title_ru,news_category_id) select id,${slug},${generated.title},${category}::uuid from app.entity_types where code='news' returning id`;
    id = Number(e.id);
    const [m] =
      await tx`insert into app.materials(kind,entity_id,created_by) values('entity',${id},${actor}) returning id`;
    material = String(m.id);
    await tx`insert into app.material_credits(material_id,contributor_id,credit_role) values(${material},${actor},'author')`;
    const [y, month, d] = slot.slice(0, 10).split("-").map(Number);
    await writeIndicators(tx, id, [{
      title: "Сведения",
      is_current: true,
      values: [{
        parameter: "news_release",
        date_start_year: y,
        date_start_month: month,
        date_start_day: d,
      }, { parameter: "news_release_time", text_value: slot.slice(11) }],
    }]);
  }
  await writeText(tx, id, generated.blocks, true);
  await tx`insert into app.revisions(material_id,base_revision_id,edited_by,operation,summary,snapshot)
    values(${material},${existing?.revision ?? null},${actor},${
    existing ? "edit" : "create"
  },'Новость из Досье',
    app.entity_snapshot(${id}) || jsonb_build_object('editor_operation',${op}::text,'editor_signature',${signature}::text,'editor_decision_uid',${
    b.record.inputs[0].uid
  }::text))`;
  return manifest(tx, id);
}
export const editor = new Hono<AppEnv>();
interface Intent {
  id: string;
  queue: { items: QueueItem[] };
  state: State;
}
export async function recoverEditorQueue() {
  const path = inbox + "/editor-commit.json", pending = await json<Intent | null>(path, null);
  if (!pending) return;
  if (!uuid.test(pending.id)) throw invalid("Некорректное задание восстановления Стека");
  await save(inbox + "/queue.json", pending.queue);
  await save(pathFor(pending.id), pending.state);
  await Deno.remove(path);
}
editor.use("/:id/*", async (c, next) => {
  if (!uuid.test(c.req.param("id") ?? "")) throw invalid("Некорректный UID");
  await next();
});
editor.get("/:id", async (c) => {
  permit(c.get("principal"), "edit");
  const id = c.req.param("id");
  if (!uuid.test(id)) throw invalid("Некорректный UID");
  c.header("cache-control", "private, no-store");
  const state = await readState(id);
  return c.json({
    bundle: await readEditorBundle(id),
    analyses: state.analyses,
    news: state.news,
    history: state.history,
    slot: state.slot,
    writing_budget: state.writing_budget ?? 0,
  });
});
editor.get("/:id/catalog/:evidence", async (c) => {
  permit(c.get("principal"), "edit");
  const id = c.req.param("id"), evidence = c.req.param("evidence");
  if (!uuid.test(id) || !uuid.test(evidence)) throw invalid("Некорректный UID");
  const b = await readEditorBundle(id), e = b.record.data.evidence.find((x) => x.uid === evidence);
  if (!e) throw new ApiError("not_found", "Свидетельство отсутствует в Досье");
  if ((await sql`select id from app.entity_intake where id=${e.uid}`).length) {
    return c.json(await loadIntake(sql, e.uid));
  }
  const text = b.fragments.find((f) => f.url === e.url && f.locator === e.locator)?.text ?? "";
  return c.json({
    id: e.uid,
    title: e.locator,
    description: text,
    status: "proposed",
    reason: "",
    target_entity_id: null,
    version: 0,
    sources: [{
      id: crypto.randomUUID(),
      url: e.url,
      title: e.locator,
      description: text,
      author: "",
      publisher: "",
      published_at: null,
      media: [],
    }],
  });
});
editor.post("/:id/:action", async (c) => {
  const id = c.req.param("id"), action = c.req.param("action");
  const p = permit(
    c.get("principal"),
    ["approve", "queue", "withdraw", "release"].includes(action) ? "publish" : "edit",
  );
  if (!uuid.test(id)) throw invalid("Некорректный UID");
  const body = await c.req.json();
  if (!uuid.test(body.operation_uid ?? "")) throw invalid("Требуется UID операции");
  const op = body.operation_uid, actor = p.contributorId;
  await Deno.mkdir(inbox + "/news-editor", { recursive: true });
  using lock = await Deno.open(inbox + "/release.lock", { write: true, create: true });
  await lock.lock(true);
  await recoverEditorQueue();
  const s = await readState(id), b = await readEditorBundle(id), q = await queue();
  const item = q.items.find((x) => x.editor_order === id);
  const signature = Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify([actor, action, body])),
      ),
    ),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
  if (s.operations[op]) {
    if (s.operations[op] !== signature) throw conflict("UID операции использован");
    return c.json({ ok: true });
  }
  if (
    action !== "release" &&
    (body.dossier_version !== b.record.version ||
      body.analysis_version !== (latest(s.analyses)?.version ?? 0) ||
      body.news_version !== (latest(s.news)?.version ?? 0))
  ) throw conflict("Обновите экран: версия изменилась");
  if (
    ["analyse", "generate", "manual", "approve"].includes(action) &&
    item?.release?.data.status === "scheduled"
  ) throw conflict("Сначала снимите просмотренную редакцию со Стека");
  if (action === "analyse") {
    const { outcome, angle, opinion, claims, notes } = body;
    if (
      !["hold", "write", "collect_more"].includes(outcome) || typeof angle !== "string" ||
      !angle.trim() || angle.length > 2000 ||
      typeof opinion !== "string" || opinion.length > 6000 || !Array.isArray(notes) ||
      notes.some((x) => typeof x !== "string" || !x.trim()) ||
      !Array.isArray(claims) || claims.some((x) =>
        !b.record.data.claims.some((k) => k.uid === x)
      ) || (outcome === "write" && !claims.length)
    ) throw invalid("Проверьте ракурс, утверждения и заметки");
    const writingBudget = body.writing_budget ?? 0;
    if (!Number.isSafeInteger(writingBudget) || writingBudget < 0) {
      throw invalid("Некорректный бюджет");
    }
    if (writingBudget > 0) {
      for await (const f of Deno.readDir(inbox + "/selection-memory")) {
        if (!f.name.endsWith(".json")) continue;
        const entries = await json<
          { event: { operation_uid: string }; story: { data: { category_uid: string } } }[]
        >(inbox + "/selection-memory/" + f.name, []);
        const match = entries.find((x) => x.event.operation_uid === id);
        if (match) {
          s.category_uid = match.story.data.category_uid;
          break;
        }
      }
    }
    s.writing_budget = writingBudget;
    if (body.source_url || body.pdf) {
      if (
        outcome !== "collect_more" || typeof body.source_url !== "string" ||
        !/^https?:\/\//i.test(body.source_url)
      ) throw invalid("Для добора укажите URL первоисточника");
      if (body.pdf) {
        if (typeof body.pdf !== "string" || body.pdf.length > 8_000_000) {
          throw invalid("PDF слишком велик");
        }
        const bytes = Uint8Array.from(atob(body.pdf), (c) => c.charCodeAt(0));
        if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") throw invalid("Ожидается PDF");
        await Deno.mkdir(inbox + "/editor-pdf", { recursive: true });
        await Deno.writeFile(inbox + "/editor-pdf/" + op + ".pdf", bytes);
      }
      (s.supplements ??= {})[op] = { url: body.source_url, pdf: !!body.pdf };
    }
    s.analyses.push(
      event(6, latest(s.analyses), actor, op, [b.record], {
        outcome,
        angle,
        opinion: opinion || null,
        claims: [...new Set<string>(claims)],
        notes,
      }),
    );
    delete s.seen;
    delete s.approved;
  } else if (action === "generate") {
    const a = latest(s.analyses);
    if (!a || a.data.outcome !== "write" || !same(a.inputs[0], b.record)) {
      throw conflict("Требуется анализ этой версии с решением писать");
    }
    if (!s.news.length) permit(p, "create_delete");
    const slot = String(body.slot ?? "");
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(slot) ||
      !(Deno.env.get("NEWS_RELEASE_SLOTS") ?? "09:30,13:00,18:00").split(",").includes(
        slot.slice(11),
      ) || !Number.isFinite(Date.parse(slot + ":00+03:00"))
    ) throw invalid("Выберите дату и слот по Москве");
    const memory = inbox + "/selection-memory";
    let category = "";
    for await (const f of Deno.readDir(memory)) {
      if (!f.name.endsWith(".json")) continue;
      const entries = await json<
        { event: { operation_uid: string }; story: { data: { category_uid: string } } }[]
      >(memory + "/" + f.name, []);
      const match = entries.find((x) => x.event.operation_uid === id);
      if (match) {
        category = match.story.data.category_uid;
        break;
      }
    }
    if (!uuid.test(category)) throw conflict("Не найдено исходное решение выбора");
    let written: Written | undefined;
    if (s.writing_budget) {
      const result = await json<{ status: string; news: Written } | null>(
        root + "/state/dossiers/" + id + "/writing-" + a.operation_uid + ".json",
        null,
      );
      if (result?.status !== "passed") {
        throw conflict(
          result?.status === "failed"
            ? "Сверка отклонила текст. Уточните анализ."
            : "Ожидается письмо и сверка. Проверьте лимит, модель и настройки робота.",
        );
      }
      written = result.news;
    }
    s.decision_uid = b.record.inputs[0].uid;
    let prior = latest(s.news);
    if (!prior) {
      for await (const f of Deno.readDir(inbox + "/news-editor")) {
        if (!f.name.endsWith(".json") || f.name === id + ".json") continue;
        const other = await json<State | null>(inbox + "/news-editor/" + f.name, null);
        if (other?.decision_uid !== s.decision_uid || !other?.news.length) continue;
        const candidate = latest(other.news)!;
        if (!prior || candidate.version > prior.version) prior = candidate;
      }
      if (
        prior && q.items.some((x) =>
          x.release?.data.entity_uid === prior?.data.entity_uid &&
          x.release?.data.status === "scheduled"
        )
      ) throw conflict("Предыдущая редакция ещё в Стеке");
    }
    const m = await transaction(
      actor,
      (tx) => draft(tx, actor, b, a.data, prior, slot, op, category, signature, written),
    );
    s.news.push(
      event(7, prior, actor, op, [b.record, a, ...(prior ? [prior] : [])], {
        entity_uid: m.id,
        revision_uid: m.revision,
        title: m.title,
        media_uids: m.links.flatMap((l) => l.asset ? [l.asset] : []),
        link_uids: m.links.map((l) => Number(l.id)),
        verify: "passed",
        review: "pending",
        reviewer_uid: null,
      }),
    );
    s.slot = slot;
    delete s.seen;
    delete s.approved;
  } else if (action === "withdraw") {
    if (!item?.release || item.release.data.status !== "scheduled") {
      throw conflict("Редакция уже снята или выпущена");
    }
    const withdrawn = event(8, item.release, actor, op, item.release.inputs, {
      ...item.release.data,
      status: "withdrawn" as const,
    });
    s.history.push(withdrawn);
    q.items = q.items.filter((x) => x !== item);
  } else {
    const n = requireCurrent(s, b);
    const preview = await transaction(actor, async (tx) => {
      // Prevent graph, media and caption changes between final comparison and publication.
      if (action === "release") {
        await tx`lock table app.links,app.media_assets,app.media_files in share mode`;
      }
      const m = await manifest(tx, n.data.entity_uid);
      if (action === "manual") {
        const a = latest(s.analyses)!;
        const selected = b.record.data.claims.filter((x) => a.data.claims.includes(x.uid));
        const allowed = selected.map((x) => norm(x.text));
        const supported = (t: string) =>
          !!t.trim() &&
          allowed.some((x) => x === norm(t) || x.split(/(?<=[.!?])\s+/).includes(norm(t)));
        if (!supported(m.title) || !Array.isArray(m.body)) {
          throw invalid("Заголовок или формат ручной правки не подтверждён Досье");
        }
        const ev = b.record.data.evidence.filter((e) =>
          selected.some((k) => k.evidence_uids.includes(e.uid))
        );
        for (const block of m.body) {
          if (
            block.type !== "paragraph" || block.children?.length || !Array.isArray(block.content)
          ) throw invalid("Проверьте дополнительные блоки вручную");
          if (block.content.every((p: { type: string }) => p.type === "text")) {
            const t = block.content.map((p: { text: string }) => p.text).join("");
            if (t.trim() && !supported(t) && t !== "Мнение редакции. " + a.data.opinion) {
              throw invalid("В ручной правке есть неподтверждённый фрагмент");
            }
          } else if (
            !block.content.every((p: { type: string; href: string; content: { text: string }[] }) =>
              p.type === "link" &&
              ev.some((x) =>
                x.url === p.href && x.locator === p.content.map((t) => t.text).join("")
              )
            )
          ) throw invalid("Ссылка не подтверждена Досье");
        }
        s.news.push(
          event(7, n, actor, op, [b.record, a, n], {
            ...n.data,
            title: m.title,
            revision_uid: m.revision,
            media_uids: m.links.flatMap((l) => l.asset ? [l.asset] : []),
            link_uids: m.links.map((l) => Number(l.id)),
            review: "pending" as const,
            reviewer_uid: null,
          }),
        );
        delete s.seen;
        delete s.approved;
        return null;
      }
      if (m.revision !== n.data.revision_uid) {
        throw conflict("Редакция БД изменилась после генерации");
      }
      if (action === "preview") {
        s.seen = { token: crypto.randomUUID(), actor, revision: m.revision, digest: m.digest };
        return { ...m, token: s.seen.token };
      }
      if (action === "approve") {
        if (
          !s.seen || s.seen.actor !== actor || body.token !== s.seen.token ||
          m.digest !== s.seen.digest
        ) throw conflict("Сначала просмотрите текущую редакцию целиком");
        if (
          m.links.some((l) =>
            l.asset && /\bcc\b|creativecommons/i.test(l.credit?.license ?? "") &&
            (!l.credit?.image_author || !l.credit?.image_source_url)
          )
        ) throw invalid("Для CC-иллюстрации укажите автора и ссылку на статью");
        s.news.push(
          event(7, n, actor, op, n.inputs, {
            ...n.data,
            media_uids: m.links.flatMap((l) => l.asset ? [l.asset] : []),
            link_uids: m.links.map((l) => Number(l.id)),
            review: "approved" as const,
            reviewer_uid: actor,
          }),
        );
        s.approved = m.digest;
        delete s.seen;
      } else if (action === "queue" || action === "release") {
        if (n.data.review !== "approved" || !s.approved || s.approved !== m.digest) {
          throw conflict("Для этого состава нет утверждённого просмотра");
        }
        if (action === "queue") {
          if (item?.release?.data.status === "scheduled" && item.release.operation_uid !== op) {
            throw conflict("Редакция уже в Стеке");
          }
          if (m.published === m.revision) throw conflict("Эта редакция уже выпущена");
          if (q.items.some((x) => x !== item && x.date + "T" + x.time === s.slot)) {
            throw conflict("Слот уже занят");
          }
          const release = item && item.release && item.release.operation_uid === op
            ? item.release
            : event(8, latest(s.history), actor, op, [n], {
              entity_uid: n.data.entity_uid,
              revision_uid: m.revision,
              slot_at: s.slot + ":00+03:00",
              status: "scheduled" as const,
              published_revision_uid: null,
            });
          q.items = q.items.filter((x) => x !== item);
          q.items.push({
            story_key: id,
            editor_order: id,
            title: m.title,
            date: s.slot.slice(0, 10),
            time: s.slot.slice(11),
            added_at: release.at,
            by: p.displayName,
            approved_revision_id: m.revision,
            release,
          });
          s.history.push(release);
        } else {
          if (
            !item?.release || !same(item.release.inputs[0], n) ||
            item.release.data.revision_uid !== m.revision ||
            item.release.data.status !== "scheduled" ||
            Date.parse(item.release.data.slot_at) > Date.now()
          ) throw conflict("Задание выпуска изменилось или время ещё не наступило");
          if (m.published !== m.revision) {
            await publishOwnerRevision(
              tx,
              { kind: "entity", id: n.data.entity_uid },
              m.revision,
              actor,
              "Просмотренная редакция Досье",
            );
          }
          item.release = event(8, item.release, actor, op, [n], {
            ...item.release.data,
            status: "published" as const,
            published_revision_uid: m.revision,
          });
          s.history.push(item.release);
        }
      } else throw invalid("Неизвестное действие");
      return null;
    });
    if (preview) {
      await save(pathFor(id), s);
      return c.json(preview);
    }
  }
  s.operations[op] = signature;
  if (["queue", "release", "withdraw"].includes(action)) {
    await save(inbox + "/editor-commit.json", { id, queue: q, state: s });
    await recoverEditorQueue();
  } else await save(pathFor(id), s);
  return c.json({ ok: true });
});
