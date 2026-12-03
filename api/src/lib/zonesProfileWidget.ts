/**
 * Виджет «Профили площадей» — стандарт «Вх²».
 *
 * Предмет: как зрелищное здание делит площадь между местом действия,
 * зрителями, исполнителями, производством и управлением. Профиль типа
 * строится по документам заказчиков (реестр ниже — редакционные данные), а
 * площади читаются из площадных программ записей по их UID: общий слой
 * `areaProfiles.ts`, теми же средствами, что и карточка.
 *
 * Режимы (стандарт «Вх²» § 1):
 *  · 0 — нет данных: у записи нет площадной программы либо она не в реестре —
 *    виджет молчит, слот освобождает место;
 *  · 1 — компактный: сводка «профиль типа против этой записи» с долями семи
 *    зон и ключевыми числами;
 *  · 2 — раскрытый: диаграмма профиля и таблица отклонений в потоке карточки;
 *  · 3 — поп-ап: полный вид — четыре части прежней страницы модели:
 *    «Профиль», «Типы», «Площадь и зрители», «Программа по числу мест».
 *
 * Тип здания («театр», «стадион») — редакционная классификация: в базе её
 * нет, и заводить её там нечем (правило 14 «Модель данных не расширяется по
 * инициативе исполнителя»). Поэтому тип записи определяется реестром.
 */
import { escapeHtml as e } from "./site.ts";
import { widgetHead } from "./widgetChrome.ts";
import {
  AREA_AXES,
  AREA_AXIS_SHORT,
  AREA_AXIS_TITLES,
  profileFromRows,
  type AreaProfile,
  type ProgramRow,
} from "./areaProfiles.ts";
import type { PublicCard } from "./publicCard.ts";

// ── Реестр: типы, документы, объекты графика ───────────────────────────────

/** Тип здания: профиль типа строится по документам этого типа. */
export interface ZoneType {
  id: string;
  name: string;
  /** Цвет типа в легенде и на графике «Площадь и зрители». */
  color: string;
}

/** Документ заказчика: по нему построена часть профиля типа. */
export interface ZoneDocument {
  /** Запись с площадной программой. */
  entity: number;
  name: string;
  type: string;
  /** Документ, из которого взяты площади. */
  doc: string;
  /** Документ входит в профиль типа; иначе — только пример. */
  inType: boolean;
  /** Мест в зале — по документу. */
  seats: number;
  note: string;
}

/** Объект на графике «Площадь и зрители». */
export interface ZonePoint {
  entity: number;
  name: string;
  type: string;
  /** Откуда площадь: «program» — программа без стоянок, «gross» — общая площадь. */
  area: "program" | "gross";
  seats: number;
  note: string;
  /** Построенное здание — против документа заказчика. */
  built: boolean;
}

export const ZONE_TYPES: readonly ZoneType[] = [
  { id: "theatre", name: "Театр", color: "#A9381F" },
  { id: "concert", name: "Концертный зал", color: "#2F5D9E" },
  { id: "stadium", name: "Стадион", color: "#8A6414" },
  { id: "arena", name: "Крытая арена", color: "#3B6D11" },
  { id: "screen", name: "Экран", color: "#6B4C9A" },
];

export const ZONE_DOCUMENTS: readonly ZoneDocument[] = [
  {
    entity: 2083,
    name: "Комише-опер, Берлин",
    type: "theatre",
    doc: "конкурсное задание 2020",
    inType: true,
    seats: 1190,
    note: "зал и фойе в задании одной строкой; мест — 1 190 (по Википедии, в задании числа нет)",
  },
  {
    entity: 2479,
    name: "Конкурс на Тайбэйский центр исполнительских искусств",
    type: "theatre",
    doc: "конкурсное задание 2008",
    inType: true,
    seats: 3100,
    note: "таблица 3-2-2 задания: три зала — 1 500, 800 и 800 мест; аппаратные и склады залов одной строкой — «производство»; у многоформатного зала сцена в объёме зала",
  },
  {
    entity: 2668,
    name: "Норвежская национальная опера, Осло (программа 1999)",
    type: "theatre",
    doc: "предконкурсная программа, январь 1999 (Innst. S. 213, табл. 4.1)",
    inType: false,
    seats: 1800,
    note: "сравнительный профиль выборки, не норматив; группа A разбита по St.prp. nr. 48 (табл. 1.1); семь категорий — аналитическая группировка; мест по тексту 1 400 + 400",
  },
  {
    entity: 2087,
    name: "Концертный зал «Таутос намай», Вильнюс",
    type: "concert",
    doc: "конкурсное задание 2019",
    inType: true,
    seats: 2000,
    note: "по нижней границе диапазонов; место действия — эстрада, ниша органа, хоровой балкон и сцена Малого зала",
  },
  {
    entity: 2084,
    name: "Стадион «Яншпортпарк», Берлин",
    type: "stadium",
    doc: "конкурсное задание 2022",
    inType: true,
    seats: 20000,
    note: "поле с беговой дорожкой — расчёт по габаритам, в программе задания его нет",
  },
  {
    entity: 2082,
    name: "Национальный стадион, Рейкьявик",
    type: "stadium",
    doc: "предтендерная концепция 2017",
    inType: true,
    seats: 20000,
    note: "поле с полосой вокруг — по ведомости; места на трибунах — расчёт по размеру места",
  },
  {
    entity: 2194,
    name: "Pegula Ice Arena, Пенсильвания",
    type: "arena",
    doc: "программа требований 2010",
    inType: true,
    seats: 6000,
    note: "два ледовых поля — место действия",
  },
  {
    entity: 2656,
    name: "Оперный театр Liceu Mar, Барселона",
    type: "theatre",
    doc: "техническое задание 2025 (ред. 17.10.2025)",
    inType: true,
    seats: 950,
    note: "таблица 5.11 задания: 12 групп полезной площади без коммуникаций (20%); прочие и технические — «другие функции»; мест — 900–1000 по заданию, взято 950",
  },
  {
    entity: 2086,
    name: "Киноцентр «Камеримидж», Торунь",
    type: "screen",
    doc: "конкурсное задание 2021",
    inType: true,
    seats: 2050,
    note: "музей, выставки и образование — «другие функции»; киностудия — производство",
  },
];

