import { axisCoverage } from "./axisCoverage.ts";
const task = {
  n_epoch: 2,
  n_style: 3,
  m_method_sources: 3,
  m_method_concepts: 2,
  m_trait_sources: 4,
  m_trait_concepts: 3,
};
Deno.test("Independent source and concept thresholds; duplicate quotes, unresolved candidates and objections", () => {
  const p = {
    weight: 1, axis: "form_method",
    source_id: "a",
    concept_id: 1,
    relation: "classification_trait",
  };
  const rows = [p, p, { ...p, source_id: "b" }, { ...p, source_id: "c", concept_id: null }];
  if (axisCoverage(rows, task).axes[2].sufficient) throw Error("premature stop");
  rows.push({ ...p, source_id: "c", concept_id: 2, relation: "classification_negation" });
  const result = axisCoverage(rows, task);
  if (
    !result.axes[2].sufficient || result.axes[2].sources !== 3 ||
    result.axes[2].positive_sources !== 2 || result.sufficient
  ) throw Error("wrong coverage");
  if (axisCoverage(rows, { ...task, m_method_sources: 4 }).axes[2].sufficient) {
    throw Error("task override ignored");
  }
});
Deno.test("At the exact thresholds there is no deficient axis", () => {
  const rows = [];
  for (
    const [axis, n, m, relation] of [
      ["art_epochs", 2, 1, "classification_membership"],
      ["art_styles", 3, 1, "classification_membership"],
      ["form_method", 3, 2, "classification_trait"],
      ["morphological_trait", 4, 3, "classification_trait"],
    ] as const
  ) {
    for (let i = 0; i < n; i++) {
      rows.push({ weight: 1, axis, source_id: String(i + 1), concept_id: i % m + 1, relation });
    }
  }
  if (!axisCoverage(rows, task).sufficient) throw Error("threshold equality");
  const result = axisCoverage(rows.filter((row) => row.axis !== "art_epochs"), task);
  if (result.deficient_axes.join(",") !== "art_epochs") throw Error("wrong targeted axis");
});
