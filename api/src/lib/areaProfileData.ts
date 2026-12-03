/**
 * Чтение площадных программ по UID — общий слой данных (стандарт «Вх²» § 2,
 * критерий 6 «Единый доступ к данным по UID»).
 *
 * Виджет «Профили площадей» не держит числа в файле страницы: он читает
 * строки площадной программы записей по их UID — теми же средствами, что и
 * карточка (app.read_indicators, app.read_values). Поэтому гость видит
 * опубликованное, редактор — рабочее, а чужие черновики не утекают.
 *
 * Правила подсчёта живут отдельно и без базы — в `areaProfiles.ts`.
 */
import { sql } from "./db.ts";
import { cachedValue } from "./dataLayer.ts";
import { profileFromRows, type AreaProfile, type ProgramRow } from "./areaProfiles.ts";

/**
 * Профили площадей по списку записей.
 *
 * Читает то, что видит спрашивающий: гостю — опубликованное, редактору —
 * рабочее. Записи без программы в ответе нет: у них профиля нет.
 *
 * Источник — тот же, что у карточки (`app.read_indicators` и
 * `app.read_values`): программа записи и профиль записи обязаны показывать
 * одно и то же. Через `app.snapshot_value` читать нельзя: он отбрасывает
 * группу с пометкой «неактуальна», а карточка такую группу показывает. У
 * пяти записей реестра (2082, 2084, 2086, 2087, 2194) площадная программа
 * лежит именно в такой группе.
 */
export async function readAreaProfiles(ids: readonly number[], drafts: boolean): Promise<Map<number, AreaProfile>> {
  const list = [...new Set(ids.map((id) => Number(id)))].filter((id) => Number.isSafeInteger(id) && id > 0);
  const profiles = new Map<number, AreaProfile>();
  if (!list.length) return profiles;
  const key = `areas:${drafts ? 1 : 0}:${list.slice().sort((a, b) => a - b).join(",")}`;
  const loaded = await cachedValue(key, drafts ? 10_000 : 120_000, async () => {
    const rows = await sql<{
      entity_id: number;
      kind: string;
      is_current: boolean;
      rows: ProgramRow[] | null;
      gross: string | null;
    }>`
      select i.entity_id, p.code as kind, i.is_current,
             case when iv.table_value is not null
                  then app.table_rows_json(p.id, iv.table_value, ${drafts}) end as rows,
             iv.num_value as gross
        from app.read_indicators(${drafts}) i
        join app.read_values(${drafts}) iv on iv.indicator_id = i.id
        join app.parameters p on p.id = iv.parameter_id
       where i.entity_id = any(${list}::bigint[])
         and p.code in ('area_program', 'gross_area')
       order by i.sort_order, i.id, p.sort_order
    `;
    const map = new Map<number, AreaProfile>();
    const program = new Map<number, { rows: ProgramRow[]; current: boolean }>();
    const gross = new Map<number, number>();
    for (const row of rows) {
      const id = Number(row.entity_id);
      if (row.kind === "gross_area") {
        if (row.gross !== null) gross.set(id, Math.round(Number(row.gross)));
        continue;
      }
      const previous = program.get(id);
      // Актуальная программа важнее прежней; прежняя — только если актуальной нет.
      if (!previous || (row.is_current && !previous.current)) {
        program.set(id, { rows: row.rows ?? [], current: Boolean(row.is_current) });
      }
    }
    for (const [id, item] of program) {
      const profile = profileFromRows(item.rows);
      if (!profile.rows) continue;
      map.set(id, { ...profile, gross: gross.get(id) ?? null });
    }
    return map;
  });
  for (const [id, profile] of loaded) profiles.set(id, profile);
  return profiles;
}
