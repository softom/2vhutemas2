/**
 * Площадные программы записей — общий слой чтения (стандарт «Вх²» § 2,
 * критерий 6 «Единый доступ к данным по UID»).
 *
 * Виджет «Профили площадей» не держит числа в файле страницы: он читает
 * строки площадной программы записей по их UID — теми же средствами, что и
 * карточка (app.snapshot_value, app.table_rows_json). Поэтому гость видит
 * опубликованное, редактор — рабочее, а чужие черновики не утекают.
 *
 * Правила подсчёта — как в прежней странице модели (tools/zones_docs.py):
 *  · в итог входят строки без «В итог: нет»;
 *  · площадь строки — «Площадь всего», иначе площадь × количество;
 *  · пути движения, инженерия и стоянки в профиль не входят: документы
 *    считают их по-разному — строкой, процентом или коэффициентом;
 *  · открытые площади (разгрузка, телевизионные машины) не входят, кроме
 *    места действия: поле стадиона в профиле остаётся.
 */
/**
 * Площадные программы записей — правила подсчёта (чистый модуль).
 *
 * Модуль не ходит в базу: правила проверяются тестом без сервера, а чтение
 * данных по UID живёт отдельно — в `areaProfileData.ts`.
 */

/** Семь зон классификатора помещений, из которых строится профиль площадей. */
export const AREA_AXES = [
  "core",
  "users",
  "visitors",
  "performers",
  "production",
  "management",
  "other",
] as const;
export type AreaAxis = (typeof AREA_AXES)[number];

/** Названия зон для подписей. */
export const AREA_AXIS_TITLES: Record<AreaAxis, string> = {
  core: "Место действия",
  users: "Места зрителей",
  visitors: "Зритель вне зала",
  performers: "Исполнители",
  production: "Производство и склады",
  management: "Управление и службы",
  other: "Другие функции",
};

/** Короткие названия — для подписей у вершин диаграммы. */
export const AREA_AXIS_SHORT: Record<AreaAxis, string> = {
  core: "Действие",
  users: "Зрители",
  visitors: "Вне зала",
  performers: "Исполнители",
  production: "Производство",
  management: "Управление",
  other: "Другое",
};

/** Зоны вне профиля: документы считают их по-разному. */
const OUTSIDE_PROFILE = new Set(["circulation", "engineering", "parking"]);

/** Строка площадной программы: значения по кодам параметров. */
export type ProgramRow = Record<string, unknown>;

/** Профиль площадей записи. */
export interface AreaProfile {
  /** Площади по семи зонам профиля, м². */
  zones: number[];
  /** Итог площадной программы: все строки, что входят в итог, м². */
  total: number;
  /** Строк программы с известной площадью. */
  rows: number;
  /** Площадь стоянок, м² — в профиль не входит, но из графика вычитается. */
  parking: number;
  /** Общая площадь здания (gross_area), м² — если заполнена. */
  gross: number | null;
}

/** Код варианта из ячейки таблицы. */
export function optionCode(value: unknown): string {
  if (value && typeof value === "object" && "code" in value) {
    return String((value as { code: unknown }).code ?? "");
  }
  return typeof value === "string" ? value : "";
}

/** Число из ячейки: «1 234,5» и «1234.5» читаются одинаково. */
export function numberValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.replace(",", "."));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Площадь строки: «Площадь всего», иначе площадь × количество. */
export function rowArea(row: ProgramRow): number | null {
  const total = numberValue(row.program_area_total);
  if (total !== null) return total;
  const area = numberValue(row.program_area);
  if (area === null) return null;
  const count = numberValue(row.program_count);
  return area * (count ?? 1);
}

/** Зона строки: верхний уровень классификатора помещений. */
export function rowZone(row: ProgramRow): string {
  const purpose = row.program_purpose as { code?: unknown; path?: { code?: unknown }[] } | undefined;
  const path = purpose && Array.isArray(purpose.path) ? purpose.path : null;
  if (path && path.length) return String(path[0].code ?? "");
  return optionCode(purpose).split(".")[0];
}

/**
 * Строки площадной программы записи.
 *
 * Программа может быть одна, а может быть несколько (по проекту и после
 * реконструкции). Берётся актуальная; если в данных у группы помечена иначе —
 * первая: программа записи должна совпадать с той, что показывает карточка.
 */
export function pickProgramRows(
  values: readonly {
    parameter: string;
    is_current?: boolean;
    rows?: Record<string, unknown>[] | null;
  }[],
): ProgramRow[] {
  const programs = values.filter((value) => value.parameter === "area_program" && (value.rows ?? []).length);
  if (!programs.length) return [];
  const current = programs.find((value) => value.is_current);
  return (current ?? programs[0]).rows ?? [];
}

/**
 * Профиль по строкам программы: семь зон, итог и число строк.
 *
 * Функция чистая: правила подсчёта проверяются тестом без базы.
 */
export function profileFromRows(rows: readonly ProgramRow[]): Pick<AreaProfile, "zones" | "total" | "rows" | "parking"> {  const zones = AREA_AXES.map(() => 0);
  let total = 0;
  let counted = 0;
  let parking = 0;
  for (const row of rows) {
    const area = rowArea(row);
    if (area === null) continue;
    // «В итог: нет» — площадь уже учтена в другой строке.
    if (optionCode(row.program_in_total) === "no") continue;
    total += area;
    counted += 1;
    const zone = rowZone(row);
    if (zone === "parking") parking += area;
    if (OUTSIDE_PROFILE.has(zone)) continue;
    // Открытые площади — не помещения: поле стадиона входит, террасы нет.
    if (optionCode(row.program_space_type) === "open" && zone !== "core") continue;
    const index = AREA_AXES.indexOf(zone as AreaAxis);
    if (index < 0) continue;
    zones[index] += area;
  }
  return {
    zones: zones.map((value) => Math.round(value)),
    total: Math.round(total),
    rows: counted,
    parking: Math.round(parking),
  };
}
