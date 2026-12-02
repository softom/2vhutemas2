import type { Contract } from "./SlotProperties";
import { useRef, useState, type PointerEvent, type DragEvent } from "react";
import { request } from "../api";
import type { Layout, Slot } from "./PageEditor";

export type WidgetDefinition = { id: string; name: string; renderer_key: string; instance: Contract | null; widths: number[]; heights: number[] };
type Source = { widget: WidgetDefinition; slot?: Slot; width: number; height: number };
type Cell = { row: number; col: number };

function obstacle(layout: Layout, source: Source, {row,col}: Cell) {
  if (!source.widget.widths.length) return "Реализация виджета недоступна.";
  if (col + source.width - 1 > layout.grid_columns) return "Не хватает колонок справа.";
  const frame = ["site_menu", "site_footer"].includes(source.widget.renderer_key);
  if (frame && source.width !== layout.grid_columns) return "Виджет занимает всю ширину макета.";
  if (frame && layout.slots.some(s => s.id !== source.slot?.id && s.widget_id === source.widget.id))
    return "Этот виджет уже есть в рамке страницы.";
  const hit = layout.slots.find(s => s.id !== source.slot?.id &&
    s.column_start < col + source.width && col < s.column_start + s.column_span &&
    s.row_start < row + source.height && row < s.row_start + s.row_span);
  return hit ? "Место занимает «" + hit.widget_name + "»." : "";
}

function setSummary(value:unknown, sets:{id:string;title_ru:string}[]) {
  if(value === "ALL") return "Все наборы (ALL)";
  if(typeof value !== "string") return "По настройкам типа";
  if(!value) return "Не выбраны";
  return value.split(",").map(id=>sets.find(set=>set.id===id)?.title_ru ?? "Название недоступно").join(", ");
}

