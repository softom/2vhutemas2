import { METHOD_CONCEPTS, METHOD_CONCEPT_TOTAL, methodConceptOf } from "./methodRegistry.ts";

Deno.test("the method registry covers the ten methods of the axis", () => {
  if (METHOD_CONCEPTS.length !== 10) throw Error(`методов ${METHOD_CONCEPTS.length}`);
  if (METHOD_CONCEPT_TOTAL !== 10) throw Error(`методов в реестре ${METHOD_CONCEPT_TOTAL}`);
  const seen = new Set<number>();
  for (const method of METHOD_CONCEPTS) {
    if (seen.has(method.uid)) throw Error(`метод ${method.uid} попал в реестр дважды`);
    seen.add(method.uid);
    if (!/^#[0-9A-Fa-f]{6}$/.test(method.color)) throw Error(`неверный цвет метода ${method.uid}`);
    if (!method.title.trim()) throw Error(`методу ${method.uid} нет названия`);
    if (!method.slug.trim()) throw Error(`методу ${method.uid} нет слага`);
    if (!method.icon.trim()) throw Error(`методу ${method.uid} нет знака`);
  }
});

Deno.test("a method of the registry is found by its UID and an unknown one is not", () => {
  if (methodConceptOf(3344)?.slug !== "classification-tectonic") throw Error("тектонический не найден");
  if (methodConceptOf(3583)?.slug !== "classification-algorithmic") throw Error("алгоритмический не найден");
  if (methodConceptOf(999999) !== null) throw Error("чужая нашлась");
  if (methodConceptOf(null) !== null) throw Error("пустое нашлось");
});
