import { discoverAliases } from "./discoverAliases.ts";
import { attributionProposal } from "./classificationValidation.ts";
const quote = "The project follows the landscape of the river bank.";
const raw = {
  axis: "art_styles",
  relation: "classification_membership",
  candidate_name: "Регионализм",
  concept_id: null,
  source_id: "s",
  quote,
  rationale: "Автор пишет о форме здания.",
  phase: "",
  zone: "",
};
const src = [{ id: "s", text: quote }];
Deno.test("Aliases require independent pages and ignore infobox markup", () => {
  const rows = ["a.org", "b.org"].map((host) => ({
    source_url: "https://" + host,
    source_title: "Grand Théâtre de Rabat — project",
  }));
  rows.push({
    source_url: "https://en.wikipedia.org",
    source_title: "Royal Theatre of RabatFormer",
  });
  const names = discoverAliases(rows, ["Royal Theatre of Rabat"]);
  if (names.join("|") !== "Grand Théâtre de Rabat") throw Error(names.join("|"));
  if (discoverAliases(rows.slice(0, 1), ["Royal Theatre of Rabat"]).length) {
    throw Error("uncorroborated alias");
  }
});
Deno.test("Bad scripts blocked; contrast marked for review", () => {
  if(attributionProposal({...raw,rationale:"Фoрмa призm"},[],src).rationale!=="Форма призм")throw Error("homoglyph repair");
  const resolved=attributionProposal({...raw,concept_id:3614,candidate_name:"Фoрмa",rationale:"Проcтранcтвенный метод"},[{id:3614,axis:"art_styles",title_ru:"Прагматическая утопия"}],src);
  if(resolved.rationale!=="Пространственный метод"||resolved.candidate_name)throw Error("resolved concept");
  for (const field of ["candidate_name"]) {
    let blocked = false;
    try {
      attributionProposal({ ...raw, [field]: "Фoрмa театра" }, [], src);
    } catch (e) {
      blocked = String(e).includes("mixed_script");
    }
    if (!blocked) throw Error(field);
  }
  if (
    !attributionProposal({ ...raw, rationale: "Выражает движение, а не неподвижность." }, [], src)
      .polarity_warning
  ) throw Error("missing warning");
});
Deno.test("An unverified style criterion is only a review hypothesis", () => {
  const proposal = attributionProposal({
    ...raw,
    fragment_id: 1,
    discrete_evidence: { basis: "criterion", phrase: "landscape", criterion: "рельеф берега" },
  }, [], src);
  if (!proposal.evidence_warning || proposal.discrete_evidence?.basis !== "interpretation" ||
      proposal.discrete_evidence.phrase !== quote) throw Error("unverified criterion counted as evidence");
});
