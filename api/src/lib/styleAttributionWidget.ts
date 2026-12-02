import { entityPath, escapeHtml as e } from "./site.ts";
import { AXES } from "./classificationValidation.ts";
import { conceptIconSvg } from "./conceptIcons.ts";
import type { ConceptAxis } from "./conceptIcons.ts";
import { donutSvg, radarSvg, radarNodeSpots, chartRadarIconSvg, chartRingIconSvg, type ChartSegment, type RadarAxis, type RadarNodeSpot } from "./widgetCharts.ts";
import { OTHER_TRAITS_LAYER, TRAIT_LAYERS, traitLayerOf, type TraitLayer } from "./traitLayers.ts";
import { METHOD_CONCEPTS } from "./methodRegistry.ts";
import { widgetHead } from "./widgetChrome.ts";
import type { PublicRelationSet } from "./publicRelationSets.ts";
import type { PublicCard } from "./publicCard.ts";

type Relation = PublicRelationSet["links"][number];
type Citation = Relation["citations"][number];

/** Оси классификации — по ним выбирается запасной знак (Р2.6). */
const AXIS_ORDER = ["art_epochs", "art_styles", "form_method", "morphological_trait"] as const;

/** Короткие подписи осей для двухъярусной сводки — полные живут в профиле. */
const AXIS_SHORT: Record<ConceptAxis, string> = {
  art_epochs: "Эпоха",
  art_styles: "Направление",
  form_method: "Метод формообразования",
  morphological_trait: "Морфологический признак",
};

/**
 * Ось связи: код типа понятия, если это одна из четырёх осей
 * классификации. Прочие типы (например, изображения) понятиями не
 * являются — им знак не полагается.
 */
function axisOf(link: Relation): ConceptAxis | null {
  const code = link.other_type_code;
  return (AXIS_ORDER as readonly string[]).includes(code ?? "") ? (code as ConceptAxis) : null;
}

/** Цвет понятия из данных: только HEX, иначе цвет своей оси (Р25, Р2.6). */
function conceptColor(color: string | null | undefined): string {
  const value = typeof color === "string" ? color.trim() : "";
  return /^#[0-9a-f]{3,8}$/i.test(value) ? value : "";
}

/**
 * Знак понятия инлайном: свой ключ — свой знак, неизвестный — знак своей оси
 * (Р2.6, Р11, Р12). Знак несут ссылка или строка понятия; цвет приходит из
 * данных и живёт переменной `--concept-color` (Р25), сам знак окрашивается
 * через `currentColor`, поэтому гость без JavaScript его видит.
 *
 * `tint = false` — знак без своего цвета: он наследует цвет от родителя.
 * Так кольцо признаков красит знаки по цвету слоя здания.
 */
function conceptMark(
  link: Relation,
  axis: ConceptAxis | null,
  size = 16,
  tint = true,
): string {
  if (!axis) return "";
  const color = tint ? conceptColor(link.concept_color) : "";
  const style = color ? ` style="--concept-color:${color}"` : "";
  return `<span class="style-concept"${style}>${
    conceptIconSvg(link.concept_icon, axis, { size })
  }</span>`;
}

/**
 * Ссылка на понятие вместе со знаком: знак часть названия и живёт внутри
 * ссылки, чтобы не ломать сетку строки профиля.
 */
function conceptLink(link: Relation, axis: ConceptAxis | null, size = 16): string {
  return `<a href="${e(entityPath(link.other_slug))}">${
    conceptMark(link, axis, size)
  }${e(link.other_title)}</a>`;
}

/** Понятие на оси: голоса за и голоса против. */
interface AxisConcept {
  link: Relation;
  sources: Set<number>;
  objections: Set<number>;
}

interface AxisSummary {
  concepts: Map<number, AxisConcept>;
  total: number;
}

/**
 * Понятие оси в общем виде: данные понятия и голоса карточки.
 *
 * У эпохи и направления понятие приходит из связей карточки, а у методов —
 * ещё и из реестра оси: метод, которого в связях нет, всё равно вершина, с
 * нулевым голосом (решение пользователя 02.12.2026; правило 10 стандарта
 * «Вх²»: категории с нулём не прячутся).
 */
interface AxisConceptView {
  /** UID понятия. */
  uid: number;
  /** Слаг понятия — адрес его страницы. */
  slug: string;
  /** Название понятия. */
  title: string;
  /** Ключ знака понятия. */
  icon: string;
  /** Цвет понятия из данных (HEX). Пусто — цвет оси. */
  color: string;
  /** Источники за понятие. */
  sources: Set<number>;
  /** Источники против понятия. */
  objections: Set<number>;
  /** Есть ли связь карточки с этим понятием. */
  linked: boolean;
}

/** Понятие из связей карточки — в общем виде. */
function conceptView(concept: AxisConcept): AxisConceptView {
  return {
    uid: Number(concept.link.other_id),
    slug: concept.link.other_slug,
    title: concept.link.other_title,
    icon: concept.link.concept_icon ?? "",
    color: conceptColor(concept.link.concept_color),
    sources: concept.sources,
    objections: concept.objections,
    linked: true,
  };
}

/**
 * Понятия оси методов: сначала реестр, потом — всё, что нашлось в связях.
 *
 * Реестр задаёт состав оси: десять методов, и все десять — вершины радара,
 * даже если в карточке они не упомянуты (решение пользователя 02.12.2026:
 * «выводим все вершины в круговой диаграмме»). Понятие вне реестра
 * дописывается следом — кольцо и радар не теряют ни одного найденного метода.
 *
 * Идентификатор связи приходит из драйвера `bigint`, а в реестре UID — число:
 * без приведения типа понятие не сопоставилось бы с реестром, и метод показался
 * бы дважды — пустым (из реестра) и найденным (из связей).
 */
function methodViews(concepts: AxisConcept[]): AxisConceptView[] {
  const linked = new Map(concepts.map((c) => [Number(c.link.other_id), c]));
  const views: AxisConceptView[] = [];
  const known = new Set<number>();
  for (const method of METHOD_CONCEPTS) {
    const concept = linked.get(method.uid);
    known.add(method.uid);
    views.push({
      uid: method.uid,
      slug: concept?.link.other_slug || method.slug,
      title: concept?.link.other_title || method.title,
      icon: concept?.link.concept_icon || method.icon,
      color: conceptColor(concept?.link.concept_color) || method.color,
      sources: concept?.sources ?? new Set<number>(),
      objections: concept?.objections ?? new Set<number>(),
      linked: Boolean(concept),
    });
  }
  for (const concept of concepts) {
    if (known.has(Number(concept.link.other_id))) continue;
    views.push(conceptView(concept));
  }
  return views;
}

/**
 * Сводка по осям (Р2.2–Р2.5): понятие — один чип на ось, сколько бы зон и
 * ролей оно ни встречало; голос считается по уникальным источникам, а
 * знаменатель — сумма голосов понятий оси. Отрицание в знаменатель не
 * попадает, но помечает чип (Р2.5); понятие без положительной поддержки
 * показывается без числа и без заливки (Р18).
 */
