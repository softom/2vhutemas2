import { runStyleRounds } from "./styleRounds.ts";
Deno.test("Round-three checkpoint keeps paid proposals and incidental axes without resending the batch", async () => {
  const task = {
    id: "task",
    n_epoch: 2,
    n_style: 3,
    m_method_sources: 3,
    m_method_concepts: 2,
    m_trait_sources: 4,
    m_trait_concepts: 3,
  };
  const proposals = [{
    id: "first",
    axis: "art_styles",
    concept_id: 1,
    source_id: "a",
    relation: "classification_membership",
  }, {
    id: "delta",
    axis: "form_method",
    concept_id: 2,
    source_id: "b",
    relation: "classification_trait",
  }];
  const previous = {
    mode: "attributions",
    task_id: task.id,
    proposals,
    received: 2,
    rejected: 0,
    rejected_proposals: [],
    warnings: [],
    failed_parts: 0,
    cycle: {
      round: 3,
      round_complete: true,
      batch: ["b"],
      aliases: [],
      history: [],
      baseCount: 1,
      baseReceived: 1,
      baseRejected: 0,
      baseRejectCount: 0,
    },
  };
  const options = {
    identity: { title_ru: "Example Hall" },
    set: { code: "style_solutions", task },
    sources: [{
      source_uid: "b",
      source_url: "https://example.org/hall",
      source_title: "Example Hall",
      source_text: "Example Hall: architectural study.",
    }],
    previous,
    depth: "min" as const,
    caller: { requestId: "test", visitorKey: null, contributorId: null },
    progress: () => {},
    save: async () => {
      throw Error("Unexpected new checkpoint");
    },
    aliases: [],
  };
  const result = await runStyleRounds(options);
  if (
    !result.cycle.finished || result.proposals.map((p: any) => p.id).join(",") !== "first,delta" ||
    result.received !== 2
  ) throw Error("Evidence was lost");
  if (result.cycle.history[0].accepted !== 1) throw Error("Wrong delta count");
  if (await runStyleRounds({ ...options, previous: result }) !== result) {
    throw Error("Replayed completed cycle");
  }
});
Deno.test("Only a remaining epoch or style deficit can open round three", async () => {
  const set = {
    code: "style_solutions",
    task: {
      id: "task",
      n_epoch: 1,
      n_style: 1,
      m_method_sources: 2,
      m_method_concepts: 2,
      m_trait_sources: 2,
      m_trait_concepts: 2,
    },
  };
  const proposals = ["art_epochs", "art_styles"].map((axis, i) => ({
    id: String(i),
    axis,
    concept_id: i + 1,
    source_id: "a",
    relation: "classification_membership",
  }));
  const previous = {
    task_id: "task",
    mode: "attributions",
    proposals,
    received: 2,
    rejected: 0,
    failed_parts: 0,
    warnings: [],
    rejected_proposals: [],
    cycle: {
      round: 2,
      round_complete: true,
      batch: [],
      aliases: [],
      history: [],
      baseCount: 0,
      baseReceived: 0,
      baseRejected: 0,
      baseRejectCount: 0,
    },
  };
  const r = await runStyleRounds({
    identity: { title_ru: "Пример" },
    depth: "min",
    sources: [{source_uid:"a",source_provider:"OpenAlex"}],
    set,
    previous,
    aliases: [],
    caller: { requestId: "test", contributorId: null, visitorKey: null },
    progress: () => {},
    save: async () => {
      throw Error("unexpected new round");
    },
  });
  if (r.cycle.round !== 2 || !r.cycle.finished || r.coverage.deficient_axes.length !== 2) {
    throw Error("early stop failed");
  }
});
