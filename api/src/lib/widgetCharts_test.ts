import { donutSectors, donutSvg, type ChartSegment } from "./widgetCharts.ts";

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