function axisSummaries(links: Relation[]): Map<ConceptAxis, AxisSummary> {
  const axes = new Map<ConceptAxis, AxisSummary>(
    AXIS_ORDER.map((axis) => [axis, { concepts: new Map(), total: 0 }]),
  );
  for (const link of links) {
    const axis = axisOf(link);
    if (!axis) continue;
    const summary = axes.get(axis)!;
    const entry = summary.concepts.get(link.other_id) ?? {
      link,
      sources: new Set<number>(),
      objections: new Set<number>(),
    };
    for (const q of link.citations) {
      if (link.role === "classification_negation") entry.objections.add(q.source_entity_id);
      else entry.sources.add(q.source_entity_id);
    }
    summary.concepts.set(link.other_id, entry);
  }
  for (const summary of axes.values()) {
    summary.total = [...summary.concepts.values()].reduce((sum, c) => sum + c.sources.size, 0);
  }
  return axes;
}

/** Понятия оси, отсортированные по убыванию голосов. */
function ranked(summary: AxisSummary): AxisConcept[] {
  return [...summary.concepts.values()].sort((a, b) =>
    b.sources.size - a.sources.size ||
    a.link.other_title.localeCompare(b.link.other_title, "ru")
  );
}

/** Доля понятия на оси в процентах — по уникальным источникам (Р2.2). */
function shareText(count: number, total: number): string {
  if (!(total > 0) || !(count > 0)) return "0";
  return (100 * count / total).toLocaleString("ru", { maximumFractionDigits: 1 });
}

/** Русское окончание: 1 признак, 2 признака, 5 признаков. */
function plural(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod100 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** Знак понятия в общем виде: свой ключ — свой знак, цвет — из данных (Р25). */
function viewMark(concept: AxisConceptView, axis: ConceptAxis, size = 16): string {
  const style = concept.color ? ` style="--concept-color:${concept.color}"` : "";
  return `<span class="style-concept"${style}>${conceptIconSvg(concept.icon, axis, { size })}</span>`;
}

/** Ключ пары «сектор ↔ легенда» для понятия. */
function conceptKey(concept: AxisConceptView): string {
  return `concept-${concept.uid}`;
}

/**
 * Маркер оспаривания: штриховка, а не цвет понятия (Р2.5). Цвет сектора
 * сохраняется — оспаривание видно по наклонной штриховке поверх.
 */
function objectionMark(concept: { objections: Set<number> }): string {
  if (!concept.objections.size) return "";
  return `<span class="style-objection-mark" role="img" aria-label="Оспаривается: ${
    concept.objections.size
  } ист."></span>`;
}

/**
 * Адреса подсказок сводки: у каждого понятия — свой. Префикс экземпляра
 * общий, номер — внутри экземпляра, поэтому два виджета на странице адреса
 * не делят (Р13).
 */
type HintIds = (kind: string) => string;

function hintIds(prefix: string): HintIds {
  let n = 0;
  return (kind: string) => `compact-hint-${e(prefix)}-${kind}-${++n}`;
}

/**
 * Адрес подсказки понятия: понятие и его ось. Самих свидетельств в
 * первичном HTML нет — они приходят по требованию (Р22), поэтому в разметке
 * лежит только адрес.
 */
function conceptHintAttrs(uid: number, axis: ConceptAxis, hintId: string): string {
  return ` data-style-concept="${e(String(uid))}" data-style-axis="${e(axis)}" data-style-hint-id="${e(hintId)}"`;
}

/** Плашка понятия: знак, название, доля. Прямоугольная, со скруглением Вх². */
function plateHtml(concept: AxisConcept, total: number, axis: ConceptAxis, ids: HintIds): string {
  const color = conceptColor(concept.link.concept_color);
  const style = color ? ` style="--concept-color:${color}"` : "";
  const supported = concept.sources.size > 0;
  const share_markup = supported
    ? `<span class="style-plate-share">${shareText(concept.sources.size, total)}%</span>`
    : "";
  return `<span class="style-plate"${style}${
    concept.objections.size ? ' data-objected="true"' : ""
  }>${conceptMark(concept.link, axis)}<a class="style-plate-link" href="${
    e(entityPath(concept.link.other_slug))
  }"${conceptHintAttrs(concept.link.other_id, axis, ids("plate"))}>${e(concept.link.other_title)}</a>${
    share_markup
  }${objectionMark(concept)}</span>`;
}

/** Пункт легенды кольца: знак, ссылка, доля. */
function legendHtml(concept: AxisConceptView, total: number, axis: ConceptAxis, ids: HintIds): string {
  const style = concept.color ? ` style="--concept-color:${concept.color}"` : "";
  const supported = concept.sources.size > 0;
  return `<li class="style-legend-item" data-chart-key="${
    e(conceptKey(concept))
  }"${style}>${viewMark(concept, axis, 14)}<a class="style-legend-link" href="${
    e(entityPath(concept.slug))
  }"${conceptHintAttrs(concept.uid, axis, ids("legend"))}>${e(concept.title)}</a>${
    supported ? `<span class="style-legend-share">${shareText(concept.sources.size, total)}%</span>` : ""
  }${objectionMark(concept)}</li>`;
}

/**
 * Понятия без положительной поддержки: в кольцо положительных они не попадают
 * и выходят отдельной штрихованной строкой под легендой оси (Р2.5).
 */
function objectionRows(concepts: AxisConcept[], axis: ConceptAxis, ids: HintIds): string {
  const rows = concepts.filter((c) => c.sources.size === 0 && c.objections.size > 0);
  if (!rows.length) return "";
  return `<ul class="style-objections">${
    rows.map((c) =>
      `<li class="style-objection-row" data-chart-key="${e(conceptKey(conceptView(c)))}">${
        conceptMark(c.link, axis, 14)
      }<a class="style-legend-link" href="${
        e(entityPath(c.link.other_slug))
      }"${conceptHintAttrs(c.link.other_id, axis, ids("obj"))}>${e(c.link.other_title)}</a><span class="style-objection-count">Оспаривается: ${
        c.objections.size
      } ист.</span></li>`
    ).join("")
  }</ul>`;
}

/** Секторы кольца понятий: честная доля по уникальным источникам оси. */
function conceptSegments(concepts: AxisConceptView[], total: number): ChartSegment[] {
  return concepts.filter((c) => c.sources.size > 0).map((c) => ({
    key: conceptKey(c),
    value: c.sources.size,
    title: `${c.title} — ${shareText(c.sources.size, total)}% · ${c.sources.size} ист.`,
    color: c.color,
    objected: c.objections.size > 0,
    conceptId: c.uid,
  }));
}

