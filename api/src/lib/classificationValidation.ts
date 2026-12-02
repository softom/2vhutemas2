import {normalizeZone} from './attributionZones.ts';
export {normalizeZone} from './attributionZones.ts';
import {matchCandidateConcept} from './matchCandidateConcept.ts';
import {sourceQuality} from './sourceEvidence.ts';
export const AXES={art_epochs:'Эпоха / парадигма',form_method:'Метод формообразования',art_styles:'Направление / школа',morphological_trait:'Морфологический признак'};
export const RELATIONS=['classification_membership','influence','classification_citation','classification_trait','classification_negation'];
export const normalized=(s:unknown)=>String(s||'').normalize('NFC').replace(/\s+/g,' ').trim();
const homoglyphs:Record<string,string>={a:'а',c:'с',e:'е',k:'к',m:'м',o:'о',p:'р',x:'х',y:'у',A:'А',B:'В',C:'С',E:'Е',H:'Н',K:'К',M:'М',O:'О',P:'Р',T:'Т',X:'Х'};
function repairRationale(text:string){
 return text.replace(/[A-Za-zА-Яа-яЁё]+/g,word=>/[А-Яа-яЁё]/.test(word)
  ?word.replace(/(?<![A-Za-z])[A-Za-z](?![A-Za-z])/g,c=>homoglyphs[c]??c):word);
}
const stripRefs=(s:string)=>s.replace(/\[\d{1,4}\]/g,'').replace(/\s+/g,' ').replace(/ +(?=[.,;:!?)\]])/g,'').replace(/([(\[]) +/g,'$1').trim();
export function resolveConcept(raw:any,catalog:any[]){
 return raw.concept_id==null?matchCandidateConcept(raw.candidate_name,raw.axis,catalog):catalog.find(c=>Number(c.id)===Number(raw.concept_id));
}
export function negationEvidence(raw:any,quote:string){
 if(raw.relation!=='classification_negation')return null;
 const e=raw.negation_evidence;
 const clause=normalized(e?.clause),subject=normalized(e?.object_words),predicate=normalized(e?.denial_words);
 if(e?.subject_kind!=='building_or_part'||!subject||!predicate||subject===predicate||!clause.includes(subject)||!clause.includes(predicate)||!stripRefs(quote).includes(stripRefs(clause))||/[.!?;]\s+\p{L}/u.test(clause)){
  throw new Error('Для отрицания нужна прямая фраза источника об объекте или его части. Принадлежность автора к группе и отсутствие упоминания недостаточны.');
 }
 return {subject_kind:'building_or_part',clause,object_words:subject,denial_words:predicate};
}
export function discreteEvidence(raw:any,concept:any,quote:string){
 const proof=raw.discrete_evidence;
 if(!proof||!['named','criterion'].includes(proof.basis))throw Error('Не указано основание для эпохи или стиля');
 const phrase=normalized(proof.phrase);
 if(phrase.length<3||!stripRefs(quote).includes(stripRefs(phrase)))throw Error('Основание отсутствует в дословной цитате');
 if(proof.basis==='criterion'){
  const criterion=normalized(proof.criterion);
  if(!concept||criterion.length<12||!normalized(concept.definition).includes(criterion)||/^(?:не |отличие)/iu.test(criterion))throw Error('Нужен точный положительный критерий определения');
 }
 return {basis:proof.basis,phrase,criterion:normalized(proof.criterion)};
}
// A verified source passage can support an editorial interpretation even
// when the model paraphrased the definition or assembled a composite gloss.
export function styleEvidence(raw:any,concept:any,quote:string){
 if(raw.discrete_evidence?.basis!=="interpretation"){
  try{return discreteEvidence(raw,concept,quote)}catch{/* Preserve the literal quote for review. */}
 }
 return {basis:"interpretation",phrase:quote,criterion:""};
}
export function attributionProposal(raw:any,catalog:any[],sources:any[]){
 const aliases:Record<string,string>={membership:'classification_membership',trait:'classification_trait',classification_influence:'influence'};
 const requested=aliases[raw?.relation]||raw?.relation;
 if(!raw||!Object.hasOwn(AXES,raw.axis)||!RELATIONS.includes(requested))throw new Error('Неизвестная ось или отношение');
 const concept=resolveConcept(raw,catalog);
 if(raw.concept_id!=null&&!concept)throw new Error('Понятие не принадлежит указанной оси');
 if(!concept&&!normalized(raw.candidate_name))throw new Error('Укажите понятие или название кандидата');
 const quote=normalized(raw.quote);
 const literal=raw.quote_trimmed===true?quote.replace(/^…|…$/g,''):quote;
 const candidates=sources.filter(s=>s.source_uid===raw.source_id||s.id===raw.source_id);
 const source=candidates.find(s=>normalized(s.source_text||s.text||s.source_excerpt||'').includes(literal))||candidates[0];
 if(!source)throw new Error('Источник отсутствует в переданном корпусе');
 const quality=sourceQuality(source);const full=quality==='page'?(source.source_text||source.text):'';
 const available=source.source_text||full||source.source_excerpt||source.text||'';
 if(literal.length<12||!normalized(available).includes(literal))throw new Error('Точная цитата не найдена в тексте источника');
 if(quote.length>400)throw new Error('Выберите цитату не длиннее 400 символов');
 if(!normalized(raw.rationale))throw new Error('Нет отдельного обоснования');
 const axis=concept?.axis||raw.axis;
 const positive=requested==='classification_membership'||requested==='classification_trait';
 const traitAxis=axis==='form_method'||axis==='morphological_trait';
 const relation=positive?(traitAxis?'classification_trait':'classification_membership'):
  axis==='form_method'&&requested==='classification_citation'?'classification_trait':requested;
 if(relation!=='classification_negation'&&!positive&&axis!=='art_styles'&&relation!=='classification_trait')throw Error('Роль недопустима для выбранной оси');
 const zone=normalizeZone(raw.zone),phase=normalized(raw.phase),rationale=repairRationale(normalized(raw.rationale));
 if(/[А-Яа-яЁё][A-Za-z]|[A-Za-z][А-Яа-яЁё]/.test(rationale+' '+(concept?'':normalized(raw.candidate_name))))throw Error('mixed_script: смешение алфавитов внутри слова');
 const polarity_warning=relation!=='classification_negation'&&/(?:^|\s)(?:а не|не является|не относится к|в отличие от)\s/iu.test(rationale);
 const foreign=(s:string)=>s.replace(/[а-яё]/gi,'').match(/\p{L}/gu)?.length||0;
 if(foreign(zone)||foreign(phase))throw Error('Название зоны и описание фазы должны быть на русском языке');
 if(!(rationale.match(/[а-яё]/gi)?.length)||foreign(rationale)>(rationale.match(/[а-яё]/gi)?.length||0))throw Error('Обоснование должно быть на русском языке');
 const compactTitle=normalized(concept?.title_ru||raw.candidate_name).toLowerCase().replace(/[^а-яёa-z0-9]/gu,'');
 if(axis==='morphological_trait'&&positive&&compactTitle.includes('штукатур')&&
    /white architecture|architecture blanche|бел[а-яё]* архитектур/iu.test(quote)&&
    !/plaster|stucco|render(?:ed|ing)?\b|enduit|crépi|plâtre|штукатур/iu.test(quote)){
  throw Error('Цвет архитектуры не подтверждает штукатурку: нужно прямое указание материала');
 }
 if(axis==='art_epochs'&&positive&&/^(?:современнаяархитектура)?(?:xxi|21)(?:го)?век/.test(compactTitle))throw Error('Календарный век не является архитектурной парадигмой');
 const discrete=(axis==='art_epochs'||axis==='art_styles')&&relation!=='classification_negation';
 const proof=discrete&&(raw.fragment_id!=null||raw.discrete_evidence)?(axis==="art_styles"?styleEvidence(raw,concept,quote):discreteEvidence(raw,concept,quote)):null;
 const namedTarget=concept||{title_ru:raw.candidate_name};
 const evidence_warning=proof?.basis==='interpretation'||proof?.basis==='named'&&!matchCandidateConcept(proof.phrase,axis,[namedTarget]);
 return {id:crypto.randomUUID(),discrete_evidence:proof,evidence_warning,kind:'attribution',polarity_warning,quote_trimmed:raw.quote_trimmed===true,negation_evidence:negationEvidence(raw,quote),axis,concept_id:concept?Number(concept.id):null,candidate_name:concept?'':normalized(raw.candidate_name).slice(0,200),title:concept?.title_ru||normalized(raw.candidate_name),relation,source_id:raw.source_id,quote,rationale:rationale.slice(0,4000),phase:phase.slice(0,500),zone:zone.slice(0,500),locator:normalized(raw.locator).slice(0,500),evidence:quality,selected:false};
}
export function attributionFormat(catalog:any[],ids:string[],fragments?:number[]){
 const properties:any={axis:{type:'string',enum:Object.keys(AXES)},concept_id:{type:['integer','null'],enum:[...catalog.map(c=>Number(c.id)),null]},candidate_name:{type:'string'},relation:{type:'string',enum:RELATIONS},source_id:{type:'string',enum:ids},quote:{type:'string'},rationale:{type:'string',maxLength:200},phase:{type:'string'},zone:{type:'string'},locator:{type:'string'}};
 properties.negation_evidence={anyOf:[{type:'null'},{type:'object',additionalProperties:false,required:['subject_kind','clause','object_words','denial_words'],properties:{subject_kind:{type:'string',enum:['building_or_part','person_or_group','unclear']},clause:{type:'string'},object_words:{type:'string'},denial_words:{type:'string'}}}]};
 if(fragments){properties.discrete_evidence={anyOf:[{type:'null'},{type:'object',additionalProperties:false,required:['basis','phrase','criterion'],properties:{basis:{type:'string',enum:['named','criterion','interpretation']},phrase:{type:'string'},criterion:{type:'string'}}}]};properties.quote={type:'string',minLength:12};properties.fragment_id={type:'integer',enum:fragments};}
 return {type:'json_schema',json_schema:{name:'classification_attributions',strict:true,schema:{type:'object',properties:{proposals:{type:'array',maxItems:100,items:{type:'object',properties,required:Object.keys(properties),additionalProperties:false}}},required:['proposals'],additionalProperties:false}}};
}

export function attributionFromFragment(raw:any,fragments:any[]){
 const fragment=fragments.find(f=>f.fragment_id===raw.fragment_id);
 if(!fragment||fragment.id!==raw.source_id)throw Error('Фрагмент не принадлежит указанному источнику');
 const requested=normalized(raw.quote);
 if(requested.length<12)throw Error('Слишком короткая цитата: требуется не менее 12 символов');
 // One-to-one substitutions preserve offsets in the normalized source text.
 const typography=(s:string)=>s.replace(/[“”«»„]/g,'"').replace(/[‘’]/g,"'").replace(/[‐‑–—]/g,'-');
 const needle=typography(requested);
 function locate(f:any){
  const text=normalized(f.text),exact=text.indexOf(requested);
  const at=exact>=0?exact:typography(text).indexOf(needle);
  if(at>=0)return {fragment_id:f.fragment_id,excerpt:text.slice(at,at+requested.length)};
  // Map the citation-free comparison back to a literal range in this fragment.
  const offsets:number[]=[];let clean="";
  for(const m of typography(text).matchAll(/\[\d{1,4}\]|[\s\S]/g)){
   if(m[0].length>1 || (m[0]===" " && (clean.endsWith(" ") || /[(\[]$/.test(clean) || /^[.,;:!?)\]]/.test(text[m.index!+1]||""))))continue;
   clean+=m[0];offsets.push(m.index!);
  }
  const key=stripRefs(needle),start=clean.indexOf(key);
  if(key.length<12 || start<0 || clean.indexOf(key,start+1)>=0)return null;
  return {fragment_id:f.fragment_id,excerpt:text.slice(offsets[start],offsets[start+key.length-1]+1)};
 }
 let match=locate(fragment);
 if(!match){
  const alternatives=fragments.filter(f=>f.id===raw.source_id&&f.fragment_id!==raw.fragment_id).map(locate).filter(m=>m!==null);
  if(alternatives.length!==1)throw Error(alternatives.length?'Цитата неоднозначна внутри источника':'Цитата не найдена в переданных фрагментах указанного источника');
  match=alternatives[0];
 }
 const {excerpt,fragment_id}=match;
 if(excerpt.length<=400)return {...raw,fragment_id,quote:excerpt,quote_trimmed:false};
 // Prefer a complete sentence; preserve the explicit denial when one is required.
 const clause=raw.relation==='classification_negation'?normalized(raw.negation_evidence?.clause):'';
 const sentences=Array.from(excerpt.matchAll(/[^.!?。！？]+[.!?。！？]+(?=\s|$)/gu),m=>m[0].trim());
 const sentence=sentences.filter(s=>s.length>=12&&s.length<=398&&s.includes(clause)).sort((a,b)=>b.length-a.length)[0];
 let literal=sentence||clause;
 if(!literal){
  const prefix=excerpt.slice(0,399);
  literal=prefix.replace(/\S+$/u,'').trimEnd();
 }
 if(literal.length<12||!excerpt.includes(literal))throw Error('Не удалось выделить короткую дословную выдержку');
 const quote=(excerpt.startsWith(literal)?'':'…')+literal+(excerpt.endsWith(literal)?'':'…');
 if(quote.length>400)throw Error('Прямая цитата отрицания превышает 400 символов');
 return {...raw,fragment_id,quote,quote_trimmed:true};
}
