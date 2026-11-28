import { donutSectors, donutSvg, radarSvg, type ChartSegment, type RadarAxis } from "./widgetCharts.ts";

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
    axes: [axis("a", 50, { color: "#A9381F", label: "50%" }), axis("b", 25, { color: "#437056" })],
    max: 100,
    vertexLabels: true,
    label: "Две оси",
  });
  if (!svg.includes('viewBox="0 0 100 100"')) throw Error("нет сетки");
  if ((svg.match(/class="chart-radar-spoke"/g) ?? []).length !== 2) throw Error("лучей не два");
  if ((svg.match(/class="chart-radar-dot"/g) ?? []).length !== 2) throw Error("точек не две");
  if (!svg.includes("--chart-color:#A9381F")) throw Error("нет цвета понятия");
  if (!svg.includes('data-chart-key="a"')) throw Error("нет ключа пары с легендой");
  if (!svg.includes("<title>a — 50</title>")) throw Error("нет подписи оси");
  if (!svg.includes("50%")) throw Error("нет подписи у вершины");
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

Deno.test("radar keeps the zero axis: the label leaves the centre and the grid stays round", () => {
  const svg = radarSvg({
    axes: [axis("a", 10, { label: "100%" }), axis("b", 0, { label: "0%" })],
    max: 10,
    vertexLabels: true,
  });
  // Две оси: сетка — круги, профиль — отрезок. Многоугольник из двух вершин
  // выродился бы в линию, и диаграмма выглядела бы сломанной.
  if (!svg.includes('<circle class="chart-radar-ring"')) throw Error("сетка не круговая");
  if (svg.includes('class="chart-radar-ring" points')) throw Error("многоугольник при двух осях");
  if (!svg.includes('class="chart-radar-profile" points')) throw Error("профиль не отрезок");
  // При одной оси профиль — луч от центра к точке.
  const one = radarSvg({ axes: [axis("a", 10, { label: "100%" })], max: 10, vertexLabels: true });
  if (!one.includes('class="chart-radar-profile" x1=')) throw Error("профиль-луч не нарисован");
  if (one.includes('class="chart-radar-profile" points')) throw Error("профиль у одной оси — многоугольник");
  // Подпись нулевой оси не слипается с центром.
  const spot = svg.match(
    /data-chart-key="b" aria-hidden="true"><text x="([\d.-]+)" y="([\d.-]+)"/,
  );
  if (!spot) throw Error("нет подписи нулевой оси");
  const distance = Math.hypot(Number(spot[1]) - 50, Number(spot[2]) - 50);
  if (distance < 8) throw Error(`подпись нулевой оси у самого центра — ${distance}`);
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

Deno.test("radar puts the label at the vertex: right half to the right, left half to the left", () => {
  const svg = radarSvg({
    axes: [
      axis("top", 10, { label: "10%" }),
      axis("right", 10, { label: "20%" }),
      axis("bottom", 10, { label: "30%" }),
      axis("left", 10, { label: "40%" }),
    ],
    max: 10,
    vertexLabels: true,
  });
  if ((svg.match(/class="chart-radar-label"/g) ?? []).length !== 4) {
    throw Error("подписей у вершин не четыре");
  }
  const spot = (key: string) => {
    const match = svg.match(
      new RegExp(
        `data-chart-key="${key}" aria-hidden="true"><text x="([\\d.-]+)" y="([\\d.-]+)" text-anchor="(\\w+)"`,
      ),
    );
    if (!match) throw Error(`нет подписи у ${key}`);
    return { x: Number(match[1]), y: Number(match[2]), anchor: match[3] };
  };
  const dot = (key: string) => {
    const match = svg.match(
      new RegExp(`class="chart-radar-dot" cx="([\\d.]+)" cy="([\\d.]+)" r="2.3"[^>]*data-chart-key="${key}"`),
    );
    if (!match) throw Error(`нет точки ${key}`);
    return { x: Number(match[1]), y: Number(match[2]) };
  };
  // Справа от вершины — подпись пишется справа, слева — слева.
  const right = spot("right");
  if (right.anchor !== "start" || right.x <= dot("right").x) {
    throw Error(`подпись справа не справа — ${JSON.stringify(right)}`);
  }
  const left = spot("left");
  if (left.anchor !== "end" || left.x >= dot("left").x) {
    throw Error(`подпись слева не слева — ${JSON.stringify(left)}`);
  }
  // Луч строго вверх или вниз: подпись над вершиной или под ней.
  const top = spot("top");
  if (top.anchor !== "middle" || top.y >= dot("top").y) {
    throw Error(`подпись сверху не сверху — ${JSON.stringify(top)}`);
  }
  const bottom = spot("bottom");
  if (bottom.anchor !== "middle" || bottom.y <= dot("bottom").y) {
    throw Error(`подпись снизу не снизу — ${JSON.stringify(bottom)}`);
  }
});
