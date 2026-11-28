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