/**
 * Ярус 1 — направление: список плашек с долями.
 *
 * Мини-кольцо направления снято решением пользователя 28.11.2026: ось
 * «Направление (стиль)» снова читается списком — как до кольцового режима.
 * Кольца остались в ярусе 2, где несёт доли методов и слои здания.
 */
function stylesRow(concepts: AxisConcept[], total: number, ids: HintIds): string {
  const supported = concepts.filter((c) => c.sources.size > 0);
  const body = `<div class="style-plates">${
    supported.map((c) => plateHtml(c, total, "art_styles", ids)).join("")
  }</div>`;
  return `<section class="style-tier1-item" data-axis="art_styles"><h3 class="style-tier1-title">${
    e(AXIS_SHORT.art_styles)
  }</h3><div class="style-tier1-body">${body}${objectionRows(concepts, "art_styles", ids)}</div></section>`;
}

/**
 * Подпись оси для радара: у понятия без положительной поддержки — ноль, и
 * это видно по подписи (решение пользователя 29.11.2026: категории с нулём
 * не прячем).
 */
function methodTitle(concept: AxisConceptView, total: number): string {
  const share = `${shareText(concept.sources.size, total)}%`;
  if (concept.sources.size > 0) {
    return `${concept.title} — ${share} · ${concept.sources.size} ист.`;
  }
  return concept.objections.size > 0
    ? `${concept.title} — ${share} · оспаривается (${concept.objections.size} ист.)`
    : `${concept.title} — ${share}`;
}

/**
 * Имя понятия в узле радара: косая черта делит название на две строки.
 *
 * Правило эталона (29.11.2026): название с «/» переносится по этой черте на
 * две строки ровно, черта остаётся в первой строке. Название без «/» — одна
 * строка. Обрезки нет нигде: техническое название показывается целиком.
 */
function nodeName(title: string): string {
  const at = title.indexOf("/");
  if (at < 0) return e(title);
  const first = `${title.slice(0, at).trim()} /`;
  const second = title.slice(at + 1).trim();
  // Пробел перед переносом: в узком слоте перенос снимается, и название
  // должно остаться цельным.
  return second ? `${e(first)} <br>${e(second)}` : e(first);
}

/**
 * Узел радара методов: название понятия со ссылкой и его доля.
 *
 * Подпись стоит в вершине оси (эталон 29.11.2026) и ведёт на понятие. Доля —
 * в цвете понятия из данных; понятие без положительной поддержки подписано
 * нулём и оспариванием (Р2.5): нулевую категорию не прячем (решение
 * пользователя 29.11.2026).
 *
 * Узел понятия из реестра, которого нет в связях карточки, подсказки не
 * несёт: свидетельств у него нет, и плашка была бы пустой (Р22).
 *
 * `place` — место узла в плотной раскладке: колонка и ряд сетки подписей
 * (пусто — узел стоит у вершины, как раньше).
 */
function methodNode(
  concept: AxisConceptView,
  total: number,
  spot: RadarNodeSpot,
  axis: ConceptAxis,
  ids: HintIds,
  place = "",
): string {
  const supported = concept.sources.size > 0;
  const value = supported
    ? `<span class="style-radar-value">${shareText(concept.sources.size, total)}%</span>`
    : `<span class="style-radar-value">0%</span>${
      concept.objections.size
        ? `<span class="style-radar-objection"> · оспаривается (${concept.objections.size} ист.)</span>`
        : ""
    }`;
  const name = nodeName(concept.title);
  const body = supported ? `${name} ${value}` : `${name}<br>${value}`;
  const hint = concept.linked ? conceptHintAttrs(concept.uid, axis, ids("method")) : "";
  return `<div class="style-radar-node" data-chart-key="${e(conceptKey(concept))}" ` +
    `data-anchor="${spot.anchor}" data-valign="${spot.valign}" ` +
    `style="--dx:${spot.dx};--dy:${spot.dy}${
      concept.color ? `;--concept-color:${concept.color}` : ""
    }${place ? `;${place}` : ""}"><a class="style-radar-link" href="${e(entityPath(concept.slug))}"${
      hint
    }>${body}</a></div>`;
}

/**
 * Сторона подписи по месту узла: верх, низ, право, лево.
 *
 * Сторона нужна плотной раскладке: подписи раскладываются по сторонам схемы.
 */
type RailSide = "top" | "right" | "bottom" | "left";

/** Сторона узла: верхняя и нижняя подписи — по центру, боковые — у краёв. */
function railSide(spot: RadarNodeSpot): RailSide {
  if (spot.anchor === "middle") return spot.valign === "bottom" ? "top" : "bottom";
  return spot.anchor === "start" ? "right" : "left";
}

/**
 * Плотная раскладка радара: подписи по сторонам схемы.
 *
 * У оси методов десять вершин, и подписи у вершин не помещаются: десять
 * длинных названий в круге наезжают друг на друга (стенд: наложения). Тогда
 * подписи идут рельсами: по сторонам диаграммы, в порядке лучей, а верхняя
 * и нижняя — над диаграммой и под ней. Сами вершины остаются на своих лучах,
 * диаграмма — в центре, порядок узлов в разметке — порядок лучей.
 *
 * Ряд и колонка узла считает сервер: сетка подписей строится сервером, без
 * клиента (Р-65, Р-69).
 */
function denseRadarStage(
  radar: string,
  entries: { concept: AxisConceptView; spot: RadarNodeSpot }[],
  total: number,
  ids: HintIds,
): string {
  const sides: Record<RailSide, number[]> = { top: [], right: [], bottom: [], left: [] };
  entries.forEach((entry, index) => sides[railSide(entry.spot)].push(index));
  // Правая сторона идёт сверху вниз по лучу, левая — снизу вверх: углы слева
  // идут против часовой стрелки.
  const place = new Map<number, { side: RailSide; row: number }>();
  sides.right.forEach((index, row) => place.set(index, { side: "right", row }));
  sides.left.slice().reverse().forEach((index, row) => place.set(index, { side: "left", row }));
  for (const index of sides.top) place.set(index, { side: "top", row: 0 });
  for (const index of sides.bottom) place.set(index, { side: "bottom", row: 0 });
  const rows = Math.max(sides.right.length, sides.left.length, 1);
  const cell = (index: number): string => {
    const spot = place.get(index)!;
    if (spot.side === "top") return "grid-column:1 / -1; grid-row:1";
    if (spot.side === "bottom") return `grid-column:1 / -1; grid-row:${rows + 2}`;
    // Боковые подписи идут ниже верхней: первый ряд сетки занят ею.
    return `grid-column:${spot.side === "right" ? 3 : 1}; grid-row:${spot.row + 2}`;
  };
  // Узлы идут в порядке лучей: так же читается и список на узком слоте.
  const nodes = entries.map((entry, index) =>
    methodNode(entry.concept, total, entry.spot, "form_method", ids, cell(index))
  ).join("");
  return `<div class="style-radar-stage style-radar-stage--dense" style="grid-template-rows:auto repeat(${rows}, minmax(3.2rem, auto)) auto">${
    radar
  }${nodes}</div>`;
}

