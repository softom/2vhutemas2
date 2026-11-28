export const thresholdFields = [
  "n_epoch",
  "n_style",
  "m_method_sources",
  "m_method_concepts",
  "m_trait_sources",
  "m_trait_concepts",
] as const;
type Evidence = {
  axis?: string;
  source_id?: string | number;
  concept_id?: string | number | null;
  relation?: string;
  polarity_warning?: boolean;
  evidence_warning?: boolean;
};
export function axisCoverage(evidence: Evidence[], task: Record<string, unknown>) {
  function threshold(key: typeof thresholdFields[number]) {
    const value = task[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new Error("Некорректный порог исследования " + key);
    }
    return value;
  }
  function count(axis: string, minSources: number, minConcepts = 0) {
    const sources = new Set<string>(), concepts = new Set<string>(), positive = new Set<string>();
    for (const item of evidence) {
      if (
        item.evidence_warning || item.polarity_warning || item.axis !== axis || !item.source_id || !item.concept_id ||
        ![
          "classification_membership",
          "classification_trait",
          "classification_influence",
          "influence",
          "classification_citation",
          "classification_negation",
        ].includes(item.relation || "")
      ) continue;
      sources.add(String(item.source_id));
      if (item.relation !== "classification_negation") positive.add(String(item.source_id));
      concepts.add(String(item.concept_id));
    }
    return {
      axis,
      sources: sources.size,
      positive_sources: positive.size,
      concepts: concepts.size,
      min_sources: minSources,
      min_concepts: minConcepts,
      sufficient: sources.size >= minSources && concepts.size >= minConcepts,
    };
  }
  const axes = [
    count("art_epochs", threshold("n_epoch")),
    count("art_styles", threshold("n_style")),
    count("form_method", threshold("m_method_sources"), threshold("m_method_concepts")),
    count("morphological_trait", threshold("m_trait_sources"), threshold("m_trait_concepts")),
  ];
  const deficient_axes = axes.filter((axis) => !axis.sufficient).map((axis) => axis.axis);
  return { axes, deficient_axes, sufficient: deficient_axes.length === 0 };
}
