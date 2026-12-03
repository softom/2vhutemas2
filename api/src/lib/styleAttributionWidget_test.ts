import {
  styleAnalysis,
  styleAnalysisConceptHintHtml,
  styleAnalysisHintHtml,
  styleAnalysisPopupHtml,
  styleAttributionWidgetHtml,
} from "./styleAttributionWidget.ts";
import { conceptIconPaths } from "./conceptIcons.ts";
import type { PublicCard } from "./publicCard.ts";
import type { PublicRelationSet } from "./publicRelationSets.ts";

/** Панель вкладки по её признаку — вкладки адресуются признаком (Р20). */
function pane(html: string, name: string): string {
  const marker = `<div class="style-pane" data-style-pane="${name}">`;
  const start = html.indexOf(marker);
  if (start < 0) return "";
  const body = start + marker.length;
  // Внутри панели вложенных div может быть — считаем закрытие по балансу.
  let depth = 1;
  let cursor = body;
  while (cursor < html.length) {
    const open = html.indexOf("<div", cursor);
    const close = html.indexOf("</div>", cursor);
    if (close < 0) return html.slice(body);
    if (open >= 0 && open < close) {
      depth++;
      cursor = open + 4;
      continue;
    }
    depth--;
    if (depth === 0) return html.slice(body, close);
    cursor = close + 6;
  }
  return html.slice(body);
}

Deno.test("style_analysis preserves each citation's own context and attached empty panels", () => {
  const set = {
    id: "set-1",
    code: "style_solutions",
    title: "Стили",
    side: "left",
    fields: ["concept", "relation", "rationale", "source", "quote", "phase", "zone"].map(
      (slot) => ({ slot, title: slot }),
    ),
    links: [] as unknown[],
  };
  const render = (sets: unknown[]) => styleAnalysis({ relation_sets: sets } as PublicCard);
  if (render([]) || render([{ ...set, code: "other" }])) throw Error("Unexpected widget");
  if (!render([set]).includes("Опубликованных связей пока нет")) throw Error("Missing empty state");
  set.links.push({
    id: 1,
    other_slug: "concept",
    other_title: "Понятие",
    role_title: "Отрицание",
    justification: "<обоснование>",
    citations: [
      {
        source_entity_id: 1,
        source_title: "Первый",
        source_slug: "first",
        phase: "1930",
        zone: "Фасад",
        quote: "Цитата А",
      },
      {
        source_entity_id: 2,
        source_title: "Второй",
        source_slug: "second",
        phase: "1960",
        quote: "Цитата Б",
      },
    ],
  });
  const html = render([set]);
  // Первичный HTML лёгкий: вкладка «Источники» приходит по требованию (Р22).
  const rows = html.match(/<section><h3><a.*?<\/section>/g) ?? [];
  if (rows.length) throw Error("источники попали в первичный HTML");
  const popup = styleAnalysisPopupHtml(set as unknown as PublicRelationSet);
  const sections = popup.split('<section><h3><a').slice(1).map((part) => '<section><h3><a' + part.split("</section>")[0]);
  if (
    !popup.includes("&lt;обоснование&gt;") || !popup.includes("Отрицание") ||
    !popup.includes('href="/entities/concept"') || sections.length !== 2 ||
    !/first.*Цитата А.*1930.*Фасад/.test(sections[0]) || !/second.*Цитата Б.*1960/.test(sections[1]) ||
    sections[1].includes("Фасад") || sections[1].includes("<dt>zone")
  ) throw Error(popup);
});

Deno.test("style_analysis takes over the attached panel only for a visible placement", async () => {
  const { cardWidgetSections } = await import("./cardWidgets.ts");
  const card = {
    card_widgets: [{ kind: "style_analysis", cell: "main", after: "links" }],
    relation_sets: [{
      id: "set-1",
      code: "style_solutions",
      title: "Стили",
      links: [],
      fields: [],
    }],
  } as unknown as PublicCard;
  const shown = new Set<string>();
  // Секции карточки собираются асинхронно: слот виджета ждёт данных по UID.
  const sections = await cardWidgetSections(card, ["links"], undefined, shown);
  if (!shown.has("style_analysis") || sections.get("links")?.length !== 1) {
    throw Error("Missing placement");
  }
  shown.clear();
  card.card_widgets = [{ kind: "style_analysis", cell: "invalid" }];
  if ((await cardWidgetSections(card, [], undefined, shown)).size || shown.size) {
    throw Error("Invalid placement consumed panel");
  }
});

Deno.test("support counts distinct sources separately by axis, role and context", () => {
  const citation = {
    source_entity_id: 11,
    source_title: "А",
    source_slug: "a",
    phase: "1930",
    zone: "Фасад",
  };
  const first = {
    id: 1,
    other_id: 7,
    other_type_code: "art_styles",
    other_title: "Модерн",
    other_slug: "modern",
    role_id: "membership",
    role_title: "Принадлежность",
    citations: [citation, citation, { ...citation, source_entity_id: 12 }],
  };
  const set = {
    id: "s",
    code: "style_solutions",
    title: "Анализ",
    fields: [],
    links: [
      first,
      { ...first, id: 2, other_id: 8, other_title: "Другое", citations: [citation] },
      { ...first, id: 3, role_id: "negative", role_title: "Отрицание", citations: [citation] },
      { ...first, id: 4, citations: [{ ...citation, zone: "Башня" }] },
    ],
    similar: [{ id: 42, title: "Пример", slug: "example", concepts: [7] }],
  };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  const popup = styleAnalysisPopupHtml(set as unknown as PublicRelationSet);
  // Профиль и его доли — в первичном HTML.
  for (const expected of [
    "66,7%",
    "33,3%",
    "Отрицание · 1930 · Фасад",
    "1930 · Башня",
    "Метод формообразования",
  ]) {
    if (!html.includes(expected)) throw Error(expected);
  }
  // Свидетельства и близкие объекты — по требованию, в полном виде (Р22).
  for (const expected of ["Принадлежность — Модерн", 'href="/entities/example"']) {
    if (!popup.includes(expected)) throw Error(expected);
  }
});

