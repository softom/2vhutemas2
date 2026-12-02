import {objectNameMatcher,analysisPlan,distinctPages} from "./researchBudget.ts";
import {usableAlias} from "./discoverAliases.ts";
import {attributionFromFragment} from "./classificationValidation.ts";
Deno.test("Local title variants, glued alias and literal citation offsets",()=>{
 const matches=objectNameMatcher(["Taipei Performing Arts Center"]);
 if(matches("Taipei "+"news ".repeat(20)+"Performing Arts Center")||!matches("Performing Arts Center in Taipei"))throw Error("title window");
 if(usableAlias("Taipei Performing Arts Center臺北表演藝術中心Taipei Performing Arts Center")||!usableAlias("Taipei Performing Arts Center"))throw Error("alias");
 const f={id:"s",fragment_id:1,text:"This facility[3][7] opened in Taipei."};
 const out=attributionFromFragment({source_id:"s",fragment_id:1,quote:"This facility opened in Taipei."},[f]);
 if(out.quote!==f.text)throw Error("literal quote");
});

Deno.test("Legacy inline punctuation retains literal source range",()=>{
 const f={id:"s",fragment_id:1,text:"The design ( in general ) works , according to the critic."};
 const out=attributionFromFragment({source_id:"s",fragment_id:1,quote:"The design (in general) works, according to the critic."},[f]);
 if(out.quote!==f.text)throw Error(out.quote);
});
Deno.test("Catalogue neighbours and identical article mirrors do not enter analysis",()=>{
 const title="Тайбэйский центр исполнительских искусств";
 const row={source_uid:"a",source_url:"https://example.org/a",source_title:title,source_text:title+" открылся для публики."};
 const mirror={...row,source_uid:"b",source_url:"https://example.org/b"};
 const other={...row,source_uid:"c",source_url:"https://archi.ru/projects/world/6509/taibeiskii-centr-muzyki",source_title:"Тайбэйский центр музыки"};
 const plan=analysisPlan([other,row,mirror],{code:"style_solutions"},[title]);
 if(plan.summary.relevant_sources!==1||plan.chunks.flat().some(p=>p.id!=="a"))throw Error("wrong corpus");
 if(distinctPages([mirror],[row]).length)throw Error("repeat round");
});