/**
 * Узел радара признаков: слой и все его признаки.
 *
 * В узле слоя — название слоя со счётчиком и **все** признаки слоя, без
 * скрытия и обрезки: ограничения «первые три и ещё сколько-то» больше нет
 * (решение пользователя 29.11.2026). Признак без положительной поддержки
 * подписан оспариванием в цвете отрицания (Р2.5).
 */
function traitNode(
  layer: TraitLayer,
  count: number,
  concepts: AxisConcept[],
  spot: RadarNodeSpot,
  axis: ConceptAxis,
  ids: HintIds,
): string {
  // Признак — в своём блоке: подсказка встаёт рядом с ним, а не поверх
  // названия слоя (Р24 — плашка встаёт в строку).
  const links = concepts.map((concept) => {
    const objected = concept.sources.size === 0 && concept.objections.size > 0;
    return `<span class="style-radar-item"><a class="style-radar-link${
      objected ? " style-radar-link--objected" : ""
    }" href="${e(entityPath(concept.link.other_slug))}"${
      conceptHintAttrs(concept.link.other_id, axis, ids("trait"))
    }>${nodeName(concept.link.other_title)}${
      objected
        ? `<span class="style-radar-objection"> · оспаривается (${concept.objections.size} ист.)</span>`
        : ""
    }</a></span>`;
  }).join("");
  return `<div class="style-radar-node" data-chart-key="layer-${e(layer.key)}" ` +
    `data-anchor="${spot.anchor}" data-valign="${spot.valign}" ` +
    `style="--dx:${spot.dx};--dy:${spot.dy};--concept-color:${layer.color}">` +
    `<span class="style-radar-title">${e(layer.title)} · ${count}</span>${links}</div>`;
}

/**
 * Ярус 2 — кольцо методов: доли честные, сумма 100%, цвет сектора — цвет
 * понятия из данных (Р2.2, Р25).
 *
 * Обе схемы приходят в разметке сразу — кольцо и радар: переключатель в
 * заголовке меняет видимую схему без перезапроса (решение пользователя
 * 29.11.2026: «оба, с переключателем»). Обе ветки берут одни и те же доли,
 * поэтому сравнение честное.
 */
function methodsChart(
  concepts: AxisConcept[],
  total: number,
  prefix: string,
  charts: ChartOptions,
  ids: HintIds,
): string {
  // Радар держит все методы оси — из реестра, а не только те, что нашлись в
  // связях карточки: иначе на бедной карточке диаграмма сходится к трём
  // вершинам (решение пользователя 02.12.2026; правило 10 стандарта «Вх²»).
  const views = methodViews(concepts);
  const supported = views.filter((c) => c.sources.size > 0);
  const ring = donutSvg({
    prefix,
    key: "methods",
    segments: conceptSegments(supported, total),
    thickness: 17,
    gap: 2.5,
    // В центре кольца — сколько методов подтверждено источниками, из скольких
    // есть в оси: кольцо показывает доли, а состав оси виден в радаре.
    centerText: `${supported.length} из ${views.length}`,
    label: `Методы формообразования: ${supported.length} из ${views.length} методов`,
  });
  const axes = views.map((c): RadarAxis => ({
    key: conceptKey(c),
    value: c.sources.size,
    title: methodTitle(c, total),
    color: c.color,
    objected: c.objections.size > 0,
  }));
  const radar = radarSvg({
    // Радар берёт все понятия оси, включая те, у которых нет положительной
    // поддержки: категория с нулём — тоже категория, и прятать её нельзя
    // (решение пользователя 29.11.2026).
    axes,
    // Шкала «лидер» по умолчанию: самый большой лепесток доходит до внешнего
    // кольца (решение пользователя 29.11.2026) — иначе профиль мелкий.
    max: charts.scale === "share" ? total : Math.max(...views.map((c) => c.sources.size), 1),
    label: `Методы формообразования: ${views.length} методов оси, ${
      supported.length
    } с поддержкой`,
  });
  const spots = radarNodeSpots(axes);
  const entries = views.map((concept, index) => ({ concept, spot: spots[index] }));
  // Ось методов — десять вершин: подписи у вершин не помещаются, идут
  // рельсами по сторонам схемы (см. `denseRadarStage`).
  const stage = denseRadarStage(radar, entries, total, ids);
  const legend = `<ul class="style-legend">${
    supported.map((c) => legendHtml(c, total, "form_method", ids)).join("")
  }</ul>`;
  return `<section class="style-chart" data-axis="form_method"><h3 class="style-chart-title">${
    e(AXIS_SHORT.form_method)
  }</h3><div class="style-chart-body"><div class="style-chart-figure">${ring}` +
    `${stage}</div>${legend}</div>${
    objectionRows(concepts, "form_method", ids)
  }</section>`;
}

/** Микро-чип признака: знак и короткое название, цвет — цвет слоя. */
function traitChip(concept: AxisConcept, layer: TraitLayer, axis: ConceptAxis, ids: HintIds): string {
  return `<li class="style-trait-chip" data-chart-key="layer-${e(layer.key)}" style="--concept-color:${
    layer.color
  }">${conceptMark(concept.link, axis, 14, false)}<a class="style-trait-link" href="${
    e(entityPath(concept.link.other_slug))
  }"${conceptHintAttrs(concept.link.other_id, axis, ids("trait"))}>${e(concept.link.other_title)}</a>${
    objectionMark(concept)
  }</li>`;
}

/**
 * Ярус 2 — кольцо признаков по пяти физическим слоям здания: доля сектора —
 * число найденных признаков в слое. Девять тонких равных долек в круге
 * нечитаемы, слои читаются сразу.
 *
 * В радарном варианте слои становятся лучами: длина луча — доля признаков
 * слоя, те же числа, что и у секторов кольца.
 *
 * Слои показываются все, включая пустые: пустой слой — тоже категория оси.
 * Когда пустые слои прятали, радар сходился к одной оси и ломался: сетка
 * вырождалась в точку, профиль — в отрезок (решение пользователя
 * 29.11.2026: «не прятать категории с 0%»).
 */