export const ZONE_POINTS: readonly ZonePoint[] = [
  {
    entity: 2083,
    name: "Комише-опер",
    type: "theatre",
    area: "program",
    seats: 1190,
    note: "полезная и техническая площадь по заданию, без путей движения; мест — 1 190",
    built: false,
  },
  {
    entity: 2668,
    name: "Норвежская национальная опера, Осло (программа 1999)",
    type: "theatre",
    area: "program",
    seats: 1800,
    note: "полезная площадь 21 900 м² по программе января 1999 (предконкурсная, таблица 4.1); мест по тексту — 1 400 + 400",
    built: false,
  },
  {
    entity: 2087,
    name: "«Таутос намай», Вильнюс",
    type: "concert",
    area: "gross",
    seats: 2000,
    note: "общая площадь по заданию — полезная × 1,6, нижняя граница; мест — 1 500 + 500",
    built: false,
  },
  {
    entity: 2084,
    name: "«Яншпортпарк», Берлин",
    type: "stadium",
    area: "program",
    seats: 20000,
    note: "программа задания с путями движения и полем (поле — расчёт)",
    built: false,
  },
  {
    entity: 2082,
    name: "Национальный стадион, Рейкьявик",
    type: "stadium",
    area: "program",
    seats: 20000,
    note: "ведомость концепции с полем",
    built: false,
  },
  {
    entity: 2194,
    name: "Pegula Ice Arena",
    type: "arena",
    area: "program",
    seats: 6000,
    note: "программа требований с путями движения, два ледовых поля",
    built: false,
  },
  {
    entity: 2086,
    name: "«Камеримидж», Торунь",
    type: "screen",
    area: "program",
    seats: 2050,
    note: "программа задания без подземной стоянки; мест — 1 350 + 350 + 200 + 150",
    built: false,
  },
  {
    entity: 2656,
    name: "Liceu Mar, Барселона (конкурс 2025)",
    type: "theatre",
    area: "program",
    seats: 950,
    note: "полезная площадь по таблице 5.11 задания, без коммуникаций (с 20% — 7 746 м², общая — 8 985 м²); мест — 900–1000 по заданию, взято 950",
    built: false,
  },
  {
    entity: 2479,
    name: "Конкурс на Тайбэйский центр, 2008",
    type: "theatre",
    area: "program",
    seats: 3100,
    note: "таблица 3-2-2 задания без стоянок (итог 39 125 м², стоянки 9 050); мест — 1 500 + 800 + 800",
    built: false,
  },
  {
    entity: 43,
    name: "Тайбэйский центр, здание",
    type: "theatre",
    area: "gross",
    seats: 3100,
    note: "общая площадь 58 658 м² по городскому плану; мест — 1 500 + 800 + 800, три зала",
    built: true,
  },
  {
    entity: 49,
    name: "Театр Тайчжуна",
    type: "theatre",
    area: "gross",
    seats: 3014,
    note: "общая площадь 51 125 м² по публикации городских властей 2014; мест — 2 014 + 800 + 200",
    built: true,
  },
  {
    entity: 48,
    name: "Сфера, Лас-Вегас",
    type: "screen",
    area: "gross",
    seats: 17600,
    note: "площадь здания по Википедии (81 300 м²); сидячих мест — 17 600",
    built: true,
  },
];

/**
 * Нормы СП 309.1325800.2017 на одно место, м², уровни комфорта 3…1:
 * зал — табл. 3; зритель вне зала — табл. 1 (входная группа, гардероб,
 * санузлы) и табл. 2 (фойе, курительные, кладовая при фойе, буфет).
 * Ключ — номер зоны в AREA_AXES.
 */
export const SEAT_NORMS: Readonly<Record<string, Readonly<Record<number, [number, number]>>>> = {
  theatre: { 1: [0.8, 1.0], 2: [1.83, 3.1] },
  concert: { 1: [0.6, 1.2], 2: [1.83, 3.1] },
  screen: { 1: [0.6, 0.7], 2: [1.83, 3.1] },
};

/** Типы, у которых место действия задано правилами спорта, а не числом мест. */
const FIXED_AREA_TYPES = new Set(["stadium", "arena"]);

// ── Расчёт ──────────────────────────────────────────────────────────────────

/** Доли зон по площади, %. */
export function zoneShares(zones: readonly number[]): number[] {
  const total = zones.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return zones.map(() => 0);
  return zones.map((value) => (value / total) * 100);
}

/** Профиль типа: среднее по документам типа (не норматив). */
export interface TypeProfile {
  type: ZoneType;
  /** Доли семи зон типа, %. */
  shares: number[];
  /** Документы типа: их доли и отклонение от профиля, п. п. */
  docs: { doc: ZoneDocument; shares: number[]; delta: number[]; profile: AreaProfile | null }[];
}

/**
 * Профили типов по прочитанным программам.
 *
 * Документ без программы в профиль не входит: у него нет долей.
 */
export function typeProfiles(profiles: Map<number, AreaProfile>): TypeProfile[] {
  const result: TypeProfile[] = [];
  for (const type of ZONE_TYPES) {
    const docs = ZONE_DOCUMENTS.filter((doc) => doc.type === type.id && doc.inType);
    const withProfile = docs
      .map((doc) => ({ doc, profile: profiles.get(doc.entity) ?? null }))
      .filter((item): item is { doc: ZoneDocument; profile: AreaProfile } => item.profile !== null);
    if (!withProfile.length) continue;
    const shares = AREA_AXES.map((_, index) =>
      withProfile.reduce((sum, item) => sum + zoneShares(item.profile.zones)[index], 0) / withProfile.length,
    );
    result.push({
      type,
      shares,
      docs: withProfile.map((item) => {
        const docShares = zoneShares(item.profile.zones);
        return {
          doc: item.doc,
          shares: docShares,
          delta: docShares.map((value, index) => value - shares[index]),
          profile: item.profile,
        };
      }),
    });
  }
  return result;
}

