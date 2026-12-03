import { newsPublisherRegistry, publisherProfile, sourceRating } from "../lib/sourceAuthority.ts";
import { sql } from "../lib/db.ts";
const base = Deno.env.get("NEWS_ROBOT_DIR") ?? "/news-robot";
const stages = [["sources","Источники"],["findings","Находки"],["signals","Сигналы"],["stories","Консолидация"],["selection","Выбор"],["dossiers","Досье"],["analysis","Анализ редактора"],["news","Новость"],["stack","Стек"]];
const guid = /^[a-f0-9-]{36}$/i;
function esc(value: unknown) {
  return String(value ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}
function external(url: string, title: string) {
  return /^https?:\/\//i.test(url) ? '<a href="'+esc(url)+'" rel="noopener noreferrer" target="_blank">'+esc(title)+'</a>' : esc(title);
}
export function menu(active: string) {
  return '<nav aria-label="Редакционный конвейер" class="pipeline-menu">'+stages.map(([id,label])=>'<a '+(active===id?'aria-current="page" ':'')+'href="'+(id==="selection"?"/robot/selection":"/robot/pipeline/"+id)+'">'+label+'</a>').join(" ")+'</nav>';
}
async function names(path:string) {
  try { return await Array.fromAsync(Deno.readDir(path)); } catch(e) { if(e instanceof Deno.errors.NotFound)return []; throw e; }
}
async function read(path:string) { return JSON.parse(await Deno.readTextFile(path)); }
function time(s:string) {
  if (!s) return "—";
  const d=new Date(s);
  return Number.isNaN(+d)?esc(s):esc(d.toLocaleString("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"}));
}
interface Source {access_method?:"api"|"feed"|"html";site_uid?:string; hours?:number; worker?:"hourly"|"daily"|"approved";uid:string; title:string; url:string; pilot:boolean; legacy:boolean; feed?:string; feed_format?:string; legacy_check?:{last_checked?:string; downloaded?:number; feed_format?:string; last_error?:string}}
interface Item {uid:string; version:number; data:{source_uid:string;url:string;text:string;received_at:string;published_at:string;access:string};title:string}
async function findingVersion(uid:string, version:number):Promise<Item|null> {
  if(!guid.test(uid) || !Number.isSafeInteger(version) || version<1)return null;
  const dir=base+"/state/findings/"+uid+"/"+version;
  try {
    const [record,meta]=await Promise.all([read(dir+"/finding.json"),read(dir+"/source.json")]);
    return {...record,title:meta.title || record.data.url};
  } catch(e){if(e instanceof Deno.errors.NotFound)return null;throw e;}
}
function signalStripe(rawColor:string, interest:number|null, method:string|null, category?:string){
    const color=/^#[0-9a-f]{6}$/i.test(rawColor)?rawColor:"#5a5047";
    const channels=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);
    const ink=0.2126*channels[0]+0.7152*channels[1]+0.0722*channels[2]>0.179?"#000":"#fff";
    const priority=interest===null?"без оценки":interest+"/100";
    const label=method==="llm"?"LLM":method==="rules"?"Правило":method==="mixed"?"LLM и правило":"Метод неизвестен";
    return '<div style="background:'+color+';color:'+ink+';writing-mode:vertical-rl;text-align:start;padding:.65rem .25rem;font-weight:700">'+
      (category?esc(category)+' · ':"")+label+' · Приоритет · '+priority+'</div>';
}
async function signalSelection(state:Record<string,any>, ids:string[], params:URLSearchParams) {
  const scope=await read(base+"/state/source-scope.json") as {sources:Source[]};
  const sources=new Map(scope.sources.map(s=>[s.uid,s.title]));
  const categories=await sql`select id,short_title,color from app.news_categories`;
  const colors=new Map(categories.map(row=>[String(row.id),String(row.color)]));
  const names=new Map(categories.map(row=>[String(row.id),String(row.short_title)]));
  const category=params.get("category")||"", keyword=(params.get("keyword")||"").trim();
  const normalize=(s:string)=>s.toLocaleLowerCase("ru").replaceAll("ё","е");
  const methodOf=(id:string)=>{
    const ev=state.evidence?.[id];
    return ev?.extraction_method || (ev?.quote ? "llm" : "rules");
  };
  const keywords=(signal:any):string[]=>{
    const row=state.relations?.[signal.uid];
    return row?.version===signal.version ? row.keywords : signal.data.keywords||[];
  };
  const listRequest=["hours","view","category","tier","keyword","sort","page"].some(key=>params.has(key));
  const target=listRequest?null:params.get("uid");
  if(target)ids=ids.filter(id=>id===target);
  const view=params.get("view")==="rules"?"rules":params.get("view")==="signals"?"signals":"all";
  const legacy=view==="rules";
  const modelCount=ids.filter(id=>methodOf(id)==="llm").length;
  const byView=ids.filter(id=>target || view==="all" || (methodOf(id)==="llm")!==legacy).map(id=>{
    const versions=state.signals[id];
    const current=versions.at(-1);
    const first=methodOf(id)==="llm" && keywords(current).length ? versions.find((v:any)=>keywords(v).length) : versions[0];
    return {...current,received:first?.at};
  });
  const registry=await newsPublisherRegistry(scope.sources);
  const channelTier=new Map(scope.sources.map(source=>{
    const {weight}=sourceRating({url:source.url},[],registry);
    return [source.uid,weight===1?1:weight===0.25?3:2] as const;
  }));
  const tier=params.get("tier") || "";
  const sort=params.get("sort")==="recent" ? "recent" : "interest";
  const rated=[];
  for(const signal of byView){
    const evidence=state.evidence?.[signal.uid];
    const ref=signal.inputs?.[0];
    const sourceUid=evidence?.source_uid ?? (ref && (await findingVersion(ref.uid,ref.version))?.data.source_uid);
    const interest=signal.data.interest ?? evidence?.interest;
    rated.push({...signal,tier:channelTier.get(sourceUid),interest:Number.isInteger(interest) && interest>=0 && interest<=100 ? interest : null});
  }
  const terms=[...new Set(byView.flatMap(keywords))].sort((a,b)=>a.localeCompare(b,"ru"));
  const matching=rated.filter(s=>(!tier || String(s.tier)===tier) && (!category || s.data.category_uid===category) &&
    (!keyword || keywords(s).some(tag=>normalize(tag)===normalize(keyword))));
  const now=Date.now();
  const recent=(s:any,hours:number)=>{const age=now-Date.parse(s.received);return age>=0 && age<=hours*3600000;};
  const periods=[["","За всё время"],["168","За неделю"],["24","За сутки"],["12","За 12 часов"],["6","За 6 часов"],["1","За час"]];
  const period=periods.find(([hours])=>hours===params.get("hours"))?.[0]||"";
  const signals=matching.filter(s=>!period || recent(s,Number(period)))
    .sort((a,b)=>(sort==="interest" ? (b.interest??-1)-(a.interest??-1) : 0)||Date.parse(b.received)-Date.parse(a.received)||a.uid.localeCompare(b.uid));
  const tabs=choices("Способ извлечения","view",[["all","Все ("+ids.length+")"],["signals","Сигналы LLM ("+modelCount+")"],["rules","По правилам ("+(ids.length-modelCount)+")"]],view);
  const pages=Math.max(1,Math.ceil(signals.length/25));
  const page=Math.min(pages,Math.max(1,Math.floor(Number(params.get("page"))||1)));
  const pageUrl=(n:number)=>{const q=new URLSearchParams(params);q.delete("uid");q.set("page",String(n));return "?"+esc(q.toString());};
  function choices(label:string,key:string,options:string[][],selected:string){
    const links=options.map(([value,title])=>{
      const query=new URLSearchParams(params);
      query.delete("page");
      query.delete("uid");
      if(value)query.set(key,value);else query.delete(key);
      const active=value===selected?' aria-current="page"':"";
      return '<a href="?'+esc(query.toString() || "view=all")+'"'+active+'>'+esc(title)+'</a>';
    });
    return '<nav class="pipeline-menu" aria-label="'+esc(label)+'"><strong>'+esc(label)+'</strong> '+links.join(" ")+'</nav>';
  }
  const filters=choices("Поступили","hours",periods,period)+
    choices("Категория","category",[["","Все категории"],...names.entries()].map(pair=>[...pair]),category)+
    choices("Tier источника","tier",[["","Все уровни"],["1","Tier 1"],["2","Tier 2"],["3","Tier 3"]],tier)+
    choices("Сортировка","sort",[["interest","По важности"],["recent","По времени поступления"]],sort)+
    (!legacy && terms.length ? '<details'+(keyword?' open':'')+'><summary>Ключевое слово'+(keyword?' · '+esc(keyword):'')+'</summary>'+
      choices("Ключевые слова","keyword",[["","Все слова"],...terms.map(t=>[t,t])],keyword)+'</details>':"")+
    '<a href="?view='+view+'">Сбросить</a>';
  return {signals, tabs, filters, sources, names, colors, keywords, target, legacy, matching, recent, view, modelCount, pages, page, pageUrl};
}
async function signalCards(state:Record<string,any>, ids:string[], params:URLSearchParams) {
  const {signals, tabs, filters, sources, names, colors, keywords, target, legacy, matching, recent, view, modelCount, pages, page, pageUrl}=await signalSelection(state,ids,params);
  const cards=await Promise.all(signals.slice((page-1)*25,page*25).map(async signal=>{
    const ev=state.evidence?.[signal.uid];
    const method=ev?.extraction_method || (ev ? (ev.quote ? "llm" : "rules") : null);
    const parts=await Promise.all((signal.inputs || []).map(async (ref:{uid:string;version:number})=>{
      const f=await findingVersion(ref.uid,ref.version);
      if(!f)return "<p>Версия Находки недоступна.</p>";
      const url="/robot/pipeline/findings?uid="+encodeURIComponent(ref.uid)+"&amp;version="+ref.version;
      const publication=new URL(f.data.url);
      const publisher=sources.get(f.data.source_uid);
      const origin=publisher && publisher!==publication.hostname ? publisher+" ("+publication.hostname+")" : publication.hostname;
      const edge=state.source_edges?.[signal.uid];
      const related=edge?.finding?.uid===ref.uid && edge.finding.version===ref.version ? edge : null;
      const link=(address:string,label:string)=>/^https?:\/\//i.test(address)
        ? '<a href="'+esc(address)+'">'+esc(label)+'</a>' : esc(label);
      const primary=related?.source ? "<p><strong>Предполагаемый первоисточник</strong> · "+
        (related.url ? link(related.url,related.source) : esc(related.source))+"</p>" : "";
      const verdicts:Record<string,string>={partial:"Частичное подтверждение",supports:"Подтверждено",different:"Другое событие",contradicts:"Противоречие"};
      const results=Object.values(related?.matches||{}).map((m:any)=>"<p><strong>"+esc(verdicts[m.relation]||"Сверка")+"</strong> · "+esc(m.reason)+"</p>").join("");
      const status=related?.status==="read" ? "Страница прочитана. Отдельный сигнал не извлечён." : related?.status==="unresolved" ? "Проверка первоисточника не завершена." : "";
      return '<p><strong>Где нашли</strong> · '+link(publication.href,origin)+' · <a href="'+url+'">Находка, версия '+ref.version+'</a></p>'+
        primary+(results || (status ? "<p>"+status+"</p>" : ""));
    }));
    const input=signal.inputs?.[0];
    const saved=input && state.selected_interpretations?.[input.uid]?.[String(input.version)];
    const translation=saved?.result?.translation_text ? '<details><summary>Перевод Находки</summary><h4>'+esc(saved.result.translation_title)+'</h4><p style="white-space:pre-wrap">'+esc(saved.result.translation_text)+'</p></details>' : "";
    return '<article id="signal-'+esc(signal.uid)+'" style="display:grid;grid-template-columns:2rem minmax(0,1fr);gap:1rem">'+signalStripe(colors.get(signal.data.category_uid)||"",signal.interest,method)+'<div><p>Поступил '+time(signal.received)+" МСК · "+(ev?.date?"Дата публикации "+esc(ev.date):"Дата не определена")+"</p>"+(method==="rules"?"<p>Заголовок из Находки</p>":"<p>Что произошло</p>")+"<h3>"+esc(signal.data.event)+"</h3><p>Категория: "+esc(names.get(signal.data.category_uid)||signal.data.category_uid)+
      " · "+(signal.tier?"Tier "+signal.tier:"Tier не определён")+ " · "+(method==="llm"?"Извлечено через LLM":method==="rules"?"Извлечено по правилам":"Способ извлечения не записан")+"</p>"+
      (signal.data.synopsis?"<p><strong>"+(saved?.editorial_synopsis?"Редакторский синопсис":"Синопсис")+"</strong> · "+esc(signal.data.synopsis)+"</p>":"")+
      (keywords(signal).length?"<p>Ключевые слова: "+keywords(signal).map(esc).join(", ")+"</p>":"")+parts.join("")+(method==="llm" && ev?.quote?"<blockquote>"+esc(ev.quote)+"</blockquote>":"")+translation+"</div></article>";
  }));
  if(target)return '<p>Карточка сигнала · <a href="?hours=24&amp;sort=recent">Все сигналы за сутки</a></p>'+(cards.join("")||"<p>Сигнал отсутствует в активной выборке.</p>");
  return tabs+(legacy?"<p>Правила переносили заголовок страницы. В эту выборку попадали и названия разделов сайта. Ключевые слова для этих записей не извлекались.</p>":"")+
    filters+"<p>Поступило за последний час: <strong>"+matching.filter(s=>recent(s,1)).length+"</strong> · за последние 24 часа: <strong>"+
    matching.filter(s=>recent(s,24)).length+"</strong> · всего в активной выборке: "+matching.length+"</p>"+
    (cards.join("") || (view==="signals" && !modelCount?"<p>Сигналов от LLM пока не поступало. Исходные заголовки доступны во вкладке «По правилам».</p>":"<p>По этим фильтрам записей нет.</p>"))+
    (pages>1?"<p>"+(page>1?'<a href="'+pageUrl(page-1)+'">Назад</a> · ':"")+page+" / "+pages+
    (page<pages?' · <a href="'+pageUrl(page+1)+'">Далее</a>':"")+"</p>":"");
}
async function findings(params:URLSearchParams, showSources:boolean, manage=false) {
  const scope=await read(base+"/state/source-scope.json") as {sources:Source[];at:string};
  const catalog=new Map(scope.sources.map(s=>[s.uid,s]));
  if(!showSources && params.has("uid")){
    const f=await findingVersion(params.get("uid")||"",Number(params.get("version")));
    if(!f)return "<p>Эта версия Находки недоступна.</p>";
    return "<article><h2>"+esc(f.title)+"</h2><p>"+esc(catalog.get(f.data.source_uid)?.title || new URL(f.data.url).hostname)+
      " · Версия "+esc(f.version)+" · Получено "+time(f.data.received_at)+" МСК</p><p>"+external(f.data.url,"Открыть публикацию")+
      '</p><p style="white-space:pre-wrap">'+esc(f.data.text || "Текст отсутствует")+"</p></article>";
  }
  const totals=new Map<string,number>();
  const items:Item[]=[];
  const root=base+"/state/findings";
  for(const dir of await names(root)){
    if(!dir.isDirectory||!guid.test(dir.name))continue;
    const versions=(await names(root+"/"+dir.name)).filter(v=>v.isDirectory&&/^[1-9]\d*$/.test(v.name)).map(v=>Number(v.name));
    if(!versions.length)continue;
    const path=root+"/"+dir.name+"/"+Math.max(...versions);
    const [r,m]=await Promise.all([read(path+"/finding.json"),read(path+"/source.json")]);
    items.push({...r,title:m.title||r.data.url});
    totals.set(r.data.source_uid,(totals.get(r.data.source_uid)||0)+1);
    if(!catalog.has(r.data.source_uid))catalog.set(r.data.source_uid,{uid:r.data.source_uid,title:new URL(r.data.url).hostname,url:r.data.url,pilot:false,legacy:false});
  }
  items.sort((a,b)=>b.data.received_at.localeCompare(a.data.received_at)||a.uid.localeCompare(b.uid));
  const id=params.get("source")||"";
  const rows=items.filter(r=>!id||r.data.source_uid===id);
  const pages=Math.max(1,Math.ceil(rows.length/25));
  const page=Math.min(pages,Math.max(1,Number(params.get("page"))||1))|0;
  const href=(n:number)=>'?source='+encodeURIComponent(id)+'&amp;page='+n;
  const options=[...catalog.values()].sort((a,b)=>a.title.localeCompare(b.title,"ru"));
  const hosts=new Set(scope.sources.filter(s=>s.url).map(s=>new URL(s.url).hostname.replace(/^www\./,"")));
  if(showSources) {
    const now=new Date();
    const hourly=new Date(now);
    hourly.setUTCMinutes(60,0,0);
    // The deployed general crawl starts daily at 04:00 Moscow time (01:00 UTC).
    const daily=new Date(now);
    daily.setUTCHours(1,0,0,0);
    if(daily<=now)daily.setUTCDate(daily.getUTCDate()+1);
    const registry=await newsPublisherRegistry(scope.sources);
    const labels:Record<string,string>={scientific:"Научное издание",architecture:"Архитектурное издание",bureau:"Сайт бюро",media:"СМИ",encyclopedia:"Энциклопедия",travel:"Туризм",blog:"Блог",unknown:"Не указано"};
    const requestedTier=params.get("tier");
    const rated=options.filter(s=>s.pilot || s.legacy).map(s=>{
      const rating=sourceRating({url:s.url},[],registry);
      return {s,profile:publisherProfile(s.url,registry),tier:rating.weight===1?1:rating.weight===0.25?3:2,origin:rating.origin};
    });
    const tiers='<nav class="pipeline-menu" aria-label="Уровень источника">'+
      [["","Все уровни"],["1","Tier 1"],["2","Tier 2"],["3","Tier 3"]].map(([value,label])=>
        '<a href="'+(value?'?tier='+value:'/robot/pipeline/sources')+'" '+((requestedTier||"")===value?'aria-current="page"':'')+'>'+label+'</a>').join(" ")+'</nav>';
    const tableRows = await Promise.all(rated.filter(r=>!requestedTier || String(r.tier)===requestedTier).map(async ({s,tier,origin,profile}) => {
      let receipt;
      for(const folder of ["pilot-checks","approved-feed-checks"]){
        try {receipt=await read(base+"/state/"+folder+"/"+s.uid+".json"); break;}
        catch(err){if(!(err instanceof Deno.errors.NotFound))throw err;}
      }
      const legacy=s.legacy_check;
      const at=receipt?.at || legacy?.last_checked;
      const site=s.site_uid;
      let setting:{hours:number;at:string}|null=null;
      if(site && guid.test(site)){
        try {setting=await read(base+"/inbox/source-schedules/"+site+".json");}
        catch(err){if(!(err instanceof Deno.errors.NotFound))throw err;}
      }
      const hours=setting?.hours ?? s.hours;
      let due=receipt?.next ? time(receipt.next) : s.pilot ? "≈ "+time(hourly.toISOString()) : s.legacy ? "≈ "+time(daily.toISOString()) : "—";
      if(site && hours){
        const previous=s.worker==="daily"? legacy?.last_checked : receipt?.at;
        let last=previous ? Date.parse(previous) : 0;
        if(s.worker!=="approved")last=Math.floor(last/3600000)*3600000;
        const anchor=Math.max(last,setting ? Date.parse(setting.at) : 0);
        const instant=Math.max(now.getTime(),anchor ? anchor+hours*3600000 : 0);
        const slot=new Date(instant);
        if(s.worker==="daily"){
          slot.setUTCHours(1,0,0,0);
          if(+slot<instant)slot.setUTCDate(slot.getUTCDate()+1);
        }else if(s.worker==="hourly")slot.setTime(Math.ceil(instant/3600000)*3600000);
        due=(s.worker==="approved"?"Не ранее ":"≈ ")+time(slot.toISOString());
      }
      const choices=s.worker==="daily" ? [24,48,72,168,336,720] : [1,3,6,12,24,48,72,168,336,720];
      const interval=hours ? (hours%24===0 ? (hours/24)+" дн." : hours+" ч.") : "—";
      const control=manage && site && guid.test(site) ? '<form data-schedule="'+site+'"><select name="hours" aria-label="Частота обхода '+esc(s.title)+'">'+
        [...new Set([hours || 168,...choices])].sort((a,b)=>a-b).map(h=>'<option value="'+h+'"'+(h===hours?' selected':'')+'>'+(h%24===0?h/24+" дн.":h+" ч.")+'</option>').join("")+
        '</select> <button type="submit">Сохранить</button> <span role="status"></span></form>' : interval;
      const pages=receipt ? (receipt.downloaded ?? (receipt.pages ? receipt.pages.lists+receipt.pages.articles : null)) : legacy?.downloaded;
      const format=receipt?.feed_format || legacy?.feed_format || s.feed_format;
      const url=receipt?.feed || s.feed;
      const badge=s.access_method==="api" ? ' <a href="'+esc(s.url)+'" target="_blank" rel="noopener noreferrer"><img src="/feed-api.svg" width="54" height="22" alt="API"></a>' : url && /^https?:\/\//i.test(url) && (format==="RSS" || format==="Atom") ?
        ' <a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer"><img src="/feed-'+format.toLowerCase()+'.svg" width="54" height="22" alt="'+format+'"></a>' : s.access_method==="feed" && url ? " · "+external(url,"Лента") : "";
      const error=receipt ? receipt.error : legacy?.last_error;
      return '<tr data-publisher-uid="'+esc(profile.uid)+'"><td>'+external(s.url,s.title)+badge+'</td><td>'+esc(labels[profile.category] || profile.category)+'</td><td>Tier '+tier+'<br><small>'+({human:'Оценка редакции',llm:'Оценка LLM',default:'По умолчанию',context:'По типу источника'}[origin] || 'По умолчанию')+'</small></td><td>'+([s.legacy?"Общий обход":"",s.pilot?"Шаг 1":""].filter(Boolean).join(" и ")||"Архив")+
        '</td><td>'+time(at)+(error?" · ошибка":"")+'</td><td>'+control+'</td><td>'+due+'</td><td>'+esc(pages ?? "—")+'</td><td>'+esc(receipt?.counts?.created ?? "—")+
        '</td><td><a href="/robot/pipeline/findings?source='+encodeURIComponent(s.uid)+'">'+(totals.get(s.uid)||0)+'</a></td></tr>';
    }));
    return '<p><strong>'+items.length+'</strong> находок · <strong>'+hosts.size+'</strong> сайтов · <strong>'+scope.sources.length+'</strong> каналов в области поиска</p>'+
    '<p>Действующие каналы общего обхода и каналы, подключённые к сбору Находок. Перечень на '+time(scope.at)+' МСК. Время московское. Для одобренных источников указан ближайший разрешённый срок проверки. Страницы и новые Находки — за последний обход. Прочерк означает, что показатель не записан или неприменим. Источники общего обхода могут не передавать материалы в этот шаг.</p>'+tiers+'<table><thead><tr><th>Источник</th><th>Профиль издания</th><th>Достоверность</th><th>Участие в сборе</th><th>Проверен</th><th>Частота обхода</th><th>Следующий обход</th><th>Страниц скачано</th><th>Новых Находок</th><th>Находок всего</th></tr></thead><tbody>'+
    (tableRows.join("") || '<tr><td colspan="10">Источников этого уровня пока нет.</td></tr>')+'</tbody></table>';
  }
  return '<p>Полученные публикации, от новых к старым. Всего: '+items.length+'.</p>'+
    '<form method="get"><label>Источник <select name="source"><option value="">Все источники</option>'+options.map(s=>'<option value="'+esc(s.uid)+'" '+(id===s.uid?'selected':'')+'>'+esc(s.title)+'</option>').join("")+'</select></label> <button>Показать</button></form>'+
    '<p>По фильтру: '+rows.length+' · время московское</p>'+
    rows.slice((page-1)*25,page*25).map(r=>'<article><h3>'+external(r.data.url,r.title)+'</h3><p>'+esc(catalog.get(r.data.source_uid)?.title)+' · Получено '+time(r.data.received_at)+' · Опубликовано '+time(r.data.published_at)+' · Версия '+esc(r.version)+'</p><details><summary>Что получил робот</summary><p>'+esc(({full:"Полный текст",abstract_only:"Выдержка",unavailable:"Текст недоступен"} as Record<string,string>)[r.data.access])+'</p><p style="white-space:pre-wrap">'+esc(r.data.text||"Текст отсутствует")+'</p></details></article>').join("")+
    (pages>1?'<p>'+(page>1?'<a href="'+href(page-1)+'">Назад</a> · ':'')+page+' / '+pages+(page<pages?' · <a href="'+href(page+1)+'">Далее</a>':'')+'</p>':'');
}
export async function pipelinePage(step:string,params:URLSearchParams, manage=false) {
  const title=stages.find(s=>s[0]===step)?.[1];
  if(!title||step==="selection")return null;
  let body="";
  if(step==="findings"||step==="sources")body=await findings(params,step==="sources",manage);
  else if(step==="signals"||step==="stories"){
    const path=base+"/state/stage2/stage2.json";
    const state=await read(path);
    try { state.relations=await read(base+"/state/stage2/signal-relations.json"); }
    catch(e){if(!(e instanceof Deno.errors.NotFound))throw e;}
    const keys=Object.keys(state.active);
    if(step==="signals")body=await signalCards(state,[...new Set<string>(keys.flatMap(k=>state.active[k]))],params);
    else {
      const owner=new Map<string,string>();
      for(const key of keys)for(const id of state.active[key])owner.set(id,key);
      const hidden=new Set((await names(base+"/inbox/story-hidden")).filter(f=>f.isFile).map(f=>f.name));
      const recommended=new Set((await names(base+"/inbox/story-recommendations")).map(f=>f.name));
      const showRecommended=params.get("recommended")==="1";
      const showHidden=params.get("hidden")==="1";
      const ids=[...owner].filter(([,story])=>(showHidden || !hidden.has(story+".json")) && (showRecommended || !recommended.has(story+".json"))).map(([id])=>id);
      const selection=await signalSelection(state,ids,params);
      const selectedSignals=new Map(selection.signals.map(s=>[s.uid,s]));
      const members:Record<string,string[]>={};
      const stories:string[]=[];
      for(const signal of selection.signals){
        const key=owner.get(signal.uid)!;
        if(!members[key]){members[key]=[];stories.push(key);}
        members[key].push(signal.uid);
      }
      const filter=selection.tabs+selection.filters+'<label><input data-show-hidden type="checkbox" '+(showHidden?'checked':'')+'> Показать скрытое</label> <label><input data-show-recommended type="checkbox" '+(showRecommended?'checked':'')+'> Показать рекомендованное</label>';
      const siteIds=[...new Set<string>(stories.flatMap(k=>members[k].flatMap((id:string)=>(state.relations?.[id]?.site||[]).map((v:any)=>String(v.uid)))))]
        .filter(id=>/^\d+$/.test(id));
      const pages=siteIds.length ? await sql`select id::text,slug from app.entities where status='published' and id=any(${siteIds}::bigint[])` : [];
      const slugs=new Map(pages.map(row=>[String(row.id),String(row.slug)]));
      const signalUrl=(id:string)=>"/robot/pipeline/signals?uid="+encodeURIComponent(id);
      const points=(v:{words:string[];score?:number})=>Math.min(40,v.words.length*20)+Math.round(60*Math.min(1,Math.max(0,v.score||0)));
      const findingCache=new Map<string,ReturnType<typeof findingVersion>>();
      function loadFinding(ref:{uid:string;version:number}){
        const key=ref.uid+"/"+ref.version;
        if(!findingCache.has(key))findingCache.set(key,findingVersion(ref.uid,ref.version));
        return findingCache.get(key)!;
      }
      async function origins(id:string){
        const refs=state.signals[id]?.at(-1)?.inputs||[];
        const records=await Promise.all(refs.map(loadFinding));
        const addresses=[...new Set<string>(records.map(f=>f?.data?.url).filter(u=>typeof u==="string" && /^https?:\/\//i.test(u)))];
        return addresses.map(url=>({url,domain:new URL(url).hostname.replace(/^www\./,"")}));
      }
      const partners=new Map<string,Set<string>>();
      const developments=new Map<string,Set<string>>();
      function trend(a:string,b:string){
        const left=owner.get(a),right=owner.get(b);
        if(!left || !right || left===right)return;
        for(const [x,y] of [[left,right],[right,left]]){
          const links=partners.get(x)??new Set<string>();links.add(y);partners.set(x,links);
        }
      }
      for(const [a,b] of state.manual_trends||[])trend(a,b);
      for(const decision of state.event_pairs||[]){
        const [a,b]=decision.pair;
        const story=owner.get(a);
        if(!story || state.signals[a]?.at(-1)?.version!==decision.versions[0])continue;
        if(decision.verdict==="trend" && state.signals[b]?.at(-1)?.version===decision.versions[1])trend(a,b);
        if(decision.verdict==="development" && slugs.has(b) && state.relations?.[a]?.site?.some((h:any)=>String(h.uid)===b && h.revision===decision.versions[1])){
          const linked=developments.get(story)??new Set<string>();linked.add(b);developments.set(story,linked);
        }
      }
      const summaries=await read(base+"/state/stage2/story-summaries.json").catch(e=>{if(e instanceof Deno.errors.NotFound)return {};throw e;});
      const rows=await Promise.all(stories.map(async k=>{
        function command(label:string,action:string,ids:string[]=[],other?:string){
          const payload={action,story:k,expected:state.stories[k].at(-1).version,members:ids,other,other_version:other?state.stories[other].at(-1).version:undefined};
          return '<span><button type="button" data-command="'+esc(JSON.stringify(payload))+'">'+label+'</button> <small role="status"></small></span>';
        }
        const total=state.active[k].length;
        const development=Array.from(developments.get(k)||[]).map(id=>'<a href="/entities/'+encodeURIComponent(slugs.get(id)!)+'">Развитие в Вх²</a>');
        const badges=[total>1?'Событие ('+total+')':'',...development];
        for(const partner of partners.get(k)||[])badges.push('<a href="'+signalUrl(state.active[partner][0])+'">Тренд · '+esc(state.stories[partner].at(-1).data.summary)+'</a>');
        const strategy=badges.filter(Boolean).join(' · ')||'Одиночный';
        const title=state.stories[k].at(-1).data.summary;
        const allMembers:string[]=state.active[k];
        const sections=await Promise.all(allMembers.map(async (id:string)=>{
          const r=state.relations?.[id], signal=state.signals[id]?.at(-1);
          if(!signal)return "";
          const ev=state.evidence?.[id];
          const method=ev?.extraction_method || (ev?(ev.quote?"llm":"rules"):null);
          const category=signal.data.category_uid;
          const stripe=signalStripe(selection.colors.get(category)||"",selectedSignals.get(id)?.interest??null,method,selection.names.get(category)||"Категория не указана");
          const section=(html:string)=>total>1?html:'<section style="display:grid;grid-template-columns:2rem minmax(0,1fr);gap:1rem;margin-block:.75rem">'+stripe+'<div>'+html+'</div></section>';
          const heading='<a href="'+signalUrl(id)+'">'+esc(signal.data.event)+'</a>';
          const intro=(members[k].length>1 || title!==signal.data.event?'<h4>Сигнал · '+heading+'</h4>':'')+
            (signal.data.synopsis?'<p>'+esc(signal.data.synopsis)+'</p>':'');
          const sourceDomains=(await origins(id)).map(s=>s.domain);
          const links=await Promise.all((signal.inputs||[]).map(async (ref:{uid:string;version:number})=>{
            const f=await loadFinding(ref);
            const address=f?.data?.url;
            const source=f && typeof address==="string" && /^https?:\/\//i.test(address)?'<a href="'+esc(address)+'">'+esc(f.title)+'</a> · ':"";
            return source+'<a href="/robot/pipeline/findings?uid='+encodeURIComponent(ref.uid)+'&amp;version='+Number(ref.version)+'">Находка, версия '+Number(ref.version)+'</a>';
          }));
          const edge=state.source_edges?.[id];
          if(edge?.status==="read" && signal.inputs?.some((ref:any)=>ref.uid===edge.finding?.uid && ref.version===edge.finding?.version) && /^https?:\/\//i.test(edge.url)){
            links.push('<a href="'+esc(edge.url)+'">Проверенная публикация · '+esc(edge.source||new URL(edge.url).hostname)+'</a>');
          }
          const controls=total>1?'<label><input type="checkbox" data-member value="'+esc(id)+'"> Выбрать для разделения</label> '+command("Открепить","detach",[id]):"";
          const attached=controls+(total>1?heading:intro)+(links.length?'<p><strong>Материалы сигнала</strong></p><ul>'+links.map(x=>'<li>'+x+'</li>').join("")+'</ul>':'');
          if(!r || r.version!==signal.version)return section(attached);
          const candidates=new Map<string,{uid:string;title:string;kind:string;href:string;words:string[];score?:number}>();
          for(const method of ["keywords","vector"]){
            const hits=[...r.signals[method].map((v:any)=>({...v,kind:"Сигнал"})),
              ...r.site.filter((v:any)=>v.method===method).map((v:any)=>({...v,kind:"Материал сайта"}))];
            for(const hit of hits){
              const key=hit.kind+"/"+hit.uid;
              const slug=slugs.get(String(hit.uid));
              const href=hit.kind==="Сигнал"?signalUrl(hit.uid):slug?"/entities/"+encodeURIComponent(slug):"";
              if(!href)continue;
              const item:{uid:string;title:string;kind:string;href:string;words:string[];score?:number}=candidates.get(key)??{uid:String(hit.uid),title:hit.title,kind:hit.kind,href,words:[]};
              if(method==="keywords")item.words=hit.words||hit.keywords||[];
              else item.score=Number(hit.score);
              candidates.set(key,item);
            }
          }
          if(!candidates.size)return section(attached);
          const counts=[0,0,0];
          const cards=await Promise.all(Array.from(candidates.values()).sort((a,b)=>points(b)-points(a)||a.title.localeCompare(b.title,"ru")).map(async v=>{
            const partOf=(state.event_pairs||[]).some((p:any)=>p.verdict==="part_of" && p.pair.includes(id) && p.pair.includes(v.uid));
            const method=v.words.length?(Number.isFinite(v.score)?2:0):1;
            counts[method]++;
            const targets=v.kind==="Сигнал"?await origins(v.uid):[{url:v.href,domain:"2vhutemas.ru"}];
            const origin=targets.map(t=>'<a href="'+esc(t.url)+'">'+esc(t.domain)+'</a>').join(", ")||"источник не указан";
            return '<li style="list-style:none;border:1px solid #d6c9b8;background:#fffdf9;padding:.8rem 1rem;margin:0;overflow-wrap:anywhere">'+
            '<small>'+esc(v.kind)+' · Оценка связи '+points(v)+'/100</small><div style="font-weight:700"><a href="'+esc(v.href)+'">'+esc(v.title)+'</a></div>'+
            (partOf?'<div>Серия и отдельное событие</div>':'')+'<div>Источник · '+origin+'</div><div>Способ поиска · '+["по ключу","по вектору","по ключу и вектору"][method]+'</div>'+
            (v.words.length?'<div>Ключевые слова · '+v.words.map(esc).join(", ")+'</div>':'')+
            (Number.isFinite(v.score)?'<div>Векторная близость · '+v.score!.toLocaleString("ru-RU",{minimumFractionDigits:2,maximumFractionDigits:2})+ '</div>':'')+(v.kind==='Сигнал' && owner.has(v.uid) && owner.get(v.uid)!==k?command('Объединить в событие','merge',[],owner.get(v.uid))+command('В тренд','trend',[],owner.get(v.uid)):'')+'</li>';
          }));
          return section(attached+'<details style="margin-top:.65rem"><summary>Найденные связи ('+candidates.size+')'+(sourceDomains.length?' · '+esc(sourceDomains.join(', ')):'')+'<small style="display:block">'+counts.map((n,i)=>n?['Только ключ','Только вектор','Ключ и вектор'][i]+' · '+n:'').filter(Boolean).join(' / ')+'</small></summary>'+
            '<ul style="display:grid;gap:.5rem;padding:0;margin:.65rem 0 0">'+cards.join('')+'</ul></details>');
        }));
        const materials=new Map<string,string>();
        for(const member of allMembers)for(const ref of state.signals[member].at(-1).inputs){
          const finding=await loadFinding(ref);
          materials.set(ref.uid+"/"+ref.version,'<a href="/robot/pipeline/findings?uid='+encodeURIComponent(ref.uid)+'&amp;version='+Number(ref.version)+'">'+esc(finding?.title||"Находка")+'</a>');
        }
        const summary=total>1?'<p>Материалы истории · '+Array.from(materials.values()).join(' · ')+'</p>':'';
        const single=members[k].length===1 && state.signals[members[k][0]]?.at(-1)?.data.event===title;
        const isHidden=hidden.has(k+".json");
        const recommend='<div class="story-decisions">'+
          (recommended.has(k+".json")?'<button disabled>Рекомендовано к выбору</button>':command("Рекомендовать к выбору","recommend"))+
          command(isHidden?"Вернуть в ленту":"Скрыть",isHidden?"restore":"hide")+'</div>';
        if(total>1){
          const story=state.stories[k].at(-1);
          const d=summaries[k];
          const text=d && JSON.stringify(d.inputs)===JSON.stringify(story.inputs)?d.summary:
            [...new Set(allMembers.map(id=>state.signals[id].at(-1).data.synopsis).filter(Boolean))].join(" ");
          const category=story.data.category_uid;
          const evs=allMembers.map(id=>state.evidence[id]);
          const scores=evs.map(e=>e.interest).filter(Number.isFinite);
          const methods=[...new Set(evs.map(e=>e.extraction_method))];
          const stripe=signalStripe(selection.colors.get(category)||"",scores.length?Math.max(...scores):null,
            methods.length===1?String(methods[0]):"mixed",total+" · "+(selection.names.get(category)||""));
          return '<article class="swipe-story" style="display:grid;grid-template-columns:2rem minmax(0,1fr);gap:1rem;border:1px solid #cdbfae;padding:1rem">'+stripe+
            '<div>'+strategy+'<h3>'+esc(title)+'</h3><p>'+esc(text)+'</p>'+summary+recommend+
            '<details><summary>Исходные сигналы ('+total+')</summary>'+sections.join("<hr>")+command("Разделить","split")+'</details></div></article>';
        }
        return '<article class="swipe-story" style="border:1px solid #cdbfae;background:#fffaf2;padding:clamp(.8rem,2vw,1.3rem);margin:0">'+
          '<div>'+strategy+'</div><h3 style="margin:0;overflow-wrap:anywhere">'+(single?'<a href="'+signalUrl(members[k][0])+'">'+esc(title)+'</a>':esc(title))+'</h3>'+recommend+summary+sections.join("")+(total>1?command('Разделить','split'):'')+'</article>';
      }));
      const cards=new Map(stories.map((story,i)=>[story,rows[i]]));
      const shown=new Set<string>();
      const clusters:string[]=[];
      for(const story of stories){
        if(shown.has(story))continue;
        const queue=[story],group:string[]=[];
        shown.add(story);
        for(let i=0;i<queue.length;i++){
          group.push(cards.get(queue[i])!);
          for(const partner of partners.get(queue[i])||[])if(cards.has(partner) && !shown.has(partner)){
            shown.add(partner);queue.push(partner);
          }
        }
        clusters.push(group.length===1?group[0]:'<section><h3>Тренд · событий '+group.length+'</h3>'+group.join("")+'</section>');
      }
      body=filter+"<p>Историй: "+stories.length+' · Сигналов: '+selection.signals.length+'</p><div style="display:grid;gap:1rem">'+clusters.join("")+'</div>';
    }
  }else{
    const list=[];
    for(const f of await names(base+"/inbox/selection-memory")){
      if(!f.isFile||!guid.test(f.name.replace(/\.json$/,"")))continue;
      const order=(await read(base+"/inbox/selection-memory/"+f.name)).at(-1);
      if(order?.event?.data?.action!=="dossier")continue;
      const uid=order.event.operation_uid;
      if(!guid.test(uid))continue;
      const ready=(await names(base+"/state/dossiers/"+uid)).some(v=>/^\d+\.json$/.test(v.name));
      let status=ready?"Досье готово":"Ожидает сборки";
      if(step!=="dossiers"){
        if(!ready)continue;
        if(step==="news"||step==="stack"){
          let editor;
          try{editor=await read(base+"/inbox/news-editor/"+uid+".json");}catch(e){if(e instanceof Deno.errors.NotFound)continue;throw e;}
          if(step==="news"&&!editor.news?.length)continue;
          if(step==="stack"&&editor.history?.at(-1)?.data.status!=="scheduled")continue;
          status=step==="stack"?"В стеке":"Редакция новости";
        }
      }
      list.push('<li>'+(ready?'<a href="/robot/dossier/'+uid+'">'+esc(order.story.data.summary)+'</a>':esc(order.story.data.summary))+' · '+status+'</li>');
    }
    body=list.length?'<ul>'+list.join("")+'</ul>':'<p>На этом этапе пока нет материалов.</p>';
  }
  return '<section class="pipeline-view"><h1>'+title+'</h1></section>'+(step==="sources"?"<!--source-actions-->":"")+'<section class="pipeline-view">'+body+'</section>';
}