function traitsChart(
  concepts: AxisConcept[],
  prefix: string,
  charts: ChartOptions,
  ids: HintIds,
): string {
  const supported = concepts.filter((c) => c.sources.size > 0);
  const groups = new Map<string, { layer: TraitLayer; concepts: AxisConcept[] }>();
  // В слое собираются все признаки оси, в том числе те, у которых нет
  // положительной поддержки: узел радара показывает признаки слоя целиком
  // (решение пользователя 29.11.2026 — ограничения «первые три и ещё
  // сколько-то» больше нет).
  for (const concept of concepts) {
    const layer = traitLayerOf(concept.link.other_id);
    const group = groups.get(layer.key) ?? { layer, concepts: [] };
    group.concepts.push(concept);
    groups.set(layer.key, group);
  }
  // Пять физических слоёв — всегда; «Прочие признаки» — только если в них
  // что-то есть (иначе это пустая категория, а не категория).
  const other = groups.has(OTHER_TRAITS_LAYER.key) ? [OTHER_TRAITS_LAYER] : [];
  const order = [...TRAIT_LAYERS, ...other];
  const allOf = (layer: TraitLayer): AxisConcept[] => groups.get(layer.key)?.concepts ?? [];
  // Счётчик слоя — число признаков с положительной поддержкой: это и есть
  // длина луча, и он же виден в узле.
  const countOf = (layer: TraitLayer): number =>
    allOf(layer).filter((c) => c.sources.size > 0).length;
  const layerTitle = (layer: TraitLayer, count: number): string =>
    `${layer.fullTitle} — ${count} ${plural(count, "признак", "признака", "признаков")}`;
  const segments: ChartSegment[] = order.filter((layer) => countOf(layer) > 0).map((layer) => {
    const count = countOf(layer);
    return {
      key: `layer-${layer.key}`,
      value: count,
      title: layerTitle(layer, count),
      color: layer.color,
    };
  });
  const ring = donutSvg({
    prefix,
    key: "traits",
    segments,
    thickness: 17,
    gap: 2.5,
    centerText: `${supported.length} призм.`,
    label: `Морфологические признаки: ${supported.length} признаков в ${
      order.length
    } слоях`,
  });
  const axes = order.map((layer): RadarAxis => {
    const count = countOf(layer);
    return {
      key: `layer-${layer.key}`,
      value: count,
      title: layerTitle(layer, count),
      color: layer.color,
    };
  });
  const radar = radarSvg({
    axes,
    max: charts.scale === "share"
      ? supported.length
      : Math.max(...order.map(countOf), 1),
    label: `Морфологические признаки: ${supported.length} признаков в ${order.length} слоях`,
  });
  const spots = radarNodeSpots(axes);
  const nodes = order.map((layer, index) =>
    traitNode(layer, countOf(layer), allOf(layer), spots[index], "morphological_trait", ids)
  ).join("");
  const layers = `<ul class="style-layers">${
    order.map((layer) => {
      const count = countOf(layer);
      return `<li class="style-layer-item" data-chart-key="layer-${e(layer.key)}" style="--concept-color:${
        layer.color
      }"><span class="style-layer-dot"></span><span class="style-layer-name">${
        e(layer.title)
      }</span><span class="style-layer-count">${count}</span></li>`;
    }).join("")
  }</ul>`;
  return `<section class="style-chart style-chart-traits" data-axis="morphological_trait"><h3 class="style-chart-title">${
    e(AXIS_SHORT.morphological_trait)
  }</h3>${layers}<div class="style-chart-body"><div class="style-chart-figure">${ring}` +
    `<div class="style-radar-stage">${radar}${nodes}</div></div><ul class="style-traits">${
      order.flatMap((layer) =>
        allOf(layer).filter((c) => c.sources.size > 0).map((c) =>
          traitChip(c, layer, "morphological_trait", ids)
        )
      ).join("")
    }</ul></div>${
    objectionRows(concepts, "morphological_trait", ids)
  }</section>`;
}

/**
 * Переключатель вида диаграммы — в заголовке виджета, рядом с шевроном профиля.
 *
 * Два радиопереключателя с подписями-пиктограммами: состояние переключает
 * сам CSS (`:has()`), поэтому переключатель работает и без JavaScript — гость
 * тоже может выбрать схему (Р-65, Р-69). Идентификаторы и имя группы — от
 * префикса экземпляра, два виджета на странице не конфликтуют (С3).
 *
 * Радар стоит первым и отмечен по умолчанию: решение пользователя
 * 29.11.2026 («радар основной выбор, кольца вторичный»).
 */
