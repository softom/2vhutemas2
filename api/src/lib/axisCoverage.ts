export const thresholdFields = [
  "n_epoch",
  "n_style",
  "m_method_sources",
  "m_method_concepts",
  "m_trait_sources",
  "m_trait_concepts",
] as const;
type Evidence = {
  weight?: number;
  axis?: string;
  source_id?: string | number;
  concept_id?: string | number | null;
  relation?: string;
  polarity_warning?: boolean;
  evidence_warning?: boolean;
};
export function axisCoverage(evidence: Evidence[], task: Record<string, unknown>) {
  function threshold(key: typeof thresholdFields[number]) {
    const stored = task[key];
    const value = typeof stored === "string" && stored.trim() ? Number(stored) : stored;
    if (typeof value !== "number" || !Number.isFinite(value) || (key.endsWith("concepts") && !Number.isInteger(value)) || value < 1) {
      throw new Error("Некорректный порог исследования " + key);
    }
    return value;
  }
  function count(axis: string, minSources: number, minConcepts = 0) {
    const sources = new Map<string,number>(), concepts = new Set<string>(), positive = new Set<string>();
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
      const uid = String(item.source_id);
      sources.set(uid, Math.max(sources.get(uid) || 0, item.weight ?? 0.25));
      if (item.relation !== "classification_negation") positive.add(String(item.source_id));
      concepts.add(String(item.concept_id));
    }
    const weighted_sources = [...sources.values()].reduce((sum,w)=>sum+w,0);
    return {
      axis, weighted_sources,
      sources: sources.size,
      positive_sources: positive.size,
      concepts: concepts.size,
      min_sources: minSources,
      min_concepts: minConcepts,
      sufficient: weighted_sources >= minSources && concepts.size >= minConcepts,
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
