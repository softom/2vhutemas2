import { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { request } from "../api";
import { SourceRecommendations } from "./NewsRobot";
export function NewsPipeline({manageSources}:{manageSources:boolean}) {
  const {step} = useParams();
  const {search} = useLocation();
  const [html,setHtml]=useState("");
  const [error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    setHtml("");setError("");
    request<{html:string}>("/news-robot/selection/pipeline/"+encodeURIComponent(step||"findings")+search)
      .then(r=>{if(active)setHtml(r.html);}).catch(e=>{if(active)setError(String(e));});
    return ()=>{active=false;};
  },[step,search]);
  async function saveSchedule(event:React.FormEvent<HTMLDivElement>){
    const form=event.target;
    if(!(form instanceof HTMLFormElement) || !form.dataset.schedule)return;
    event.preventDefault();
    const status=form.querySelector("[role=status]");
    const button=form.querySelector("button");
    if(button)button.disabled=true;
    try {
      const hours=Number(new FormData(form).get("hours"));
      await request("/news-robot/source-schedule/"+form.dataset.schedule,{method:"POST",body:JSON.stringify({hours})});
      const result=await request<{html:string}>("/news-robot/selection/pipeline/sources"+search);
      setHtml(result.html);
    } catch(e){if(status)status.textContent=String(e);}
    finally{if(button)button.disabled=false;}
  }
  if(error)return <p role="alert">Не удалось загрузить раздел. {error}</p>;
  return html?<><div dangerouslySetInnerHTML={{__html:html.split("<!--source-actions-->")[0]}}/>{step==="sources" && manageSources && <SourceRecommendations/>}{html.includes("<!--source-actions-->") && <div onSubmit={saveSchedule} dangerouslySetInnerHTML={{__html:html.split("<!--source-actions-->")[1]}}/>}</>:<p>Загрузка…</p>;
}