function chartSwitchHtml(prefix: string, current: "rings" | "radar"): string {
  const options: { value: "rings" | "radar"; label: string }[] = [
    { value: "radar", label: "Схема: радарная" },
    { value: "rings", label: "Схема: кольцевые секторы" },
  ];
  return `<div class="style-chart-switch" role="group" aria-label="Вид диаграммы">${
    options.map((option) =>
      `<input class="style-chart-choice" type="radio" id="${e(prefix)}-chart-${
        option.value
      }" name="${e(prefix)}-chart" data-style-chart="${option.value}" aria-label="${
        e(option.label)
      }"${current === option.value ? " checked" : ""}>` +
      `<label for="${e(prefix)}-chart-${option.value}" title="${e(option.label)}">${
        option.value === "rings" ? chartRingIconSvg() : chartRadarIconSvg()
      }</label>`
    ).join("")
  }</div>`;
}

/**
 * Вид диаграмм в сводке.
 *
 * `style` — радарные схемы (по умолчанию, решение пользователя 29.11.2026:
 * «радар основной выбор, кольца вторичный») или кольцевые секторы.
 *
 * `scale` — как радар переносит значение на луч: `leader` (по умолчанию) —
 * доля от лидера оси, самый большой лепесток доходит до максимума диаграммы;
 * `share` — доля от 100% оси (честно, но профиль лидера занимает лишь часть
 * круга и детали не видны).
 */
export interface ChartOptions {
  style?: "rings" | "radar";
  scale?: "share" | "leader";
}

/**
 * Итог компактной сводки: разметка и признак «диаграммы есть».
 *
 * Второе нужно переключателю вида диаграммы: он появляется в заголовке
 * только когда в сводке есть чем переключаться.
 */
interface CompactSummary {
  /** Разметка сводки; пустая — осей нет. */
  html: string;
  /** Есть ли ярус 2 с диаграммами. */
  hasDiagrams: boolean;
}

/**
 * Компактная сводка (режим 1, Р2) — двухъярусная графическая:
 *
 *  - ярус 1: эпоха плашками, направление — плашками с долями;
 *  - ярус 2: кольцо методов (честные доли 100%) и кольцо признаков (по пяти
 *    физическим слоям здания).
 *
 * Кольца — чистый серверный SVG (общий хелпер `widgetCharts.ts`): гость без
 * JavaScript видит их целиком (Р-65, Р-69). Префикс экземпляра в идентифика-
 * торах паттернов — два виджета на одной странице не конфликтуют (С3).
 *
 * `charts` переключает вид диаграммы: `radar` (по умолчанию) — радарные
 * схемы, `rings` — кольцевые секторы. Обе ветки берут одни и те же доли,
 * поэтому варианты можно сравнивать на одних и тех же данных.
 */
function compactSummary(links: Relation[], prefix: string, charts: ChartOptions = {}): CompactSummary {
  const axes = axisSummaries(links);
  const ids = hintIds(prefix);
  const sources = new Set<number>();
  let relations = 0;
  for (const link of links) {
    if (link.role === "classification_negation") continue;
    relations++;
    for (const q of link.citations) sources.add(q.source_entity_id);
  }
  const tier1: string[] = [];
  const tier2: string[] = [];
  let axesFilled = 0;

  const epochs = ranked(axes.get("art_epochs")!);
  if (epochs.length) {
    axesFilled++;
    const total = axes.get("art_epochs")!.total;
    tier1.push(
      `<section class="style-tier1-item" data-axis="art_epochs"><h3 class="style-tier1-title">${
        e(AXIS_SHORT.art_epochs)
      }</h3><div class="style-tier1-body"><div class="style-plates">${
        epochs.map((c) => plateHtml(c, total, "art_epochs", ids)).join("")
      }</div></div></section>`,
    );
  }

  const styles = ranked(axes.get("art_styles")!);
  if (styles.length) {
    axesFilled++;
    tier1.push(stylesRow(styles, axes.get("art_styles")!.total, ids));
  }

  const methods = ranked(axes.get("form_method")!);
  if (methods.length) {
    axesFilled++;
    tier2.push(methodsChart(methods, axes.get("form_method")!.total, prefix, charts, ids));
  }

  const traits = ranked(axes.get("morphological_trait")!);
  if (traits.length) {
    axesFilled++;
    tier2.push(traitsChart(traits, prefix, charts, ids));
  }

  if (!tier1.length && !tier2.length) return { html: "", hasDiagrams: false };
  const foot = `<div class="style-summary-foot"><span class="style-counter">Источники: ${
    sources.size
  }</span><span class="style-counter">Связи: ${relations}</span><span class="style-counter">Оси: ${
    axesFilled
  }</span><button type="button" class="style-research" data-style-research>Исследовать</button></div>`;
  const tiers = [
    tier1.length ? `<div class="style-tier1">${tier1.join("")}</div>` : "",
    tier2.length ? `<div class="style-tier2">${tier2.join("")}</div>` : "",
  ].join("");
  return {
    html: `<div class="style-summary">${tiers}${foot}</div>`,
    hasDiagrams: tier2.length > 0,
  };
}

export function styleAnalysis(card: Readonly<PublicCard>, design?: string | null): string {
  return styleAttributionWidgetHtml(
    card.relation_sets?.find((set) => set.code === "style_solutions"),
    design,
    card.id,
  );
}
function anchor(slug: string, title: string): string {
  return `<a href="${e(entityPath(slug))}">${e(title)}</a>`;
}

type Witnesses = Map<number, {link: Relation; citations: Citation[]}>;
function addWitness(witnesses: Witnesses, link: Relation, citation: Citation) {
  const entry = witnesses.get(link.id) ?? {link, citations: []};
  entry.citations.push(citation);
  witnesses.set(link.id, entry);
}

/**
 * Адрес строки профиля (Р15): связь, фаза и часть объекта. По нему подсказка
 * получает ровно те свидетельства, что показывает полный вид: без фазы и зоны
 * плашка «1923 · фасад» тянула бы цитату про «1960 · крыша».
 */
interface RowAddress {
  linkId: number;
  phase: string;
  zone: string;
}

/**
 * Свидетельства строки: связи того же понятия с той же ролью, фазой и зоной.
 * Профиль и подсказка считают их этим одним способом — иначе плашка и полный
 * вид показывали бы разное.
 *
 * Отрицание своё: у него своя плашка и свой счётчик источников, поэтому
 * берутся все отрицания того же понятия, а не только по фазе и зоне.
 */
function rowWitnesses(links: Relation[], address: RowAddress): Witnesses {
  const witnesses: Witnesses = new Map();
  const wanted = links.find((l) => Number(l.id) === address.linkId);
  if (!wanted) return witnesses;
  const negation = wanted.role === "classification_negation";
  for (const link of links) {
    if (Number(link.other_id) !== Number(wanted.other_id)) continue;
    if (link.other_type_code !== wanted.other_type_code) continue;
    if (negation) {
      if (link.role !== "classification_negation") continue;
      for (const q of link.citations) addWitness(witnesses, link, q);
      continue;
    }
    if (link.role === "classification_negation") continue;
    if (link.role_id !== wanted.role_id) continue;
    for (const q of link.citations) {
      if ((q.phase ?? "") !== address.phase) continue;
      if ((q.zone ?? "") !== address.zone) continue;
      addWitness(witnesses, link, q);
    }
  }
  return witnesses;
}

/**
 * Свидетельства понятия в компактной сводке: все связи этого понятия по этой
 * оси — с ролями, обоснованиями и цитатами.
 *
 * Плашка сводки показывает понятие сразу: без фазы и части объекта, поэтому
 * и связи здесь — все, а не одна строка профиля. Отрицание — среди них, со
 * своей ролью и своим обоснованием: штриховка на плашке без причины была бы
 * немой (Р2.5).
 */
function conceptWitnesses(links: Relation[], conceptId: number, axis: ConceptAxis): Witnesses {
  const witnesses: Witnesses = new Map();
  for (const link of links) {
    if (Number(link.other_id) !== conceptId) continue;
    if (link.other_type_code !== axis) continue;
    for (const q of link.citations) addWitness(witnesses, link, q);
  }
  return witnesses;
}

function witnessPopup(witnesses: Witnesses, id?: string): string {
  const items = [...witnesses.values()].map(({link, citations}) => {
    const heading = [link.role_title, link.other_title].filter(Boolean).map(e).join(" — ");
    const evidence = citations.map(q => {
      const context = [q.locator, q.phase, q.zone].filter(Boolean).map(e).join(" · ");
      const source = q.source_title ? anchor(q.source_slug, q.source_title) : "";
      return `<span class="hint-evidence">${source}${context ? " · " + context : ""}${q.quote ? `<span>«${e(q.quote)}»</span>` : ""}</span>`;
    }).join("");
    return `<span class="hint-relation"><b>${heading}</b>${link.justification ? `<span>${e(link.justification)}</span>` : ""}${evidence}</span>`;
  }).join("");
  return `<small class="witness-popup" role="tooltip"${id ? ` id="${id}"` : ""}>${items}</small>`;
}

/**
 * Признаки адреса строки: по ним приходит подсказка (Р22). Адрес — связь,
 * фаза и часть объекта; без них плашка потянула бы чужое свидетельство.
 */
function hintAttrs(address: RowAddress, hintId: string): string {
  return ` data-style-hint="${e(String(address.linkId))}" data-style-phase="${e(address.phase)}" data-style-zone="${
    e(address.zone)
  }" data-style-hint-id="${e(hintId)}"`;
}

/**
 * Профиль — раскрытый режим (Р3).
 *
 * `hints` решает, где живут свидетельства: в первичном HTML их нет (Р22),
 * строка несёт адрес связи, и подсказка приходит по требованию; в поп-апе
 * подсказки вставлены сразу — там вес разметки не важен.
 */
