import { valueLinkHtml } from "./valueLinks.ts";

/** Адрес значения показывается ссылкой: текст ссылки — сам адрес. */
Deno.test("адрес значения становится ссылкой наружу", () => {
  const html = valueLinkHtml("https://example.com/page?a=1");
  if (html !== '<a href="https://example.com/page?a=1" rel="noopener">https://example.com/page?a=1</a>') {
    throw Error(`ссылка построена неверно: ${html}`);
  }
});

/** Ведущие и хвостовые пробелы не мешают: адрес обрезается. */
Deno.test("адрес с пробелами по краям обрезается", () => {
  const html = valueLinkHtml("  https://example.com/page  ");
  if (html !== '<a href="https://example.com/page" rel="noopener">https://example.com/page</a>') {
    throw Error(`пробелы не убраны: ${html}`);
  }
});

/** Чужие схемы и подделки не становятся ссылками: значение остаётся текстом. */
Deno.test("не адрес остаётся текстом", () => {
  for (const text of [
    "javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "ftp://example.com/file",
    "mailto:mail@example.com",
    "http:example.com",
    "https://",
    "Адрес страницы",
    "",
    null,
  ]) {
    if (valueLinkHtml(text) !== null) {
      throw Error(`«${text}» не должен стать ссылкой`);
    }
  }
});

/** В href не попадает мусор: кавычки и угловые скобки экранируются. */
Deno.test("значение с кавычками экранируется", () => {
  const html = valueLinkHtml('https://example.com/a"b');
  if (!html || html.includes('"b"')) {
    throw Error(`кавычки не экранированы: ${html}`);
  }
  if (!html.includes("&quot;")) {
    throw Error(`кавычки не заменены на &quot;: ${html}`);
  }
});