Deno.test("default scores precede labelled groups on all four axes", () => {
  for (const [axis, role] of [
    ["art_epochs", "classification_membership"], ["art_styles", "classification_membership"],
    ["form_method", "classification_trait"], ["morphological_trait", "classification_trait"],
  ]) {
    const link = {id: 1, other_id: 2, other_type_code: axis, other_title: "Общее", other_slug: "common",
      role, role_id: role, role_title: "Обычная роль", citations: [{source_entity_id: 3, source_slug: "s", source_title: "Источник", phase: "", zone: ""}]};
    const links = [
      {...link, role: "classification_citation", role_id: "citation", role_title: "Цитирование приёма"},
      {...link, role: "classification_negation", role_id: "negation", role_title: "Отрицание атрибуции"},
      {...link, citations: [{...link.citations[0], zone: "фасад"}]},
      {...link, citations: [{...link.citations[0], phase: "1923"}]}, link,
    ];
    const html = styleAnalysis({relation_sets:[{id:"s",code:"style_solutions",title:"Стили",fields:[],links}]} as unknown as PublicCard);
    const section = (html.split('<details class="style-profile"')[1] ?? "").split(`data-axis="${axis}">`)[1].split("</section>")[0];
    if (!section.includes('</h3><div class="style-score"') || section.includes('<h4>Обычная роль</h4>')) throw Error(axis);
    for (const title of ["Цитирование приёма","Обычная роль · фасад","Обычная роль · 1923"]) {
      if (!section.includes(`<h4>${title}</h4>`)) throw Error(title);
    }
  }
});

Deno.test("five plus one positive votes and objections from repeated citations", () => {
  const link = (id: number, role: string, ids: number[]) => ({
    id, role, role_id: role, other_type_code: "art_styles", other_id: id, other_slug: "c"+id,
    other_title: "Понятие "+id, citations: ids.map(source_entity_id => ({source_entity_id})),
  });
  const set = {code:"style_solutions", fields:[], links:[
    link(1,"classification_membership",[1,2,3,4,5]), link(2,"classification_membership",[6]),
    link(2,"classification_negation",[7,7]), link(3,"classification_negation",[8])
  ]};
  const html = styleAnalysis({relation_sets:[set]} as unknown as PublicCard).split('<details class="style-profile"')[1].split('data-axis="art_styles">')[1].split("</section>")[0];
  if (!html.includes("За: 1 ист. (16,7%)") || !html.includes("83,3%") ||
      (html.match(/href="\/entities\/c2"/g)??[]).length!==1 ||
      (html.match(/Оспаривается: 1 ист\./g)??[]).length!==2 ||
      /<meter|%/.test(html.split('class="style-counterbar style-negative"')[1])) throw Error(html);
});

Deno.test("concept icon rides with the concept and takes its colour from data", () => {
  const render = (extra: Record<string, unknown>) =>
    styleAnalysis({
      relation_sets: [{
        id: "s", code: "style_solutions", title: "Стили", fields: [],
        links: [{
          id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
          role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
          citations: [{ source_entity_id: 1, source_slug: "s", source_title: "Источник" }],
          ...extra,
        }],
      }],
    } as unknown as PublicCard);

  const own = render({ concept_icon: "style_historicism", concept_color: "#A9381F" });
  if (!own.includes('<span class="style-concept" style="--concept-color:#A9381F">')) throw Error("нет цвета из данных");
  if (!own.includes(conceptIconPaths("style_historicism"))) throw Error("нет своего знака");
  if (!own.includes('<svg class="concept-icon"') || !own.includes('stroke="currentColor"')) throw Error("нет инлайнового знака");
  if (!/<a href="\/entities\/modern"><span class="style-concept"/.test(own)) throw Error("знак не в ссылке");
  if (own.includes("<script")) throw Error("в разметке появился скрипт");

  // Своего знака нет — знак своей оси (Р2.6), цвет понятия при этом остаётся.
  const noIcon = render({ concept_color: "#123456" });
  if (!noIcon.includes(conceptIconPaths("axis_styles"))) throw Error("нет запасного знака оси");
  if (noIcon.includes(conceptIconPaths("style_historicism"))) throw Error("чужой знак вместо запасного");
  if (!noIcon.includes("--concept-color:#123456")) throw Error("потерян цвет понятия");

  // Ключ не из набора — тоже запасной знак оси (Р11, Р12).
  const unknown = render({ concept_icon: "no_such_icon" });
  if (!unknown.includes(conceptIconPaths("axis_styles"))) throw Error("нет запасного знака для чужого ключа");
  if (unknown.includes("--concept-color")) throw Error("цвет без данных");

  // Цвет не HEX — цвет оси, значение из данных не подставляется (Р25).
  const badColor = render({ concept_icon: "style_historicism", concept_color: "red; background:url(x)" });
  if (badColor.includes("--concept-color")) throw Error("чужое значение попало в разметку");
  if (!badColor.includes(conceptIconPaths("style_historicism"))) throw Error("потерян знак");

  // Связь не с понятием классификации (например, изображение) — знака нет.
  const other = render({ other_type_code: "image", concept_icon: "style_historicism", concept_color: "#A9381F" });
  if (other.includes("concept-icon")) throw Error("знак у связи не с понятием");
});

Deno.test("concept icon shows in sources and similar objects", () => {
  const link = {
    id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [{ source_entity_id: 1, source_slug: "s", source_title: "Источник" }],
  };
  const set = {
    id: "s", code: "style_solutions", title: "Стили",
    fields: [{ slot: "concept", title: "Понятие" }],
    links: [link],
    similar: [{ id: 42, title: "Пример", slug: "example", concepts: [7] }],
  };
  const html = styleAnalysisPopupHtml(set as unknown as PublicRelationSet);
  const sources = pane(html, "sources");
  if (!sources.includes(conceptIconPaths("style_historicism"))) throw Error("нет знака в источниках");
  const similar = pane(html, "similar");
  if (!similar.includes(conceptIconPaths("style_historicism"))) throw Error("нет знака у близкого объекта");
  if (!similar.includes("Модерн")) throw Error("потеряно название понятия");
});

