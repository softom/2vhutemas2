import {sourceWeight} from "./sourceAuthority.ts";
import { axisCoverage } from "./axisCoverage.ts";
import { loadEntityLinks } from "./publicCard.ts";
import { sql } from "./db.ts";
type Row = Record<string, any>;
export async function publishedStyleEvidence(id: number) {
  const links = (await loadEntityLinks(id, false)).filter((l) =>
    l.direction === "outgoing" &&
    ["art_epochs", "art_styles", "form_method", "morphological_trait"].includes(
      l.other_type_code || "",
    )
  );
  const evidence = links.flatMap((l) =>
    l.citations.filter((c) => c.quote.trim()).map((c) => ({
      axis: l.other_type_code,
      concept_id: l.other_id,
      relation: l.role,
      source_id: String(c.source_entity_id),
    }))
  );
  const ids = [...new Set(evidence.map((p) => p.source_id))];
  const sites=await sql<Row>`select distinct v->>'text_value' as url from app.links l
    join app.link_roles lr on lr.id=l.role_id and lr.code in ('architect','author')
    join app.entities author on author.id=case when l.from_entity_id=${id} then l.to_entity_id else l.from_entity_id end
    join app.revisions r on r.id=author.published_revision_id
    cross join lateral jsonb_array_elements(r.snapshot->'values') v
    join app.parameters p on p.id=(v->>'parameter_id')::uuid and p.code='website_url'
    where ${id} in(l.from_entity_id,l.to_entity_id) and l.status<>'archived'`;
  const urls = ids.length
    ? await sql<Row>`select e.id::text as uid,t.code entity_type, fields.url
  from app.entities e join app.revisions r on r.id=e.published_revision_id
  join app.entity_types t on t.id=(r.snapshot->'entity'->>'type_id')::uuid
  left join lateral (select v->>'text_value' as url from jsonb_array_elements(r.snapshot->'values') v join app.parameters p on p.id=(v->>'parameter_id')::uuid where p.code='url') fields on true
  where e.id=any(${ids}::bigint[])`
    : [];
  return { evidence, urls, sites:sites.map(s=>s.url) };
}
type Published = { evidence: Row[]; urls: Row[]; sites?: string[] };
function address(raw: unknown) {
  try {
    const u = new URL(String(raw));
    if (!["https:", "http:"].includes(u.protocol)) return "";
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key)) u.searchParams.delete(key);
    }
    return "url:" + u.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}
export function combinedStyleCoverage(
  published: Published | undefined,
  proposals: Row[],
  sources: Row[],
  task: Row,
) {
  const parents = new Map<string, string>();
  function root(key: string): string {
    let current = key;
    while (parents.has(current)) current = parents.get(current)!;
    if (current !== key) parents.set(key, current);
    return current;
  }
  function join(uid: string, url: unknown) {
    const addr = address(url);
    if (!addr) return;
    const a = root(uid), b = root(addr);
    if (a !== b) parents.set(b, a);
  }
  for (const row of published?.urls || []) join("entity:" + row.uid, row.url);
  for (const row of sources) if (row.source_uid) join("corpus:" + row.source_uid, row.source_url);
  const weights = new Map<string, number>();
  function rate(key: string,row: Row) {
    const uid = root(key);
    weights.set(uid, Math.max(weights.get(uid) || 0,sourceWeight(row,published?.sites,task.domainRegistry)));
  }
  for (const row of published?.urls || []) rate("entity:"+row.uid,row);
  for (const row of sources) rate("corpus:"+row.source_uid,row);
  const evidence = (published?.evidence || []).map((p) => ({
    ...p,
    source_id: root("entity:" + p.source_id),
  }));
  for (const p of proposals) {
    if (p.source_id) evidence.push({ ...p, source_id: root("corpus:" + p.source_id) });
  }
  const coverage = axisCoverage(evidence.map(p=>({...p,weight:weights.get(p.source_id) ?? sourceWeight({})})), task);
  return {...coverage, source_weights:Object.fromEntries(sources.filter(row=>row.source_uid).map(row=>[row.source_uid,weights.get(root("corpus:"+row.source_uid))]))};
}
