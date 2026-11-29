import { donutSectors, donutSvg, radarNodeSpots, radarSvg, type ChartSegment, type RadarAxis } from "./widgetCharts.ts";

/** Сегмент кольца для проверки: ключ, вес и необязательные признаки. */
function segment(key: string, value: number, extra: Partial<ChartSegment> = {}): ChartSegment {
  return { key, value, title: `${key} — ${value}`, ...extra };
}

Deno.test("sectors of a ring add up to a full circle", () => {
  const sectors = donutSectors([segment("a", 3), segment("b", 1)]);
  if (sectors.length !== 2) throw Error("секторов не два");
  const total = sectors.reduce((sum, sector) => sum + sector.sweep, 0);
  if (Math.abs(total - 360) > 1e-9) throw Error(`сумма углов ${total}`);
  if (Math.abs(sectors[0].sweep - 270) > 1e-9) throw Error(`доля лидера ${sectors[0].sweep}`);
  if (Math.abs(sectors[0].start) > 1e-9) throw Error("первый сектор не с нуля");
  if (Math.abs(sectors[1].end - 360) > 1e-9) throw Error("последний сектор не до 360°");
});

Deno.test("one sector is a full circle and an empty ring stays empty", () => {
  const sectors = donutSectors([segment("a", 5)]);
  if (!sectors[0].full) throw Error("единственный сектор не полный круг");
  const svg = donutSvg({ prefix: "p", key: "k", segments: [segment("a", 5)] });
  if (!svg.includes("<circle")) throw Error("нет круга");
  if (svg.includes("<path")) throw Error("единственный сектор нарисован дугой");
  if (donutSvg({ prefix: "p", key: "k", segments: [] }) !== "") throw Error("пустое кольцо не пусто");
  if (donutSectors([]).length) throw Error("секторы без данных");
  // Нулевой вес в кольцо не попадает.
  if (donutSectors([segment("a", 0), segment("b", 2)]).length !== 1) {
    throw Error("нулевой вес попал в кольцо");
  }
});

Deno.test("hatch patterns of two instances never share an identifier", () => {
  const segments = [segment("a", 3, { objected: true }), segment("b", 1)];
  const first = donutSvg({ prefix: "style-s-1", key: "methods", segments });
  const second = donutSvg({ prefix: "style-s-2", key: "methods", segments });
  const ids = (html: string) => [...html.matchAll(/<pattern id="([^"]+)"/g)].map((m) => m[1]);
  const a = ids(first);
  const b = ids(second);
  if (!a.length || !b.length) throw Error("нет паттерна штриховки");
  const overlap = a.filter((value) => b.includes(value));
  if (overlap.length) throw Error(`идентификаторы совпали: ${overlap.join(", ")}`);
  if (!first.includes(`url(#${a[0]})`)) throw Error("сектор не ссылается на паттерн");
  // Два кольца одного экземпляра тоже не делят идентификатор.
  const other = ids(donutSvg({ prefix: "style-s-1", key: "traits", segments }));
  if (a.some((value) => other.includes(value))) throw Error("кольца одного экземпляра делят id");
});

Deno.test("a sector keeps the colour of the concept and marks the objection", () => {
  const svg = donutSvg({
    prefix: "p",
    key: "k",
    segments: [
      segment("a", 3, { color: "#A9381F", objected: true, conceptId: 3347 }),
      segment("b", 1, { color: "#437056" }),
    ],
    centerText: "2 мет.",
  });
  if (!svg.includes("--chart-color:#A9381F")) throw Error("нет цвета понятия");
  if (!svg.includes("--chart-color:#437056")) throw Error("нет цвета второго понятия");
  if (!svg.includes('data-concept-id="3347"')) throw Error("нет uid понятия");
  if (!svg.includes('data-chart-key="a"')) throw Error("нет ключа пары с легендой");
  if (!svg.includes("<title>a — 3</title>")) throw Error("нет подписи сектора");
  if (!svg.includes('class="chart-ring-hatch"')) throw Error("нет штриховки оспаривания");
  if (!svg.includes("2 мет.")) throw Error("нет подписи в центре");
  if (!svg.includes('viewBox="0 0 100 100"')) throw Error("нет сетки кольца");
});

/** Ось радара для проверки: ключ, значение и необязательные признаки. */
function axis(key: string, value: number, extra: Partial<RadarAxis> = {}): RadarAxis {
  return { key, value, title: `${key} — ${value}`, ...extra };
}

Deno.test("radar draws one spoke per axis and keeps the share on the ray length", () => {
  const svg = radarSvg({
    axes: [axis("a", 50, { color: "#A9381F" }), axis("b", 25, { color: "#437056" })],
    max: 100,
    label: "Две оси",
  });
  if (!svg.includes('viewBox="0 0 100 100"')) throw Error("нет сетки");
  if ((svg.match(/class="chart-radar-spoke"/g) ?? []).length !== 2) throw Error("лучей не два");
  if ((svg.match(/class="chart-radar-dot"/g) ?? []).length !== 2) throw Error("точек не две");
  if (!svg.includes("--chart-color:#A9381F")) throw Error("нет цвета понятия");
  if (!svg.includes('data-chart-key="a"')) throw Error("нет ключа пары с легендой");
  if (!svg.includes("<title>a — 50</title>")) throw Error("нет подписи оси");
  // Подписи у вершин — не в SVG: их несёт узел поверх диаграммы (название
  // понятия со ссылкой переносится по «/», а SVG-текст не переносится).
  if (svg.includes("<text")) throw Error("в SVG остался текст подписи");
  // Точка на половине максимума лежит вдвое ближе к центру, чем точка в максимуме.
  const dot = (key: string) => {
    const match = svg.match(
      new RegExp(`class="chart-radar-dot" cx="([\\d.]+)" cy="([\\d.]+)" r="2.3"[^>]*data-chart-key="${key}"`),
    );
    if (!match) throw Error(`нет точки ${key}`);
    const distance = Math.hypot(Number(match[1]) - 50, Number(match[2]) - 50);
    return distance;
  };
  const half = dot("a");
  const quarter = dot("b");
  if (Math.abs(half / quarter - 2) > 0.05) throw Error(`доли лучей ${half} и ${quarter}`);
  if (radarSvg({ axes: [] }) !== "") throw Error("пустой радар не пуст");
});

