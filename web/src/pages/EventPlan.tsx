import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { request } from "../api";

type Item = {entity_uid:string|null; title:string; date:string; time:string; source:string};
export function EventPlan() {
  const [items,setItems] = useState<Item[]|null>(null);
  const [error,setError] = useState("");
  useEffect(() => {
    let active = true;
    request<{items:Item[]}>("/event-plan").then(data => {if(active)setItems(data.items);})
      .catch(e => {if(active)setError(String(e));});
    return () => {active=false;};
  },[]);
  return <section><h1>План событий</h1>{error && <p role="alert">{error}</p>}
    {items === null ? !error && <p>Загружаем план…</p> : items.length === 0 ? <p>Пока нет запланированных событий.</p> :
    <table><thead><tr><th>Дата и время (МСК)</th><th>Событие</th><th>Источник</th></tr></thead><tbody>
      {items.map((i,n) => <tr key={n}><td>{i.date} {i.time}</td><td>{i.entity_uid ? <Link to={"/entities/"+i.entity_uid}>{i.title}</Link> : i.title}</td><td>{i.source}</td></tr>)}
    </tbody></table>}
    <p><Link to="/robot/stack">Управление стеком новостей</Link></p></section>;
}