function profile(links: Relation[], hints: boolean, prefix: string): string {
  let rowNumber = 0;
  const profileOrder = ["art_epochs", "art_styles", "form_method", "morphological_trait"] as const;
  return profileOrder.map(axis => {
    const title = AXES[axis];
    const defaultRole = axis === "art_epochs" || axis === "art_styles"
      ? "classification_membership" : "classification_trait";
    const objections = new Map<number, {link: Relation; sources: Set<number>; contexts: Set<string>; address: RowAddress}>();
    function objectionLabel(note: NonNullable<ReturnType<typeof objections.get>>, showConcept = false): string {
      const context = [...note.contexts].map(e).join("; ");
      const id = `score-hint-${e(prefix)}-${++rowNumber}`;
      const concept = showConcept ? conceptLink(note.link, axis) + " · " : "";
      const described = hints
        ? ` aria-describedby="${id}"`
        : hintAttrs(note.address, id);
      const witnesses = rowWitnesses(links, note.address);
      return `<span class="style-objection" tabindex="0"${described}>${concept}Оспаривается: ${note.sources.size} ист.${
        context ? " · " + context : ""
      }${hints ? witnessPopup(witnesses, id) : ""}</span>`;
    }
    const groups = new Map<
      string,
      {
        label: string;
        isDefault: boolean;
        concepts: Map<number, { link: Relation; sources: Set<number>; address: RowAddress }>;
      }
    >();
    for (const link of links.filter((l) => l.other_type_code === axis)) {
      for (const citation of link.citations) {
        if (link.role === "classification_negation") {
          const note = objections.get(link.other_id) ?? {
            link,
            sources: new Set<number>(),
            contexts: new Set<string>(),
            address: {linkId: Number(link.id), phase: "", zone: ""} as RowAddress,
          };
          note.sources.add(citation.source_entity_id);
          const context = [citation.phase, citation.zone].filter(Boolean).join(" · ");
          if (context) note.contexts.add(context);
          objections.set(link.other_id, note);
          continue;
        }
        const key = JSON.stringify([link.role_id, citation.phase || "", citation.zone || ""]);
        const group = groups.get(key) ??
          {
            isDefault: link.role === defaultRole && !citation.phase && !citation.zone,
            label: [link.role_title, citation.phase, citation.zone].filter(Boolean).join(" · "),
            concepts: new Map(),
          };
        groups.set(key, group);
        const concept = group.concepts.get(link.other_id) ??
          {
            link,
            sources: new Set<number>(),
            address: {
              linkId: Number(link.id),
              phase: citation.phase ?? "",
              zone: citation.zone ?? "",
            } as RowAddress,
          };
        concept.sources.add(citation.source_entity_id);
        group.concepts.set(link.other_id, concept);
      }
    }
    // Put unlabelled scores first so they cannot appear under a preceding group heading.
    const ordered = [...groups.values()].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    const body = ordered.map((group) => {
      const concepts = [...group.concepts.values()].sort((a, b) =>
        b.sources.size - a.sources.size ||
        a.link.other_title.localeCompare(b.link.other_title, "ru")
      );
      const total = concepts.reduce((sum, c) => sum + c.sources.size, 0);
      const heading = group.isDefault ? "" : `<h4>${e(group.label)}</h4>`;
      return heading + concepts.map((c) => {
        const percent = (100 * c.sources.size / total).toLocaleString("ru", {
          maximumFractionDigits: 1,
        });
        const hintId = `score-hint-${e(prefix)}-${++rowNumber}`;
        const note = c.link.role === defaultRole ? objections.get(c.link.other_id) : undefined;
        if (note) objections.delete(c.link.other_id);
        const support = note ? `За: ${c.sources.size} ист. (${percent}%)` : `${percent}%`;
        const described = hints
          ? ` aria-describedby="${hintId}"`
          : hintAttrs(c.address, hintId);
        const witnesses = rowWitnesses(links, c.address);
        // Фокус с клавиатуры — на проценте поддержки, а не на строке (Р19).
        return `<div class="style-score" style="--score-share:${100 * c.sources.size / total}%">${
          conceptLink(c.link, axis)
        } <strong tabindex="0"${described}>${support}</strong><meter aria-label="${
          e(c.link.other_title)
        }" min="0" max="${total}" value="${c.sources.size}"></meter>${
          hints ? witnessPopup(witnesses, hintId) : ""
        }</div>` +
          (note ? `<div class="style-counterbar">${objectionLabel(note)}</div>` : "");
      }).join("");
    }).join("");
    const negativeRows = [...objections.values()].map(note =>
      `<div class="style-counterbar style-negative">${objectionLabel(note, true)}</div>`
    ).join("");
    return `<section data-axis="${axis}"><h3>${e(title)}</h3>${
      (body + negativeRows) || '<p class="hint">Нет оценки</p>'
    }</section>`;
  }).join("");
}

function evidence(set: PublicRelationSet): string {
  const sources = new Map<number, { source: Citation; items: string[] }>();
  for (const link of set.links) {
    for (const q of link.citations) {
      const group = sources.get(q.source_entity_id) ?? { source: q, items: [] };
      const values: Record<string, string> = {
        concept: conceptLink(link, axisOf(link)),
        relation: e(link.role_title),
        rationale: e(link.justification),
        quote: q.quote ? `<blockquote>${e(q.quote)}</blockquote>` : "",
        phase: e(q.phase),
        zone: e(q.zone),
      };
      const fields = set.fields.filter((f) => values[f.slot]).map((f) =>
        `<dt>${e(f.title)}</dt><dd>${values[f.slot]}</dd>`
      ).join("");
      group.items.push(
        `<li data-relation-id="${e(link.id)}"><dl>${fields}</dl>${
          q.locator ? `<small>${e(q.locator)}</small>` : ""
        }</li>`,
      );
      sources.set(q.source_entity_id, group);
    }
  }
  const sections = Array.from(
    sources.values(),
    ({ source, items }) =>
      `<section><h3>${anchor(source.source_slug, source.source_title)}</h3><ul>${
        items.join("")
      }</ul></section>`,
  ).join("");
  const uncited = set.links.filter((l) => !l.citations.length).map((l) =>
    `<li>${anchor(l.other_slug, l.other_title)} · ${e(l.role_title)}<p>${
      e(l.justification)
    }</p></li>`
  ).join("");
  return (sections || '<p class="hint">Источники пока отсутствуют.</p>') +
    (uncited ? `<h3>Связи без доступного источника</h3><ul>${uncited}</ul>` : "");
}

/** Части полного вида: профиль, близкие объекты, источники. */
const PARTS = ["profile", "similar", "sources"] as const;
type Part = (typeof PARTS)[number];