Deno.test("compact summary shows the direction as plates with shares by unique sources", () => {
  const citation = (source_entity_id: number, zone = "") => ({
    source_entity_id, source_slug: "s", source_title: "Источник", zone,
  });
  const first = {
    id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [citation(1), citation(2)],
  };
  const set = {
    id: "s", code: "style_solutions", title: "Стили", fields: [], links: [
      first,
      // То же понятие в другой зоне — одна доля, голоса считаются по объединению.
      { ...first, id: 2, citations: [citation(2, "Башня"), citation(3)] },
      { ...first, id: 3, other_id: 8, other_title: "Архитектура", other_slug: "architecture",
        citations: [citation(4), citation(5)] },
    ],
  };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  const summary = html.split('<div class="style-summary">')[1]?.split("</div></details>")[0] ?? "";
  // Направление — список плашек: мини-кольца на оси больше нет (решение 28.11.2026).
  if (summary.includes("chart-ring")) throw Error("на оси направления осталось кольцо");
  if (summary.includes("style-mini")) throw Error("остался мёртвый класс мини-кольца");
  const plates = summary.split('class="style-plate"').length - 1;
  if (plates !== 2) throw Error(`плашек направления ${plates}`);
  if (!summary.includes('href="/entities/modern"') || !summary.includes('href="/entities/architecture"')) {
    throw Error("нет ссылок на понятия направления");
  }
  // Доли — по уникальным источникам оси: 3 из 5 и 2 из 5.
  if (!summary.includes("60%") || !summary.includes("40%")) throw Error("нет долей по уникальным источникам");
  if (!summary.includes("Источники: 5") || !summary.includes("Связи: 3") || !summary.includes("Оси: 1")) {
    throw Error("нет итоговых счётчиков");
  }
  if (!summary.includes("--concept-color:#A9381F")) throw Error("нет цвета понятия в плашке");
  if (!summary.includes(conceptIconPaths("style_historicism"))) throw Error("нет знака в плашке");
  // Компактный режим — по умолчанию; профиль свёрнут и открывается по кнопке.
  if (!html.includes('data-style-mode="compact"')) throw Error("нет компактного режима");
  if (!html.includes('<details class="style-profile"')) throw Error("профиль не свёрнут");
  if (/<details class="style-profile"[^>]*\bopen\b>/.test(html)) throw Error("профиль открыт по умолчанию");
});

Deno.test("header carries the profile toggle and the profile keeps its own address", () => {
  const link = {
    id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [{ source_entity_id: 1, source_slug: "s", source_title: "Источник" }],
  };
  const set = { id: "s", code: "style_solutions", title: "Стили", fields: [], links: [link] };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  // Переключатель — в заголовке, с пиктограммой; без клиента он скрыт.
  if (!html.includes("data-widget-profile-toggle")) throw Error("нет переключателя в заголовке");
  if (!html.includes('class="widget-chrome-icon"')) throw Error("нет пиктограммы");
  if (!html.includes('stroke="currentColor"')) throw Error("пиктограмма не текущим цветом");
  if (!/<button[^>]*data-widget-profile-toggle[^>]*\bhidden\b/.test(html)) {
    throw Error("переключатель виден без клиента");
  }
  // Кнопка указывает на блок профиля, и он один на экземпляр.
  const target = html.match(/data-widget-profile-target="([^"]+)"/)?.[1] ?? "";
  if (!target) throw Error("нет адреса профиля");
  if (!html.includes(`aria-controls="${target}"`)) throw Error("нет связи кнопки с профилем");
  if (!html.includes(`id="${target}"`)) throw Error("у профиля нет своего адреса");
  if (!html.includes("data-widget-profile")) throw Error("профиль не помечен");
  // Родная подпись профиля остаётся: это путь гостя без JavaScript (Р-65).
  if (!html.includes("Развернуть профиль")) throw Error("нет запасной подписи профиля");
  // Пустой виджет профиля не имеет — переключатель ему не нужен.
  const empty = styleAnalysis({
    relation_sets: [{ id: "s", code: "style_solutions", title: "Стили", fields: [], links: [] }],
  } as unknown as PublicCard);
  if (empty.includes("data-widget-profile-toggle")) throw Error("у пустого виджета есть переключатель");
});

Deno.test("compact summary marks the objection and keeps the colour of the concept", () => {
  const link = {
    id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [{ source_entity_id: 1, source_slug: "s", source_title: "Источник" }],
  };
  const negation = {
    id: 2, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_negation", role_id: "negation", role_title: "Отрицание",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [{ source_entity_id: 2, source_slug: "s", source_title: "Источник" }],
  };
  const second = {
    id: 4, other_id: 8, other_type_code: "art_styles", other_title: "Архитектура", other_slug: "architecture",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#4F725D",
    citations: [{ source_entity_id: 3, source_slug: "s", source_title: "Источник" }],
  };
  const trait = {
    id: 3, other_id: 3361, other_type_code: "morphological_trait", other_title: "Ленточное остекление", other_slug: "glass",
    role: "classification_trait", role_id: "trait", role_title: "Наличие признака",
    concept_icon: "trait_ribbon_window", concept_color: "#3B6E8C",
    citations: [{ source_entity_id: 1, source_slug: "s", source_title: "Источник" }],
  };
  const set = { id: "s", code: "style_solutions", title: "Стили", fields: [], links: [link, negation, second, trait] };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  const summary = html.split('<div class="style-summary">')[1]?.split("</div></details>")[0] ?? "";
  // Оспаривание: плашка помечена, её цвет не меняется (Р2.5).
  if (!summary.includes('data-objected="true"')) throw Error("оспоривание не помечено");
  if (!summary.includes("style-objection-mark")) throw Error("нет маркера оспаривания");
  if (!summary.includes("--concept-color:#A9381F")) throw Error("оспоривание заменило цвет");
  if (!summary.includes("Оспаривается: 1 ист.")) throw Error("нет счётчика оспаривания");
  // Признаки — по слою здания, без чисел долей (Р2.4).
  const traits = summary.split('data-axis="morphological_trait"')[1] ?? "";
  if (traits.includes("style-legend-share")) throw Error("на оси признаков есть числа");
  if (!traits.includes("Свет")) throw Error("нет слоя признака");
  if (!traits.includes("1 призм.")) throw Error("нет счётчика признаков");
});

