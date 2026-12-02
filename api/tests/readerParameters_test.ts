import { tableValueHtml, valueLink } from "../src/routes/pages.ts";
import type { CardValue } from "../src/lib/publicCard.ts";

Deno.test("Карточка понятия показывает образец, знак и только заполненные имена", () => {
  const color = valueLink({value_type:"color", text_value:"#783E6B"} as CardValue);
  const icon = valueLink({value_type:"pictogram", title:"Знак понятия", text_value:"style_deconstructivism"} as CardValue);
  if (!color?.includes("background:#783E6B") || !icon?.includes("<svg")) throw Error("Нет образца или знака");
  const names = {parameter:"concept_names", title:"Переводы и синонимы", rows:[{concept_name_language:"ru"}]} as CardValue;
  if (tableValueHtml(names)) throw Error("Пустой список занял место");
  names.rows = [{concept_name_text:"деконструкция", concept_name_kind:"синоним", concept_name_language:"ru"}];
  const html = tableValueHtml(names);
  if (!html.includes("синоним · русский · деконструкция") || html.includes("<table")) throw Error(html);
});

Deno.test("Таблицы слоганов и признаков выводят русский, оригинал, ссылку на автора и год без пробела", () => {
  const slogans = {
    parameter: "concept_slogans",
    title: "Слоганы",
    rows: [{
      concept_slogan_ru: "Форма следует за вымыслом",
      concept_slogan_original: "Form follows fiction",
      concept_slogan_author: { id: 42, slug: "bernar-chumi", title: "Бернар Чуми", is_published: true },
      concept_slogan_year: 1994,
    }],
  } as unknown as CardValue;
  const html = tableValueHtml(slogans);
  if (!html.includes("Форма следует за вымыслом")) throw Error(html);
  if (!html.includes("<em>(Form follows fiction)</em>")) throw Error(html);
  if (!html.includes('<a href="/entities/bernar-chumi">Бернар Чуми</a>')) throw Error(html);
  if (!html.includes("1994") || html.includes("1\u00a0994") || html.includes("1 994")) throw Error(html);

  const generic = {
    parameter: "custom_table",
    title: "Прочее",
    columns: [{ code: "who", title: "Автор", unit: null, value_type: "entity", entity_type: "who" }],
    rows: [{ who: { id: 7, slug: "mark-uigli", title: "Марк Уигли" } }],
  } as unknown as CardValue;
  const gHtml = tableValueHtml(generic);
  if (!gHtml.includes('<a href="/entities/mark-uigli">Марк Уигли</a>')) throw Error(gHtml);
});
