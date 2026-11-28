import { Hono } from "hono";
import { links } from "../src/routes/links.ts";
import { entities } from "../src/routes/entities.ts";
import { editor } from "../src/routes/newsEditor.ts";
import type { AppEnv } from "../src/lib/http.ts";
import { ApiError } from "../src/lib/errors.ts";
import { sql } from "../src/lib/db.ts";
// Standalone integration check against a restored, disposable DB and a separate robot directory.
if (Deno.env.get("NEWS_EDITOR_COPY_TEST") !== "1") {
  throw Error("Run only on a disposable copy with NEWS_EDITOR_COPY_TEST=1");
}
const root = Deno.env.get("NEWS_ROBOT_DIR")!;
const [author] = await sql<
  { id: string }
>`select id from app.contributors where status='active' limit 1`;
const app = new Hono<AppEnv>();
app.use("*", async (c, next) => {
  c.set(
    "principal",
    c.req.header("guest") ? null : {
      contributorId: author.id,
      authUid: author.id,
      status: "active",
      displayName: "Копия",
      permissions: new Set(c.req.header("reader") ? ["edit"] : ["su"]),
    },
  );
  await next();
});
app.onError((e, c) => c.text(e.message, e instanceof ApiError ? e.status as 409 : 500));
app.route("/e", editor);
app.route("/entities", entities);
app.route("/links", links);
const op = crypto.randomUUID();
const fixture = Deno.env.get("FIXTURE")!;
const bundle = JSON.parse(await Deno.readTextFile(fixture));
bundle.record.inputs[0].uid = crypto.randomUUID();
await Deno.mkdir(root + "/state/dossiers/" + op, { recursive: true });
await Deno.writeTextFile(root + "/state/dossiers/" + op + "/1.json", JSON.stringify(bundle));
await Deno.mkdir(root + "/inbox/selection-memory", { recursive: true });
await Deno.writeTextFile(
  root + "/inbox/selection-memory/" + op + ".json",
  JSON.stringify([{
    story: { data: { category_uid: "00bad958-ec67-5a13-a6fd-6dd35f891ef8" } },
    event: { operation_uid: op },
  }]),
);
let av = 0, nv = 0;
async function call(
  action: string,
  extra: Record<string, unknown> = {},
  status = 200,
  headers: Record<string, string> = {},
) {
  const r = await app.request("/e/" + op + "/" + action, {
    method: "POST",
    headers,
    body: JSON.stringify({
      operation_uid: crypto.randomUUID(),
      dossier_version: bundle.record.version,
      analysis_version: av,
      news_version: nv,
      ...extra,
    }),
  });
  const s = await r.text();
  if (r.status !== status) throw Error(action + " " + r.status + " " + s);
  return r.ok ? JSON.parse(s) : null;
}
await call("queue", {}, 401, { guest: "1" });
await call("queue", {}, 403, { reader: "1" });
const claim = bundle.record.data.claims.find((c: { text: string }) => c.text.length > 5);
await call("analyse", {
  outcome: "write",
  angle: "Архивная справка",
  opinion: "",
  notes: [],
  claims: [claim.uid],
});
av++;
const slot = "2026-11-10T09:30";
await call("generate", { slot });
nv++;
await call("queue", {}, 409);
const prev = await call("preview");
await call("approve", { token: crypto.randomUUID() }, 409);
await call("approve", { token: prev.token }, 403, { reader: "1" });
await call("approve", { token: prev.token });
nv++;
await call("queue");
await call("withdraw");
await call("generate", { slot });
nv++;
await call("queue", {}, 409);
const p2 = await call("preview");
await call("approve", { token: p2.token });
nv++;
await call("queue");
const before = await (await app.request("/e/" + op)).json();
const id = before.news.at(-1).data.entity_uid;
async function patchTitle(title: string, revision: string) {
  const r = await app.request("/entities/" + id, {
    method: "PATCH",
    body: JSON.stringify({ base_revision_id: revision, title_ru: title }),
  });
  if (!r.ok) throw Error("PATCH " + r.status + " " + await r.text());
  return (await r.json()).revision_id;
}
const [target] =
  await sql`select id from app.entities where id<>${id} and is_published order by id limit 1`;
const lr = await app.request("/links", {
  method: "POST",
  body: JSON.stringify({
    from_entity_id: id,
    to_entity_id: Number(target.id),
    justification: { text: "Контроль состава копии" },
  }),
});
if (!lr.ok) throw Error(await lr.text());
const link = await lr.json();
await call("release", {}, 409);
await sql`update app.links set status='archived' where id=${link.id}`;
const changed = await patchTitle("Неподтверждённое число 987654321", p2.revision);
await call("release", {}, 409);
await call("withdraw");
await call("generate", { slot }, 409);
await call("manual", {}, 400);
const fixed = await patchTitle(p2.title, changed);
await call("manual");
nv++;
await call("queue", {}, 409);
const viewed = await call("preview");
if (viewed.revision !== fixed) throw Error("manual revision lost");
await call("approve", { token: viewed.token });
nv++;
await call("queue");
await call("release");
const state = await (await app.request("/e/" + op)).json();
if (state.history.at(-1).data.published_revision_uid !== viewed.revision) {
  throw Error("different publication");
}
const r = await sql`select published_revision_id from app.entities where id=${
  state.news.at(-1).data.entity_uid
}`;
if (r[0].published_revision_id !== viewed.revision) throw Error("DB revision mismatch");
await Deno.writeTextFile(
  root + "/events.json",
  JSON.stringify([...state.analyses, ...state.news, ...state.history]),
);
console.log(
  "OK checks for permissions, review, withdrawal, second edition, exact publication; UID",
  r[0].published_revision_id,
);
Deno.exit(0);