/** Тип записи по реестру: у записи вне реестра типа нет. */
export function zoneTypeOf(entityId: number): ZoneType | undefined {
  const doc = ZONE_DOCUMENTS.find((item) => item.entity === entityId);
  if (doc) return ZONE_TYPES.find((type) => type.id === doc.type);
  const point = ZONE_POINTS.find((item) => item.entity === entityId);
  if (point) return ZONE_TYPES.find((type) => type.id === point.type);
  return undefined;
}

/** Площадь на одно место по документам типа: диапазон по зонам. */
// Определение диапазонов и их расчёт — ниже, вместе с калькулятором.

// ── Разметка ────────────────────────────────────────────────────────────────

/** Счётчик экземпляров: у каждого вызова рендера свой префикс (С3, Р13). */
let instanceCounter = 0;

function instancePrefix(kind: string, seed: string): string {
  return `${kind}-${e(seed).replace(/[^A-Za-z0-9_-]+/g, "-")}-${++instanceCounter}`;
}

/** Число в человеческом виде — так же, как её пишет карточка клиента. */
function num(value: number): string {
  return Math.round(value).toLocaleString("ru-RU");
}

/** Процент с одним знаком: 20,3. */
function pct(value: number): string {
  return (Math.round(value * 10) / 10).toLocaleString("ru-RU");
}

/** Знак отклонения в процентных пунктах: +1,4 / −2,1. */
function signed(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "±";
  return `${sign}${pct(Math.abs(rounded))}`;
}

// Диаграмма профиля: семь лучей, внешнее кольцо — 60 %.
const DIAGRAM_MAX = 60;
const DIAGRAM_R = 140;
const DIAGRAM_C = 170;
const DIAGRAM_W = 480;
const DIAGRAM_H = 380;

function diagramPoint(index: number, share: number): [number, number] {
  const angle = ((index * 360) / AREA_AXES.length - 90) * (Math.PI / 180);
  const radius = (Math.min(share, DIAGRAM_MAX) / DIAGRAM_MAX) * DIAGRAM_R;
  return [DIAGRAM_C + radius * Math.cos(angle), DIAGRAM_C + radius * Math.sin(angle)];
}

/** Слой диаграммы: контур профиля. */
interface DiagramLayer {
  shares: number[];
  color: string;
  dash?: boolean;
  label: string;
}

/** Диаграмма профилей: сетка колец и лучей, контуры профилей. */
function diagramSvg(layers: readonly DiagramLayer[], label: string): string {
  const parts: string[] = [];
  for (const value of [10, 20, 30, 40, 50, 60]) {
    const points = AREA_AXES.map((_, index) =>
      diagramPoint(index, value).map((n) => n.toFixed(1)).join(",")
    ).join(" ");
    parts.push(`<polygon class="zones-ring" points="${points}"/>`);
  }
  for (let index = 0; index < AREA_AXES.length; index++) {
    const [x, y] = diagramPoint(index, DIAGRAM_MAX);
    parts.push(
      `<line class="zones-spoke" x1="${DIAGRAM_C}" y1="${DIAGRAM_C}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`,
    );
  }
  for (const value of [20, 40]) {
    const [x, y] = diagramPoint(0, value);
    parts.push(`<text class="zones-scale" x="${(x + 5).toFixed(1)}" y="${(y + 11).toFixed(1)}">${value} %</text>`);
  }
  for (const layer of layers) {
    const points = AREA_AXES.map((_, index) =>
      diagramPoint(index, layer.shares[index]).map((n) => n.toFixed(1)).join(",")
    ).join(" ");
    parts.push(
      `<polygon class="zones-shape" points="${points}" fill="${e(layer.color)}" stroke="${e(layer.color)}"${
        layer.dash ? ' stroke-dasharray="5 4"' : ""
      }/>`,
    );
  }
  return `<svg class="zones-diagram" viewBox="-70 -20 ${DIAGRAM_W} ${DIAGRAM_H}" role="img" aria-label="${e(label)}">${
    parts.join("")
  }</svg>`;
}

/**
 * Подписи осей — отдельным блоком поверх диаграммы (правило 11 «Вх²»):
 * текст в SVG не переносится и обрезается по краю схемы.
 */
function diagramNodes(): string {
  return AREA_AXES.map((axis, index) => {
    const angle = ((index * 360) / AREA_AXES.length - 90) * (Math.PI / 180);
    const radius = DIAGRAM_R + 26;
    const dx = (radius * Math.cos(angle)) / DIAGRAM_W;
    const dy = (radius * Math.sin(angle)) / DIAGRAM_H;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const anchor = Math.abs(cos) < 0.2 ? "middle" : cos > 0 ? "start" : "end";
    const valign = sin < -0.55 ? "bottom" : sin > 0.55 ? "top" : "middle";
    return `<span class="zones-node" style="--dx:${dx.toFixed(4)};--dy:${dy.toFixed(4)}" data-anchor="${
      anchor
    }" data-valign="${valign}">${e(AREA_AXIS_SHORT[axis])}</span>`;
  }).join("");
}

/** Диаграмма с подписями осей. */
function diagram(layers: readonly DiagramLayer[], label: string): string {
  return `<div class="zones-stage">${diagramSvg(layers, label)}${diagramNodes()}</div>`;
}

