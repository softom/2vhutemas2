import "../src/lib/json.ts";
import { Hono } from "hono";
import { newsRobot } from "../src/routes/newsRobot.ts";
import { collectResearch } from "../src/lib/intakeResearch.ts";
import { searchReport } from "../src/lib/paidSearch.ts";
import { sql } from "../src/lib/db.ts";
import type { AppEnv } from "../src/lib/http.ts";
const [db]=await sql`select current_database() as name`;
if(!String(db.name).includes("test") && !String(db.name).startsWith("domain_stage1_"))throw Error("requires test copy");
const from=new Date().toISOString();
let received=0, timeouts=0;
globalThis.fetch=async (input,init)=>{
  if(!String(input).includes("searchapi.api.cloud.yandex.net"))return new Response("",{status:503});
  const body=JSON.parse(String(init?.body));
  received++;
  if(body.query.queryText==="retry" && !timeouts++) throw new DOMException("fixture","TimeoutError");
  const docs=body.query.queryText==="empty"?"":"<doc><url>https://example.org/article</url><title>Museum</title><passage>Facade</passage></doc>";
  return Response.json({rawData:btoa("<response>"+docs+"</response>")});
};
const uid=crypto.randomUUID();
const caller={requestId:uid,visitorKey:null,contributorId:null};
const {sources}=await collectResearch({id:uid,sketch:{title:"Museum",sources:[]}},caller);
if(sources[0]?.provider!=="Yandex" || sources[0]?.excerpt!=="Facade")throw Error("style contract");
const app=new Hono<AppEnv>();
app.use("*",async(c,next)=>{
  if(c.req.header("authorization")!=="Bearer fixture")return c.text("Forbidden",403);
  c.set("principal",{permissions:new Set(["edit"])} as any);
  await next();
});
app.route("/api/v1/news-robot",newsRobot);
app.get("/verify",async c=>{
  const totals=await searchReport(from,new Date(Date.now()+1).toISOString());
  const total=totals.find(r=>r.purpose==="total");
  const [linked]=await sql`select count(*)::int as n from app.yandex_attempts r join app.yandex_attempts t on t.id=r.previous_id
    where r.started_at>=${from} and t.status='timeout' and t.billed_kopecks is null and r.status='ok'`;
  if(received!==4 || total?.sent!==received || total.errors!==1 || total.retries!==1 ||
      Number(total.estimated_kopecks)!==20 || total.actual_kopecks!==null || linked.n!==1)
    throw Error("report mismatch "+JSON.stringify({received,total,linked}));
  return c.json({received,totals});
});
Deno.serve({port:8459},app.fetch);
