import {sourceWeight} from "./sourceAuthority.ts";
import {distinctPages,objectNameMatcher} from './researchBudget.ts';
type Row=Record<string,any>;

// Only source metadata counts: a word introduced by a search query is not evidence of genre.
export function criticalSource(row:Row) {
  const providers=[row.source_provider,...JSON.parse(row.source_observations||"[]").map((o:Row)=>o.provider)];
  if(providers.includes("OpenAlex"))return true;
  const title=String(row.source_title||"");
  const url=String(row.source_url||"").split(/[?#]/)[0];
  if(/\b(review|critic(?:al|ism)?|critique|essay|analysis)\b|обзор|критик/iu.test(title+" "+url))return true;
  return /\b(architectural criticism|critical (essay|appraisal|review)|interview|crítica|entrevista|critique architecturale)\b|архитектурн[а-яё]* критик|интервью|建築評論|建築訪談/iu.test(title);
}
type Registry=Parameters<typeof sourceWeight>[2];
export function rankedStyleSources<T extends Row>(pool:T[],names:string[],registry?:Registry){
  const matches=objectNameMatcher(names);
  return pool.flatMap(row=>{
    let host="";
    try{host=new URL(row.source_url).hostname.toLowerCase()}catch{/* Historical rows can lack a URL. */}
    if(/(?:^|\.)(tr-page\.yandex\.ru|youtube\.com|youtu\.be|tiktok\.com|10times\.com|airial\.travel|funtriper\.com|instagram\.com|facebook\.com)$|(?:^|\.)(tripadvisor|pinterest)\.[a-z.]+$/i.test(host))return [];
    const critical=criticalSource(row);
    const match=[row.source_title,row.source_excerpt,row.source_url].reduce((best,v,i)=>Math.max(best,v&&matches(String(v))?3-i:0),0);
    if(critical && !match && !matches(row.source_text||""))return [];
    return [{row,critical,match,weight:sourceWeight(row,[],registry)}];
  }).sort((a,b)=>b.weight-a.weight||Number(b.critical)-Number(a.critical)||b.match-a.match).map(x=>x.row);
}
export function firstStyleSources<T extends Row>(pool:T[],existing:T[],names:string[],registry?:Registry) {
  const externalLimit=50,reserved=18;
  const matches=objectNameMatcher(names);
  const onTopic=(r:Row)=>matches([r.source_title,r.source_excerpt,r.source_text,r.source_url].filter(Boolean).join(" "));
  const eligible=distinctPages(rankedStyleSources(pool,names,registry),existing);
  const needed=Math.max(0,reserved-existing.filter(r=>criticalSource(r)&&onTopic(r)).length);
  const seats=Math.max(0,externalLimit-existing.length);
  const specialist=eligible.filter(criticalSource).slice(0,Math.min(needed,seats));
  const selected=new Set(specialist);
  const other=eligible.filter(row=>!selected.has(row)).slice(0,Math.max(0,seats-needed));
  return [...specialist,...other];
}
