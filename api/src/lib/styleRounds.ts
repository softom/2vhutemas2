import {combinedStyleCoverage,publishedStyleEvidence} from "./publishedStyleCoverage.ts";
import { analysisPlan, distinctPages, type Depth } from "./researchBudget.ts";
import { discoverAliases, relevantCount, usableAlias } from "./discoverAliases.ts";
import { firstStyleSources } from "./styleSourceQuota.ts";
import { isExcludedResearchRow } from "./researchSourcePolicy.ts";
import { collectResearch } from "./intakeResearch.ts";
import { analyzeSet, gather, type ResearchProgress } from "./setResearch.ts";
import type { SearchIdentity } from "./researchQueries.ts";
import type { Caller } from "./aiJournal.ts";
type Row = Record<string, any>;
type Options = {
  identity: SearchIdentity & {year?: string | number | null};
  set: Row;
  sources: Row[];
  previous?: Row;
  published?: Awaited<ReturnType<typeof publishedStyleEvidence>>;
  depth: Depth;
  caller: Caller;
  progress: (p: ResearchProgress) => void;
  save: (result: Row, sources?: Row[]) => Promise<void>;
  aliases: string[];
};
const maxRounds = 6;
export function styleStopReason(round: number, coverage: ReturnType<typeof combinedStyleCoverage>, relevant: number, year?: string | number | null) {
  if (coverage.sufficient) return "Все пороги N/M достигнуты";
  if (round > 1 && relevant === 0) return "Недобор: новые релевантные источники исчерпаны на раунде " + round;
  if (round >= maxRounds) return "Недобор: исчерпан лимит 6 раундов";
  if (round >= 3 && Number(year) >= 2010 && coverage.deficient_axes.length === 1 &&
      coverage.deficient_axes[0] === "art_epochs" && coverage.axes[0].weighted_sources === 0)
    return "Добор остановлен: для объекта с 2010 года после третьего раунда нет свидетельств по эпохе";
  return "";
}
export async function runStyleRounds(o: Options): Promise<Row> {
  const { set, progress } = o;
  let prev = o.previous?.task_id === set.task.id ? o.previous : undefined;
  if (prev && !prev.cycle && prev.failed_parts > 0) {
    throw Error(
      "В прежнем исследовании остались необработанные части. Сначала нажмите «Доделать».",
    );
  }
  // Reopen a legacy three-round limit once, retaining its complete evidence.
  if (prev?.cycle?.finished && prev.cycle.round === 3 && !prev.cycle.max_rounds) {
    const coverage = combinedStyleCoverage(o.published, prev.proposals, o.sources, set.task);
    const reason = styleStopReason(3, coverage, prev.cycle.history.at(-1)?.relevant_sources ?? 0, o.identity.year);
    if (!reason) prev = {...prev, cycle: {...prev.cycle, finished:false, round:4,
      max_rounds:maxRounds, batch:null, queries:null, round_complete:false,
      baseCount:prev.proposals.length, baseReceived:prev.received, baseRejected:prev.rejected,
      baseRejectCount:prev.rejected_proposals.length}};
  }
  if (
    prev?.cycle?.finished && (prev.cycle.known_uids || []).length === o.sources.length &&
    o.sources.every((s) => prev.cycle.known_uids.includes(s.source_uid))
  ) return o.published?{...prev,coverage:combinedStyleCoverage(o.published,prev.proposals,o.sources,set.task)}:prev;
  const continuing = prev?.cycle && !prev.cycle.finished;
  const cycle: Row = continuing && prev ? structuredClone(prev.cycle) : {
    round: 1,
    max_rounds: maxRounds,
    history: [],
    seen: prev?.cycle?.known_uids || [],
    aliases: [...o.aliases],
    batch: null,
    baseCount: prev?.proposals?.length || 0,
    baseReceived: prev?.received || 0,
    baseRejected: prev?.rejected || 0,
    baseRejectCount: prev?.rejected_proposals?.length || 0,
  };
  cycle.aliases=(cycle.aliases||[]).filter(usableAlias);
  let sources = o.sources;
  let proposals: Row[] = (prev?.proposals || []).slice(0, cycle.baseCount);
  let rejectedRows: Row[] = (prev?.rejected_proposals || []).slice(0, cycle.baseRejectCount);
  let partial = prev && continuing && (prev.failed_parts || cycle.round_complete)
    ? {
      ...prev,
      proposals: prev.proposals.slice(cycle.baseCount),
      rejected_proposals: prev.rejected_proposals.slice(cycle.baseRejectCount),
      received: prev.received - cycle.baseReceived,
      rejected: prev.rejected - cycle.baseRejected,
    }
    : undefined;
  const names = () =>
    [
      o.identity.title_ru,
      o.identity.title_en,
      o.identity.title_original,
      ...o.identity.aliases || [],
      ...cycle.aliases,
    ].filter(Boolean) as string[];
  const eligible = () => sources.filter((s) => !isExcludedResearchRow(s));
  const empty = () => ({
    mode: "attributions",
    config_version: set.config_version,
    model: set.task.model_name,
    budget: { depth: o.depth },
    task_id: set.task.id,
    proposals: [],
    received: 0,
    rejected: 0,
    rejected_proposals: [],
    parts: 0,
    failed_parts: 0,
    pending_parts: [],
    warnings: [],
    external_sources_only: true,
  });
  function combine(r: Row) {
    const all = [...proposals, ...r.proposals];
    return {
      ...r,
      cycle: structuredClone(cycle),
      task_id: set.task.id,
      proposals: all,
      received: cycle.baseReceived + r.received,
      rejected: cycle.baseRejected + r.rejected,
      rejected_proposals: [...rejectedRows, ...r.rejected_proposals],
      coverage: combinedStyleCoverage(o.published,all,sources,set.task),
    };
  }
  while (true) {
    const round = cycle.round;
    if (!cycle.batch) {
      let batch: Row[];
      if (round === 1) {
        const seen = new Set(cycle.seen);
        const pool = eligible();
        const fresh = distinctPages(pool.filter(s => !seen.has(s.source_uid)), pool.filter(s => seen.has(s.source_uid)));
        batch = firstStyleSources(fresh, [], names(),set.task.domainRegistry);
      } else {
        const coverage=combinedStyleCoverage(o.published,proposals,sources,set.task);
        const targets=coverage.deficient_axes;
        if(JSON.stringify(cycle.target)!==JSON.stringify(targets))cycle.queries=null;
        cycle.target=targets;
        if(!cycle.target.length){
          const reason="Добор не требуется по текущему покрытию осей";
          return {...combine(empty()),cycle:{...cycle,finished:true,reason,known_uids:sources.map(s=>s.source_uid)},warnings:[reason]};
        }
        const known = new Set(sources.map((s) => s.source_uid));
        const collected = await gather(
          {
            ...o.identity,
            aliases: [...new Set([...(o.identity.aliases || []), ...cycle.aliases])],
          },
          set,
          sources,
          o.caller,
          progress,
          "max",
          {
            task_id: set.task.id,
            proposals,
            target_axes: cycle.target,
            frozen_queries: cycle.queries,
            save_queries: async (queries: unknown[]) => {
              cycle.queries = queries;
              await o.save(combine(empty()));
            },
          },
        );
        cycle.search_warnings=collected.warnings;
        cycle.web_unavailable=collected.webUnavailable===true;
        sources = collected.sources;
        const analyzed = new Set([...cycle.seen, ...cycle.history.flatMap((entry:Row) => entry.analyzed_source_ids || [])]);
        batch = distinctPages(sources.filter((s) => !known.has(s.source_uid)), sources.filter((s) => analyzed.has(s.source_uid))).slice(0, 25);
      }
      cycle.batch = batch.map((s) => s.source_uid);
      await o.save(combine(empty()), round > 1 ? sources : undefined);
    }
    const batchIds = new Set(cycle.batch),
      batch = sources.filter((s) => batchIds.has(s.source_uid));
    progress({
      phase: "Раунд " + round + ": анализ " + batch.length + " источников",
      done: round - 1,
      total: maxRounds,
    });
    const plan = analysisPlan(batch, set, names(), o.depth);
    for(const exclusion of plan.summary.excluded_offices){
      progress({phase:'Исключена страница другого бюро: '+exclusion.office+' · '+exclusion.url,done:round-1,total:maxRounds});
    }
    const r: Row = cycle.round_complete && partial
      ? partial
      : (partial || plan.chunks.length)
      ? await analyzeSet(
        o.identity.title_ru,
        set,
        batch,
        o.caller,
        progress,
        names(),
        o.depth,
        partial,
        (chunk) => {
          cycle.round_complete = chunk.failed_parts === 0;
          return o.save(combine(chunk));
        },
      )
      : empty();
    partial = undefined;
    r.warnings=[...new Set([...(cycle.search_warnings||[]),...r.warnings])];
    const merged = combine(r);
    if (r.failed_parts) return merged;
    const before = relevantCount(batch, names());
    const pool = eligible();
    if (
      round === 1 && !cycle.alias_checked &&
      (before < 10 || before < batch.length * 0.4 ||
        relevantCount(pool, names()) < pool.length * 0.4)
    ) {
      let evidence = pool;
      if (o.identity.architect || o.identity.city) {
        const title = o.identity.title_en || o.identity.title_ru;
        const query = [title, o.identity.architect, o.identity.city].filter(Boolean).join(" ");
        const hints = await collectResearch(
          { sketch: { title, sources: [] }, sources: [] },
          o.caller,
          "",
          {
            query,
            language: o.identity.title_en ? "en" : "ru",
            searchType: o.identity.title_en ? "SEARCH_TYPE_COM" : "SEARCH_TYPE_RU",
          },
        );
        evidence = [
          ...pool,
          ...hints.sources.map((s) => ({
            source_title: s.title,
            source_url: s.url,
            source_excerpt: s.excerpt,
          })),
        ];
      }
      const discovered = discoverAliases(evidence, names());
      cycle.alias_checked = true;
      cycle.aliases = [...new Set([...cycle.aliases, ...discovered])];
      if (discovered.length) {
        progress({
          phase: "Найдены варианты названия: " + discovered.join(", "),
          done: 0,
          total: maxRounds,
        });
      }
    }
    const deficient = merged.coverage.deficient_axes;
    cycle.history.push({
      round,
      source_ids: cycle.batch,
      analyzed_source_ids: [...new Set(plan.chunks.flat().map((f) => f.id))],
      relevant_sources: plan.summary.relevant_sources,
      warnings: r.warnings,
      accepted: r.proposals.length,
      coverage: merged.coverage,
    });
    if(deficient.length && cycle.web_unavailable){
      const reason="Автодобор приостановлен: веб-поиск недоступен. Проверьте диагностику провайдеров и продолжите через «Доделать».";
      progress({phase:reason,done:round,total:maxRounds});
      // Retry the same search plan. gather excludes already stored URLs, and
      // the checkpoint below retains all completed analysis from this batch.
      return {...merged,cycle:{...cycle,batch:null,round_complete:false,finished:false,reason,
        baseCount:merged.proposals.length,baseReceived:merged.received,baseRejected:merged.rejected,
        baseRejectCount:merged.rejected_proposals.length},warnings:[...r.warnings,reason]};
    }
    const target = deficient;
    const reason = styleStopReason(round, merged.coverage, plan.summary.relevant_sources, o.identity.year);
    if (reason) {
      progress({ phase: reason, done: round, total: round });
      return {
        ...merged,
        cycle: { ...cycle, max_rounds: maxRounds, known_uids: sources.map((s) => s.source_uid), finished: true, reason },
        warnings: [...r.warnings, reason],
      };
    }
    proposals = merged.proposals;
    rejectedRows = merged.rejected_proposals;
    Object.assign(cycle, {
      round: round + 1,
      target,
      queries: null,
      batch: null,
      round_complete: false,
      baseCount: proposals.length,
      baseReceived: merged.received,
      baseRejected: merged.rejected,
      baseRejectCount: rejectedRows.length,
    });
    await o.save(combine(empty()));
  }
}