/** Легенда диаграммы. */
function legend(layers: readonly DiagramLayer[]): string {
  return `<ul class="zones-legend">${
    layers.map((layer) =>
      `<li class="zones-legend-item"><span class="zones-legend-mark${
        layer.dash ? " is-dashed" : ""
      }" style="--layer-color:${e(layer.color)}"></span>${e(layer.label)}</li>`
    ).join("")
  }</ul>`;
}

/** Таблица долей: зона, доля профиля, доля записи, отклонение. */
function sharesTable(
  profileShares: readonly number[],
  entityShares: readonly number[] | null,
  entityZones: readonly number[] | null,
): string {
  const rows = AREA_AXES.map((axis, index) => {
    const cells = [
      `<td>${e(AREA_AXIS_TITLES[axis])}</td>`,
      `<td>${pct(profileShares[index])} %</td>`,
      entityShares
        ? `<td>${pct(entityShares[index])} %</td>`
        : `<td>—</td>`,
      entityShares
        ? `<td class="zones-delta">${signed(entityShares[index] - profileShares[index])}</td>`
        : `<td>—</td>`,
      entityZones ? `<td>${num(entityZones[index])} м²</td>` : `<td>—</td>`,
    ].join("");
    return `<tr>${cells}</tr>`;
  }).join("");
  return `<table class="zones-table"><caption class="sr-only">Доли площади по зонам, %</caption><thead><tr>
    <th scope="col">Часть здания</th><th scope="col">Профиль, %</th><th scope="col">Запись, %</th>
    <th scope="col">Разница, п. п.</th><th scope="col">Площадь, м²</th></tr></thead><tbody>${rows}</tbody></table>`;
}

// ── График «Площадь и зрители» ─────────────────────────────────────────────

interface ChartPoint {
  point: ZonePoint;
  area: number;
  color: string;
}

/** Площадь объекта: программа без стоянок или общая площадь здания. */
function pointArea(point: ZonePoint, profile: AreaProfile | undefined): number | null {
  if (!profile) return null;
  if (point.area === "gross") return profile.gross;
  return profile.total - profile.parking;
}

/** Строка таблицы под графиком: объект, площадь, места, площадь на место. */
export interface ChartRow {
  name: string;
  color: string;
  area: number;
  seats: number;
  perSeat: number;
  note: string;
}

/**
 * График «Площадь и зрители»: по горизонтали — площадь комплекса без
 * стоянок, по вертикали — число мест. Точки — здания, линии — типы: площадь
 * растёт с числом мест, у стадиона и арены линия начинается с поля.
 */
function areaSeatsChart(profiles: Map<number, AreaProfile>): { svg: string; rows: ChartRow[]; legend: string[] } {
  const W = 560;
  const H = 460;
  const L = 62;
  const B = 44;
  const T = 12;
  const R = 16;
  const XM = 90000;
  const YM = 22000;
  const X = (area: number) => L + (area / XM) * (W - L - R);
  const Y = (seats: number) => H - B - (seats / YM) * (H - B - T);

  const points: ChartPoint[] = [];
  for (const point of ZONE_POINTS) {
    const area = pointArea(point, profiles.get(point.entity));
    if (area === null || area <= 0) continue;
    const type = ZONE_TYPES.find((item) => item.id === point.type);
    points.push({ point, area, color: type?.color ?? "#5A5047" });
  }

  const parts: string[] = [];
  for (let area = 0; area <= XM; area += 10000) {
    parts.push(
      `<line class="zones-chart-grid" x1="${X(area).toFixed(1)}" y1="${Y(0).toFixed(1)}" x2="${X(area).toFixed(1)}" y2="${Y(YM).toFixed(1)}"/>`,
      `<text class="zones-chart-tick" x="${X(area).toFixed(1)}" y="${(H - B + 16).toFixed(1)}" text-anchor="middle">${area / 1000}</text>`,
    );
  }
  for (let seats = 0; seats <= YM; seats += 5000) {
    parts.push(
      `<line class="zones-chart-grid" x1="${X(0).toFixed(1)}" y1="${Y(seats).toFixed(1)}" x2="${X(XM).toFixed(1)}" y2="${Y(seats).toFixed(1)}"/>`,
      `<text class="zones-chart-tick" x="${(L - 6).toFixed(1)}" y="${(Y(seats) + 4).toFixed(1)}" text-anchor="end">${num(seats)}</text>`,
    );
  }
  parts.push(
    `<text class="zones-chart-title" x="${((L + W - R) / 2).toFixed(1)}" y="${(H - 6).toFixed(1)}" text-anchor="middle">площадь комплекса без стоянок, тыс. м²</text>`,
    `<text class="zones-chart-title" transform="translate(14 ${((T + H - B) / 2).toFixed(1)}) rotate(-90)" text-anchor="middle">число мест</text>`,
  );

  // Линии типов: площадь = поле + м² на место × места.
  const typeLines: {
    name: string;
    color: string;
    lo: number;
    hi: number;
    field: number;
    mid: [number, number];
  }[] = [];
  for (const type of ZONE_TYPES) {
    const own = points.filter((item) => item.point.type === type.id);
    if (!own.length) continue;
    const docs = ZONE_DOCUMENTS.filter((doc) => doc.type === type.id && doc.inType);
    let field = 0;
    if (FIXED_AREA_TYPES.has(type.id)) {
      const fields = docs
        .map((doc) => profiles.get(doc.entity)?.zones[0] ?? 0)
        .filter((value) => value > 0);
      field = fields.length ? fields.reduce((sum, value) => sum + value, 0) / fields.length : 0;
    }
    const ks = own.map((item) => (item.area - field) / item.point.seats);
    const lo = Math.min(...ks);
    const hi = Math.max(...ks);
    const k = (lo + hi) / 2;
    const seats = Math.min(YM, (XM - field) / k);
    typeLines.push({
      name: type.name,
      color: type.color,
      lo,
      hi,
      field,
      mid: [X(field + k * seats), Y(seats)],
    });
  }

  for (const line of typeLines) {
    const end = (k: number): [number, number] => {
      const seats = Math.min(YM, (XM - line.field) / k);
      return [X(line.field + k * seats), Y(seats)];
    };
    const low = end(line.lo);
    const high = end(line.hi);
    if (line.hi - line.lo > 0.05) {
      parts.push(
        `<polygon class="zones-chart-band" points="${X(line.field).toFixed(1)},${Y(0).toFixed(1)} ${low[0].toFixed(1)},${
          low[1].toFixed(1)
        } ${high[0].toFixed(1)},${high[1].toFixed(1)}" fill="${e(line.color)}"/>`,
      );
    }
    parts.push(
      `<line class="zones-chart-line" x1="${X(line.field).toFixed(1)}" y1="${Y(0).toFixed(1)}" x2="${line.mid[0].toFixed(1)}" y2="${line.mid[1].toFixed(1)}" stroke="${e(line.color)}"/>`,
    );
  }

  for (const item of points) {
    parts.push(
      `<circle class="zones-chart-point${item.point.built ? " is-built" : ""}" cx="${X(item.area).toFixed(1)}" cy="${
        Y(item.point.seats).toFixed(1)
      }" r="5" fill="${item.point.built ? e(item.color) : "none"}" stroke="${e(item.color)}"><title>${
        e(item.point.name)
      }: ${num(item.area)} м², ${num(item.point.seats)} мест</title></circle>`,
    );
  }

  // Подписи точек: справа, слева, сверху, снизу — первая свободная.
  const boxes: { x0: number; x1: number; y0: number; y1: number }[] = points.map((item) => ({
    x0: X(item.area) - 6,
    x1: X(item.area) + 6,
    y0: Y(item.point.seats) - 6,
    y1: Y(item.point.seats) + 6,
  }));
  const clashes = (rect: { x0: number; x1: number; y0: number; y1: number }) =>
    rect.x0 < L || rect.x1 > W - R || rect.y0 < T || rect.y1 > H - B ||
    boxes.some((other) =>
      rect.x0 < other.x1 && rect.x1 > other.x0 && rect.y0 < other.y1 && rect.y1 > other.y0
    );
  const labels = points
    .map((item) => ({ x: X(item.area), y: Y(item.point.seats), text: item.point.name }))
    .sort((a, b) => a.x - b.x);
  for (const label of labels) {
    const width = label.text.length * 6.1;
    const height = 12;
    const candidates: [number, number][] = [
      [label.x + 8, label.y + 4],
      [label.x - 8 - width, label.y + 4],
      [label.x - width / 2, label.y - 9],
      [label.x - width / 2, label.y + 17],
      [label.x + 8, label.y - 9],
      [label.x + 8, label.y + 17],
      [label.x - 8 - width, label.y - 9],
      [label.x - 8 - width, label.y + 17],
    ];
    let pick = candidates[0];
    for (const candidate of candidates) {
      const rect = {
        x0: candidate[0],
        x1: candidate[0] + width,
        y0: candidate[1] - height + 2,
        y1: candidate[1] + 2,
      };
      if (!clashes(rect)) {
        pick = candidate;
        break;
      }
    }
    boxes.push({ x0: pick[0], x1: pick[0] + width, y0: pick[1] - height + 2, y1: pick[1] + 2 });
    parts.push(
      `<text class="zones-chart-label" x="${pick[0].toFixed(1)}" y="${pick[1].toFixed(1)}">${e(label.text)}</text>`,
    );
  }

  // Подписи типов — цветом сектора у края графика.
  const tops = typeLines.filter((line) => line.mid[1] <= Y(YM) + 1).sort((a, b) => b.mid[0] - a.mid[0]);
  const rights = typeLines.filter((line) => line.mid[1] > Y(YM) + 1).sort((a, b) => a.mid[1] - b.mid[1]);
  let lastX = W - R + 999;
  for (const line of tops) {
    const width = line.name.length * 7.4;
    const x = Math.min(line.mid[0] + 4, lastX - width - 8);
    lastX = x;
    parts.push(
      `<text class="zones-chart-type" x="${x.toFixed(1)}" y="${(T + 13).toFixed(1)}" fill="${e(line.color)}">${e(line.name)}</text>`,
    );
  }
  let lastY = -999;
  for (const line of rights) {
    const y = Math.max(line.mid[1] - 6, lastY + 16);
    lastY = y;
    parts.push(
      `<text class="zones-chart-type" x="${(W - R - 2).toFixed(1)}" y="${y.toFixed(1)}" text-anchor="end" fill="${
        e(line.color)
      }">${e(line.name)}</text>`,
    );
  }

  const rows: ChartRow[] = points
    .map((item) => ({
      name: item.point.name,
      color: item.color,
      area: item.area,
      seats: item.point.seats,
      perSeat: item.area / item.point.seats,
      note: item.point.note,
    }))
    .sort((a, b) => b.perSeat - a.perSeat);
  const legend = typeLines.map((line) =>
    `<span class="zones-legend-item"><span class="zones-legend-mark" style="--layer-color:${e(line.color)}"></span>${
      e(line.name)
    } — ${line.hi - line.lo > 0.05 ? `${pct(line.lo)}–${pct(line.hi)}` : pct((line.lo + line.hi) / 2)} м² на место${
      line.field ? ` + поле около ${num(line.field)} м²` : ""
    }</span>`
  );

  return { svg: parts.join(""), rows, legend };
}

