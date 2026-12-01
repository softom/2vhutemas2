import { sql, transaction } from "./db.ts";
import { bounded } from "./boundedResponse.ts";
import { yandexDocuments } from "./intakeResearchSchema.ts";

export class SearchBlocked extends Error {}
type Purpose = "style" | "dossier" | "signal";
type Document = ReturnType<typeof yandexDocuments>[number];
type Attempt = {id:string; status:string; documents:Document[] | null; fresh:boolean};
export type SearchInput = {purpose:Purpose; uid:string; query:string; searchType?:string; budget?:number; tariff?:number};
export async function paidSearch(input:SearchInput) {
  const {purpose,uid,query}=input;
  const news=purpose!=="style";
  const tariff=Number(Deno.env.get("YANDEX_QUERY_KOPECKS"));
  const daily=Number(Deno.env.get("YANDEX_DAILY_BUDGET_KOPECKS"));
  const key=Deno.env.get("YANDEX_API_KEY"), folder=Deno.env.get("YANDEX_FOLDER_ID");
  if (!key || !folder || !Number.isSafeInteger(tariff) || tariff<=0 || !Number.isSafeInteger(daily) || daily<0)
    throw new SearchBlocked("Не настроены поиск, тариф или бюджет Яндекса");
  if (!["style","dossier","signal"].includes(purpose) || typeof uid!=="string" || !uid || uid.length>200 ||
      typeof query!=="string" || !query.trim() || query.length>4096 ||
      (news && (!Number.isSafeInteger(input.budget) || input.budget!<0 || input.tariff!==tariff)))
    throw new SearchBlocked("Некорректные параметры поиска или тариф");
  const body={query:{searchType:input.searchType||"SEARCH_TYPE_RU",queryText:query},folderId:folder,
    responseFormat:"FORMAT_XML",groupSpec:{groupMode:"GROUP_MODE_DEEP",groupsOnPage:news?5:25,docsInGroup:1},maxPassages:news?2:3};
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(body)));
  const fingerprint=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
  const reservation=await transaction(null,async tx=>{
    await tx`select pg_advisory_xact_lock(74921093)`;
    const [last]=await tx<Attempt>`select id,status,documents,started_at>now()-interval '1 day' as fresh
      from app.yandex_attempts where purpose=${purpose} and subject_uid=${uid} and fingerprint=${fingerprint}
      order by started_at desc limit 1`;
    if(last?.fresh && last.status==="ok") return {id:last.id,cached:last.documents!};
    if(last?.fresh && last.status==="sent") throw new SearchBlocked("Попытка ожидает завершения или сверки");
    const [sum]=await tx`select coalesce(sum(tariff_kopecks) filter(where started_at>=
      (date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')),0) as daily,
      coalesce(sum(tariff_kopecks) filter(where purpose=${purpose} and subject_uid=${uid}),0) as subject
      from app.yandex_attempts where started_at >= (date_trunc('day',now() at time zone 'UTC') at time zone 'UTC')
      or (purpose=${purpose} and subject_uid=${uid})`;
    if(Number(sum.daily)+tariff>daily || (news && Number(sum.subject)+tariff>input.budget!)) throw new SearchBlocked("Исчерпан бюджет Яндекса");
    const [row]=await tx<{id:string}>`insert into app.yandex_attempts(purpose,subject_uid,fingerprint,previous_id,tariff_kopecks)
      values(${purpose},${uid},${fingerprint},${last && last.status!=="ok"?last.id:null},${tariff}) returning id`;
    return {id:row.id,cached:null};
  });
  if(reservation.cached) return {documents:reservation.cached,cached:true,attempt_id:reservation.id};
  const start=Date.now();
  let documents:Document[];
  try {
    const response=await fetch("https://searchapi.api.cloud.yandex.net/v2/web/search",{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json",Authorization:"Api-Key "+key},body:JSON.stringify(body),
      signal:AbortSignal.timeout(news?25000:15000)});
    const {rawData}=JSON.parse(await bounded(response));
    const xml=new TextDecoder().decode(Uint8Array.from(atob(rawData),c=>c.charCodeAt(0)));
    if (!/<(?:response|yandexsearch)\b/i.test(xml) || /<error\b/i.test(xml) && !/<error\b[^>]*code=["']15["']/i.test(xml))
      throw Error("Ошибка ответа Яндекса");
    documents=yandexDocuments(xml);
  } catch(error) {
    const status=error instanceof Error && error.name==="TimeoutError"?"timeout":"error";
    await sql`update app.yandex_attempts set status=${status},duration_ms=${Date.now()-start} where id=${reservation.id}`;
    throw Error(status==="timeout"?"Истекло время ожидания Яндекса":"Ошибка поиска Яндекса");
  }
  await sql`update app.yandex_attempts set status='ok',duration_ms=${Date.now()-start},result_count=${documents.length},
    documents=${JSON.stringify(documents)}::jsonb where id=${reservation.id}`;
  return {documents,cached:false,attempt_id:reservation.id};
}

export async function searchReport(from:string,to:string) {
  return await sql`with purposes(purpose) as (values ('style'),('dossier'),('signal')),
    attempts as (select * from app.yandex_attempts where started_at>=${from}::timestamptz and started_at<${to}::timestamptz)
    select coalesce(p.purpose,'total') as purpose,
    case when p.purpose='style' then 'style_research' when p.purpose is not null then 'news_robot' end as module,
    count(a.id)::int as sent,
    count(*) filter(where status in ('timeout','error'))::int as errors,count(previous_id)::int as retries,
    coalesce(sum(tariff_kopecks),0) as estimated_kopecks,
    case when count(a.id)>0 and count(billed_kopecks)=count(a.id) then sum(billed_kopecks) end as actual_kopecks
    from purposes p left join attempts a using(purpose) group by grouping sets ((p.purpose),())`;
}
