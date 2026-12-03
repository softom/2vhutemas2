import { SelectionPanel, type Selection, sectionSources } from "./SelectionPanel";
import { SlotProperties, type Values } from "./SlotProperties";
import { PlacementBoard, type WidgetDefinition } from "./PlacementBoard";
import { useEffect, useState } from "react";
import { api, request } from "../api";

type Named = { id: string; name: string };
type Page = Named & { current_layout_id: string | null };
type Summary = Named & { page_id: string; assigned: boolean; draft_type_id?: string | null };
export type Slot = { id: string; widget_id: string; widget_name: string; sort_order: number; row_start: number;
  design: string | null; display_options: Values; call_params: Values; column_start: number; row_span: number; column_span: number };
export type Layout = Summary & Selection & { revision: number; grid_columns: 3 | 4; slots: Slot[] };
type Catalog = { card_page_id: string; pages: Page[]; types: (Named & { code: string; parent_id: string | null; layout_id: string | null })[];
  layouts: Summary[]; widgets: WidgetDefinition[] };

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export default function PageEditor() {
  const [catalog, setCatalog] = useState<Catalog>();
  const [pageId, setPageId] = useState("");
  const [typeId, setTypeId] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    request<Catalog>("/admin/page-editor", { signal: ctrl.signal }).then(data => {
      setPageId(data.card_page_id);
      setCatalog(data);
    }).catch(e => { if (!ctrl.signal.aborted) setError(errorText(e)); });
    return () => ctrl.abort();
  }, []);
  const page = catalog?.pages.find(p => p.id === pageId);
  return <section className="page-editor"><h1>Макеты страниц</h1>
    {error && <p role="alert">{error}</p>}
    {catalog && page ? <>
      <div className="pe-controls">
        <label>Страница<select aria-label="Страница" value={pageId} onChange={e => {setPageId(e.target.value); setTypeId("");}}>
          {catalog.pages.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        {pageId === catalog.card_page_id && <label>Тип карточки<select aria-label="Тип карточки" value={typeId} onChange={e => setTypeId(e.target.value)}>
          <option value="">Общий макет карточки</option>
          {catalog.types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>}
      </div>
      <Workspace key={pageId + typeId} page={page} typeId={typeId} catalog={catalog}
        onAssigned={async () => setCatalog(await request<Catalog>("/admin/page-editor"))} onCreated={layout => setCatalog(current => current && ({...current,layouts:[...current.layouts,layout]}))}/>
    </> : !error && <p role="status">Загрузка каталога…</p>}
  </section>;
}

function LayoutExamples({id}: {id:string}) {
  const [items,setItems]=useState<{name:string;path:string}[]>();
  const [error,setError]=useState("");
  useEffect(()=>{
    const ctrl=new AbortController();
    request<{name:string;path:string}[]>("/admin/layouts/"+id+"/examples",{signal:ctrl.signal})
      .then(value=>{if (!ctrl.signal.aborted) setItems(value);})
      .catch(e=>{if (!ctrl.signal.aborted) setError(errorText(e));});
    return ()=>ctrl.abort();
  },[id]);
  return <section><h2>Примеры страниц</h2>
    {error ? <p role="alert">{error}</p> : !items ? <p>Загрузка…</p> : items.length ?
      <ul>{items.map(item=><li key={item.path}><a href={item.path} target="_blank" rel="noreferrer">{item.name}</a></li>)}</ul> :
      <p>Опубликованных страниц с этим макетом пока нет.</p>}
  </section>;
}

function Workspace({page,typeId,catalog,onCreated,onAssigned}: {page: Page; typeId: string; catalog: Catalog; onCreated: (l: Layout) => void; onAssigned: () => Promise<void>}) {
  const [sets,setSets]=useState<{id:string;title_ru:string}[]>([]);
  useEffect(()=>{
    let active=true;
    api.parameterSets().then(r=>{if(active)setSets(r.items)}).catch(e=>{if(active)setError(e.message)});
    return ()=>{active=false};
  },[]);
  const sourceRoot = page.id === "39ee9267-1a0e-4928-b608-24bf91f68107" ? catalog.types.find(t => t.code === "recurring_competition")?.id : page.id === "39ee9267-1a0e-4928-b608-24bf91f68105" ? catalog.types.find(t => t.code === "news")?.id : sectionSources[page.id];
  const versions = catalog.layouts.filter(l => l.page_id === page.id);
  const [active, setActive] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [chosen, setChosen] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [ready, setReady] = useState(false);
  const [marks,setMarks] = useState<{layoutId:string;first:string;last:string} | null>(null);
  const slot = layout?.slots.find(s => s.id === selected);
  const inherited = !!typeId && active && !catalog.types.find(t => t.id === typeId)?.layout_id;
  const [other,setOther] = useState(false);
  const own = versions.filter(l => !typeId || l.id===active || (!l.assigned && l.draft_type_id===typeId));
  const visible = other ? versions.filter(l=>!own.includes(l)) : own;
  const firstVersion = own[0]?.id ?? "";
  useEffect(() => {
    const ctrl = new AbortController();
    async function init() {
      const effective = typeId ? await request<Layout | null>("/admin/type_presentations/"+typeId+"/layout",{signal:ctrl.signal}) : null;
      const id = typeId ? effective?.id ?? null : page.current_layout_id;
      setActive(id);
      setChosen(id ?? firstVersion);
      setReady(true);
    }
    init().catch(e => { if (!ctrl.signal.aborted) {setError(errorText(e)); setBusy(false);} });
    return () => ctrl.abort();
  }, [page.id, page.current_layout_id, typeId]); // A newly created copy is selected directly.
  useEffect(() => {
    if (!ready) return;
    const ctrl = new AbortController();
    setError(""); setLayout(null); setSelected(""); setName(""); setBusy(!!chosen);
    if (chosen) request<Layout>("/admin/layouts/"+chosen,{signal:ctrl.signal}).then(l => {
      if (ctrl.signal.aborted) return;
      setLayout(l); if (l.assigned) setName(l.name + " · рабочая копия"); setSelected(l.slots[0]?.id ?? ""); setBusy(false);
    }).catch(e => {if (!ctrl.signal.aborted) {setError(errorText(e)); setBusy(false);}});
    return () => ctrl.abort();
  }, [chosen,ready]);
  async function assign() {
    if (!layout) return;
    setBusy(true); setError("");
    try {
      const target = typeId ? "type_presentations/"+typeId : "pages/"+page.id;
      const previous = typeId ? catalog.types.find(t=>t.id===typeId)?.layout_id : page.current_layout_id;
      await request("/admin/"+target+"/layout", {method:"POST",body:JSON.stringify({
        layout_id:layout.id, expected_layout_id:previous ?? null, expected_revision:layout.revision
      })});
      setOther(false); setActive(layout.id); setLayout({...layout,assigned:true});
      await onAssigned();
    } catch(e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function create() {
    setBusy(true); setError("");
    try {
      const l = await request<Layout>(layout ? "/admin/layouts/"+layout.id+"/copy" : "/admin/layouts", {
        method:"POST",body:JSON.stringify({name:name.trim(),page_id:page.id,grid_columns:4,draft_type_id:typeId || null}),
      });
      onCreated(l); setOther(false); setChosen(l.id);
    } catch(e) {setError(errorText(e)); setBusy(false);}
  }
  return <>
    <div className="pe-controls">
      <label>Макет<select aria-label="Макет" value={chosen} disabled={!ready || busy} onChange={e=>{
        if(e.target.value==="other"){
          setOther(true);setChosen(versions.find(l=>!own.includes(l))?.id ?? "");
        } else setChosen(e.target.value);
      }}>
        {!other && <option value="">Новый пустой макет</option>}
        {visible.map(l=><option key={l.id} value={l.id}>{l.name}{l.id===active ? " · действует" : ""}</option>)}
        {!other && typeId && versions.length>own.length && <option value="other">Выбрать макет другого типа…</option>}
      </select></label>
      {other && <button disabled={busy} onClick={()=>{setOther(false);setChosen(active ?? firstVersion);}}>К макетам выбранного типа</button>}
      <label>Название рабочей копии<input value={name} disabled={!ready || busy} onChange={e=>setName(e.target.value)}/></label>
      <button disabled={!ready || busy || !name.trim() || (!!chosen && !layout)} onClick={create}>{chosen ? "Создать рабочую копию" : "Создать макет"}</button>
      {layout && chosen !== active && <button disabled={busy} onClick={assign}>
        {typeId ? "Применить к типу карточки" : "Применить к странице"}</button>}
    </div>
    {layout && <LayoutExamples key={layout.id + ":" + active} id={layout.id}/>}
    {layout && chosen === active && <p>Изменения сетки сразу видны на всех страницах с этим макетом.</p>}
    {ready && <p>Действующий макет: {versions.find(l=>l.id===active)?.name ?? "не назначен"}{inherited ? " (унаследован)" : ""}</p>}
    {error && <p role="alert">{error}</p>}
    {layout && sourceRoot && <SelectionPanel key={layout.id} layout={layout} types={catalog.types} root={sourceRoot} busy={busy} onBusy={setBusy} onSave={setLayout} onMarks={setMarks}/>}
    <div className="pe-workspace">
      <PlacementBoard sets={sets} key={chosen} liveTarget={chosen && chosen===active ? {active_page_id:page.id,active_type_id:typeId || undefined} : undefined} layout={layout} widgets={catalog.widgets} selected={selected} busy={busy}
        first={marks?.layoutId===chosen?marks.first:layout?.first_slot_id} last={marks?.layoutId===chosen?marks.last:layout?.last_slot_id} onSelect={setSelected} onBusy={setBusy} onSave={setLayout} />
      <aside><h2>Выбранный слот</h2>{slot ? <><strong>{slot.widget_name ?? catalog.widgets.find(w=>w.id===slot.widget_id)?.name}</strong>
        <dl><dt>Строка</dt><dd>{slot.row_start}</dd><dt>Колонка</dt><dd>{slot.column_start}</dd>
        <dt>Ширина</dt><dd>{slot.column_span}</dd><dt>Высота</dt><dd>{slot.row_span}</dd><dt>Порядок чтения</dt><dd>{slot.sort_order}</dd></dl>{layout && <SlotProperties sets={sets} liveTarget={chosen===active?{active_page_id:page.id,active_type_id:typeId || undefined}:undefined} key={slot.id+":"+layout.revision} slot={slot} layout={layout} widget={catalog.widgets.find(w=>w.id===slot.widget_id)} busy={busy} onBusy={setBusy} onSave={setLayout}/>}</>
        : <p>Слот не выбран.</p>}</aside>
    </div>
  </>;
}
