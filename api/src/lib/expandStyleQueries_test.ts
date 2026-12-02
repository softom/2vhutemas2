import {completeStyleQueries} from "./expandStyleQueries.ts";
Deno.test("Recover an invalid query alongside valid ones for Taipei",()=>{
 const id={title_ru:"Тайбэйский центр",title_en:"Taipei Performing Arts Center"};
 const axes=["art_epochs","art_styles","morphological_trait","form_method"];
 for(const items of [null,[{title:"Kaohsiung",language:"en",axis:"art_epochs",suffix:"history"},
 {title:id.title_en,language:"en",axis:"form_method",suffix:"OMA composition"}]]){
  const plans=completeStyleQueries(id,axes,items);
  if(plans.length!==4||new Set(plans.map(q=>q.query)).size!==4||plans.some(q=>q.title!==id.title_en))throw Error("invalid fallback");
  if(items&&!plans.some(q=>q.query.endsWith("OMA composition")))throw Error("valid plan lost");
 }
});
