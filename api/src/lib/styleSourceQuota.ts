import {objectNameMatcher} from './researchBudget.ts';
type Row=Record<string,any>;

// Only source metadata counts: a word introduced by a search query is not evidence of genre.
export function criticalSource(row:Row) {
  const providers=[row.source_provider,...JSON.parse(row.source_observations||"[]").map((o:Row)=>o.provider)];
  if(providers.includes("OpenAlex"))return true;
  const title=String(row.source_title||"");
  return /\b(architectural criticism|critical (essay|appraisal|review)|interview|crítica|entrevista|critique architecturale)\b|архитектурн[а-яё]* критик|интервью|建築評論|建築訪談/iu.test(title);
}
export function firstStyleSources<T extends Row>(pool:T[],existing:T[],names:string[]) {
  const externalLimit=50,reserved=18;
  const matches=objectNameMatcher(names);
  const onTopic=(r:Row)=>matches([r.source_title,r.source_excerpt,r.source_text,r.source_url].filter(Boolean).join(" "));
  const eligible=pool.filter(r=>!criticalSource(r)||onTopic(r));
  const needed=Math.max(0,reserved-existing.filter(r=>criticalSource(r)&&onTopic(r)).length);
  const seats=Math.max(0,externalLimit-existing.length);
  const specialist=eligible.filter(criticalSource).slice(0,Math.min(needed,seats));
  const selected=new Set(specialist);
  const other=eligible.filter(row=>!selected.has(row)).slice(0,Math.max(0,seats-needed));
  return [...specialist,...other];
}
