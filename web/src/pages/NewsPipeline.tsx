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
  async function storyAction(event:React.MouseEvent<HTMLDivElement>){
    const button=event.target instanceof Element?event.target.closest<HTMLButtonElement>("button[data-command]"):null;
    if(!button)return;
    const status=button.parentElement?.querySelector("[role=status]");
    try{
      const data=JSON.parse(button.dataset.command!);
      if(data.action==="split")data.members=Array.from(button.closest("article")!.querySelectorAll<HTMLInputElement>("input[data-member]:checked"),input=>input.value);
      button.disabled=true;
      if(data.action==="recommend"){
        await request("/news-robot/selection/recommend/"+encodeURIComponent(data.story),{method:"POST",body:JSON.stringify({version:data.expected})});
        button.textContent="Рекомендовано к выбору";
        return;
      }
      await request("/news-robot/story-commands",{method:"POST",body:JSON.stringify(data)});
      if(status)status.textContent="Принято. Робот применит изменение при следующем запуске.";
    }catch(e){button.disabled=false;if(status)status.textContent=String(e);}
  }
  if(error)return <p role="alert">Не удалось загрузить раздел. {error}</p>;
  return html?<><div onClick={storyAction} dangerouslySetInnerHTML={{__html:html.split("<!--source-actions-->")[0]}}/>{step==="sources" && manageSources && <SourceRecommendations/>}{html.includes("<!--source-actions-->") && <div onSubmit={saveSchedule} dangerouslySetInnerHTML={{__html:html.split("<!--source-actions-->")[1]}}/>}</>:<p>Загрузка…</p>;
}