Deno.test("expanded design opens the profile and hides the compact summary", () => {
  const link = {
    id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [{ source_entity_id: 1, source_slug: "s", source_title: "Источник" }],
  };
  const set = { id: "s", code: "style_solutions", title: "Стили", fields: [], links: [link] };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard, "expanded");
  if (!html.includes('data-style-mode="expanded"')) throw Error("нет раскрытого режима");
  if (!/<details class="style-profile"[^>]*\bopen\b>/.test(html)) throw Error("профиль не открыт");
  if (!html.includes('<div class="style-summary">')) throw Error("нет сводки в разметке");
  if (!html.includes("Свернуть профиль")) throw Error("нет подписи закрытия");
  // Переключатель в заголовке знает, что профиль раскрыт (состояние — у клиента).
  if (!html.includes('aria-expanded="false"')) throw Error("нет состояния переключателя");
});

Deno.test("compact summary falls back to the axis colour and icon", () => {
  const link = {
    id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Новое понятие", other_slug: "new",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: null, concept_color: null,
    citations: [{ source_entity_id: 1, source_slug: "s", source_title: "Источник" }],
  };
  const set = { id: "s", code: "style_solutions", title: "Стили", fields: [], links: [link] };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  const summary = html.split('<div class="style-summary">')[1]?.split("</div></details>")[0] ?? "";
  if (!summary.includes(conceptIconPaths("axis_styles"))) throw Error("нет запасного знака оси");
  if (summary.includes("--concept-color")) throw Error("цвет без данных");
  if (!summary.includes("style-plate-share")) throw Error("нет доли у понятия");
});

Deno.test("compact summary and expanded profile agree on concepts and sources", () => {
  const citation = (source_entity_id: number, zone = "") => ({
    source_entity_id, source_slug: "s", source_title: "Источник", zone,
  });
  const link = (id: number, axis: string, title: string, citations: number[], zone = "") => ({
    id, other_id: id, other_type_code: axis, other_title: title, other_slug: "c" + id,
    role: axis === "art_styles" ? "classification_membership" : "classification_trait",
    role_id: axis === "art_styles" ? "membership" : "trait", role_title: "Роль",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: citations.map((source_entity_id) => citation(source_entity_id, zone)),
  });
  const links = [
    link(1, "art_styles", "Первый", [1, 2]),
    link(2, "art_styles", "Второй", [2, 3], "Башня"),
    link(3, "art_styles", "Первый", [4], "Башня"),
    link(4, "form_method", "Метод", [5]),
    link(5, "form_method", "Другой метод", [6, 7]),
  ];
  const set = { id: "s", code: "style_solutions", title: "Стили", fields: [], links };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  const summary = html.split('<div class="style-summary">')[1]?.split("</div></details>")[0] ?? "";
  const profile = html.split('<details class="style-profile"')[1] ?? "";

  const linksOf = (block: string, pattern: RegExp) =>
    [...new Set([...block.matchAll(pattern)].map((m) => m[1]))].sort();
  for (const axis of ["art_epochs", "art_styles", "form_method", "morphological_trait"]) {
    const compactAxis = summary.split(`data-axis="${axis}">`)[1]?.split("</section>")[0] ?? "";
    const profileAxis = profile.split(`data-axis="${axis}">`)[1]?.split("</section>")[0] ?? "";
    if (!compactAxis && !profileAxis) continue;
    const chips = linksOf(compactAxis, /class="style-(?:plate|legend|trait)-link" href="([^"]+)"/g);
    const concepts = linksOf(profileAxis, /class="style-score"[^>]*><a href="([^"]+)"/g);
    if (chips.join() !== concepts.join()) {
      throw Error(`${axis}: чипы ${chips.join()} против понятий профиля ${concepts.join()}`);
    }
  }
  // Счётчик источников — по уникальным источникам всех связей набора.
  const sources = new Set(links.flatMap((l) => l.citations.map((c) => c.source_entity_id)));
  if (!summary.includes(`Источники: ${sources.size}`)) throw Error("счётчик источников неверен");
});

/** Набор для сценариев этапа 6: понятие, его отрицание и второе понятие. */
function stage6Set() {
  const citation = (source_entity_id: number, zone = "") => ({
    source_entity_id, source_slug: "src", source_title: "Источник", zone,
  });
  const link = {
    id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [citation(10), citation(11)],
  };
  const negation = {
    id: 2, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_negation", role_id: "negation", role_title: "Отрицание",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [citation(12)],
  };
  const other = {
    id: 3, other_id: 8, other_type_code: "art_styles", other_title: "Архитектура", other_slug: "architecture",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
    citations: [citation(13)],
  };
  return {
    id: "s", code: "style_solutions", title: "Стили", fields: [],
    links: [link, negation, other],
    similar: [{ id: 42, title: "Пример", slug: "example", concepts: [7] }],
  };
}

Deno.test("primary html stays light: no witnesses, empty lazy panes, hint markers instead", () => {
  const set = stage6Set();
  const primary = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  // Свидетельств в первичном HTML нет — они приходят по требованию (Р22).
  if (primary.includes("witness-popup")) throw Error("свидетельства в первичном HTML");
  if (primary.includes("aria-describedby")) throw Error("подсказка уже встроена");
  // Строка профиля несёт адрес связи, по которому подсказка и придёт.
  if (!primary.includes('data-style-hint="1"')) throw Error("нет адреса связи");
  if (!primary.includes('data-style-hint="2"')) throw Error("нет адреса связи отрицания");
  if (!/data-style-hint-id="score-hint-style-s-\d+-\d+"/.test(primary)) throw Error("нет адреса подсказки");
  // Адрес строки — связь, фаза и часть объекта (Р15).
  if (!primary.includes('data-style-phase=""') || !primary.includes('data-style-zone=""')) {
    throw Error("нет фазы и части объекта в адресе");
  }
  // Вкладки «Близкие объекты» и «Источники» пусты до запроса.
  if (pane(primary, "similar") !== "") throw Error("вкладка близких объектов не пуста");
  if (pane(primary, "sources") !== "") throw Error("вкладка источников не пуста");
  if (!pane(primary, "profile").includes("Модерн")) throw Error("профиль пуст");
  // Поп-ап открывается по действию читателя — кнопка есть в первичном HTML.
  if (!primary.includes("data-style-research")) throw Error("нет кнопки «Исследовать»");
  // Первичный профиль легче: в нём нет свидетельств, они приходят по требованию.
  const popup = styleAnalysisPopupHtml(set as unknown as PublicRelationSet);
  if (pane(primary, "profile").length >= pane(popup, "profile").length) {
    throw Error("первичный профиль не легче полного");
  }
});

