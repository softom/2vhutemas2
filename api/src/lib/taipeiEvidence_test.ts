import {objectNameMatcher} from "./researchBudget.ts";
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
