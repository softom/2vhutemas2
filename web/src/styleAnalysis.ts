/**
 * «Стилистические решения»: поп-ап полного вида и подгрузка частей.
 *
 * Первичный HTML карточки лёгкий: в нём нет ни вкладок «Близкие объекты»
 * и «Источники», ни подсказок по строкам профиля (Р22). Они приходят по
 * требованию, когда читатель их запросил: поп-ап открывается по кнопке
 * «Исследовать» (Р4, Р6), вкладки — при выборе, подсказка — при наведении,
 * фокусе или касании строки (Р19).
 *
 * Экземпляров виджета на странице может быть несколько: каждый подключается
 * отдельно, со своим адресом подгрузки и своими обработчиками (Р13, Р14).
 */
import { loadWidgetPart, openWidgetDialog } from "./widgetModes";

/** Панель полного вида по её признаку. */
function part(html: string, name: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.querySelector(`[data-style-pane="${name}"]`)?.innerHTML ?? "";
}

/**
 * Место подсказки — прямо под понятием, которое её открыло.
 *
 * Уехавшая в сторону плашка пряталась раньше, чем её успели прочесть: до
 * неё не дотянуться мышью, а в ней — источник и цитата, по ним ходят.
 * Поэтому подсказка встаёт под сам элемент, а если края слота не хватает —
 * сдвигается внутрь: горизонтальной прокрутки быть не должно.
 */
