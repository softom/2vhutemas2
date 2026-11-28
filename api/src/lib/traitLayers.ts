/**
 * Пять физических слоёв здания — реестр для кольца морфологических признаков.
 *
 * Источник — [«Классификация — цвета и пиктограммы»](Классификация%20—%20цвета%20и%20пиктограммы.md):
 * 40 признаков оси `morphological_trait` разложены по пяти слоям здания, у
 * слоя свой цвет. Реестр нужен кольцу признаков: девять тонких равных долек
 * в круге нечитаемы, а слои читаются сразу.
 *
 * Ключ реестра — UID понятия: внутренние связи проекта идут по UID. Признак
 * вне реестра попадает в «Прочие признаки» — кольцо остаётся честным и не
 * теряет ни одного найденного признака.
 */

/** Слой здания: название, цвет и признаки, которые ему принадлежат. */
export interface TraitLayer {
  /** Ключ слоя — он же ключ пары «сектор ↔ легенда». */
  key: string;
  /** Короткое имя слоя для легенды. */
  title: string;
  /** Полное имя слоя — для подсказки и доступного описания. */
  fullTitle: string;
  /** Цвет слоя из реестра классификации. */
  color: string;
  /** UID понятий-признаков слоя. */
  uids: number[];
}

/** Пять физических слоёв здания — в порядке чтения снизу вверх. */
export const TRAIT_LAYERS: readonly TraitLayer[] = Object.freeze([
  {
    key: "tectonics",
    title: "Конструкция",
    fullTitle: "Несущая тектоника и перекрытия",
    color: "#4C5661",
    uids: [3358, 3359, 3615, 3616, 3617, 3618, 3619, 3620, 3621],
  },
  {
    key: "volume",
    title: "Объём",
    fullTitle: "Объёмно-пространственная композиция",
    color: "#7D5B3B",
    uids: [3622, 3623, 3624, 3625, 3626, 3627, 3628, 3629, 3630, 3631, 3632],
  },
  {
    key: "light",
    title: "Свет",
    fullTitle: "Свет и остекление",
    color: "#3B6E8C",
    uids: [3361, 3633, 3634, 3635, 3636, 3637],
  },
  {
    key: "material",
    title: "Материал",
    fullTitle: "Материальность и поверхность",
    color: "#8A5A44",
    uids: [3360, 3653, 3638, 3639, 3640, 3641, 3642],
  },
  {
    key: "sign",
    title: "Знак",
    fullTitle: "Знак, ордер и пластика фасада",
    color: "#8E3B46",
    uids: [3643, 3644, 3645, 3646, 3647, 3648, 3649],
  },
] as TraitLayer[]);

/** Признаки вне реестра: свой слой, чтобы кольцо не теряло часть данных. */
export const OTHER_TRAITS_LAYER: TraitLayer = Object.freeze({
  key: "other",
  title: "Прочие признаки",
  fullTitle: "Прочие признаки",
  color: "#8A8479",
  uids: [],
}) as TraitLayer;

const BY_UID = new Map<number, TraitLayer>();
for (const layer of TRAIT_LAYERS) {
  for (const uid of layer.uids) BY_UID.set(uid, layer);
}

/** Слой признака по UID понятия; неизвестный признак — «Прочие признаки». */
export function traitLayerOf(conceptId: number | null | undefined): TraitLayer {
  const uid = Number(conceptId);
  if (!Number.isFinite(uid)) return OTHER_TRAITS_LAYER;
  return BY_UID.get(uid) ?? OTHER_TRAITS_LAYER;
}

/** Сколько признаков реестра — контроль полноты таблицы слоёв. */
export const TRAIT_LAYER_TOTAL = TRAIT_LAYERS.reduce((sum, layer) => sum + layer.uids.length, 0);