// ── Калькулятор «Программа по числу мест» ──────────────────────────────────

/** Диапазон площади на одно место (или площади — для постоянных зон). */
export interface SeatRange {
  title: string;
  /** От и до, м². */
  lo: number;
  hi: number;
  /** Норма СП 309 расширяет диапазон. */
  norm: boolean;
  /** Площадь не зависит от числа мест: поле, ледовая арена. */
  fixed: boolean;
}

/** Диапазоны площади на одно место по типу. */
export function seatRanges(type: ZoneType, profiles: Map<number, AreaProfile>): SeatRange[] {
  const docs = ZONE_DOCUMENTS.filter((doc) => doc.type === type.id && doc.inType);
  const withProfile = docs
    .map((doc) => ({ doc, profile: profiles.get(doc.entity) ?? null }))
    .filter((item): item is { doc: ZoneDocument; profile: AreaProfile } => item.profile !== null);
  const norms = SEAT_NORMS[type.id] ?? {};
  return AREA_AXES.map((axis, index) => {
    // Поле стадиона и лед арены заданы правилами спорта, а не числом мест:
    // их площадь постоянна, и на место её делить нельзя.
    const fixed = FIXED_AREA_TYPES.has(type.id) && index === 0;
    const values: number[] = [];
    for (const item of withProfile) {
      const area = item.profile.zones[index];
      if (!area) continue;
      values.push(fixed ? area : area / item.doc.seats);
    }
    const norm = norms[index];
    if (norm && !fixed) values.push(norm[0], norm[1]);
    const lo = values.length ? Math.min(...values) : 0;
    const hi = values.length ? Math.max(...values) : 0;
    return { title: AREA_AXIS_TITLES[axis], lo, hi, norm: Boolean(norm), fixed };
  });
}