Deno.test("popup carries all three parts with witnesses and their own tab prefix", () => {
  const set = stage6Set();
  const popup = styleAnalysisPopupHtml(set as unknown as PublicRelationSet);
  for (const part of ["profile", "similar", "sources"]) {
    if (!popup.includes(`data-style-pane="${part}"`)) throw Error(`нет части ${part}`);
  }
  // Свидетельства в полном виде уже внутри, с адресом для aria-describedby.
  const profile = pane(popup, "profile");
  if (!profile.includes('class="witness-popup"')) throw Error("нет подсказок в полном виде");
  if (!profile.includes('role="tooltip"')) throw Error("нет роли подсказки");
  if (!/aria-describedby="score-hint-style-popup-s-\d+-\d+"/.test(profile)) {
    throw Error("нет связи подсказки со строкой");
  }
  if (!pane(popup, "similar").includes('href="/entities/example"')) throw Error("нет близких объектов");
  if (!pane(popup, "sources").includes("Источник")) throw Error("нет источников");
  // Свой префикс вкладок: в документе уже есть вкладки карточки (Р13).
  if (!/id="style-popup-s-\d+-0"/.test(popup) || !/name="style-popup-s-\d+"/.test(popup)) {
    throw Error("нет своего префикса вкладок");
  }
});

Deno.test("hint for a link brings the witnesses of the same concept only", () => {
  const set = stage6Set();
  const positive = styleAnalysisHintHtml(set as unknown as PublicRelationSet, 1);
  if (!positive.includes('class="witness-popup"')) throw Error("нет подсказки");
  if (!positive.includes("Принадлежность — Модерн")) throw Error("нет заголовка связи");
  if (!positive.includes("Источник")) throw Error("нет свидетельства");
  if (positive.includes("Отрицание")) throw Error("в подсказку попало отрицание");
  // Отрицание того же понятия — отдельная подсказка.
  const negative = styleAnalysisHintHtml(set as unknown as PublicRelationSet, 2);
  if (!negative.includes("Отрицание — Модерн")) throw Error("нет заголовка отрицания");
  if (negative.includes("Принадлежность")) throw Error("в подсказку попала положительная связь");
  // Чужой связи нет — пустой ответ, а не чужая подсказка.
  if (styleAnalysisHintHtml(set as unknown as PublicRelationSet, 999) !== "") throw Error("чужая подсказка");
});

Deno.test("hint finds the link when the driver returns ids as strings", () => {
  const set = stage6Set();
  // Драйвер отдаёт bigint строкой — искать связь строгим сравнением нельзя.
  const asStrings = {
    ...set,
    links: set.links.map((l) => ({ ...l, id: String(l.id), other_id: String(l.other_id) })),
  };
  const hint = styleAnalysisHintHtml(asStrings as unknown as PublicRelationSet, 1);
  if (!hint.includes("Принадлежность — Модерн")) throw Error("подсказка не найдена");
  if (styleAnalysisHintHtml(asStrings as unknown as PublicRelationSet, 999) !== "") {
    throw Error("чужая подсказка");
  }
  // Адрес в разметке и в подсказке — один и тот же.
  const primary = styleAnalysis({ relation_sets: [asStrings] } as unknown as PublicCard);
  if (!primary.includes('data-style-hint="1"')) throw Error("нет адреса связи в разметке");
});

Deno.test("tabs are addressed by feature, not by position", () => {
  const set = stage6Set();
  const primary = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  for (const part of ["profile", "similar", "sources"]) {
    if (!primary.includes(`data-style-tab="${part}"`)) throw Error(`нет переключателя ${part}`);
  }
  // Никаких позиционных классов: порядок вкладок может измениться (Р20).
  for (const legacy of ["pane-0", "pane-1", "pane-2", "choice-0"]) {
    if (primary.includes(legacy)) throw Error(`остался позиционный класс ${legacy}`);
  }
  if (!/id="style-s-\d+-0"/.test(primary) || !/name="style-s-\d+"/.test(primary)) {
    throw Error("нет своей группы переключателей");
  }
});

Deno.test("two instances of one set keep their own prefixes and identifiers", () => {
  const set = stage6Set();
  const first = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  const second = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  const instance = (html: string) => html.match(/data-style-instance="([^"]+)"/)?.[1] ?? "";
  const a = instance(first);
  const b = instance(second);
  if (!a || !b) throw Error("нет признака экземпляра");
  if (a === b) throw Error("префиксы экземпляров совпали");
  const ids = (html: string) => [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  const names = (html: string) => [...html.matchAll(/ name="([^"]+)"/g)].map((m) => m[1]);
  for (const [left, right, what] of [[ids(first), ids(second), "идентификаторы"], [names(first), names(second), "группы переключателей"]] as const) {
    const overlap = left.filter((value) => (right as string[]).includes(value));
    if (overlap.length) throw Error(`${what} повторились: ${overlap.join(", ")}`);
  }
  // И поп-ап — со своим префиксом (Р13).
  const popup = styleAnalysisPopupHtml(set as unknown as PublicRelationSet);
  const popupPrefix = instance(popup);
  if (!popupPrefix || popupPrefix === a || popupPrefix === b) throw Error("у поп-апа свой префикс");
});

/** Набор с двумя осями яруса 2 — методами и признаками: обе схемы нужны. */
function diagramSet() {
  const citation = (source_entity_id: number) => ({
    source_entity_id, source_slug: "src", source_title: "Источник", zone: "",
  });
  const link = (id: number, axis: string, title: string, slug: string, sources: number[]) => ({
    id, other_id: 100 + id, other_type_code: axis, other_title: title, other_slug: slug,
    role: "classification_trait", role_id: "trait", role_title: "Признак",
    concept_icon: "trait_biomorphic_shell", concept_color: "#7D5B3B",
    citations: sources.map(citation),
  });
  return {
    id: "d", code: "style_solutions", title: "Стили", fields: [],
    links: [
      link(1, "form_method", "Средовой метод", "environment", [1, 2, 3]),
      link(2, "form_method", "Тектонический метод", "tectonic", [4]),
      link(3, "morphological_trait", "Биоморфная оболочка", "shell", [5, 6]),
      link(4, "morphological_trait", "Опоры-пилоны", "pilotis", [7]),
    ],
  };
}

