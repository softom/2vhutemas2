/**
 * «Профили площадей»: поп-ап полного вида и калькулятор площадей.
 *
 * Первичный HTML карточки лёгкий: полного вида в нём нет — он приходит по
 * требованию, когда читатель нажал «Исследовать» (Р22, Р4). Калькулятор
 * считает на клиенте по диапазонам, которые прислал сервер: своих запросов
 * виджет не делает (С6).
 *
 * Экземпляров виджета на странице может быть несколько: каждый подключается
 * отдельно, со своим адресом подгрузки и своими обработчиками (Р13, Р14).
 */
import { loadWidgetPart, openWidgetDialog } from "./widgetModes";

/** Диапазон площади на одно место (или площади — для постоянных зон). */
interface SeatRange {
  title: string;
  lo: number;
  hi: number;
  norm: boolean;
  fixed: boolean;
}

/** Число с разрядами — как на сервере. */
function num(value: number): string {
  return Math.round(value).toLocaleString("ru-RU");
}

/** Дробное число с двумя знаками: 0,80. */
function dec(value: number): string {
  return (Math.round(value * 100) / 100).toLocaleString("ru-RU");
}

/** Площадь округляется до сотни — как в карточке программы. */
function round100(value: number): number {
  return Math.round(value / 100) * 100;
}

/**
 * Калькулятор «Программа по числу мест».
 *
 * Диапазоны пришли с сервера: клиент только умножает их на число мест и
 * пересобирает таблицу. Своих запросов у него нет.
 */
function mountCalculator(root: HTMLElement): void {
  const raw = root.dataset.zonesCalc;
  if (!raw) return;
  let data: Record<string, SeatRange[]>;
  try {
    data = JSON.parse(raw) as Record<string, SeatRange[]>;
  } catch {
    return;
  }
  const input = root.querySelector<HTMLInputElement>("[data-zones-seats]");
  const table = root.querySelector<HTMLElement>(".zones-calc-table");
  const body = table?.querySelector("tbody");
  if (!input || !table || !body) return;
  const foot = table.querySelector("tfoot");

  function selectedType(): string {
    const checked = root.querySelector<HTMLInputElement>("[data-zones-calc-type-choice]:checked");
    return checked?.dataset.zonesCalcTypeChoice ?? root.dataset.zonesCalcType ?? "";
  }

  function render(): void {
    const ranges = data[selectedType()] ?? [];
    const seats = Math.max(0, Number(input!.value.replace(",", ".")) || 0);
    body!.innerHTML = ranges.map((range) => {
      const perSeat = range.fixed
        ? "постоянная"
        : Math.abs(range.hi - range.lo) < 0.005
        ? dec(range.lo)
        : `${dec(range.lo)} — ${dec(range.hi)}`;
      const low = round100(range.fixed ? range.lo : range.lo * seats);
      const high = round100(range.fixed ? range.hi : range.hi * seats);
      const area = range.fixed
        ? low === high
          ? `${num(low)} м²`
          : `${num(low)} — ${num(high)} м²`
        : !seats
        ? "—"
        : low === high
        ? `${num(low)} м²`
        : `${num(low)} — ${num(high)} м²`;
      return `<tr><td>${range.title}${range.norm ? " *" : ""}</td><td>${perSeat}</td><td>${area}</td></tr>`;
    }).join("");
    const cell = foot?.querySelector("[data-zones-calc-total]");
    if (!cell) return;
    if (!seats) {
      cell.textContent = "—";
      return;
    }
    const low = ranges.reduce((sum, range) => sum + (range.fixed ? range.lo : range.lo * seats), 0);
    const high = ranges.reduce((sum, range) => sum + (range.fixed ? range.hi : range.hi * seats), 0);
    cell.textContent = `${num(round100(low))} — ${num(round100(high))} м²`;
  }

  input.addEventListener("input", render);
  for (const choice of root.querySelectorAll<HTMLInputElement>("[data-zones-calc-type-choice]")) {
    choice.addEventListener("change", render);
  }
  render();
}

/**
 * Кнопка «Исследовать»: полный вид открывается по требованию.
 *
 * Содержимое приходит с сервера и показывается в общем системном диалоге
 * (Р4); после закрытия фокус возвращается на кнопку.
 */
function mountResearch(root: ParentNode): void {
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-zones-research]")) {
    if (button.dataset.zonesReady === "true") continue;
    const url = button.dataset.zonesUrl ?? "";
    if (!url) continue;
    button.dataset.zonesReady = "true";
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = "Загружаем…";
      try {
        const html = await loadWidgetPart(url);
        const dialog = openWidgetDialog(html, "Профили площадей", button);
        for (const calc of dialog.querySelectorAll<HTMLElement>(".zones-calc")) mountCalculator(calc);
      } finally {
        button.disabled = false;
        button.textContent = "Исследовать";
      }
    });
  }
}

/** Подключить виджет на странице: кнопка полного вида и калькулятор. */
export function mountZonesProfile(root: ParentNode = document): void {
  mountResearch(root);
  for (const calc of root.querySelectorAll<HTMLElement>(".zones-calc")) mountCalculator(calc);
}
