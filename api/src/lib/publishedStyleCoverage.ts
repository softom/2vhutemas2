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
  const urls = ids.length
    ? await sql<Row>`select e.id::text as uid,v->>'text_value' as url
  from app.entities e join app.revisions r on r.id=e.published_revision_id
  cross join lateral jsonb_array_elements(r.snapshot->'values') v
  join app.parameters p on p.id=(v->>'parameter_id')::uuid and p.code='url'
  where e.id=any(${ids}::bigint[]) and v->>'text_value' is not null`
    : [];
  return { evidence, urls };
}
type Published = { evidence: Row[]; urls: Row[] };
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
  const evidence = (published?.evidence || []).map((p) => ({
    ...p,
    source_id: root("entity:" + p.source_id),
  }));
  for (const p of proposals) {
    if (p.source_id) evidence.push({ ...p, source_id: root("corpus:" + p.source_id) });
  }
  return axisCoverage(evidence, task);
}