Deno.test("compact summary carries both schemes and switches them without a client", () => {
  const set = diagramSet();
  const html = styleAttributionWidgetHtml(set as unknown as PublicRelationSet, null, 3667);
  // Обе схемы в разметке сразу: переключатель меняет видимую, ничего не грузя.
  const rings = html.split('class="chart-ring"').length - 1;
  const radars = html.split('class="chart-radar"').length - 1;
  if (rings !== 2) throw Error(`колец ${rings}`);
  if (radars !== 2) throw Error(`радаров ${radars}`);
  // Переключатель — два радио с пиктограммами; имя группы от префикса экземпляра.
  const inputs = [...html.matchAll(/<input class="style-chart-choice"[^>]*>/g)].map((m) => m[0]);
  if (inputs.length !== 2) throw Error(`переключателей ${inputs.length}`);
  const marked = inputs.filter((tag) => tag.includes(" checked"));
  if (marked.length !== 1) throw Error(`отмечено ${marked.length}`);
  // Радар — основной выбор (решение пользователя 29.11.2026), и в переключателе
  // он стоит первым.
  if (!marked[0].includes('data-style-chart="radar"')) throw Error("по умолчанию не радар");
  if (!inputs[0].includes('data-style-chart="radar"')) throw Error("радар не первый в переключателе");
  if (!inputs[1].includes('data-style-chart="rings"')) throw Error("кольца не вторые в переключателе");
  if (!html.includes('data-style-chart="rings"')) throw Error("нет варианта колец в переключателе");
  if (!html.includes('class="style-chart-icon"')) throw Error("нет пиктограмм в переключателе");
  // Переключение — состояние радио, а не клиент: разметка помечает выбранное.
  const radar = styleAttributionWidgetHtml(
    set as unknown as PublicRelationSet,
    null,
    3667,
    { style: "radar" },
  );
  const radarMarked = [...radar.matchAll(/<input class="style-chart-choice"[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => tag.includes(" checked"));
  if (radarMarked.length !== 1 || !radarMarked[0].includes('data-style-chart="radar"')) {
    throw Error("сервер не отметил радар выбранным");
  }
  // Кольца остаются вторичным выбором — по требованию сервера.
  const ringsHtml = styleAttributionWidgetHtml(
    set as unknown as PublicRelationSet,
    null,
    3667,
    { style: "rings" },
  );
  const ringsMarked = [...ringsHtml.matchAll(/<input class="style-chart-choice"[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => tag.includes(" checked"));
  if (ringsMarked.length !== 1 || !ringsMarked[0].includes('data-style-chart="rings"')) {
    throw Error("сервер не отметил кольца выбранными");
  }
  // Название понятия остаётся целиком в обоих режимах (решение 28.11.2026).
  if (!html.includes("Средовой метод") || !radar.includes("Средовой метод")) {
    throw Error("название метода потерялось");
  }
});

Deno.test("radar is scaled to the leader: the biggest petal reaches the outer ring", () => {
  const set = diagramSet();
  const distance = (html: string, key: string) => {
    const match = html.match(
      new RegExp(
        `class="chart-radar-dot" cx="([\\d.]+)" cy="([\\d.]+)" r="2.3"[^>]*data-chart-key="${key}"`,
      ),
    );
    if (!match) throw Error(`нет точки ${key}`);
    return Math.hypot(Number(match[1]) - 50, Number(match[2]) - 50);
  };
  // Шкала «лидер» (по умолчанию): метод с тремя источниками доходит до
  // внешнего кольца, а метод с одним — к трети луча.
  const html = styleAttributionWidgetHtml(set as unknown as PublicRelationSet, null, 3667);
  const leader = distance(html, "concept-101");
  const other = distance(html, "concept-102");
  if (Math.abs(leader - 34) > 0.2) throw Error(`лидер не у внешнего кольца — ${leader}`);
  if (Math.abs(leader / other - 3) > 0.05) throw Error(`доли лучей ${leader} и ${other}`);
  // Шкала «доля от 100% оси» остаётся доступной: лидер — три источника из
  // четырёх, то есть три четверти радиуса.
  const share = styleAttributionWidgetHtml(
    set as unknown as PublicRelationSet,
    null,
    3667,
    { style: "radar", scale: "share" },
  );
  const shareLeader = distance(share, "concept-101");
  if (Math.abs(shareLeader - 25.5) > 0.2) throw Error(`доля лидера ${shareLeader}`);
});

Deno.test("the method radar holds every method of the axis, the empty ones included", () => {
  const set = diagramSet();
  const html = styleAttributionWidgetHtml(set as unknown as PublicRelationSet, null, 3667);
  const methods = (html.split('data-axis="form_method"')[1] ?? "").split(
    'data-axis="morphological_trait"',
  )[0] ?? "";
  // Радар оси методов — все десять вершин реестра, а не только те, что нашлись
  // в связях карточки (решение пользователя 02.12.2026: «выводим все вершины
  // в круговой диаграмме»). Плюс два понятия вне реестра — их кольцо и радар
  // не теряют.
  const dots = [...methods.matchAll(/class="chart-radar-dot"[^>]*data-chart-key="(concept-\d+)"/g)]
    .map((m) => m[1]);
  if (dots.length !== 12) throw Error(`вершин ${dots.length}`);
  const nodes = methods.split('class="style-radar-node"').length - 1;
  if (nodes !== 12) throw Error(`узлов ${nodes}`);
  // Нулевая вершина лежит в центре, и подпись у неё своя (правило 10
  // стандарта «Вх²»: категории с нулём не прячутся).
  const centre = (methods.match(/class="chart-radar-dot" cx="50\.00" cy="50\.00"/g) ?? []).length;
  if (centre !== 10) throw Error(`вершин в центре ${centre}`);
  if ((methods.match(/class="style-radar-value">0%</g) ?? []).length !== 10) {
    throw Error("нулевые вершины без подписи");
  }
  // Узел понятия из реестра, которого нет в связях, подсказки не несёт:
  // свидетельств у него нет, и плашка была бы пустой (Р22). Ключ узла — последнее
  // вхождение: сначала он встречается у точки радара, потом у подписи; сама
  // подпись — до следующего узла.
  const zeroNode = (methods.split('data-chart-key="concept-3344"').pop() ?? "")
    .split('class="style-radar-node"')[0];
  if (zeroNode.includes("data-style-concept")) throw Error("у нулевого узла есть подсказка");
  if (!zeroNode.includes('href="/entities/classification-tectonic"')) {
    throw Error("нулевой узел не ведёт на понятие");
  }
  // Кольцо показывает доли найденных методов, а состав оси виден в радаре.
  const sectors = methods.split("chart-ring-sector").length - 1;
  if (sectors !== 2) throw Error(`секторов кольца ${sectors}`);
  if (!methods.includes("2 из 12")) throw Error("в центре кольца нет состава оси");
  // Подписи десяти вершин не помещаются у вершин — идут рельсами.
  if (!methods.includes("style-radar-stage--dense")) throw Error("нет плотной раскладки");
});

Deno.test("a link whose id came as bigint still meets the registry of the axis", () => {
  // Идентификатор связи приходит из драйвера `bigint`, а UID в реестре —
  // число: без приведения типа метод показался бы дважды — пустым и найденным.
  const link = {
    id: 1, other_id: 3347n, other_type_code: "form_method",
    other_title: "Знаково-символический / семиотический метод", other_slug: "classification-symbolic",
    role: "classification_trait", role_id: "trait", role_title: "Признак",
    concept_icon: "method_symbolic", concept_color: "#8A4557",
    citations: [{ source_entity_id: 1, source_slug: "s", source_title: "И", zone: "" }],
  };
  const set = {
    id: "d", code: "style_solutions", title: "Стили", fields: [], links: [link],
  } as unknown as PublicRelationSet;
  const html = styleAttributionWidgetHtml(set, null, 3667);
  const methods = (html.split('data-axis="form_method"')[1] ?? "").split(
    'data-axis="morphological_trait"',
  )[0] ?? "";
  const dots = methods.match(/class="chart-radar-dot"/g) ?? [];
  if (dots.length !== 10) throw Error(`вершин ${dots.length}`);
  // Понятие из реестра одно: десять вершин, а не десять плюс лишняя.
  const nodes = methods.match(/class="style-radar-node"/g) ?? [];
  if (nodes.length !== 10) throw Error(`узлов ${nodes.length}`);
  // Найденный метод ненулевой: голоса пришли по связи, а название — из связи.
  if (!methods.includes("Знаково-символический / семиотический метод")) {
    throw Error("название понятия из связи потерялось");
  }
  if (!/class="chart-radar-dot" cx="50\.00" cy="50\.00"[^>]*data-chart-key="concept-3344"/.test(methods)) {
    throw Error("нулевой метод не в центре");
  }
});

Deno.test("traits keep every layer of the registry, the empty ones included", () => {
  const set = diagramSet();
  const html = styleAttributionWidgetHtml(set as unknown as PublicRelationSet, null, 3667);
  // Пять физических слоёв — всегда, «Прочие» — если в них что-то есть.
  // Пустой слой — тоже категория оси: прятать его нельзя (решение
  // пользователя 29.11.2026), иначе радар сходится к одной оси и ломается.
  for (const key of ["tectonics", "volume", "light", "material", "sign", "other"]) {
    if (!html.includes(`data-chart-key="layer-${key}"`)) throw Error(`нет слоя ${key}`);
  }
  // У пустых слоёв ноль виден в списке слоёв.
  if (!html.includes('class="style-layer-count">0<')) throw Error("пустой слой без нуля");
  // В радаре осей столько же, сколько слоёв: узлов — по одному на ось.
  const axes = (html.split('class="style-radar-node"').length - 1);
  const traits = (html.split('data-axis="morphological_trait"')[1] ?? "").split('class="style-radar-node"').length - 1;
  if (traits !== 6) throw Error(`осей признаков ${traits}`);
  if (axes < traits) throw Error(`узлов всего ${axes}`);
});

Deno.test("radar nodes carry the name, the share and every trait of the layer", () => {
  const set = {
    id: "n", code: "style_solutions", title: "Стили", fields: [],
    links: [
      {
        id: 1, other_id: 101, other_type_code: "form_method",
        other_title: "Средовой / ландшафтный метод", other_slug: "s",
        role: "classification_trait", role_id: "trait", role_title: "Признак",
        concept_icon: "method_environmental", concept_color: "#437056",
        citations: [{ source_entity_id: 1, source_slug: "s", source_title: "И", zone: "" }],
      },
      {
        id: 2, other_id: 3622, other_type_code: "morphological_trait",
        other_title: "Кровля-площадь / кровля-пандус", other_slug: "k",
        role: "classification_trait", role_id: "trait", role_title: "Признак",
        concept_icon: "trait_roof_ramp", concept_color: "#7D5B3B",
        citations: [{ source_entity_id: 2, source_slug: "s", source_title: "И", zone: "" }],
      },
    ],
  };
  const html = styleAttributionWidgetHtml(set as unknown as PublicRelationSet, null, 3451);
  // Название с «/» переносится на две строки ровно по этой черте (эталон
  // 29.11.2026): косая черта остаётся в первой строке.
  if (!html.includes("Средовой / <br>ландшафтный метод")) throw Error("перенос по «/» не сделан");
  // Доля понятия — в узле, в цвете понятия из данных.
  if (!html.includes('class="style-radar-value">100%<')) throw Error("доля не в узле");
  if (!html.includes("--concept-color:#437056")) throw Error("нет цвета понятия");
  // Ссылка на понятие — в узле, узел стоит у вершины оси.
  if (!html.includes('class="style-radar-link" href="/entities/s"')) throw Error("нет ссылки в узле");
  if (!html.includes('data-anchor="middle" data-valign="bottom"')) throw Error("нет стороны узла");
  // Узел слоя несёт название слоя со счётчиком и все его признаки.
  if (!html.includes('class="style-radar-title">Объём · 1<')) throw Error("нет названия слоя");
  if (!html.includes("Кровля-площадь / <br>кровля-пандус")) throw Error("признак слоя потерялся");
});

Deno.test("row hint brings the witnesses of that row only, and the full view agrees", () => {
  const citation = (source_entity_id: number, phase: string, zone: string, quote: string) => ({
    source_entity_id, source_slug: "src", source_title: "Источник", phase, zone, quote,
  });
  const base = {
    other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
    role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
    concept_icon: "style_historicism", concept_color: "#A9381F",
  };
  const set = {
    id: "s", code: "style_solutions", title: "Стили", fields: [],
    links: [
      { ...base, id: 1, citations: [citation(10, "1923", "фасад", "Цитата фасада")] },
      { ...base, id: 2, citations: [citation(11, "1960", "крыша", "Цитата крыши")] },
    ],
  };
  const facade = styleAnalysisHintHtml(set as unknown as PublicRelationSet, 1, "1923", "фасад");
  if (!facade.includes("Цитата фасада")) throw Error("нет цитаты своей строки");
  if (facade.includes("Цитата крыши")) throw Error("в подсказку попала чужая цитата");
  const roof = styleAnalysisHintHtml(set as unknown as PublicRelationSet, 2, "1960", "крыша");
  if (!roof.includes("Цитата крыши") || roof.includes("Цитата фасада")) {
    throw Error("подсказка другой строки");
  }
  // Адрес строки в разметке — тот же, что у запроса подсказки.
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  if (!html.includes('data-style-hint="1" data-style-phase="1923" data-style-zone="фасад"')) {
    throw Error("нет адреса строки в разметке");
  }
  // Одна и та же плашка в обоих режимах раскрывает одни и те же связи и цитаты.
  const profile = pane(styleAnalysisPopupHtml(set as unknown as PublicRelationSet), "profile");
  const shown = [...profile.matchAll(/<small class="witness-popup"[^>]*>([\s\S]*?)<\/small>/g)]
    .map((m) => m[1]);
  const body = (tip: string) => tip.replace(/^<small[^>]*>/, "").replace(/<\/small>$/, "");
  if (shown.length !== 2) throw Error(`плашек в полном виде ${shown.length}`);
  if (shown[0] !== body(facade) || shown[1] !== body(roof)) {
    throw Error("плашка и полный вид показывают разное");
  }
});

Deno.test("compact summary carries a hint address for every concept", () => {
  const set = {
    id: "h", code: "style_solutions", title: "Стили", fields: [],
    links: [
      {
        id: 1, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
        role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
        justification: "Обоснование модерна",
        citations: [{ source_entity_id: 10, source_slug: "src", source_title: "Источник", zone: "" }],
      },
      {
        id: 2, other_id: 7, other_type_code: "art_styles", other_title: "Модерн", other_slug: "modern",
        role: "classification_negation", role_id: "negation", role_title: "Отрицание",
        justification: "Обоснование отрицания",
        citations: [{ source_entity_id: 12, source_slug: "src", source_title: "Источник", zone: "" }],
      },
      {
        id: 3, other_id: 8, other_type_code: "art_epochs", other_title: "Конструктивизм", other_slug: "constructivism",
        role: "classification_membership", role_id: "membership", role_title: "Принадлежность",
        citations: [{ source_entity_id: 13, source_slug: "src", source_title: "Источник", zone: "" }],
      },
    ],
  };
  const html = styleAnalysis({ relation_sets: [set] } as unknown as PublicCard);
  // Адрес подсказки — понятие и его ось: плашка сводки показывает понятие
  // сразу, без фазы и части объекта.
  if (!html.includes('data-style-concept="7" data-style-axis="art_styles"')) {
    throw Error("нет адреса понятия");
  }
  if (!html.includes('data-style-concept="8" data-style-axis="art_epochs"')) {
    throw Error("нет адреса понятия эпохи");
  }
  if (!/data-style-hint-id="compact-hint-style-h-\d+-plate-\d+"/.test(html)) {
    throw Error("нет адреса подсказки");
  }
  // Свидетельств и обоснований в первичном HTML нет — они по требованию (Р22).
  if (html.includes("witness-popup")) throw Error("свидетельства в первичном HTML");
  if (html.includes("Обоснование модерна")) throw Error("обоснование в первичном HTML");
  // Подсказка понятия — все его связи этой оси: роль, обоснование, источник.
  // Отрицание — среди них, со своей причиной: штриховка без причины немой.
  const hint = styleAnalysisConceptHintHtml(set as unknown as PublicRelationSet, 7, "art_styles");
  if (!hint.includes("Принадлежность — Модерн")) throw Error("нет связи");
  if (!hint.includes("Обоснование модерна")) throw Error("нет обоснования");
  if (!hint.includes("Источник")) throw Error("нет свидетельства");
  if (!hint.includes("Отрицание — Модерн")) throw Error("нет связи отрицания");
  if (!hint.includes("Обоснование отрицания")) throw Error("нет причины отрицания");
  // Чужая ось и чужое понятие — пустой ответ, а не чужая подсказка.
  if (styleAnalysisConceptHintHtml(set as unknown as PublicRelationSet, 7, "image") !== "") {
    throw Error("чужая ось");
  }
  if (styleAnalysisConceptHintHtml(set as unknown as PublicRelationSet, 999, "art_styles") !== "") {
    throw Error("чужое понятие");
  }
  // Эпоха — своя ось: подсказка модерна не приходит на адрес эпохи.
  const epoch = styleAnalysisConceptHintHtml(set as unknown as PublicRelationSet, 8, "art_epochs");
  if (!epoch.includes("Конструктивизм")) throw Error("нет подсказки эпохи");
  if (epoch.includes("Модерн")) throw Error("в подсказку эпохи попал модерн");
});

Deno.test("radar nodes and trait items carry their own hint addresses", () => {
  const set = diagramSet();
  const html = styleAttributionWidgetHtml(set as unknown as PublicRelationSet, null, 3451);
  // Узел метода и признак узла — свои адреса, по своей оси.
  if (!html.includes('data-style-axis="form_method"')) throw Error("нет адреса метода");
  if (!html.includes('data-style-axis="morphological_trait"')) throw Error("нет адреса признака");
  if (!/data-style-hint-id="compact-hint-style-d-\d+-method-\d+"/.test(html)) {
    throw Error("нет адреса подсказки узла");
  }
  // Признак узла стоит в своём блоке: подсказка встаёт рядом с ним, а не
  // поверх названия слоя (Р24).
  if (!html.includes('<span class="style-radar-item">')) throw Error("нет блока признака");
  if (!/data-style-hint-id="compact-hint-style-d-\d+-trait-\d+"/.test(html)) {
    throw Error("нет адреса подсказки признака");
  }
  // Родная подсказка браузера не нужна: своя подсказка показывает связи.
  if (html.includes('title="Средовой метод"')) throw Error("осталась родная подсказка");
});
