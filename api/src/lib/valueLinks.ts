/**
 * Внешний адрес в значении параметра — ссылка наружу.
 *
 * В карточке значение вида «text» может оказаться адресом страницы: «Адрес
 * страницы», «Ссылка на Википедию», «Регистрация». Такой адрес показываем
 * ссылкой — как уже сделано в разделах «Источники», «Первоисточник» и
 * у видео (Р-65, Р-69).
 *
 * Схема строгая: в href попадает только http(s) с хостом. Произвольный
 * текст значения остаётся текстом — иначе в разметку попал бы мусор.
 * Модуль чистый: без БД и настроек, чтобы покрыть его тестом без сервера.
 */
import { escapeHtml } from "./site.ts";

/**
 * Ссылка на внешний адрес — по самому адресу, как в разделе «Источники».
 * Не адрес — `null`: значение показывается обычным текстом.
 */
export function valueLinkHtml(text: string | null | undefined): string | null {
  const value = (text ?? "").trim();
  if (!value || !/^https?:\/\//i.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return null;
  return `<a href="${escapeHtml(url.href)}" rel="noopener">${escapeHtml(value)}</a>`;
}