/** Данные калькулятора для клиента: диапазоны по всем типам. */
function calculatorData(types: readonly ZoneType[], profiles: Map<number, AreaProfile>): string {
  const data: Record<string, SeatRange[]> = {};
  for (const type of types) {
    data[type.id] = seatRanges(type, profiles).map((range) => ({
      title: range.title,
      lo: Number(range.lo.toFixed(3)),
      hi: Number(range.hi.toFixed(3)),
      norm: range.norm,
      fixed: range.fixed,
    }));
  }
  return JSON.stringify(data);
}

/** Число на место: одно значение или диапазон. */
function perSeatText(range: SeatRange): string {
  if (range.fixed) return "постоянная";
  if (Math.abs(range.hi - range.lo) < 0.005) return range.lo.toFixed(2).replace(".", ",");
  return `${range.lo.toFixed(2).replace(".", ",")} — ${range.hi.toFixed(2).replace(".", ",")}`;
}

/** Площадь части при заданном числе мест. */
function calcArea(range: SeatRange, seats: number): string {
  if (range.fixed) {
    const lo = Math.round(range.lo / 100) * 100;
    const hi = Math.round(range.hi / 100) * 100;
    return lo === hi ? `${num(lo)} м²` : `${num(lo)} — ${num(hi)} м²`;
  }
  if (!seats) return "—";
  const lo = Math.round((range.lo * seats) / 100) * 100;
  const hi = Math.round((range.hi * seats) / 100) * 100;
  return lo === hi ? `${num(lo)} м²` : `${num(lo)} — ${num(hi)} м²`;
}

/** Таблица калькулятора для типа и числа мест. */
function calculatorTable(type: ZoneType, ranges: readonly SeatRange[], seats: number): string {
  const rows = ranges.map((range, index) =>
    `<tr><td>${e(range.title)}${range.norm ? " *" : ""}</td><td>${e(perSeatText(range))}</td><td data-zones-calc-area="${index}">${
      e(calcArea(range, seats))
    }</td></tr>`
  ).join("");
  const totals = ranges.reduce((sum, range) => {
    if (range.fixed) return sum + range.lo;
    return sum + range.lo * seats;
  }, 0);
  const totalHi = ranges.reduce((sum, range) => {
    if (range.fixed) return sum + range.hi;
    return sum + range.hi * seats;
  }, 0);
  const total = seats
    ? `${num(Math.round(totals / 100) * 100)} — ${num(Math.round(totalHi / 100) * 100)} м²`
    : "—";
  return `<table class="zones-table zones-calc-table"><thead><tr><th scope="col">Часть здания</th>
    <th scope="col">м² на место</th><th scope="col">м², от — до</th></tr></thead><tbody>${rows}</tbody>
    <tfoot><tr><th scope="row">Всего</th><td></td><td data-zones-calc-total>${e(total)}</td></tr></tfoot></table>`;
}

// ── Сборка виджета ───────────────────────────────────────────────────────────

/** Что виджету нужно знать о записи и о прочитанных программах. */
export interface ZonesWidgetInput {
  /** Профили документов реестра — по UID записей. */
  profiles: Map<number, AreaProfile>;
  /** Запись, в карточке которой выводится виджет. */
  entity: { id: number; title: string; slug: string; profile: AreaProfile } | null;
  /** Вариант оформления макета: «default» — компактный, «expanded» — раскрытый. */
  design?: string | null;
}

/** Все записи реестра: документы типов и объекты графика. */
export function registryEntities(): number[] {
  return [...new Set([...ZONE_DOCUMENTS.map((doc) => doc.entity), ...ZONE_POINTS.map((point) => point.entity)])];
}

/**
 * Данные виджета для записи: её собственный профиль и профили документов
 * реестра. Запись без площадной программы — режим 0 (виджет молчит).
 */
export async function zonesWidgetInput(options: {
  entityId: number;
  title: string;
  slug: string;
  rows: readonly ProgramRow[];
  drafts: boolean;
}): Promise<ZonesWidgetInput | null> {
  const profile = profileFromRows(options.rows);
  if (!profile.rows) return null;
  // Слой данных подключается на месте: у модуля виджета в статическом графе
  // нет базы, поэтому его правила и реестр проверяются тестом без сервера.
  const { readAreaProfiles } = await import("./areaProfileData.ts");
  const profiles = await readAreaProfiles(registryEntities(), options.drafts);
  return {
    profiles,
    entity: {
      id: options.entityId,
      title: options.title,
      slug: options.slug,
      profile: { ...profile, gross: null },
    },
  };
}

/**
 * Рендер виджета в карточке: профиль записи против профиля типа.
 *
 * Площади записи берутся из самой карточки (её площадная программа уже
 * прочитана), профили документов реестра — из общего слоя. Свойств запроса
 * внутри виджета нет: всё, что нужно, приходит аргументом (С6).
 */
export async function zonesProfileRender(
  card: Readonly<PublicCard>,
  design?: string | null,
): Promise<string> {
  const rows = card.values
    .filter((value) => value.parameter === "area_program")
    .flatMap((value) => value.rows ?? []);
  const input = await zonesWidgetInput({
    entityId: card.id,
    title: card.title_ru,
    slug: card.slug,
    rows,
    drafts: card.drafts,
  });
  if (!input) return "";
  return zonesProfileWidgetHtml({ ...input, design });
}

/** Профиль типа по реестру. */
function typeProfileOf(typeId: string, profiles: Map<number, AreaProfile>): TypeProfile | undefined {
  return typeProfiles(profiles).find((item) => item.type.id === typeId);
}

/** Компактная сводка: семь зон записи против профиля типа (режим 1). */
function compactSummary(input: ZonesWidgetInput): string {
  const { entity, profiles } = input;
  if (!entity) return "";
  const type = zoneTypeOf(entity.id);
  if (!type) return "";
  const profile = typeProfileOf(type.id, profiles);
  if (!profile) return "";
  const shares = zoneShares(entity.profile.zones);
  const rows = AREA_AXES.map((axis, index) =>
    `<li class="zones-bar"><span class="zones-bar-title">${e(AREA_AXIS_TITLES[axis])}</span>
      <span class="zones-bar-track"><i style="--share:${shares[index].toFixed(2)}%"></i></span>
      <span class="zones-bar-value">${pct(shares[index])} %</span>
      <span class="zones-bar-type">профиль ${pct(profile.shares[index])} %</span></li>`
  ).join("");
  const action = shares[0];
  return `<div class="zones-summary">
      <p class="zones-summary-lead">Профиль типа «${e(type.name.toLowerCase())}» и площади этой записи.
        Доли посчитаны от площади помещений и места действия: пути движения, инженерия и стоянки в них не входят.</p>
      <ul class="zones-bars">${rows}</ul>
      <p class="zones-summary-foot">Итог программы — ${num(entity.profile.total)} м², строк — ${
        entity.profile.rows
      }; место действия — ${pct(action)} %. <button type="button" class="zones-research" data-zones-research data-zones-url="/api/v1/entities/${
        entity.id
      }/zones-profile?part=popup">Исследовать</button></p>
    </div>`;
}

