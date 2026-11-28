import { widgetChevronSvg, widgetHead, widgetProfileToggle } from "./widgetChrome.ts";

Deno.test("widget head keeps the summary first and adds the profile toggle beside it", () => {
  const html = widgetHead({ title: "Стилистические решения", level: 2, profileId: "style-s-1-profile" });
  if (!html.startsWith('<summary class="widget-chrome-summary">')) throw Error("заголовок не summary");
  if (!html.includes('<span class="widget-chrome-title" role="heading" aria-level="2">')) {
    throw Error("нет роли заголовка");
  }
  if (!html.includes("Стилистические решения")) throw Error("потеряно название");
  // Переключатель — рядом с подписью, но не внутри summary: кнопка в summary
  // сделала бы вложенный интерактивный элемент.
  const summary = html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? "";
  if (!summary) throw Error("нет заголовка");
  if (summary.includes("<button")) throw Error("кнопка внутри summary");
  if (!html.includes('data-widget-profile-toggle')) throw Error("нет переключателя");
  if (!html.includes('data-widget-profile-target="style-s-1-profile"')) throw Error("нет адреса профиля");
  if (!html.includes('aria-controls="style-s-1-profile"')) throw Error("нет связи с профилем");
  if (!html.includes('aria-expanded="false"')) throw Error("нет состояния");
  // Без клиента переключателя нет: родная подпись профиля остаётся путём гостя.
  if (!/<button[^>]*\bhidden\b/.test(html)) throw Error("переключатель виден без клиента");
  // Пиктограмма — по паспорту «Вх²»: сетка 16×16, currentColor, линия 1.4.
  const icon = widgetChevronSvg();
  if (!icon.includes('viewBox="0 0 16 16"')) throw Error("не та сетка знака");
  if (!icon.includes('stroke="currentColor"')) throw Error("знак не текущим цветом");
  if (!icon.includes('stroke-width="1.4"')) throw Error("не та толщина линии");
  if (!icon.includes('aria-hidden="true"')) throw Error("знак не скрыт от чтения");
});

Deno.test("widget head without a profile carries no toggle and escapes the title", () => {
  const html = widgetHead({ title: "<b>Стили</b>" });
  if (html.includes("data-widget-profile-toggle")) throw Error("переключатель без профиля");
  if (html.includes("<b>")) throw Error("название не экранировано");
  if (!html.includes("&lt;b&gt;Стили&lt;/b&gt;")) throw Error("название потеряно");
});

Deno.test("profile toggle keeps its own labels for the client", () => {
  const html = widgetProfileToggle("p-1", { closed: "Открыть", open: "Закрыть" });
  if (!html.includes('data-label-closed="Открыть"')) throw Error("нет подписи закрытого");
  if (!html.includes('data-label-open="Закрыть"')) throw Error("нет подписи раскрытого");
  if (!html.includes('aria-label="Открыть"')) throw Error("нет доступного имени");
  if (!html.includes('title="Открыть"')) throw Error("нет подсказки");
});
