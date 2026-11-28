/**
 * Общий каркас виджетов (стандарт «Вх²»): переключатель профиля в заголовке.
 *
 * Кнопка в заголовке раскрывает и свертывает профиль виджета: компактная
 * сводка уступает ему место. Управление одно — в заголовке; родная подпись
 * профиля в теле виджета остаётся запасным путём и прячется, как только
 * клиент взял управление на себя (Р-65, Р-69).
 *
 * Модуль общий: его может использовать любой виджет с профилем. Разметку
 * кнопки даёт сервер (`api/src/lib/widgetChrome.ts`).
 */

/** Подпись переключателя: своя для закрытого и раскрытого профиля. */
function labels(button: HTMLElement): { closed: string; open: string } {
  return {
    closed: button.dataset.labelClosed ?? "Развернуть профиль",
    open: button.dataset.labelOpen ?? "Свернуть профиль",
  };
}

/** Состояние кнопки — по состоянию профиля. */
function sync(button: HTMLElement, target: HTMLDetailsElement) {
  const text = labels(button);
  const label = target.open ? text.open : text.closed;
  button.setAttribute("aria-expanded", target.open ? "true" : "false");
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  button.classList.toggle("is-open", target.open);
}

/**
 * Подключить переключатели профиля на странице.
 *
 * Повторный вызов безопасен: кнопка, уже подключённая, не переподключается.
 */
export function mountWidgetChrome(root: ParentNode = document): void {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-widget-profile-toggle]")];
  for (const button of buttons) {
    if (button.dataset.widgetChromeReady === "true") continue;
    const id = button.dataset.widgetProfileTarget ?? "";
    const target = document.getElementById(id);
    if (!(target instanceof HTMLDetailsElement)) continue;
    button.dataset.widgetChromeReady = "true";
    // Родная подпись профиля — запасной путь гостю без JavaScript.
    const native = target.querySelector<HTMLElement>(":scope > summary");
    if (native) native.hidden = true;
    button.hidden = false;
    target.addEventListener("toggle", () => sync(button, target));
    button.addEventListener("click", () => {
      target.open = !target.open;
      sync(button, target);
    });
    sync(button, target);
  }
}
