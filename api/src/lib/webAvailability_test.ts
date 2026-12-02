import {collectResearch} from "./intakeResearch.ts";

Deno.test("Blocked Yandex plus empty DuckDuckGo reports unavailable web search",async()=>{
 const fetchBefore=globalThis.fetch;
 const keys=["YANDEX_API_KEY","YANDEX_FOLDER_ID","YANDEX_QUERY_KOPECKS"];
 const old=keys.map(k=>Deno.env.get(k));
 let dispatches=0;
 try{
  Deno.env.set(keys[0],"test");Deno.env.set(keys[1],"test");Deno.env.delete(keys[2]);
  globalThis.fetch=async input=>{
   if(String(input).includes("cloud.yandex"))dispatches++;
   return String(input).includes("duckduckgo")?new Response(""):Response.json({});
  };
  const r=await collectResearch({sketch:{title:"Taipei"},sources:[]},{requestId:"test",visitorKey:null,contributorId:null});
  if(dispatches||r.webAvailable||!r.warnings.some(w=>w.startsWith("Yandex:")&&w.includes("тариф")))throw Error(JSON.stringify(r));
 }finally{
  globalThis.fetch=fetchBefore;
  keys.forEach((k,i)=>old[i]===undefined?Deno.env.delete(k):Deno.env.set(k,old[i]!));
 }
});
