/**
 * Стенд приёмки компактной сводки: рендер настоящего виджета на профиле
 * Гаосюна (UID 3667) — 2 направления, 6 методов, 9 признаков.
 *
 * Разметка сюда идёт из того же кода, что и на сервере, поэтому замер высоты
 * в браузере показывает то, что увидит читатель.
 *
 * Запуск: `deno run --allow-env tools/render_compact_fixture.ts` — разметка
 * виджета в stdout. По умолчанию — то, что видит читатель: радарная схема со
 * шкалой «лидер» (решение пользователя 29.11.2026). С аргументом `rings` —
 * кольцевые секторы, с аргументом `radar-share` — радар на честной доле от
 * 100% оси (сравнение шкал).
 */
import { styleAttributionWidgetHtml } from "../api/src/lib/styleAttributionWidget.ts";
import type { PublicRelationSet } from "../api/src/lib/publicRelationSets.ts";

interface Fixture {
  id: number;
  title: string;
  color: string;
  icon: string;
  sources: number[];
}

/** Направление: 7 и 1 голос из 8 — 87,5% и 12,5%. */
const STYLES: Fixture[] = [
  {
    id: 3713,
    title: "Биоморфная / бионическая архитектура",
    color: "#5B5A8C",
    icon: "style_biomorphic",
    sources: [1, 2, 3, 4, 5, 6, 7],
  },
  {
    id: 3614,
    title: "Прагматическая утопия и новая иконичность",
    color: "#6D4E8A",
    icon: "style_pragmatic_icon",
    sources: [8],
  },
];

/** Методы: 6, 3, 2, 1, 1, 1 голос из 14 — как на карточке. */
const METHODS: Fixture[] = [
  {
    id: 3347,
    title: "Знаково-символический / семиотический (ордерно-иконический) метод",
    color: "#8A4557",
    icon: "method_symbolic",
    sources: [1, 2, 3, 4, 5, 6],
  },
  {
    id: 3581,
    title: "Средовой / ландшафтно-климатический метод",
    color: "#437056",
    icon: "method_environmental",
    sources: [7, 8, 9],
  },
  {
    id: 3346,
    title: "Пластический / скульптурно-экспрессивный метод",
    color: "#9C4F3A",
    icon: "method_plastic",
    sources: [10, 11],
  },
  {
    id: 3578,
    title: "Перцептивный / психофизиологический (феноменологический) метод",
    color: "#7A5170",
    icon: "method_perceptual",
    sources: [12],
  },
  {
    id: 3344,
    title: "Тектонический / инженерно-конструктивный метод",
    color: "#8C6229",
    icon: "method_tectonic",
    sources: [13],
  },
  {
    id: 3345,
    title: "Функционально-пространственный (диаграммный) метод",
    color: "#3D6E6B",
    icon: "method_functional",
    sources: [14],
  },
];

/** Признаки: 4 — объём, 2 — конструкция, 2 — свет, 1 — материал. */
const TRAITS: Fixture[] = [
  {
    id: 3630,
    title: "Биоморфная оболочка",
    color: "#7D5B3B",
    icon: "trait_biomorphic_shell",
    sources: [1, 2],
  },
  {
    id: 3627,
    title: "Кровля-площадь / кровля-пандус",
    color: "#7D5B3B",
    icon: "trait_roof_ramp",
    sources: [3, 4],
  },
  {
    id: 3622,
    title: "Асимметричная композиция разновысотных корпусов",
    color: "#7D5B3B",
    icon: "trait_asymmetric",
    sources: [5, 6],
  },
  {
    id: 3629,
    title: "Фрагментированные наклонные объёмы",
    color: "#7D5B3B",
    icon: "trait_shards",
    sources: [7, 8],
  },
  {
    id: 3615,
    title: "Опоры-пилоны",
    color: "#4C5661",
    icon: "trait_pilotis",
    sources: [9, 10],
  },
  {
    id: 3618,
    title: "Гиперболоидная решётка / диагрид",
    color: "#4C5661",
    icon: "trait_diagrid",
    sources: [11, 12],
  },
  {
    id: 3637,
    title: "Окна-иллюминаторы / окна-соты",
    color: "#3B6E8C",
    icon: "trait_porthole",
    sources: [13, 14],
  },
  {
    id: 3634,
    title: "Сплошной стеклянный фасад",
    color: "#3B6E8C",
    icon: "trait_curtain_wall",
    sources: [15, 16],
  },
  {
    id: 3638,
    title: "Гладкая белая штукатурка",
    color: "#8A5A44",
    icon: "trait_white_plaster",
    sources: [17],
  },
];

function link(fixture: Fixture, index: number, axis: string, role: string, roleId: string) {
  return {
    id: index,
    // Идентификатор связи приходит из драйвера `bigint` — фикстура повторяет
    // боевой тип, иначе стенд не поймает расхождение с реестром оси (UID
    // в реестре — число).
    other_id: BigInt(fixture.id),
    other_type_id: axis,
    other_type_code: axis,
    other_title: fixture.title,
    other_slug: `concept-${fixture.id}`,
    other_root: "",
    role,
    role_id: roleId,
    role_title: role === "classification_membership" ? "Принадлежность" : "Наличие признака",
    direction: "outgoing" as const,
    justification: "Обоснование из источника.",
    concept_color: fixture.color,
    concept_icon: fixture.icon,
    citations: fixture.sources.map((source) => ({
      source_entity_id: source,
      source_title: `Источник ${source}`,
      source_slug: `source-${source}`,
      phase: "",
      zone: "",
      locator: "",
      quote: "",
    })),
  };
}

const links = [
  ...STYLES.map((f, i) => link(f, i + 1, "art_styles", "classification_membership", "membership")),
  ...METHODS.map((f, i) => link(f, i + 10, "form_method", "classification_trait", "trait")),
  ...TRAITS.map((f, i) => link(f, i + 30, "morphological_trait", "classification_trait", "trait")),
];

const set = {
  id: "fixture-style-solutions",
  code: "style_solutions",
  title: "Стилистические решения",
  side: "left",
  fields: [],
  links,
} as unknown as PublicRelationSet;

const variant = Deno.args[0] ?? "";
const charts = variant === "rings"
  ? { style: "rings" as const }
  : variant === "radar-share"
  ? { style: "radar" as const, scale: "share" as const }
  : {};
console.log(styleAttributionWidgetHtml(set, null, 3667, charts));
