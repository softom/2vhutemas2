/**
 * Серверные SVG-кольца для виджетов (стандарт «Вх²»).
 *
 * Модуль общий: его может использовать любой виджет, которому нужна
 * круговая диаграмма. Сторонних библиотек нет — кольцо это чистый SSR SVG,
 * гость без JavaScript видит его целиком (Р-65, Р-69).
 *
 * Правила модуля:
 *  - сетка `0 0 100 100`, центр (50, 50); кольцо — дуга с обводкой, заливки нет;
 *  - сумма углов секторов ровно 360°; единственный сектор — полный круг;
 *    секторов нет — пусто;
 *  - цвет сектора приходит от вызывающего: данными (`--chart-color:#RRGGBB`)
 *    или переменной темы; без цвета — цвет оси;
 *  - оспариваемый сектор сохраняет цвет и получает диагональную штриховку
 *    поверх (Р2.5); идентификатор паттерна строится от префикса экземпляра
 *    (С3), поэтому два виджета на одной странице не конфликтуют;
 *  - каждый сектор несёт `<title>` и `data-chart-key` — по нему клиент
 *    сопоставляет сектор с пунктом легенды.
 */
import { escapeHtml as e } from "./site.ts";

/** Центр и половина сетки кольца. */
const CENTER = 50;

/** Сектор кольца: доля, цвет, подпись и признак оспаривания. */
export interface ChartSegment {
  /** Ключ пары «сектор ↔ легенда»: одинаковый у сектора и его пункта легенды. */
  key: string;
  /** Вес сектора — доля в кольце. */
  value: number;
  /** Подпись сектора: уходит в `<title>`. */
  title: string;
  /** Цвет сектора из данных (HEX). Пусто — берётся цвет оси. */
  color?: string;
  /** Оспаривание: поверх сектора идёт диагональная штриховка (Р2.5). */
  objected?: boolean;
  /** UID понятия — в `data-concept-id` сектора. */
  conceptId?: number | null;
}

/** Геометрия сектора в градусах: от начала и до конца дуги. */
export interface ChartSector {
  segment: ChartSegment;
  start: number;
  end: number;
  sweep: number;
  /** Единственный сектор кольца — полный круг. */
  full: boolean;
}

export interface DonutOptions {
  /** Префикс экземпляра виджета: идентификаторы паттерна строятся от него (С3). */
  prefix: string;
  /** Ключ кольца внутри экземпляра: два кольца одного виджета не делят id. */
  key: string;
  segments: ChartSegment[];
  /** Толщина кольца в единицах сетки. */
  thickness?: number;
  /** Зазор между секторами в градусах — чертёжный разрыв. */
  gap?: number;
  /** Подпись в центре кольца. */
  centerText?: string;
  /** Доступное имя кольца. */
  label?: string;
}