/** Раскрытый режим: диаграмма и таблица отклонений (режим 2). */
function profileBlock(input: ZonesWidgetInput, prefix: string, open: boolean): string {
  const { entity, profiles } = input;
  if (!entity) return "";
  const type = zoneTypeOf(entity.id);
  if (!type) return "";
  const profile = typeProfileOf(type.id, profiles);
  if (!profile) return "";
  const entityShares = zoneShares(entity.profile.zones);
  const layers: DiagramLayer[] = [
    { shares: profile.shares, color: typeColor(profile.type), label: `профиль типа «${profile.type.name.toLowerCase()}»` },
    {
      shares: entityShares,
      color: ENTITY_COLOR,
      dash: true,
      label: `пример: ${entity.title}`,
    },
  ];
  return `<details class="zones-profile-block" id="${e(prefix)}-profile" data-widget-profile${
    open ? " open" : ""
  }><summary class="zones-profile-toggle"><span class="zones-when-closed">Развернуть профиль</span><span class="zones-when-open">Свернуть профиль</span></summary>
    <div class="zones-profile-body">
      ${diagram(layers, `Профиль типа «${type.name}» и площади записи «${entity.title}»`)}
      ${legend(layers)}
      ${sharesTable(profile.shares, entityShares, entity.profile.zones)}
      <p class="zones-hint">Профиль типа — среднее по ${
        profile.docs.length
      } ${
        profile.docs.length === 1 ? "документу" : "документам"
      } типа: ${
        profile.docs.map((item) => `${item.doc.name} (${item.doc.doc})`).join("; ")
      }. Это ориентир, а не статистика типа.</p>
    </div></details>`;
}

/**
 * Виджет в карточке: компактная сводка и раскрываемый профиль.
 *
 * Режим 0 (нет данных) — пустая строка: слот освобождает место.
 */
export function zonesProfileWidgetHtml(input: ZonesWidgetInput): string {
  const { entity, design } = input;
  if (!entity) return "";
  const type = zoneTypeOf(entity.id);
  if (!type) return "";
  if (!typeProfileOf(type.id, input.profiles)) return "";
  const prefix = instancePrefix("zones", String(entity.id));
  const expanded = design === "expanded";
  const head = `<details open class="zones-profile widget-chrome" data-zones-instance="${e(prefix)}"${
    entity ? ` data-zones-entity="${entity.id}"` : ""
  } data-zones-mode="${expanded ? "expanded" : "compact"}">${
    widgetHead({ title: "Профили площадей", level: 2, profileId: `${prefix}-profile` })
  }`;
  const summary = compactSummary(input);
  if (!summary) return "";
  const block = profileBlock(input, prefix, expanded);
  return `${head}${summary}${block}</details>`;
}

/** Части полного вида: вкладки поп-апа и страницы модели. */
const ZONE_PARTS = ["profile", "chart", "program"] as const;
type ZonePart = (typeof ZONE_PARTS)[number];

const ZONE_PART_LABELS: [string, ZonePart][] = [
  ["Профиль", "profile"],
  ["Площадь и зрители", "chart"],
  ["Программа по числу мест", "program"],
];

/** Переключатели вкладок: связь по признаку, а не по позиции (Р20). */
function partInputs(prefix: string): string {
  return ZONE_PART_LABELS.map(([label, part], index) =>
    `<input class="zones-choice" type="radio" id="${e(prefix)}-${index}" name="${e(prefix)}" data-zones-part="${part}"${
      index === 0 ? " checked" : ""
    }><label for="${e(prefix)}-${index}">${e(label)}</label>`
  ).join("");
}

/** Панели вкладок — каждая с признаком своей части. */
function partPanes(parts: Record<ZonePart, string>): string {
  return ZONE_PARTS.map((part) => `<div class="zones-pane" data-zones-pane="${part}">${parts[part]}</div>`).join("");
}

/**
 * Цвет типа — из переменной темы с запасным значением (С2):
 * жёстко зашитые цвета в правилах запрещены, а цвет приходит из данных.
 */
function typeColor(type: ZoneType): string {
  return `var(--zones-type-${type.id}, ${type.color})`;
}

/** Цвет контура документа и цвета примера. */
const DOC_COLORS = ["var(--zones-doc-1, #2F5D9E)", "var(--zones-doc-2, #8A6414)"];
const ENTITY_COLOR = "var(--zones-entity, #5A5047)";

/** Переключатель типа: радиогруппа, состояние держит сам CSS. */
function typeChoices(prefix: string, current: string): string {
  return ZONE_TYPES.map((type, index) =>
    `<input class="zones-type-choice" type="radio" id="${e(prefix)}-type-${index}" name="${e(prefix)}-type" value="${
      e(type.id)
    }"${type.id === current ? " checked" : ""}><label for="${e(prefix)}-type-${index}">${e(type.name)}</label>`
  ).join("");
}

/** Отклонение документа от профиля типа, процентные пункты. */
function deviationsTable(profile: TypeProfile): string {
  const rows = AREA_AXES.map((axis, index) =>
    `<tr><td>${e(AREA_AXIS_TITLES[axis])}</td><td>${pct(profile.shares[index])} %</td>${
      profile.docs.map((item) => `<td>${signed(item.delta[index])}</td>`).join("")
    }</tr>`
  ).join("");
  return `<table class="zones-table zones-dev-table"><thead><tr><th scope="col">Часть здания</th>
    <th scope="col">профиль, %</th>${
    profile.docs.map((item) => `<th scope="col">${e(item.doc.name.split(",")[0])}, п. п.</th>`).join("")
  }</tr></thead><tbody>${rows}</tbody></table>`;
}