Deno.test("radar keeps the zero axis: the point stays in the centre and the grid stays round", () => {
  const svg = radarSvg({
    axes: [axis("a", 10), axis("b", 0)],
    max: 10,
  });
  // Две оси: сетка — круги, профиль — отрезок. Многоугольник из двух вершин
  // выродился бы в линию, и диаграмма выглядела бы сломанной.
  if (!svg.includes('<circle class="chart-radar-ring"')) throw Error("сетка не круговая");
  if (svg.includes('class="chart-radar-ring" points')) throw Error("многоугольник при двух осях");
  if (!svg.includes('class="chart-radar-profile" points')) throw Error("профиль не отрезок");
  // При одной оси профиль — луч от центра к точке.
  const one = radarSvg({ axes: [axis("a", 10)], max: 10 });
  if (!one.includes('class="chart-radar-profile" x1=')) throw Error("профиль-луч не нарисован");
  if (one.includes('class="chart-radar-profile" points')) throw Error("профиль у одной оси — многоугольник");
  // Нулевая точка — в центре.
  const dot = svg.match(/class="chart-radar-dot" cx="([\d.]+)" cy="([\d.]+)" r="2.3"[^>]*data-chart-key="b"/);
  if (!dot) throw Error("нет точки нулевой оси");
  if (Number(dot[1]) !== 50 || Number(dot[2]) !== 50) throw Error("точка нулевой оси не в центре");
});

Deno.test("radar marks the objection with a dashed ring and keeps the colour of the concept", () => {
  const svg = radarSvg({
    axes: [axis("a", 10, { color: "#A9381F", objected: true }), axis("b", 20)],
    max: 100,
  });
  if (!svg.includes('class="chart-radar-objection"')) throw Error("нет метки оспаривания");
  if (!svg.includes("--chart-color:#A9381F")) throw Error("оспоривание заменило цвет");
  if (svg.includes('class="chart-radar-label"')) throw Error("подпись есть без спроса");
});

Deno.test("node spots stand on the outer ring: the top above, the sides aside", () => {
  const spots = radarNodeSpots([{ key: "top" }, { key: "right" }, { key: "bottom" }, { key: "left" }]);
  if (spots.length !== 4) throw Error(`узлов ${spots.length}`);
  // Четыре оси: верхняя — по центру и над узлом, правая — справа, нижняя — под
  // узлом, левая — слева.
  const expected = [
    { anchor: "middle", valign: "bottom" },
    { anchor: "start", valign: "middle" },
    { anchor: "middle", valign: "top" },
    { anchor: "end", valign: "middle" },
  ];
  spots.forEach((spot, index) => {
    const want = expected[index];
    if (spot.anchor !== want.anchor || spot.valign !== want.valign) {
      throw Error(`узел ${index} — ${spot.anchor}/${spot.valign}, ждали ${want.anchor}/${want.valign}`);
    }
  });
  // Смещение от центра — на внешнем кольце сетки (34% радиуса).
  if (Math.abs(spots[0].dy + 0.34) > 0.001) throw Error(`верхний узел ${spots[0].dy}`);
  if (Math.abs(spots[0].dx) > 0.001) throw Error(`верхний узел смещён вбок ${spots[0].dx}`);
  if (Math.abs(spots[1].dx - 0.34) > 0.001) throw Error(`правый узел ${spots[1].dx}`);
  if (Math.abs(spots[3].dx + 0.34) > 0.001) throw Error(`левый узел ${spots[3].dx}`);
});

Deno.test("node spots of five axes keep the side labels beside the vertices", () => {
  const spots = radarNodeSpots([{ key: "a" }, { key: "b" }, { key: "c" }, { key: "d" }, { key: "e" }]);
  // Пятиугольник: верхняя ось, две правые, две левые. Подписи боковых осей —
  // сбоку от вершины, нижних — под узлом.
  const expected = [
    { anchor: "middle", valign: "bottom" },
    { anchor: "start", valign: "middle" },
    { anchor: "start", valign: "top" },
    { anchor: "end", valign: "top" },
    { anchor: "end", valign: "middle" },
  ];
  spots.forEach((spot, index) => {
    const want = expected[index];
    if (spot.anchor !== want.anchor || spot.valign !== want.valign) {
      throw Error(`узел ${index} — ${spot.anchor}/${spot.valign}, ждали ${want.anchor}/${want.valign}`);
    }
  });
  if (radarNodeSpots([]).length !== 0) throw Error("пустые узлы не пусты");
});
