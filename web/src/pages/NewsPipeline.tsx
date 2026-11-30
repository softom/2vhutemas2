import { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { request } from "../api";
export function NewsPipeline() {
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
  if(error)return <p role="alert">Не удалось загрузить раздел. {error}</p>;
  return html?<div dangerouslySetInnerHTML={{__html:html}}/>:<p>Загрузка…</p>;
}
