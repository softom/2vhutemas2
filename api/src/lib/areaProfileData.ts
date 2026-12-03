/**
 * Чтение площадных программ по UID — общий слой данных (стандарт «Вх²» § 2,
 * критерий 6 «Единый доступ к данным по UID»).
 *
 * Виджет «Профили площадей» не держит числа в файле страницы: он читает
 * строки площадной программы записей по их UID — теми же средствами, что и
 * карточка (app.snapshot_value, app.table_rows_json). Поэтому гость видит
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
 */
export async function readAreaProfiles(ids: readonly number[], drafts: boolean): Promise<Map<number, AreaProfile>> {
  const list = [...new Set(ids.map((id) => Number(id)))].filter((id) => Number.isSafeInteger(id) && id > 0);
  const profiles = new Map<number, AreaProfile>();
  if (!list.length) return profiles;
  const key = `areas:${drafts ? 1 : 0}:${list.slice().sort((a, b) => a - b).join(",")}`;
  const loaded = await cachedValue(key, drafts ? 10_000 : 120_000, async () => {
    const rows = await sql<{ entity_id: number; rows: ProgramRow[] | null; gross: string | null }>`
      select e.id as entity_id,
             (case when sv->'table_value' is not null
                   then app.table_rows_json((select id from app.parameters where code = 'area_program'),
                                           sv->'table_value', ${drafts})
              end) as rows,
             (select (g.sv->>'num_value')::numeric
                from app.snapshot_value(e.id, ${drafts}, (select id from app.parameters where code = 'gross_area')) g(sv)) as gross
        from app.entities e
        left join lateral app.snapshot_value(e.id, ${drafts}, (select id from app.parameters where code = 'area_program')) sv on true
       where e.id = any(${list}::bigint[])
         and (${drafts} or e.status = 'published')
    `;
    const map = new Map<number, AreaProfile>();
    for (const row of rows) {
      const profile = profileFromRows(row.rows ?? []);
      if (!profile.rows) continue;
      map.set(Number(row.entity_id), {
        ...profile,
        gross: row.gross === null ? null : Math.round(Number(row.gross)),
      });
    }
    return map;
  });
  for (const [id, profile] of loaded) profiles.set(id, profile);
  return profiles;
}
