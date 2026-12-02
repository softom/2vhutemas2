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