/**
 * Профили типов: переключатель типа и блок каждого типа.
 *
 * Каждый блок — свой профиль, свои документы и, в карточке, контур записи.
 * Виден блок выбранного типа: состояние держит сам CSS (правило 8 «Вх²»).
 */
function typeStudy(input: ZonesWidgetInput, prefix: string): string {
  const { entity, profiles } = input;
  const current = entity ? zoneTypeOf(entity.id)?.id ?? ZONE_TYPES[0].id : ZONE_TYPES[0].id;
  const entityShares = entity ? zoneShares(entity.profile.zones) : null;
  const blocks = typeProfiles(profiles).map((profile) => {
    const layers: DiagramLayer[] = [{
      shares: profile.shares,
      color: typeColor(profile.type),
      label: `профиль типа «${profile.type.name.toLowerCase()}»`,
    }];
    profile.docs.forEach((item, index) => {
      layers.push({
        shares: item.shares,
        color: DOC_COLORS[index % DOC_COLORS.length],
        dash: true,
        label: item.doc.name,
      });
    });
    if (entity && entityShares && current === profile.type.id) {
      layers.push({ shares: entityShares, color: ENTITY_COLOR, dash: true, label: `пример: ${entity.title}` });
    }
    const note = `<p class="zones-hint">Профиль типа — среднее по ${
      profile.docs.length
    } ${
      profile.docs.length === 1 ? "документу" : "документам"
    } типа: ${profile.docs.map((item) => `${item.doc.name} (${item.doc.doc})`).join("; ")}. Это ориентир, а не статистика типа.${
      profile.docs.length > 1
        ? " В колонках справа — отклонение каждого документа от профиля, в процентных пунктах."
        : ""
    }</p>`;
    return `<div class="zones-type-block" data-zones-type="${e(profile.type.id)}">
        ${diagram(layers, `Профиль типа «${profile.type.name}»`)}${legend(layers)}${deviationsTable(profile)}${note}
      </div>`;
  }).join("");
  if (!blocks) return "<p class=\"hint\">Профилей пока нет.</p>";
  return `<div class="zones-study"><div class="zones-types">${typeChoices(prefix, current)}</div>${blocks}</div>`;
}

/**
 * Полный вид: поп-ап (режим 3) и страница модели.
 *
 * Три части прежней страницы модели: профили типов с документами и примером,
 * график «Площадь и зрители» и программа по числу мест. Поп-ап открывается
 * по кнопке читателя; на странице модели видно сразу.
 */
export function zonesProfileStudyHtml(input: ZonesWidgetInput, popup = true): string {
  const { entity, profiles } = input;
  const prefix = instancePrefix(popup ? "zones-popup" : "zones-page", String(entity?.id ?? "model"));
  const type = entity ? zoneTypeOf(entity.id) : undefined;
  const calcType = type ?? ZONE_TYPES[0];
  const ranges = seatRanges(calcType, profiles);
  const chart = areaSeatsChart(profiles);
  const chartRows = chart.rows.map((row) =>
    `<tr><td><span class="zones-dot" style="--layer-color:${e(row.color)}"></span> ${e(row.name)}</td><td>${
      num(row.area)
    }</td><td>${num(row.seats)}</td><td>${pct(row.perSeat)}</td></tr>`
  ).join("");
  return `<fieldset class="zones-tabs zones-profile${popup ? " zones-tabs-popup" : ""}" data-zones-instance="${e(prefix)}">
    <legend>Профили площадей</legend>${partInputs(prefix)}${partPanes({
      profile: typeStudy(input, prefix),
      chart: `<div class="zones-chart-wrap"><svg class="zones-chart" viewBox="0 0 560 460" role="img" aria-label="Площадь комплекса и число мест">${chart.svg}</svg></div>
        <ul class="zones-legend zones-legend-columns">${chart.legend.join("")}</ul>
        <table class="zones-table"><thead><tr><th scope="col">Объект</th><th scope="col">м²</th><th scope="col">мест</th><th scope="col">м² на место</th></tr></thead><tbody>${chartRows}</tbody></table>
        <p class="zones-hint">Закрашенная точка — построенное здание, контур — документ заказчика (задание, концепция, брошюра). Площадь объектов посчитана по-разному: ${
          chart.rows.map((row) => `${row.name} — ${row.note}`).join("; ")
        }. Это ориентир по опубликованным документам, а не норматив.</p>`,
      program: `<div class="zones-calc" data-zones-calc="${e(calculatorData(ZONE_TYPES, profiles))}" data-zones-calc-type="${e(calcType.id)}">
        <div class="zones-calc-controls">
          <label for="${e(prefix)}-seats">Число мест</label>
          <input id="${e(prefix)}-seats" type="number" min="0" step="50" inputmode="numeric" data-zones-seats>
          <span class="zones-calc-types">${ZONE_TYPES.map((item, index) =>
            `<input class="zones-choice" type="radio" id="${e(prefix)}-calc-${index}" name="${e(prefix)}-calc" data-zones-calc-type-choice="${
              e(item.id)
            }"${item.id === calcType.id ? " checked" : ""}><label for="${e(prefix)}-calc-${index}">${e(item.name)}</label>`
          ).join("")}</span>
        </div>
        ${calculatorTable(calcType, ranges, 0)}
        <p class="zones-hint">Площадь на одно место — по документам типа; * — диапазон расширен нормами СП 309.1325800.2017 для уровней комфорта 1–3: зал — табл. 3, зритель вне зала — табл. 1 и 2. Место действия стадиона и арены от числа мест не зависит: его площадь задают правила спорта. Пути движения, инженерия и стоянки — сверх этих площадей. Это порядок величин по опубликованным заданиям, а не норматив.</p>
      </div>`,
    })}</fieldset>`;
}

/** Полный вид для поп-апа: по требованию читателя (Р22). */
export function zonesProfilePopupHtml(input: ZonesWidgetInput): string {
  return zonesProfileStudyHtml(input, true);
}
