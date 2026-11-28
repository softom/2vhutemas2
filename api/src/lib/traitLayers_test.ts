import { OTHER_TRAITS_LAYER, TRAIT_LAYERS, TRAIT_LAYER_TOTAL, traitLayerOf } from "./traitLayers.ts";

Deno.test("the layer registry covers the forty morphological traits", () => {
  if (TRAIT_LAYERS.length !== 5) throw Error(`слоёв ${TRAIT_LAYERS.length}`);
  if (TRAIT_LAYER_TOTAL !== 40) throw Error(`признаков в реестре ${TRAIT_LAYER_TOTAL}`);
  // Признак принадлежит ровно одному слою.
  const seen = new Set<number>();
  for (const layer of TRAIT_LAYERS) {
    for (const uid of layer.uids) {
      if (seen.has(uid)) throw Error(`признак ${uid} попал в два слоя`);
      seen.add(uid);
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(layer.color)) throw Error(`неверный цвет слоя ${layer.key}`);
    if (!layer.title.trim()) throw Error(`слою ${layer.key} нет названия`);
  }
  // Реестр совпадает с разбором слоёв: 9 + 11 + 6 + 7 + 7.
  const counts = TRAIT_LAYERS.map((layer) => layer.uids.length).join(",");
  if (counts !== "9,11,6,7,7") throw Error(`состав слоёв ${counts}`);
});

Deno.test("a trait of the registry finds its layer and an unknown one falls back", () => {
  if (traitLayerOf(3358).key !== "tectonics") throw Error("несущая тектоника не найдена");
  if (traitLayerOf(3361).key !== "light") throw Error("свет не найден");
  if (traitLayerOf(3649).key !== "sign") throw Error("знак не найден");
  // Признак вне реестра не теряется — он в «Прочих признаках».
  if (traitLayerOf(999999).key !== OTHER_TRAITS_LAYER.key) throw Error("нет запасного слоя");
  if (traitLayerOf(null).key !== OTHER_TRAITS_LAYER.key) throw Error("нет запасного слоя");
});