function placeTip(tip: HTMLElement, trigger: HTMLElement, holder: HTMLElement): void {
  const widget = tip.closest<HTMLElement>(".style-analysis");
  if (!widget) return;
  const parent = (tip.offsetParent as HTMLElement | null) ??
    (holder.offsetParent as HTMLElement | null) ?? widget;
  // Раскладку читаем до замера: без этого размеры нулевые.
  void tip.offsetWidth;
  const tipBox = tip.getBoundingClientRect();
  const triggerBox = trigger.getBoundingClientRect();
  const parentBox = parent.getBoundingClientRect();
  const parentStyle = getComputedStyle(parent);
  // Начало отсчёта — край внутренней рамки опоры, а не её внешний край.
  const originX = parentBox.left + parseFloat(parentStyle.borderLeftWidth || "0");
  const originY = parentBox.top + parseFloat(parentStyle.borderTopWidth || "0");
  const widgetBox = widget.getBoundingClientRect();
  let left = triggerBox.left - originX;
  const minLeft = widgetBox.left - originX;
  // Ширину скрытой плашки не узнать — прижимать её тогда нечем, оставляем как есть.
  if (tipBox.width > 0) {
    const maxLeft = widgetBox.right - tipBox.width - originX;
    left = Math.max(minLeft, Math.min(left, Math.max(minLeft, maxLeft)));
  }
  tip.style.right = "auto";
  tip.style.bottom = "auto";
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(triggerBox.bottom - originY + 4)}px`;
}

/**
 * Подсказка строки: адрес строки — связь, фаза и часть объекта (Р15).
 * Подсказка показывает ровно те свидетельства, из которых получена оценка
 * строки, — столько же, сколько показывает полный вид.
 *
 * Подсказка плашки сводки — адрес понятия: плашка показывает понятие сразу,
 * без фазы и части объекта, поэтому и связи у неё — все (сводка, Р22).
 */
function hintUrl(base: string, trigger: HTMLElement): string {
  const params = new URLSearchParams({
    part: "hint",
    link: trigger.dataset.styleHint ?? "",
    phase: trigger.dataset.stylePhase ?? "",
    zone: trigger.dataset.styleZone ?? "",
  });
  const concept = trigger.dataset.styleConcept ?? "";
  if (concept) {
    params.set("concept", concept);
    params.set("axis", trigger.dataset.styleAxis ?? "");
  }
  return `${base}?${params.toString()}`;
}

/**
 * Подсветка пары «сектор ↔ легенда» (прогрессивное улучшение): наведение
 * или фокус на пункте легенды подсвечивает сектор кольца и наоборот.
 *
 * Без JavaScript диаграммы остаются полноценными — подсветка только
 * украшение. Ключ пары один и тот же у сектора и у пункта легенды
 * (`data-chart-key`), поэтому легенда может состоять из нескольких пунктов
 * на один сектор — как слои здания в кольце признаков.
 */
function mountCharts(widget: HTMLElement) {
  const items = [...widget.querySelectorAll<HTMLElement>("[data-chart-key]")];
  if (!items.length) return;
  const rings = [...widget.querySelectorAll<HTMLElement>(".chart-ring")];
  const byKey = new Map<string, HTMLElement[]>();
  for (const item of items) {
    const key = item.dataset.chartKey ?? "";
    if (!key) continue;
    const list = byKey.get(key) ?? [];
    list.push(item);
    byKey.set(key, list);
  }
  let active = "";
  const apply = (key: string) => {
    if (key === active) return;
    active = key;
    for (const [name, list] of byKey) {
      const on = name === key;
      for (const item of list) item.classList.toggle("is-active", on);
    }
    for (const ring of rings) {
      const owns = Boolean(key) &&
        ring.querySelector(`[data-chart-key="${CSS.escape(key)}"]`) !== null;
      ring.classList.toggle("has-active", owns);
    }
  };
  for (const item of items) {
    const key = item.dataset.chartKey ?? "";
    if (!key) continue;
    item.addEventListener("mouseenter", () => apply(key));
    item.addEventListener("mouseleave", () => apply(""));
    item.addEventListener("focusin", () => apply(key));
    item.addEventListener("focusout", () => apply(""));
    item.addEventListener("touchstart", () => {
      apply(key);
      window.setTimeout(() => apply(""), 1600);
    }, { passive: true });
  }
}

/**
 * Колесо над подсказкой не перехватывает страницу.
 *
 * Список связей понятия не помещается в пол-экрана: плашка длиннее окна и
 * прокручивается сама. Пока колесо уходило в плашку, читатель не мог уйти
 * вниз по странице, если курсор оставался над ней, — это и есть «перехват
 * прокрутки» (решение пользователя 01.12.2026). Теперь колесо прокручивает
 * страницу (или диалог полного вида), а длинный список читается по полосе
 * прокрутки и с клавиатуры.
 *
 * Обработчик один на документ: в полном виде подсказки приходят от сервера
 * вместе с разметкой, клиент их не подключает — иначе правило работало бы
 * только в компактной сводке.
 */
function scrollHost(element: HTMLElement): Element | null {
  let node = element.parentElement;
  while (node) {
    // Модальный диалог — свой контекст прокрутки: страница под ним не крутится,
    // и колесо не должно уходить туда.
    if (node instanceof HTMLDialogElement) return node;
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 1) {
      return node;
    }
    node = node.parentElement;
  }
  return document.scrollingElement;
}

let wheelBound = false;

function bindWheel(): void {
  if (wheelBound) return;
  wheelBound = true;
  document.addEventListener("wheel", (event) => {
    const target = event.target as Element | null;
    const tip = target?.closest?.(".witness-popup");
    if (!tip) return;
    const host = scrollHost(tip as HTMLElement);
    if (!host) return;
    // Колесо уходит тому, кто ещё может прокрутиться: сначала страница (или
    // диалог полного вида), а если она уже в конце — сама подсказка со своим
    // длинным списком. Плашка никогда не забирает колесо себе насильно.
    const rest = host.scrollHeight - host.clientHeight - host.scrollTop;
    if (event.deltaY > 0 ? rest <= 1 : host.scrollTop <= 1) return;
    event.preventDefault();
    const before = host.scrollTop;
    host.scrollBy({ top: event.deltaY, left: event.deltaX });
    if (host.scrollTop === before) {
      // Хост не сдвинулся: под модальным диалогом страница не крутится.
      // Тогда прокручиваем саму подсказку — список должен читаться.
      (tip as HTMLElement).scrollBy({ top: event.deltaY, left: event.deltaX });
    }
  }, { passive: false });
}

/** Один экземпляр виджета: свои вкладки, своя кнопка и свои подсказки. */
function mountInstance(widget: HTMLElement) {
  const uid = widget.dataset.styleUid ?? "";
  if (!uid) return;
  // Путь без префикса API: его подставляет общий клиент вместе с токеном.
  const base = `/entities/${uid}/style-analysis`;
  let popup: string | null = null;
  const loadPopup = async (): Promise<string> => {
    popup ??= await loadWidgetPart(`${base}?part=popup`);
    return popup;
  };

  // Поп-ап полного вида — по действию читателя, не при загрузке страницы (Р6).
  widget.querySelector<HTMLButtonElement>("[data-style-research]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      openWidgetDialog(await loadPopup(), "Стилистический анализ", button);
    } catch {
      button.textContent = "Не удалось открыть";
    } finally {
      button.disabled = false;
    }
  });

  // Вкладки «Близкие объекты» и «Источники» — по требованию (Р22).
  widget.querySelectorAll<HTMLInputElement>("[data-style-tab]").forEach((input) => {
    input.addEventListener("change", async () => {
      if (!input.checked) return;
      const name = input.dataset.styleTab ?? "";
      if (name === "profile") return;
      const pane = widget.querySelector<HTMLElement>(`[data-style-pane="${name}"]`);
      if (!pane || pane.dataset.loaded === "true") return;
      pane.innerHTML = '<p class="style-loading">Загружаем…</p>';
      try {
        pane.innerHTML = part(await loadPopup(), name);
        pane.dataset.loaded = "true";
      } catch {
        pane.innerHTML = '<p class="hint">Не удалось загрузить.</p>';
      }
    });
  });

  // Подсветка пары «сектор ↔ легенда» — по наведению, фокусу или касанию.
  mountCharts(widget);

  // Подсказка — по требованию (Р22): свидетельства приходят по адресу.
  // Триггер — интерактивный элемент строки (процент поддержки, плашка
  // отрицания или ссылка на понятие), а сама плашка встаёт в строку: её
  // правила ждут прямого потомка строки (Р24). Строки сводки — свои: плашка
  // понятия, узел радара, пункт легенды, чип признака, строка оспаривания.
  widget.querySelectorAll<HTMLElement>("[data-style-hint], [data-style-concept]").forEach((trigger) => {
    const holder = trigger.closest<HTMLElement>(
      ".style-score, .style-objection, .style-plate, .style-radar-item, .style-radar-node, " +
      ".style-legend-item, .style-trait-chip, .style-objection-row",
    ) ?? trigger;
    let tip: HTMLElement | null = null;
    // Видимость ведёт клиент: класс на опоре держит плашку, пока указатель
    // идёт к её содержимому. Правило «:hover» для этого мало: между
    // понятием и плашкой есть зазор, и в этот момент наведение терялось —
    // подсказка гасла, и до источника мышью было не дотянуться (решение
    // пользователя 01.12.2026).
    let hideTimer: number | undefined;
    const show = () => {
      if (hideTimer !== undefined) {
        window.clearTimeout(hideTimer);
        hideTimer = undefined;
      }
      holder.classList.add("is-hinted");
    };
    const hideSoon = () => {
      if (hideTimer !== undefined) window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        hideTimer = undefined;
        holder.classList.remove("is-hinted");
      }, 900);
    };
    const hideOnFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      // Фокус ушёл в саму подсказку — плашке ещё рано исчезать.
      if (next && holder.contains(next)) return;
      hideSoon();
    };
    const load = async () => {
      if (trigger.dataset.hintLoaded === "true") {
        // Плашка уже приехала — место пересчитываем: раскладка могла поменяться.
        if (tip) placeTip(tip, trigger, holder);
        return;
      }
      const hintId = trigger.dataset.styleHintId ?? "";
      if (!hintId) return;
      const html = await loadWidgetPart(hintUrl(base, trigger));
      if (!html) return;
      const template = document.createElement("template");
      template.innerHTML = html;
      const node = template.content.firstElementChild;
      if (!node) return;
      const element = node as HTMLElement;
      tip = element;
      element.id = hintId;
      holder.append(element);
      placeTip(element, trigger, holder);
      element.addEventListener("mouseenter", show);
      element.addEventListener("mouseleave", hideSoon);
      element.addEventListener("focusout", hideOnFocusOut);
      trigger.setAttribute("aria-describedby", hintId);
      trigger.dataset.hintLoaded = "true";
    };
    const ask = () => {
      show();
      load().catch(() => {});
    };
    trigger.addEventListener("mouseenter", ask);
    trigger.addEventListener("mouseleave", hideSoon);
    trigger.addEventListener("focus", ask);
    trigger.addEventListener("focusout", hideOnFocusOut);
    trigger.addEventListener("touchstart", ask, { passive: true });
    trigger.addEventListener("touchend", hideSoon);
  });
}

/**
 * Подключение виджетов: каждый экземпляр на странице — отдельно (Р14).
 */
export function mountStyleAnalysis(root: ParentNode = document) {
  // Колесо над подсказкой: правило одно на страницу (см. bindWheel).
  bindWheel();
  root.querySelectorAll<HTMLElement>(".style-analysis[data-style-uid]").forEach((widget) => {
    mountInstance(widget);
  });
}
