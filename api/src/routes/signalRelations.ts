import { Hono } from "hono";
import { require as requirePermission } from "../lib/auth.ts";
import { config } from "../lib/config.ts";
import { sql } from "../lib/db.ts";
import { ApiError } from "../lib/errors.ts";
import type { AppEnv } from "../lib/http.ts";

export const signalRelations = new Hono<AppEnv>();
signalRelations.get("/model", c => {
  requirePermission(c.get("principal"), "edit");
  return c.json({model:config.search.model, dimensions:config.search.dimensions});
});

signalRelations.post("/", async c => {
  requirePermission(c.get("principal"), "edit");
  const {keywords, vector, model} = await c.req.json();
  if (!Array.isArray(keywords) || keywords.length > 64 || keywords.some(k=>typeof k!=="string" || !k.trim() || k.length>200)
    || model!==config.search.model || !Array.isArray(vector) || vector.length!==config.search.dimensions || !vector.every(Number.isFinite))
    throw new ApiError("validation_failed","Некорректные параметры сопоставления");
  const hits=await sql`
    with chunks as materialized (
      select c.entity_id,c.content,c.tsv,c.embedding,c.model,e.published_revision_id as revision,e.title_ru
      from app.search_chunks c join app.entities e on e.id=c.entity_id and e.published_revision_id=c.revision_id
      where c.scope='published' and e.status='published'
        and e.type_id not in (select * from app.entity_type_subtree('materials'))
    ), lexical as (
      select entity_id,revision,title_ru,array_agg(distinct kw order by kw) as words
      from chunks cross join unnest(${keywords}::text[]) as k(kw)
      where tsv @@ phraseto_tsquery('russian',kw)
      group by entity_id,revision,title_ru order by count(distinct kw) desc,entity_id limit 12
    ), semantic as (
      select entity_id,revision,title_ru,max(1-(embedding operator(extensions.<=>) ${JSON.stringify(vector)}::extensions.vector)) as similarity
      from chunks where embedding is not null and model=${model}
      group by entity_id,revision,title_ru having max(1-(embedding operator(extensions.<=>) ${JSON.stringify(vector)}::extensions.vector)) >= 0.58
      order by similarity desc,entity_id limit 8
    )
    select 'keywords' as method,entity_id::text as uid,revision::text,title_ru as title,words,null::float8 as score from lexical
    union all select 'vector',entity_id::text,revision::text,title_ru,null,similarity from semantic`;
  return c.json(hits);
});
