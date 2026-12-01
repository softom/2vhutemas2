import { sql, type Tx } from "./db.ts";
type Row = Record<string, unknown>;
type Rating = {domain:string; authority_weight:number|string; authority_source:string};
type Registry = ReadonlyMap<string, Rating>;
let cache: {expires:number; ratings:Registry}|undefined;
export async function domainRegistry(tx:Tx=sql):Promise<Registry> {
  if(cache && cache.expires>Date.now())return cache.ratings;
  const rows=await tx<Rating>`select domain,authority_weight,authority_source from app.source_domains where authority_source<>'default'`;
  const ratings=new Map(rows.map(r=>[r.domain,r]));
  cache={expires:Date.now()+60000,ratings};
  return ratings;
}
function domainOf(raw:unknown){
  try {
    const u=new URL(String(raw));
    return /^https?:$/.test(u.protocol)?u.hostname.toLowerCase().replace(/^www\./,"").replace(/\.$/,""):"";
  }catch{return ""}
}
export async function recordDomainHits(urls:string[],tx:Tx=sql){
  const counts=new Map<string,number>();
  for(const url of new Set(urls)){
    const domain=domainOf(url);
    if(domain)counts.set(domain,(counts.get(domain)||0)+1);
  }
  if(!counts.size)return;
  const rows=[...counts].sort(([a],[b])=>a.localeCompare(b)).map(([domain,hits])=>({domain,hits}));
  await tx`insert into app.source_domains(domain,search_hits)
    select domain,hits from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as hit(domain text,hits integer)
    order by domain on conflict(domain) do update set search_hits=app.source_domains.search_hits+excluded.search_hits,last_seen_at=now()`;
}
export function sourceRating(row:Row,sites:string[]=[],registry?:Registry){
  const host=domainOf(row.source_url||row.url);
  let domain=host;
  let inferred:Rating|undefined;
  while(domain){
    const rating=registry?.get(domain);
    if(rating?.authority_source==="human")return {weight:Number(rating.authority_weight),origin:"human"};
    if(rating&&!inferred)inferred=rating;
    const dot=domain.indexOf(".");
    if(dot<0)break;
    domain=domain.slice(dot+1);
  }
  if(inferred)return {weight:Number(inferred.authority_weight),origin:inferred.authority_source};
  if(row.source_provider==="OpenAlex"||row.entity_type==="book"||sites.some(site=>{
    const office=domainOf(site);return !!office&&(host===office||host.endsWith("."+office));
  }))return {weight:1,origin:"context"};
  return {weight:0.5,origin:"default"};
}
export function sourceWeight(row:Row,sites:string[]=[],registry?:Registry){
  return sourceRating(row,sites,registry).weight;
}