/** Переключатели вкладок: связь по признаку, а не по позиции (Р20). */
function tabInputs(prefix: string): string {
  const labels: [string, Part][] = [
    ["Профиль", "profile"],
    ["Близкие объекты", "similar"],
    ["Источники", "sources"],
  ];
  return labels.map(([label, part], i) =>
    `<input class="style-choice" type="radio" id="${e(prefix)}-${i}" name="${e(prefix)}" data-style-tab="${part}"${
      i === 0 ? " checked" : ""
    }><label for="${e(prefix)}-${i}">${label}</label>`
  ).join("");
}

/** Панели вкладок — каждая с признаком своей части. */
function tabPanes(parts: Record<Part, string>): string {
  return PARTS.map((part) => `<div class="style-pane" data-style-pane="${part}">${parts[part]}</div>`).join("");
}

/** Близкие объекты — общие понятия с одинаковой ролью. */
function similarObjects(set: PublicRelationSet): string {
  const titles = new Map(set.links.map((l) => [String(l.other_id), l.other_title]));
  const byId = new Map(set.links.map((l) => [String(l.other_id), l]));
  const matches = (set.similar ?? []).map((obj) =>
    `<li>${anchor(obj.slug, obj.title)}<p>${
      obj.concepts.map((id) => {
        const link = byId.get(String(id));
        const title = e(titles.get(String(id)));
        const mark = link ? conceptMark(link, axisOf(link)) : "";
        return mark ? `${mark} ${title}` : title;
      }).join(" · ")
    }</p></li>`
  ).join("");
  return matches
    ? `<p>По числу общих понятий с одинаковой ролью. Отрицания исключены.</p><ol>${matches}</ol>`
    : '<p class="hint">Объектов с общими атрибуциями пока нет.</p>';
}

/**
 * Счётчик экземпляров: у каждого вызова рендера свой префикс (Р13).
 * Два экземпляра одного набора на странице получают разные идентификаторы,
 * иначе вкладки попали бы в одну радиогруппу.
 */
let instanceCounter = 0;

function instancePrefix(kind: string, setId: string): string {
  return `${kind}-${e(setId)}-${++instanceCounter}`;
}

export function styleAttributionWidgetHtml(
  set: PublicRelationSet | undefined,
  design?: string | null,
  uid?: number | null,
  charts: ChartOptions = {},
): string {
  if (!set) return "";
  // Режим 1 — компактный по умолчанию; «expanded» в макете открывает профиль (Р6).
  const expanded = design === "expanded";
  const prefix = instancePrefix("style", set.id);
  // Профиль — раскрываемый блок; его адрес знает и кнопка в заголовке, и клиент.
  const profileId = `${prefix}-profile`;
  const head = `<details open class="parameter-set-relations style-analysis rel-box widget-chrome" data-parameter-set="${
    e(set.id)
  }" data-style-mode="${expanded ? "expanded" : "compact"}" data-chart-style="${
    charts.style ?? "radar"
  }" data-style-instance="${e(prefix)}"${
    uid ? ` data-style-uid="${uid}"` : ""
  }>${widgetHead({ title: set.title, level: 2, profileId: set.links.length ? profileId : null })}`;
  if (!set.links.length) {
    return head + '<p class="hint">Опубликованных связей пока нет.</p></details>';
  }
  // Профиль — раскрытый режим (Р3): в потоке карточки, по кнопке или сразу,
  // если так задан макетом (Р6). Переход без перезагрузки (Р5). Свидетельства
  // строк в первичном HTML не лежат — они приходят по требованию (Р22);
  // вкладки «Близкие объекты» и «Источники» тоже подгружаются по требованию.
  // Родная подпись профиля — запасной путь гостю без JavaScript: клиент прячет
  // её и оставляет управление в заголовке (общее правило «Вх²»).
  const profileBlock = `<details class="style-profile" id="${e(profileId)}" data-widget-profile${
    expanded ? " open" : ""
  }><summary class="style-profile-toggle"><span class="style-when-closed">Развернуть профиль</span><span class="style-when-open">Свернуть профиль</span></summary><fieldset class="style-tabs"><legend>Стилистический анализ</legend>${
    tabInputs(prefix)
  }${
    tabPanes({
      profile: profile(set.links, false, prefix),
      similar: "",
      sources: "",
    })
  }</fieldset></details>`;
  const summary = compactSummary(set.links, prefix, charts);
  return head + (summary.hasDiagrams ? chartSwitchHtml(prefix, charts.style ?? "radar") : "") +
    summary.html + profileBlock + "</details>";
}

/**
 * Полный вид для поп-апа и для подгрузки вкладок (Р22, Р4): профиль со
 * свидетельствами, близкие объекты и источники. Префикс вкладок свой — в
 * документе уже есть вкладки карточки (Р13).
 */
export function styleAnalysisPopupHtml(set: PublicRelationSet): string {
  const prefix = instancePrefix("style-popup", set.id);
  // Корень поп-апа — с классом виджета: оформление карточки действует и здесь (Р23).
  return `<fieldset class="style-tabs style-tabs-popup style-analysis" data-style-instance="${e(prefix)}"><legend>Стилистический анализ</legend>${
    tabInputs(prefix)
  }${
    tabPanes({
      profile: profile(set.links, true, prefix),
      similar: similarObjects(set),
      sources: evidence(set),
    })
  }</fieldset>`;
}

/**
 * Свидетельства строки профиля — для подсказки, которая приходит по требованию
 * (Р22). Берутся ровно те связи, из которых получена оценка строки: то же
 * понятие, та же роль, та же фаза и часть объекта. Поэтому плашка «1923 · фасад»
 * не потянула бы цитату про «1960 · крыша».
 *
 * Идентификаторы сравниваются числами: драйвер отдаёт `bigint` строкой, и
 * строгое сравнение со строкой запроса искало бы связь впустую.
 */
export function styleAnalysisHintHtml(
  set: PublicRelationSet,
  linkId: number,
  phase = "",
  zone = "",
): string {
  const wanted = Number(linkId);
  if (!Number.isFinite(wanted)) return "";
  const witnesses = rowWitnesses(set.links, {linkId: wanted, phase: phase ?? "", zone: zone ?? ""});
  if (!witnesses.size) return "";
  return witnessPopup(witnesses);
}

/**
 * Свидетельства понятия компактной сводки — для подсказки, которая приходит
 * по требованию (Р22). Адрес — понятие и его ось: плашка сводки показывает
 * понятие сразу, без фазы и части объекта, поэтому и связи — все.
 *
 * Ось проверяется: адрес приходит от клиента, и чужая ось не должна
 * выдавать чужие свидетельства.
 */
export function styleAnalysisConceptHintHtml(
  set: PublicRelationSet,
  conceptId: number,
  axis: string,
): string {
  const wanted = Number(conceptId);
  if (!Number.isFinite(wanted)) return "";
  if (!(AXIS_ORDER as readonly string[]).includes(axis)) return "";
  const witnesses = conceptWitnesses(set.links, wanted, axis as ConceptAxis);
  if (!witnesses.size) return "";
  return witnessPopup(witnesses);
}
