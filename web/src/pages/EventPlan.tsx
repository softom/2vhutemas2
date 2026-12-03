import { useCallback, useEffect, useState } from "react";
import { api, request, type RobotOverview } from "../api";
import { Stack, type PlanEntity } from "./NewsRobot";

export function EventPlan() {
  const [overview,setOverview] = useState<RobotOverview | null>(null);
  const [entities,setEntities] = useState<PlanEntity[]>([]);
  const [error,setError] = useState("");
  const refresh = useCallback(async () => {
    const [ov,plan] = await Promise.all([api.robotOverview(),request<{items:PlanEntity[]}>("/event-plan")]);
    setEntities(plan.items.filter(item => item.source === "Сущность"));
    setOverview(ov);
  },[]);
  useEffect(() => {refresh().catch(e => setError(String(e)));},[refresh]);
  const act = async (operation:() => Promise<unknown>) => {
    setError("");
    try {await operation(); await refresh();} catch(e) {setError(String(e));}
  };
  return <section><h1>План событий</h1>{error && <p role="alert">{error}</p>}
    {overview ? <Stack ov={overview} act={act} entities={entities}/> : !error && <p>Загружаем календарь…</p>}
  </section>;
}
