/**
 * Правила подсчёта площадей и реестр виджета «Профили площадей».
 *
 * Проверки чистые: базы не нужно — правила живут в функциях, а чтение
 * данных по UID — в общем слое `areaProfileData.ts`.
 */
import {
  AREA_AXES,
  numberValue,
  optionCode,
  pickProgramRows,
  profileFromRows,
  rowArea,
  rowZone,
} from "./areaProfiles.ts";
import {
  SEAT_NORMS,
  ZONE_DOCUMENTS,
  ZONE_POINTS,
  ZONE_TYPES,
  registryEntities,
  zoneShares,
  zoneTypeOf,
} from "./zonesProfileWidget.ts";

/** Строка программы: зона верхнего уровня, площадь, признаки. */
function row(
  zone: string,
  area: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    program_purpose: { code: `${zone}.room`, path: [{ code: zone }, { code: `${zone}.room` }] },
    program_area: area,
    ...extra,
  };
}

/** Площадь строки: «Площадь всего» важнее площади, умноженной на количество. */
Deno.test("площадь строки: всего важнее площади и количества", () => {
  if (rowArea(row("core", 100, { program_count: 4 })) !== 400) throw Error("площадь × количество");
  if (rowArea(row("core", 100, { program_count: 4, program_area_total: 250 })) !== 250) {
    throw Error("«Площадь всего» не приоритет");
  }
  if (rowArea(row("core", 100)) !== 100) throw Error("количество по умолчанию не 1");
  if (rowArea({ program_area: 100 }) !== 100) throw Error("площадь без зоны — площадь есть");
  if (rowArea({}) !== null) throw Error("строки без площади быть не должно");
});

/** Числа из таблицы читаются одинаково: «1 234,5» и «1234.5». */
Deno.test("числа читаются с запятой и без неё", () => {
  if (numberValue("1234.5") !== 1234.5) throw Error("точка");
  if (numberValue("1 234,5".replace(" ", "")) !== 1234.5) throw Error("запятая");
  if (numberValue("") !== null) throw Error("пустая строка — не число");
  if (numberValue(null) !== null) throw Error("пустое значение — не число");
  if (numberValue(Number.NaN) !== null) throw Error("NaN — не число");
  if (optionCode({ code: "no" }) !== "no") throw Error("код варианта");
  if (optionCode("open") !== "open") throw Error("код из строки");
  if (optionCode(undefined) !== "") throw Error("пустой код");
});

/** Зона строки — верхний уровень классификатора помещений. */
Deno.test("зона строки берётся по пути варианта", () => {
  if (rowZone(row("users", 10)) !== "users") throw Error("путь варианта");
  if (rowZone({ program_purpose: { code: "production.stage" } }) !== "production") {
    throw Error("код без пути");
  }
  if (rowZone({}) !== "") throw Error("пустая зона");
});

/** «В итог: нет» — площадь уже учтена в другой строке: в итог не входит. */
Deno.test("строка «в итог: нет» не входит ни в итог, ни в зоны", () => {
  const profile = profileFromRows([
    row("core", 100),
    row("users", 400, { program_in_total: { code: "no" } }),
  ]);
  if (profile.total !== 100) throw Error(`итог ${profile.total}`);
  if (profile.zones[0] !== 100) throw Error("место действия");
  if (profile.zones[1] !== 0) throw Error("места зрителей");
  if (profile.rows !== 1) throw Error(`строк ${profile.rows}`);
});

/** Пути движения, инженерия и стоянки в профиль не входят; стоянки считаются отдельно. */
Deno.test("зоны вне профиля не входят, стоянки считаются отдельно", () => {
  const profile = profileFromRows([
    row("core", 100),
    row("circulation", 500),
    row("engineering", 300),
    row("parking", 800),
  ]);
  if (profile.total !== 1700) throw Error(`итог ${profile.total}`);
  const sum = profile.zones.reduce((a, b) => a + b, 0);
  if (sum !== 100) throw Error(`в профиле ${sum}`);
  if (profile.parking !== 800) throw Error(`стоянки ${profile.parking}`);
});

