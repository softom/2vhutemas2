import {styleEvidence,discreteEvidence} from "./classificationValidation.ts";
Deno.test("Composite style argument stays reviewable with only the source quote",()=>{
 const quote="The public loop gives visitors views of backstage activity.";
 const raw={discrete_evidence:{basis:"criterion",phrase:"The public loop ... Bilbao effect",criterion:"paraphrase"}};
 const proof=styleEvidence(raw,{definition:"test"},quote);
 if(proof.basis!=="interpretation"||proof.phrase!==quote)throw Error("unsupported quotation");
 let failed=false;try{discreteEvidence(raw,{},quote)}catch{failed=true}
 if(!failed)throw Error("epoch check weakened");
 if(styleEvidence({discrete_evidence:{basis:"named",phrase:"Modernism"}},{},"A work of Modernism.").basis!=="named")throw Error("direct evidence lost");
});
