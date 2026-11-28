/**
 * Общий каркас виджетов (стандарт «Вх²»): заголовок с переключателем профиля.
 *
 * Правило одно для всех виджетов: раскрытый профиль (режим 2) открывается и
 * закрывается из заголовка — пиктограммой-шевроном справа от названия.
 * Второго места управления нет: подпись профиля в теле виджета остаётся
 * только запасным путём для гостя без JavaScript (Р-65, Р-69).
 *
 * Модуль общий: его может использовать любой виджет с профилем. Разметка
 * серверная — знак идёт в HTML инлайном и виден гостю без клиента; клиент
 * лишь переносит управление в заголовок и ведёт состояние кнопки
 * (`web/src/widgetChrome.ts`).
 */
import { escapeHtml as e } from "./site.ts";

/** Пиктограмма-шеврон: сетка 16×16, `currentColor`, толщина линии 1.4. */
export function widgetChevronSvg(): string {
  return '<svg class="widget-chrome-icon" viewBox="0 0 16 16" width="16" height="16" fill="none" ' +
    'stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" ' +
    'aria-hidden="true" focusable="false"><path d="M3.6 6.3 8 10.7l4.4-4.4"/></svg>';
}

/** Подписи переключателя: клиент берёт их из разметки, а не из своего кода. */
export interface WidgetToggleLabels {
  /** Подпись закрытого профиля. */
  closed?: string;
  /** Подпись раскрытого профиля. */
  open?: string;
}

/**
 * Переключатель профиля в заголовке виджета.
 *
 * Кнопка стоит рядом с подписью и указывает на блок профиля (`targetId`).
 * Разметка приходит с `hidden`: без JavaScript переключателя нет, и гость
 * раскрывает профиль родной подписью в теле виджета. Клиент снимает `hidden`
 * и прячет родную подпись — управление остаётся в одном месте.
 */
export function widgetProfileToggle(targetId: string, labels: WidgetToggleLabels = {}): string {
  const closed = labels.closed ?? "Развернуть профиль";
  const open = labels.open ?? "Свернуть профиль";
  return `<button type="button" class="widget-chrome-toggle" data-widget-profile-toggle ` +
    `data-widget-profile-target="${e(targetId)}" aria-expanded="false" aria-controls="${e(targetId)}" ` +
    `title="${e(closed)}" aria-label="${e(closed)}" ` +
    `data-label-closed="${e(closed)}" data-label-open="${e(open)}" hidden>${widgetChevronSvg()}</button>`;
}

/**
 * Заголовок виджета: подпись и, если задан профиль, переключатель.
 *
 * `summary` остаётся первым потомком `<details>` — он сворачивает виджет
 * целиком, как и прежде. Переключатель профиля стоит рядом с ним, но не
 * внутри: кнопка в `summary` сделала бы вложенный интерактивный элемент.
 */
export function widgetHead(options: {
  /** Название виджета. */
  title: string;
  /** Уровень заголовка для роли `heading`. */
  level?: number;
  /** Идентификатор блока профиля: с ним в заголовке появляется переключатель. */
  profileId?: string | null;
  /** Дополнительный класс подписи заголовка. */
  titleClass?: string;
}): string {
  const titleClass = options.titleClass ? ` ${options.titleClass}` : "";
  const title = `<span class="widget-chrome-title${titleClass}" role="heading" aria-level="${
    options.level ?? 2
  }">${e(options.title)}</span>`;
  const toggle = options.profileId ? widgetProfileToggle(options.profileId) : "";
  return `<summary class="widget-chrome-summary">${title}</summary>${toggle}`;
}
