import {rankedStyleSources} from "./styleSourceQuota.ts";
import {competingOffice} from "./researchBudget.ts";
import {extractPage} from "./sourceText.ts";
import {completeStyleQueries} from "./expandStyleQueries.ts";
import {researchQueries} from "./researchQueries.ts";
Deno.test("Publisher rank, noise, competition, HTML boundaries and language mix",()=>{
 const registry=new Map([["archi.ru",{id:"1",domain:"archi.ru",category:"architecture",authority_weight:1,authority_source:"human"}]]);
 const items=["https://foo.org","https://archi.ru","https://www.youtube.com"].map((source_url,i)=>({source_url,source_title:i===1?"Народный театр XXI века":"Taipei Performing Arts Center",source_excerpt:"Taipei Performing Arts Center"}));
 const ranked=rankedStyleSources(items,["Taipei Performing Arts Center"],registry);
 if(ranked.length!==2||ranked[0]!==items[1])throw Error("rank");
 if(!competingOffice({source_title:"Taipei proposal",source_text:"The winning design was by OMA.",source_url:"https://portal.test/entry-by-morphosis"},["OMA"]))throw Error("competition");
 const html="<html><body><article><p>"+"these<span>theaters</span>in<b>corrugated</b>cube<i>forms</i> ".repeat(20)+"</p></article></body></html>";
 if(!extractPage(new TextEncoder().encode(html),"text/html","https://example.org").text.includes("these theaters in corrugated cube forms"))throw Error("HTML boundaries");
 const id={title_ru:"Тайбэйский центр",title_en:"Taipei Performing Arts Center",title_original:"臺北表演藝術中心",architect:"OMA"};
 const q=completeStyleQueries(id,["art_styles"],[{title:"  TAIPEI  performing arts CENTER",language:"zh-Hant",suffix:"評述",axis:"art_styles"}]);
 if(!q.some(p=>p.language==="zh"&&p.title===id.title_en))throw Error("normalization");
 const initial=researchQueries(id,{code:"style_solutions",title_ru:"Стиль"},"max");
 if(initial.filter(p=>p.language==="en").length<5)throw Error("English coverage");
});
