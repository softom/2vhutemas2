/**
 * Реестр оси «Метод формообразования» — десять методов классификации.
 *
 * Ось `form_method` устроена как реестр: десять методов, и каждый метод —
 * категория оси. Радар показывает все вершины оси, а не только те, что нашлись
 * в связях карточки: иначе на бедной карточке диаграмма сходится к трём
 * вершинам и перестаёт быть диаграммой оси (решение пользователя 02.12.2026;
 * правило 10 стандарта «Вх²»: категории с нулём не прячутся).
 *
 * Состав — из базы: `app.entities` типа `form_method`, десять опубликованных
 * понятий. Ключ реестра — UID понятия: внутренние связи проекта идут по UID.
 * Название, слаг и цвет взяты из данных, поэтому подпись узла и ссылка ведут
 * на то самое понятие, а не на догадку.
 *
 * Понятие вне реестра не теряется: оно дописывается в конец списка, и диаграмма
 * остаётся честной (как «Прочие признаки» у слоёв здания).
 */

/** Метод оси формообразования: понятие и его данные. */
export interface MethodConcept {
  /** UID понятия — ключ реестра. */
  uid: number;
  /** Слаг понятия — адрес его страницы. */
  slug: string;
  /** Полное название понятия — как в базе. */
  title: string;
  /** Цвет понятия из данных (HEX). */
  color: string;
  /** Ключ знака понятия из реестра пиктограмм. */
  icon: string;
}

/** Десять методов оси формообразования — в порядке реестра классификации. */
export const METHOD_CONCEPTS: readonly MethodConcept[] = Object.freeze([
  {
    uid: 3344,
    slug: "classification-tectonic",
    title: "Тектонический / инженерно-конструктивный метод",
    color: "#8C6229",
    icon: "method_tectonic",
  },
  {
    uid: 3345,
    slug: "classification-functional",
    title: "Функционально-пространственный (диаграммный) метод",
    color: "#3D6E6B",
    icon: "method_functional",
  },
  {
    uid: 3346,
    slug: "classification-plastic",
    title: "Пластический / скульптурно-экспрессивный метод",
    color: "#9C4F3A",
    icon: "method_plastic",
  },
  {
    uid: 3347,
    slug: "classification-symbolic",
    title: "Знаково-символический / семиотический (ордерно-иконический) метод",
    color: "#8A4557",
    icon: "method_symbolic",
  },
  {
    uid: 3578,
    slug: "classification-perceptual",
    title: "Перцептивный / психофизиологический (феноменологический) метод",
    color: "#7A5170",
    icon: "method_perceptual",
  },
  {
    uid: 3579,
    slug: "classification-geometric",
    title: "Геометрико-пропорциональный (стереометрический) метод",
    color: "#7D5B30",
    icon: "method_geometric",
  },
  {
    uid: 3580,
    slug: "classification-modular",
    title: "Модульно-комбинаторный (структурный) метод",
    color: "#705E3C",
    icon: "method_modular",
  },
  {
    uid: 3581,
    slug: "classification-environmental",
    title: "Средовой / ландшафтно-климатический метод",
    color: "#437056",
    icon: "method_environmental",
  },
  {
    uid: 3582,
    slug: "classification-typological",
    title: "Типологический / градостроительно-морфологический метод",
    color: "#4A6673",
    icon: "method_typological",
  },
  {
    uid: 3583,
    slug: "classification-algorithmic",
    title: "Алгоритмический / генеративно-параметрический метод",
    color: "#55558C",
    icon: "method_algorithmic",
  },
] as MethodConcept[]);

const BY_UID = new Map<number, MethodConcept>();
for (const method of METHOD_CONCEPTS) BY_UID.set(method.uid, method);

/** Метод реестра по UID понятия; понятия вне реестра — нет. */
export function methodConceptOf(uid: number | null | undefined): MethodConcept | null {
  const id = Number(uid);
  if (!Number.isFinite(id)) return null;
  return BY_UID.get(id) ?? null;
}

/** Сколько методов в реестре оси — контроль полноты таблицы. */
export const METHOD_CONCEPT_TOTAL = METHOD_CONCEPTS.length;