/** Идентификатор в разметке: только буквы, цифры, дефис и подчёркивание. */
export function chartId(value: string): string {
  return String(value ?? "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "chart";
}

/**
 * Углы секторов: сумма — ровно 360°, один сектор — полный круг, без секторов —
 * пусто. Пустые и нулевые веса в кольцо не попадают.
 */
export function donutSectors(segments: ChartSegment[]): ChartSector[] {
  const usable = segments.filter((s) => Number.isFinite(s.value) && s.value > 0);
  const total = usable.reduce((sum, s) => sum + s.value, 0);
  if (!(total > 0)) return [];
  const sectors: ChartSector[] = [];
  let cursor = 0;
  for (const segment of usable) {
    const sweep = (segment.value / total) * 360;
    sectors.push({
      segment,
      start: cursor,
      end: cursor + sweep,
      sweep,
      full: usable.length === 1,
    });
    cursor += sweep;
  }
  return sectors;
}

/** Точка окружности: угол отсчитывается от двенадцати часов по часовой. */
function polar(radius: number, degrees: number): [number, number] {
  const rad = ((degrees - 90) * Math.PI) / 180;
  return [CENTER + radius * Math.cos(rad), CENTER + radius * Math.sin(rad)];
}

/** Дуга сектора: из начала в конец по часовой стрелке. */
function sectorPath(radius: number, start: number, end: number): string {
  const [x1, y1] = polar(radius, start);
  const [x2, y2] = polar(radius, end);
  const large = end - start > 180 ? 1 : 0;
  return `M${x1.toFixed(3)} ${y1.toFixed(3)}A${radius.toFixed(3)} ${radius.toFixed(3)} 0 ${large} 1 ${x2.toFixed(3)} ${y2.toFixed(3)}`;
}

/** Стиль сектора: цвет из данных, обводка — через переменную, толщина — задана. */
function sectorStyle(segment: ChartSegment, thickness: number): string {
  const parts: string[] = [];
  if (segment.color) parts.push(`--chart-color:${segment.color}`);
  parts.push(`stroke-width:${thickness}`);
  parts.push("stroke:var(--chart-color, var(--axis-color, #327965))");
  return parts.join(";");
}

/**
 * Ось радарной диаграммы: одно понятие и его доля.
 *
 * Ось — луч из центра; длина луча несёт долю понятия, цвет приходит из
 * данных. Подпись по периферии (`label`) — обычно процент.
 */
export interface RadarAxis {
  /** Ключ пары «точка ↔ легенда»: одинаковый у точки и у пункта легенды. */
  key: string;
  /** Значение оси — доля (в тех же единицах, что и `max`). */
  value: number;
  /** Подпись оси: уходит в `<title>`. */
  title: string;
  /** Цвет оси из данных (HEX). Пусто — берётся цвет оси. */
  color?: string;
  /** Короткая подпись у вершины лепестка (обычно процент). */
  label?: string;
  /** Оспаривание: знак оси обведён пунктиром (Р2.5). */
  objected?: boolean;
}

export interface RadarOptions {
  /** Оси диаграммы: по одной на понятие (или на слой). */
  axes: RadarAxis[];
  /** Значение, соответствующее внешнему кольцу сетки (обычно 100). */
  max?: number;
  /** Радиус внешнего кольца в единицах сетки. */
  radius?: number;
  /** Число колец сетки, включая внешнее. */
  rings?: number;
  /** Подписи у вершин лепестков — решение пользователя 29.11.2026. */
  vertexLabels?: boolean;
  /** Доступное имя диаграммы. */
  label?: string;
}

/** Направление луча радара: от двенадцати часов по часовой стрелке. */
function radarRay(index: number, total: number): [number, number] {
  const angle = (index * 360) / total - 90;
  const rad = (angle * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}

/** Точка на луче радара: от двенадцати часов по часовой стрелке. */
function radarPoint(radius: number, index: number, total: number): [number, number] {
  const [gx, gy] = radarRay(index, total);
  return [CENTER + radius * gx, CENTER + radius * gy];
}

/**
 * Радиус подписи у нулевой оси.
 *
 * У оси без поддержки вершина — в центре, и подписи всех нулевых осей
 * слиплись бы в одну точку. Такую подпись отодвигают по лучу: рядом с
 * центром — значит «ноль», и читать можно.
 */
const ZERO_LABEL_RADIUS = 9;

/**
 * Место подписи у вершины лепестка.
 *
 * Решение пользователя 29.11.2026: текстовые подписи стоят у вершин, а не
 * висят на внешней окружности — у вершины сразу видно, сколько лепестков
 * стоит. В правой половине диаграммы подпись пишется справа от вершины, в
 * левой — слева. Луч строго вверх или вниз: подпись встаёт над вершиной или
 * под ней, чтобы не наезжать на соседние лепестки.
 *
 * `share` — доля оси: у нулевой оси вершина в центре, и подпись отодвигается
 * по лучу (см. `ZERO_LABEL_RADIUS`).
 */
function radarLabelSpot(
  point: [number, number],
  ray: [number, number],
  share: number,
): {
  x: number;
  y: number;
  anchor: "start" | "end" | "middle";
  baseline: "auto" | "hanging" | "central";
} {
  const [gx, gy] = ray;
  const gap = 2.8;
  const base: [number, number] = share <= 0
    ? [CENTER + ZERO_LABEL_RADIUS * gx, CENTER + ZERO_LABEL_RADIUS * gy]
    : point;
  if (gx > 0.25) return { x: base[0] + gap, y: base[1], anchor: "start", baseline: "central" };
  if (gx < -0.25) return { x: base[0] - gap, y: base[1], anchor: "end", baseline: "central" };
  return gy < 0
    ? { x: base[0], y: base[1] - gap - 1.4, anchor: "middle", baseline: "auto" }
    : { x: base[0], y: base[1] + gap + 1.4, anchor: "middle", baseline: "hanging" };
}

/**
 * Радарная (спицевая) диаграмма целиком: сетка колец и лучей, профиль по
 * значениям осей, точки и подписи у вершин лепестков. Чистый серверный SVG:
 * гость без JavaScript видит её целиком (Р-65, Р-69).
 *
 * В отличие от кольца, где долю несёт угол сектора, здесь долю несёт длина
 * луча: внешнее кольцо — это `max`. Шкалу задаёт виджет: `max` равен лидеру
 * оси, и самый большой лепесток доходит до внешнего кольца (решение
 * пользователя 29.11.2026 — иначе профиль мелкий и деталей не видно); либо
 * `max` равен 100% оси, если нужна честная доля от общего.
 */
export function radarSvg(options: RadarOptions): string {
  const axes = options.axes ?? [];
  if (!axes.length) return "";
  const max = options.max ?? 100;
  const radius = options.radius ?? 34;
  const rings = Math.max(1, options.rings ?? 4);
  const total = axes.length;
  const points = axes.map((axis, index) => {
    const share = max > 0 ? Math.min(1, Math.max(0, axis.value / max)) : 0;
    return { axis, index, share, point: radarPoint(radius * share, index, total) };
  });

  // Сетка: кольца и лучи — тонкие, цветом темы. Осей меньше трёх — сетку
  // рисуем кругами: многоугольник из одной-двух вершин вырождается в точку
  // или линию, и диаграмма выглядит сломанной (решение пользователя
  // 29.11.2026: категории с нулём не прячем, и диаграмма не должна ломаться).
  const grid: string[] = [];
  const polygon = total >= 3;
  for (let k = 1; k <= rings; k++) {
    const r = (radius * k) / rings;
    if (polygon) {
      const path = axes
        .map((_, index) => radarPoint(r, index, total))
        .map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`)
        .join(" ");
      grid.push(`<polygon class="chart-radar-ring" points="${path}"/>`);
    } else {
      grid.push(`<circle class="chart-radar-ring" cx="${CENTER}" cy="${CENTER}" r="${r.toFixed(2)}"/>`);
    }
  }
  for (let index = 0; index < total; index++) {
    const [x, y] = radarPoint(radius, index, total);
    grid.push(
      `<line class="chart-radar-spoke" x1="${CENTER}" y1="${CENTER}" x2="${x.toFixed(2)}" y2="${y.toFixed(2)}"/>`,
    );
  }

  // Профиль: ломаная по значениям осей. При одной-двух осях многоугольник
  // вырождается, поэтому профиль — отрезок.
  const profile = points
    .map((p) => `${p.point[0].toFixed(2)},${p.point[1].toFixed(2)}`)
    .join(" ");
  const shape = polygon
    ? `<polygon class="chart-radar-profile" points="${profile}"/>`
    : total === 2
    ? `<polyline class="chart-radar-profile" points="${profile}"/>`
    : `<line class="chart-radar-profile" x1="${CENTER}" y1="${CENTER}" x2="${
      points[0].point[0].toFixed(2)
    }" y2="${points[0].point[1].toFixed(2)}"/>`;

  // Точки осей и подписи у вершин лепестков.
  const marks: string[] = [];
  for (const { axis, index, point, share } of points) {
    const color = axis.color ? ` style="--chart-color:${axis.color}"` : "";
    const data = ` data-chart-key="${e(axis.key)}"`;
    const title = `<title>${e(axis.title)}</title>`;
    marks.push(
      `<circle class="chart-radar-dot" cx="${point[0].toFixed(2)}" cy="${point[1].toFixed(2)}" r="2.3"${color}${data}>${title}</circle>`,
    );
    // Оспаривание: пунктирный ободок вокруг точки (Р2.5).
    if (axis.objected) {
      marks.push(
        `<circle class="chart-radar-objection" cx="${point[0].toFixed(2)}" cy="${point[1].toFixed(2)}" r="4" fill="none"${data}></circle>`,
      );
    }
    // Подпись у вершины: короткий текст (обычно процент) рядом с точкой.
    if (!options.vertexLabels) continue;
    const text = axis.label ?? "";
    if (!text) continue;
    const spot = radarLabelSpot(point, radarRay(index, total), share);
    marks.push(
      `<g class="chart-radar-label"${color}${data} aria-hidden="true">` +
      `<text x="${spot.x.toFixed(2)}" y="${spot.y.toFixed(2)}" text-anchor="${spot.anchor}" ` +
      `dominant-baseline="${spot.baseline}">${e(text)}</text></g>`,
    );
  }

  return `<svg class="chart-radar" viewBox="0 0 100 100" role="img" focusable="false"${
    options.label ? ` aria-label="${e(options.label)}"` : ""
  }>${grid.join("")}${shape}${marks.join("")}</svg>`;
}

/**
 * Пиктограммы видов диаграммы — для переключателя в заголовке виджета.
 *
 * Сетка 16×16, `currentColor`, толщина линии 1.4 — как шеврон общего каркаса
 * заголовка. Кольцо читается сегментом дуги, радар — сеткой лучей и профилем.
 */
export function chartRingIconSvg(): string {
  return '<svg class="style-chart-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" ' +
    'stroke="currentColor" stroke-width="1.4" stroke-linecap="butt" stroke-linejoin="round" ' +
    'aria-hidden="true" focusable="false">' +
    '<circle cx="8" cy="8" r="5.4" stroke-width="1.1" opacity=".4"/>' +
    '<path d="M8 2.6A5.4 5.4 0 0 1 13.4 8" stroke-width="2.4"/></svg>';
}

/** Пиктограмма радарной схемы: ободок и залитый контур профиля. */
export function chartRadarIconSvg(): string {
  return '<svg class="style-chart-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" ' +
    'stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" ' +
    'aria-hidden="true" focusable="false">' +
    '<circle cx="8" cy="8" r="5.7" stroke-width="1.2" opacity=".5"/>' +
    '<path d="M8 3 12.4 9.4 4.6 10.2Z" fill="currentColor" stroke="none"/></svg>';
}

/** Паттерн оспаривания: светлая вуаль и диагональная линия отрицания. */
function hatchPattern(id: string): string {
  return `<pattern id="${id}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="5" height="5" fill="var(--style-hatch-veil, #FBF8F2)" fill-opacity=".45"/>` +
    `<line x1="0" y1="0" x2="0" y2="5" stroke="var(--style-negation-line, #9a6467)" stroke-width="2.2"/>` +
    `</pattern>`;
}

/**
 * Кольцо целиком: разметка SVG с секторами, штриховкой оспариваний и подписью
 * в центре. Пустая строка — секторов нет.
 */
export function donutSvg(options: DonutOptions): string {
  const sectors = donutSectors(options.segments);
  if (!sectors.length) return "";
  const thickness = Math.min(40, Math.max(4, options.thickness ?? 17));
  const radius = CENTER - thickness / 2;
  const gap = Math.max(0, options.gap ?? 2.5);
  const single = sectors.length === 1;
  const base = `${chartId(options.prefix)}-${chartId(options.key)}`;
  const patterns: string[] = [];
  const marks: string[] = [];
  sectors.forEach((sector, index) => {
    const segment = sector.segment;
    const data = ` data-chart-key="${e(segment.key)}"${
      segment.conceptId != null ? ` data-concept-id="${segment.conceptId}"` : ""
    }`;
    const title = `<title>${e(segment.title)}</title>`;
    // Зазор съедает края сектора, но не сам сектор: узкая доля остаётся видимой.
    const half = Math.min(gap / 2, sector.sweep / 3);
    const shape = single
      ? `<circle cx="${CENTER}" cy="${CENTER}" r="${radius.toFixed(3)}"${data}`
      : `<path d="${sectorPath(radius, sector.start + half, sector.end - half)}"${data}`;
    marks.push(
      `${shape} fill="none" stroke-linecap="butt" style="${
        sectorStyle(segment, thickness)
      }" class="chart-ring-sector">${title}</${
        single ? "circle" : "path"
      }>`,
    );
    if (!segment.objected) return;
    // Оспаривание: цвет сектора сохраняется, поверх идёт штриховка (Р2.5).
    const patternId = `${base}-hatch-${index}`;
    patterns.push(hatchPattern(patternId));
    marks.push(
      single
        ? `<circle cx="${CENTER}" cy="${CENTER}" r="${radius.toFixed(3)}"${data} fill="none" stroke-linecap="butt" class="chart-ring-hatch" style="stroke-width:${thickness};stroke:url(#${patternId})"></circle>`
        : `<path d="${
          sectorPath(radius, sector.start + half, sector.end - half)
        }"${data} fill="none" stroke-linecap="butt" class="chart-ring-hatch" style="stroke-width:${thickness};stroke:url(#${patternId})"></path>`,
    );
  });
  const defs = patterns.length ? `<defs>${patterns.join("")}</defs>` : "";
  const center = options.centerText
    ? `<text class="chart-ring-center" x="${CENTER}" y="${CENTER}" text-anchor="middle" dominant-baseline="central">${
      e(options.centerText)
    }</text>`
    : "";
  return `<svg class="chart-ring" viewBox="0 0 100 100" role="img" focusable="false"${
    options.label ? ` aria-label="${e(options.label)}"` : ""
  }>${defs}${marks.join("")}${center}</svg>`;
}