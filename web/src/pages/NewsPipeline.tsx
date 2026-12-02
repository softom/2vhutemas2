import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import "./storyActions.css";
import { request } from "../api";
import { SourceRecommendations } from "./NewsRobot";
async function dismissStory(card:HTMLElement,direction:number){
  const group=card.parentElement;
  if(!group)return;
  const trend=group.tagName==="SECTION" && group.firstElementChild?.matches("h3");
  const list=trend?group.parentElement:group;
  if(!list)return;
  list.classList.add("story-stack");
  const gap=trend?0:parseFloat(getComputedStyle(list).rowGap)||0;
  if(!matchMedia("(prefers-reduced-motion: reduce)").matches){
    const height=card.getBoundingClientRect().height;
    card.style.overflow="clip";
    card.style.boxSizing="border-box";
    card.style.pointerEvents="none";
    const timing={duration:320,easing:"cubic-bezier(.3,0,.2,1)",fill:"forwards" as const};
    const slide=card.animate([
      {transform:getComputedStyle(card).transform,opacity:1},
      {transform:"translateX("+direction*105+"%)",opacity:0}
    ],{...timing,duration:210});
    const collapse=card.animate([
      {height:height+"px",paddingBlock:getComputedStyle(card).paddingBlock,borderBlockWidth:getComputedStyle(card).borderTopWidth,marginBottom:"0px"},
      {height:"0px",paddingBlock:"0px",borderBlockWidth:"0px",marginBottom:-gap+"px"}
    ],{...timing,delay:80});
    await Promise.allSettled([slide.finished,collapse.finished]);
  }
  card.remove();
  if(trend){
    const remaining=group.querySelectorAll(":scope > article");
    if(remaining.length===0)group.remove();
    else if(remaining.length===1)group.replaceWith(remaining[0]);
    else if(group.firstElementChild)group.firstElementChild.textContent="Тренд · событий "+remaining.length;
  }
}

export function NewsPipeline({manageSources}:{manageSources:boolean}) {
  const {step} = useParams();
  const {search} = useLocation();
  const navigate=useNavigate();
  const headerRequest=useRef(0);
  const gesture=useRef<{id:number;x:number;y:number;card:HTMLElement}|null>(null);
  function resetGesture(){
    if(gesture.current)gesture.current.card.style.removeProperty("transform");
    gesture.current=null;
  }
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
  async function leaveFeed(card:HTMLElement,direction:number){
    const view=card.closest<HTMLElement>(".pipeline-view");
    const list=view?.lastElementChild;
    await dismissStory(card,direction);
    // Refresh filter totals in place, keeping the live list and open stories mounted.
    if(view?.isConnected && list){
      const ticket=++headerRequest.current;
      const result=await request<{html:string}>("/news-robot/selection/pipeline/stories"+search);
      const fresh=new DOMParser().parseFromString(result.html,"text/html").querySelectorAll(".pipeline-view");
      const controls=fresh[fresh.length-1];
      if(ticket===headerRequest.current && view.isConnected && controls?.lastElementChild){
        const nodes=Array.from(controls.children).slice(0,-1);
        for(const child of Array.from(view.children))if(child!==list)child.remove();
        list.before(...nodes);
      }
    }
  }
  async function storyAction(event:React.MouseEvent<HTMLDivElement>){
    const button=event.target instanceof Element?event.target.closest<HTMLButtonElement>("button[data-command]"):null;
    if(!button)return;
    const status=button.parentElement?.querySelector("[role=status]");
    try{
      const data=JSON.parse(button.dataset.command!);
      if(data.action==="split")data.members=Array.from(button.closest("article")!.querySelectorAll<HTMLInputElement>("input[data-member]:checked"),input=>input.value);
      button.disabled=true;
      if(data.action==="hide" || data.action==="restore"){
        const hidden=data.action==="hide";
        await request("/news-robot/selection/visibility/"+encodeURIComponent(data.story),{method:"POST",body:JSON.stringify({version:data.expected,hidden})});
        const card=button.closest<HTMLElement>("article");
        if(hidden && new URLSearchParams(search).get("hidden")!=="1" && card){
          await leaveFeed(card,1);
        }else{
          data.action=hidden?"restore":"hide";
          button.dataset.command=JSON.stringify(data);
          button.textContent=hidden?"Вернуть в ленту":"Скрыть";
          button.disabled=false;
        }
        return;
      }
      if(data.action==="recommend"){
        await request("/news-robot/selection/recommend/"+encodeURIComponent(data.story),{method:"POST",body:JSON.stringify({version:data.expected})});
        const card=button.closest<HTMLElement>("article");
        if(card && new URLSearchParams(search).get("recommended")!=="1")await leaveFeed(card,-1);
        else button.textContent="Рекомендовано к выбору";
        return;
      }
      await request("/news-robot/story-commands",{method:"POST",body:JSON.stringify(data)});
      if(status)status.textContent="Принято. Робот применит изменение при следующем запуске.";
    }catch(e){button.disabled=false;if(status)status.textContent=String(e);}
  }
  if(error)return <p role="alert">Не удалось загрузить раздел. {error}</p>;
  return html?<><div onClick={storyAction}
    onClickCapture={event=>{
      const input=event.target;
      if(!(input instanceof HTMLInputElement) || !input.matches("[data-show-hidden],[data-show-recommended]"))return;
      const params=new URLSearchParams(search);
      const key=input.hasAttribute("data-show-hidden")?"hidden":"recommended";
      if(input.checked)params.set(key,"1");else params.delete(key);
      navigate({search:params.toString()});
    }}
    onPointerDown={e=>{
      if(!e.isPrimary || e.pointerType==="mouse" || !(e.target instanceof Element) || e.target.closest("a,button,input,label,summary,details"))return;
      const card=e.target.closest<HTMLElement>(".swipe-story");
      if(card)gesture.current={id:e.pointerId,x:e.clientX,y:e.clientY,card};
    }}
    onPointerMove={e=>{
      const g=gesture.current;
      if(!g || g.id!==e.pointerId)return;
      const dx=e.clientX-g.x,dy=e.clientY-g.y;
      if(Math.abs(dy)>18 && Math.abs(dx)<Math.abs(dy)*1.5){resetGesture();return;}
      if(Math.abs(dx)>12)g.card.style.transform="translateX("+Math.max(-50,Math.min(50,dx/3))+"px)";
    }}
    onPointerCancel={resetGesture}
    onPointerUp={e=>{
      const g=gesture.current;
      if(!g || g.id!==e.pointerId)return;
      const dx=e.clientX-g.x,dy=e.clientY-g.y;
      resetGesture();
      if(Math.abs(dx)<80 || Math.abs(dx)<Math.abs(dy)*2)return;
      const buttons=g.card.querySelectorAll<HTMLButtonElement>(".story-decisions button");
      buttons[dx<0?0:1]?.click();
    }} dangerouslySetInnerHTML={{__html:html.split("<!--source-actions-->")[0]}}/>{step==="sources" && manageSources && <SourceRecommendations/>}{html.includes("<!--source-actions-->") && <div onSubmit={saveSchedule} dangerouslySetInnerHTML={{__html:html.split("<!--source-actions-->")[1]}}/>}</>:<p>Загрузка…</p>;
}
