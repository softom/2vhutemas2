import {firstStyleSources,criticalSource} from "./styleSourceQuota.ts";
const general=Array.from({length:60},(_,i)=>({source_title:"Project "+i}));
const papers=Array.from({length:18},(_,i)=>({source_title:"Article "+i,source_provider:"OpenAlex"}));
Deno.test("Late specialist results fill the reserve; a shortfall leaves reserved seats open",()=>{
 const batch=firstStyleSources([...general,...papers],[],[]);
 if(batch.length!==50||batch.filter(criticalSource).length!==18)throw Error("quota");
 if(firstStyleSources(general,[],[]).length!==32)throw Error("reserved seats lost");
 if(firstStyleSources([...general,...papers],general.slice(0,50),[]).length)throw Error("existing records replaced");
});
Deno.test("Provider observations survive URL deduplication; query keywords do not determine genre",()=>{
 if(!criticalSource({source_title:"Building",source_observations:'[{"provider":"OpenAlex"}]'}))throw Error("lost OpenAlex observation");
 if(criticalSource({source_title:"Building",source_queries:'["interview"]'}))throw Error("query mistaken for genre");
});

Deno.test("Off-topic academic results cannot fill reserved seats",()=>{
 const corpus=[...papers,{source_title:"Kaohsiung Pop Music Center: a critical review",source_provider:"OpenAlex"}];
 if(firstStyleSources(corpus,[],["Kaohsiung Music Center"]).length!==1)throw Error("unrelated papers admitted");
});