export function PlacementBoard({sets,layout,widgets,selected,busy,liveTarget,first,last,onSelect,onSave,onBusy}: {
  sets:{id:string;title_ru:string}[]; layout: Layout | null; widgets: WidgetDefinition[]; selected: string; busy: boolean;
  liveTarget?: {active_page_id:string; active_type_id?:string};
  first?:string|null; last?:string|null; onSelect: (id: string) => void; onSave: (layout: Layout) => void; onBusy: (busy: boolean) => void;
}) {
  const [source,setSource] = useState<Source | null>(null);
  const [hover,setHover] = useState<Cell | null>(null);
  const [message,setMessage] = useState("");
  const [dragging,setDragging] = useState(false);
  const press = useRef<{id:number; x:number; y:number; moved:boolean} | null>(null);
  const suppressClick = useRef(false);
  const [pointer,setPointer] = useState<{x:number;y:number} | null>(null);
  function pointerCell(event: PointerEvent<HTMLButtonElement>) {
    const grid=event.currentTarget.closest(".pe-grid");
    const node=document.elementsFromPoint(event.clientX,event.clientY).find(el=>
      el.hasAttribute("data-drop-row") && el.parentElement===grid) as HTMLElement | undefined;
    return node ? {row:Number(node.dataset.dropRow),col:Number(node.dataset.dropCol)} : null;
  }
  function finishPointer(event: PointerEvent<HTMLButtonElement>, commit:boolean) {
    const gesture=press.current;
    if (!gesture || gesture.id!==event.pointerId) return;
    press.current=null;
    if (!gesture.moved) return;
    suppressClick.current=true;
    const cell=commit ? pointerCell(event) : null;
    setPointer(null); setDragging(false); setHover(null);
    if (cell) void place(cell);
    setSource(null);
  }
  const saving = useRef(false);
  const editable = !!layout && (!layout.assigned || !!liveTarget) && !busy;
  const columns = layout?.grid_columns ?? 4;
  const current = layout?.slots.find(s => s.id === selected);
  const cells = new Set<number>([1]);
  for (const s of layout?.slots ?? []) {
    for (let i=0; i<=s.row_span; i++) cells.add(s.row_start+i);
    if (s.row_start>1) cells.add(s.row_start-1);
  }
  const rows = [...cells].sort((a,b)=>a-b);
  function pick(widget: WidgetDefinition, slot?: Slot) {
    const width = source?.widget.id === widget.id && source.slot?.id === slot?.id
      ? source.width : slot?.column_span ?? (["site_menu","site_footer"].includes(widget.renderer_key) ? layout?.grid_columns : widget.widths[0]) ?? 1;
    setSource({widget,slot,width,height:slot?.row_span ?? widget.heights[0] ?? 1});
    setMessage(""); setHover(null);
    if (slot) onSelect(slot.id);
  }
  function drag(event: DragEvent, widget: WidgetDefinition, slot?: Slot) {
    if (!editable) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = slot ? "move" : "copy";
    event.dataTransfer.setData("text/plain",slot?.id ?? widget.id);
    pick(widget,slot);
  }
  function handle(widget: WidgetDefinition, slot?: Slot) {
    return editable && widget.widths.length > 0 && <span className="drag-handle"
      title="Перетащите в ячейку сетки" draggable
      onDragStart={event => { setDragging(true); drag(event, widget, slot); }}
      onDragEnd={() => { setDragging(false); setHover(null); setSource(null); }}>⠿</span>;
  }
  async function place(cell: Cell) {
    if (!layout || !source || !editable || saving.current) return;
    const reason = obstacle(layout,source,cell);
    if (reason) { setMessage(reason); setHover(null); return; }
    saving.current=true; onBusy(true); setHover(null);
    try {
      const old = source.slot;
      const updated = await request<Layout>("/admin/page_layout",{method:"POST",body:JSON.stringify({
        ...liveTarget, layout_id: layout.id, expected_revision: layout.revision, id:old?.id, widget_id:source.widget.id,
        sort_order:old?.sort_order ?? Math.max(0,...layout.slots.map(s=>s.sort_order))+1,
        row_start:cell.row,column_start:cell.col,row_span:source.height,column_span:source.width,
      })});
      const id = old?.id ?? updated.slots.find(s=>!layout.slots.some(prev=>prev.id===s.id))?.id;
      onSave(updated); if (id) onSelect(id);
      setSource(null); setMessage("Размещение сохранено.");
    } catch(e) {setMessage(e instanceof Error ? e.message : String(e));}
    finally {saving.current=false;onBusy(false);}
  }
  const reason = layout && source && hover ? obstacle(layout,source,hover) : "";
  return <>
    <aside><h2>Каталог виджетов</h2><ul className="pe-palette">{widgets.map(w=><li key={w.id}>
      <button type="button" disabled={!editable || !w.widths.length}
        aria-pressed={source?.widget.id===w.id && !source.slot}
        onClick={()=>pick(w)}>{handle(w)}{w.name}</button>
    </li>)}</ul></aside>
    <section><h2>Сетка макета</h2>
      {layout?.assigned && !liveTarget && <p>Для изменения этой версии создайте рабочую копию.</p>}
      {source && !dragging && <div className="pe-placement"><label>Ширина слота
        <select aria-label="Ширина слота" value={source.width} onChange={e=>setSource({...source,width:Number(e.target.value)})}>
          {source.widget.widths.map(w=><option key={w} value={w}>{w}</option>)}</select></label>
        <span>{source.widget.name} · выберите ячейку</span>
        <button type="button" onClick={()=>{setSource(null);setHover(null);setMessage("");}}>Отмена</button>
      </div>}
      {editable && current && (!source || dragging) && <button type="button" onClick={()=>{
        const w=widgets.find(w=>w.id===current.widget_id); if(w) pick(w,current);
      }}>Переместить выбранный слот</button>}
      <p role="status" className="pe-feedback">{reason || message || (hover && source ? `Строка ${hover.row}, колонка ${hover.col}, ширина ${source.width}.` : "")}</p>
      <div className="pe-grid" style={{gridTemplateColumns:`repeat(${columns}, minmax(0, 1fr))`}}>
        {Array.from({length:columns},(_,i)=><span className="pe-track" key={i}>Колонка {i+1}</span>)}
        {rows.flatMap((row,index)=>Array.from({length:columns},(_,i)=>{
          const col=i+1;
          const hot=!!source && !!hover && row>=hover.row && row<hover.row+source.height && col>=hover.col && col<hover.col+source.width;
          return <button type="button" key={row+":"+col} data-drop-row={row} data-drop-col={col} disabled={!editable} aria-disabled={!editable || !source}
            aria-label={`Строка ${row}, колонка ${col}`} data-target={hot ? reason ? "invalid" : "valid" : undefined}
            style={{gridColumn:col,gridRow:index+2,zIndex:dragging ? 2 : undefined}}
            onDragOver={e=>{if(source && editable){e.preventDefault();e.dataTransfer.dropEffect=source.slot ? "move" : "copy";setHover({row,col});}}}
            onDragLeave={()=>setHover(null)}
            onDrop={e=>{e.preventDefault();setDragging(false);void place({row,col});}} onFocus={()=>source && setHover({row,col})}
            onClick={()=>void place({row,col})}/>;
        }))}
        {layout?.slots.map(s=>{
          const w=widgets.find(w=>w.id===s.widget_id);
          return <button type="button" key={s.id} className="pe-slot" data-slot-id={s.id}
            onPointerDown={e=>{
              suppressClick.current=false;
              if (!editable || !w?.widths.length || !e.isPrimary || e.button!==0) return;
              press.current={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e=>{
              const gesture=press.current;
              if (!gesture || gesture.id!==e.pointerId || !w) return;
              if (!gesture.moved) {
                if (Math.hypot(e.clientX-gesture.x,e.clientY-gesture.y)<4) return;
                gesture.moved=true; setDragging(true); pick(w,s);
              }
              setPointer({x:e.clientX,y:e.clientY}); setHover(pointerCell(e));
            }}
            onPointerUp={e=>finishPointer(e,true)}
            onLostPointerCapture={e=>finishPointer(e,false)}
            onPointerCancel={e=>finishPointer(e,false)}
            aria-pressed={selected===s.id} style={{touchAction:"none",userSelect:"none",cursor:editable ? "grab" : undefined,gridColumn:`${s.column_start}/span ${s.column_span}`,
              gridRow:`${rows.indexOf(s.row_start)+2}/span ${s.row_span}`}}
            onClick={e=>{if(suppressClick.current && e.detail){suppressClick.current=false;return;}if(source)void place({row:s.row_start,col:s.column_start});else onSelect(s.id);}}>
            {editable && !!w?.widths.length && <span className="drag-handle" aria-hidden="true">⠿</span>}{s.widget_name ?? w?.name}{s.id===first && <small>Начало повтора</small>}{s.id===last && <small>Конец повтора</small>}<small>Ширина {s.column_span} · порядок {s.sort_order}</small>{w?.renderer_key==="parameters" && <small>Наборы: {setSummary(s.display_options?.parameter_sets,sets)}</small>}</button>;
        })}
      </div>
      {pointer && source && <span aria-hidden="true" style={{position:"fixed",left:pointer.x+12,top:pointer.y+12,
        pointerEvents:"none",zIndex:1000,background:"var(--paper)",padding:".4rem .7rem",border:"1px solid currentColor"}}>{source.widget.name}</span>}
      {!busy && !layout?.slots.length && <p>Слотов пока нет.</p>}
    </section>
  </>;
}
