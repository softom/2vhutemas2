/** A research date needs a dated source passage and affirmative evidence of the event. */
export function dateEvidenceIssue(parameter:string, value:{date_start_year?:number;date_end_year?:number|null}, quote:string, rationale:string) {
  const absent = /(?:сведени\S*|данны\S*|информаци\S*|подтверждени\S*)[^.!?]{0,80}(?:отсутствуют|отсутствует|нет(?![а-яё])|не найден|не указан)|(?:нет|отсутствуют|отсутствует)\s+(?:сведени|данных|информаци|подтверждени)|не (?:проводил|осуществлял|реконструир|утрачен|снес)|no (?:evidence|information)|not (?:demolished|reconstructed)/iu;
  if (absent.test(rationale)) return "Обоснование указывает на отсутствие подтверждения события";
  if (!quote || ![value.date_start_year,value.date_end_year].filter(y=>y!=null).every(y=>new RegExp("(?<![0-9])"+y+"(?![0-9])").test(quote)))
    return "Цитата должна подтверждать предложенный год события";
  if (parameter==="publication" && /(?:публикация|материал|статья|источник|новость)[^!?\n]{0,100}(?:датирован|опубликован|вышл)|дата публикации (?:статьи|материала|источника)/iu.test(rationale))
    return "Указана дата публикации источника";
  return "";
}