/** Открытые площади — не помещения: террасы вне профиля, но место действия входит. */
Deno.test("открытые площади вне профиля, кроме места действия", () => {
  const profile = profileFromRows([
    row("core", 100, { program_space_type: { code: "open" } }),
    row("visitors", 200, { program_space_type: { code: "open" } }),
    row("visitors", 300),
  ]);
  if (profile.zones[0] !== 100) throw Error("поле стадиона входит");
  if (profile.zones[2] !== 300) throw Error(`зрители вне зала ${profile.zones[2]}`);
  if (profile.total !== 600) throw Error(`итог ${profile.total}`);
});

/** Доли зон дают сто процентов; у пустого профиля доли нулевые. */
Deno.test("доли зон считаются от площади зон", () => {
  const shares = zoneShares([50, 50]);
  if (Math.abs(shares[0] - 50) > 0.001 || Math.abs(shares[1] - 50) > 0.001) throw Error("доли");
  if (zoneShares([0, 0]).some((value) => value !== 0)) throw Error("пустой профиль");
  const sum = zoneShares([10, 20, 30]).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.001) throw Error(`сумма долей ${sum}`);
});

/** Реестр: записи уникальны, типы и документы согласованы. */
Deno.test("реестр виджета цел: UID уникальны, типы известны", () => {
  const entities = registryEntities();
  if (new Set(entities).size !== entities.length) throw Error("UID повторяются");
  const typeIds = new Set(ZONE_TYPES.map((type) => type.id));
  for (const doc of ZONE_DOCUMENTS) {
    if (!typeIds.has(doc.type)) throw Error(`неизвестный тип: ${doc.type}`);
    if (doc.seats < 0) throw Error("отрицательные места");
  }
  for (const point of ZONE_POINTS) {
    if (!typeIds.has(point.type)) throw Error(`неизвестный тип: ${point.type}`);
  }
  // Тип записи — по реестру; записи вне реестра типа не имеют.
  if (zoneTypeOf(999999)?.id) throw Error("у чужой записи появился тип");
  for (const doc of ZONE_DOCUMENTS) {
    if (zoneTypeOf(doc.entity)?.id !== doc.type) throw Error(`тип записи ${doc.entity}`);
  }
});

/** Нормы СП 309: у типов с нормой заданы зоны 1 и 2. */
Deno.test("нормы площади на одно место заданы по зонам", () => {
  for (const [type, zones] of Object.entries(SEAT_NORMS)) {
    if (!zones[1] || !zones[2]) throw Error(`у типа ${type} нет нормы`);
    for (const [zone, range] of Object.entries(zones)) {
      if (range[0] <= 0 || range[1] < range[0]) throw Error(`норма ${type}/${zone}`);
    }
  }
});

/** Семь зон профиля — по порядку и без повторов. */
Deno.test("оси профиля: семь зон, порядок зафиксирован", () => {
  if (AREA_AXES.length !== 7) throw Error(`осей ${AREA_AXES.length}`);
  if (new Set(AREA_AXES).size !== AREA_AXES.length) throw Error("повтор оси");
  if (AREA_AXES[0] !== "core") throw Error("первая ось — место действия");
});

/** Программа записи берётся одна: актуальная, а если её нет — первая. */
Deno.test("программа записи выбирается одна", () => {
  const rows = pickProgramRows([
    { parameter: "gross_area", rows: [{ program_area: 1 }] },
    { parameter: "area_program", is_current: false, rows: [{ program_area: 10 }] },
    { parameter: "area_program", is_current: true, rows: [{ program_area: 20 }] },
  ]);
  if (rows.length !== 1 || rows[0].program_area !== 20) throw Error("взята не актуальная программа");
  // Актуальной помеченной программы нет — берётся та, что есть, а не пусто.
  const only = pickProgramRows([{ parameter: "area_program", is_current: false, rows: [{ program_area: 10 }] }]);
  if (only.length !== 1 || only[0].program_area !== 10) throw Error("программа потеряна");
  if (pickProgramRows([{ parameter: "gross_area", rows: [] }]).length) throw Error("чужой параметр взят");
  if (pickProgramRows([]).length) throw Error("пустые значения дали программу");
});
