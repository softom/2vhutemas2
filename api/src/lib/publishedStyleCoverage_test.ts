import { combinedStyleCoverage } from "./publishedStyleCoverage.ts";

Deno.test("One publication and its corpus observations count once per axis", () => {
  const task = {
    n_epoch: 2,
    n_style: 3,
    m_method_sources: 3,
    m_method_concepts: 2,
    m_trait_sources: 4,
    m_trait_concepts: 3,
  };
  const base = { axis: "art_styles", concept_id: 1, relation: "classification_membership" };
  const pub = {
    evidence: [{ ...base, source_id: "14" }],
    urls: [{ uid: "14", url: "https://example.org/article/" }],
  };
  const sources = [
    { source_uid: "a", source_url: "https://example.org/article?utm_source=test#section" },
    { source_uid: "b", source_url: "https://example.org/article" },
    { source_uid: "c", source_url: "https://example.org/other" },
  ];
  const ps = sources.map((s) => ({ ...base, concept_id: 2, source_id: s.source_uid }));
  const row = combinedStyleCoverage(pub, ps, sources, task).axes[1];
  if (row.sources !== 2 || row.weighted_sources !== 0.5 || row.concepts !== 2 || row.sufficient) {
    throw Error("Repeated source counted");
  }
});
