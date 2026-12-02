-- 0098. Колонки-ссылки на сущности (UID) в табличных параметрах
-- и два списка в наборе «Понятие классификации»: «Слоганы» и «Признаки».
--
-- Решение пользователя 2026-12-02:
-- 1) расширить движок табличных параметров поддержкой колонок вида entity
--    (ссылка на запись по UID с проверкой ветви value_entity_type_id);
-- 2) добавить в набор classification_names («Понятие классификации») два
--    табличных параметра: «Слоганы» (concept_slogans) и «Признаки»
--    (concept_features) с колонками Русский, Оригинал, Автор (UID ветви «Кто»), Год.

-- ── 1. Проверка ячеек таблицы: добавлены boolean и entity (по UID) ───────────

create or replace function app.check_table_rows(p_parameter uuid, p_rows jsonb) returns void
language plpgsql stable as $$
declare
    row_set uuid;
    r jsonb;
    cell record;
    col record;
    n int := 0;
begin
    select row_set_id into row_set from app.parameters where id = p_parameter;
    if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
        raise exception 'Таблице нужна хотя бы одна строка' using errcode = 'check_violation';
    end if;
    for r in select * from jsonb_array_elements(p_rows) loop
        n := n + 1;
        if jsonb_typeof(r) <> 'object' then
            raise exception 'Строка % таблицы — не объект', n using errcode = 'check_violation';
        end if;
        for cell in select key, value from jsonb_each(r) loop
            select p.id, p.code, p.title_ru, p.value_type, p.value_entity_type_id into col
              from app.parameters p
              join app.parameter_set_items i on i.parameter_id = p.id and i.set_id = row_set
             where p.id::text = cell.key;
            if not found then
                raise exception 'Строка %: колонки % нет в наборе таблицы', n, cell.key
                    using errcode = 'check_violation';
            end if;
            if col.value_type in ('number', 'integer') and jsonb_typeof(cell.value) <> 'number' then
                raise exception 'Строка %: «%» — число', n, col.title_ru using errcode = 'check_violation';
            end if;
            if col.value_type = 'integer' and (cell.value::text)::numeric <> trunc((cell.value::text)::numeric) then
                raise exception 'Строка %: «%» — целое число', n, col.title_ru using errcode = 'check_violation';
            end if;
            if col.value_type = 'text' and jsonb_typeof(cell.value) <> 'string' then
                raise exception 'Строка %: «%» — текст', n, col.title_ru using errcode = 'check_violation';
            end if;
            if col.value_type = 'boolean' and jsonb_typeof(cell.value) <> 'boolean' then
                raise exception 'Строка %: «%» — да или нет', n, col.title_ru using errcode = 'check_violation';
            end if;
            if col.value_type = 'option' and not exists (
                select 1 from app.parameter_options o
                 where o.parameter_id = col.id and o.id::text = cell.value #>> '{}') then
                raise exception 'Строка %: «%» — значение не из списка', n, col.title_ru
                    using errcode = 'check_violation';
            end if;
            if col.value_type = 'entity' then
                if jsonb_typeof(cell.value) <> 'number'
                   or (cell.value::text)::numeric <> trunc((cell.value::text)::numeric)
                   or (cell.value::text)::numeric <= 0 then
                    raise exception 'Строка %: «%» — нужен UID записи', n, col.title_ru
                        using errcode = 'check_violation';
                end if;
                if not exists (
                    select 1 from app.entities e
                     where e.id = (cell.value::text)::bigint
                       and (col.value_entity_type_id is null
                            or col.value_entity_type_id in (select app.entity_type_ancestors(e.type_id)))
                ) then
                    raise exception 'Строка %: «%» — запись не найдена или относится к другой ветви', n, col.title_ru
                        using errcode = 'check_violation';
                end if;
            end if;
            if col.value_type not in ('number', 'integer', 'text', 'boolean', 'option', 'entity') then
                raise exception 'Колонка «%»: вид % в таблице не поддерживается', col.title_ru, col.value_type
                    using errcode = 'check_violation';
            end if;
        end loop;
    end loop;
end;
$$;

-- ── 2. Запись строк по кодам колонок: поддержка entity (число / строка / {id})

create or replace function app.table_rows_from_codes(p_parameter uuid, p_rows jsonb)
 returns jsonb
 language plpgsql
 stable
as $function$
declare
    row_set uuid;
    r jsonb;
    cell record;
    col record;
    out_row jsonb;
    result jsonb := '[]'::jsonb;
    opt uuid;
    raw_val jsonb;
    n int := 0;
begin
    select row_set_id into row_set from app.parameters where id = p_parameter;
    if row_set is null then
        raise exception 'Параметр не табличный' using errcode = 'check_violation';
    end if;
    if jsonb_typeof(p_rows) <> 'array' then
        raise exception 'Строки таблицы — массив' using errcode = 'check_violation';
    end if;
    for r in select * from jsonb_array_elements(p_rows) loop
        n := n + 1;
        out_row := '{}'::jsonb;
        for cell in select key, value from jsonb_each(r) loop
            raw_val := cell.value;
            continue when raw_val is null or raw_val = 'null'::jsonb or raw_val = '""'::jsonb;
            select p.id, p.title_ru, p.value_type into col
              from app.parameters p
              join app.parameter_set_items i on i.parameter_id = p.id and i.set_id = row_set
             where p.code = cell.key;
            if not found then
                raise exception 'Строка %: колонки «%» нет в таблице', n, cell.key using errcode = 'check_violation';
            end if;
            if col.value_type = 'option' then
                -- Вариант мог прийти в виде чтения — {code, title, path} (0046).
                if jsonb_typeof(raw_val) = 'object' and raw_val ? 'code' then
                    raw_val := raw_val -> 'code';
                end if;
                continue when raw_val is null or raw_val = 'null'::jsonb or raw_val = '""'::jsonb;
                select o.id into opt from app.parameter_options o
                 where o.parameter_id = col.id and o.code = raw_val #>> '{}';
                if opt is null then
                    raise exception 'Строка %: «%» — нет варианта «%»', n, col.title_ru, raw_val #>> '{}'
                        using errcode = 'check_violation';
                end if;
                out_row := out_row || jsonb_build_object(col.id::text, opt::text);
            elsif col.value_type = 'entity' then
                -- Запись могла прийти в виде чтения — {id, slug, title, is_published}.
                if jsonb_typeof(raw_val) = 'object' and raw_val ? 'id' then
                    raw_val := raw_val -> 'id';
                end if;
                continue when raw_val is null or raw_val = 'null'::jsonb or raw_val = '""'::jsonb;
                if jsonb_typeof(raw_val) = 'string' then
                    if (raw_val #>> '{}') !~ '^[1-9][0-9]*$' then
                        raise exception 'Строка %: «%» — неверный UID записи', n, col.title_ru
                            using errcode = 'check_violation';
                    end if;
                    out_row := out_row || jsonb_build_object(col.id::text, to_jsonb((raw_val #>> '{}')::bigint));
                elsif jsonb_typeof(raw_val) = 'number' then
                    out_row := out_row || jsonb_build_object(col.id::text, raw_val);
                else
                    raise exception 'Строка %: «%» — нужен UID записи', n, col.title_ru
                        using errcode = 'check_violation';
                end if;
            elsif col.value_type in ('number', 'integer') and jsonb_typeof(raw_val) = 'string' then
                out_row := out_row || jsonb_build_object(col.id::text, replace(raw_val #>> '{}', ',', '.')::numeric);
            else
                out_row := out_row || jsonb_build_object(col.id::text, raw_val);
            end if;
        end loop;
        if out_row <> '{}'::jsonb then
            result := result || jsonb_build_array(out_row);
        end if;
    end loop;
    return result;
end;
$function$;

-- ── 3. Чтение строк таблицы с учётом прав на черновики для ссылок entity ─────

create or replace function app.table_rows_json(p_parameter uuid, p_rows jsonb, p_drafts boolean) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg((
           select coalesce(jsonb_object_agg(p.code,
                    case
                      when p.value_type = 'option' then
                        (select jsonb_build_object('code', o.code, 'title', o.title_ru,
                                                   'path', app.option_path(o.id))
                           from app.parameter_options o where o.id::text = c.value #>> '{}')
                      when p.value_type = 'entity' then
                        (select jsonb_build_object('id', e.id, 'slug', e.slug,
                                                   'title', e.title_ru, 'is_published', e.is_published)
                           from app.read_entities(p_drafts) e
                          where e.id = (c.value::text)::bigint
                            and (p_drafts or e.is_published))
                      else c.value
                    end), '{}'::jsonb)
             from jsonb_each(r.value) c
             join app.parameters p on p.id::text = c.key)
         order by r.ordinality), '[]'::jsonb)
    from jsonb_array_elements(p_rows) with ordinality r
   where p_rows is not null
$$;

create or replace function app.table_rows_json(p_parameter uuid, p_rows jsonb) returns jsonb
language sql stable as $$
  select app.table_rows_json(p_parameter, p_rows, true)
$$;

grant execute on function app.table_rows_json(uuid, jsonb, boolean) to app_api;

-- ── 4. Колонки таблицы: добавляем код допустимой ветви entity_type ───────────

create or replace function app.table_columns(p_parameter uuid) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', p.code,
           'title', coalesce(i.label_override, p.title_ru),
           'input_kind', i.input_kind,
           'hint', i.hint,
           'summary_order', i.summary_order,
           'result_slot', i.result_slot,
           'unit', p.unit,
           'value_type', p.value_type,
           'entity_type', (select et.code from app.entity_types et where et.id = p.value_entity_type_id),
           'options', (select coalesce(jsonb_agg(jsonb_build_object('code', o.code, 'title', o.title_ru) order by o.sort_order), '[]'::jsonb)
                         from app.parameter_options o where o.parameter_id = p.id))
         order by i.sort_order), '[]'::jsonb)
    from app.parameters t
    join app.parameter_set_items i on i.set_id = t.row_set_id
    join app.parameters p on p.id = i.parameter_id
   where t.id = p_parameter
$$;

-- ── 5. Два списка в наборе «Понятие классификации»: Слоганы и Признаки ──────

insert into app.parameter_sets(code, title_ru, note, research_enabled) values
  ('concept_slogan_row', 'Строка слогана понятия', 'Русский текст, оригинал, автор (UID ветви «Кто») и год.', false),
  ('concept_feature_row', 'Строка признака понятия', 'Русский текст, оригинал, автор (UID ветви «Кто») и год.', false);

insert into app.parameters(code, title_ru, value_type, value_entity_type_id, sort_order, is_published, is_visible, definition)
select v.code, v.title, v.vtype,
       case when v.vtype = 'entity' then (select id from app.entity_types where code = 'who') end,
       v.ord, true, true, v.def
  from (values
    ('concept_slogan_ru', 'Русский', 'text', 10, 'Формулировка слогана или принципа на русском языке.'),
    ('concept_slogan_original', 'Оригинал', 'text', 20, 'Формулировка на языке оригинала.'),
    ('concept_slogan_author', 'Автор', 'entity', 30, 'Автор формулировки — ссылка на запись ветви «Кто» (UID).'),
    ('concept_slogan_year', 'Год', 'integer', 40, 'Год публикации или высказывания.'),
    ('concept_feature_ru', 'Русский', 'text', 10, 'Формулировка характерного признака на русском языке.'),
    ('concept_feature_original', 'Оригинал', 'text', 20, 'Формулировка признака на языке оригинала.'),
    ('concept_feature_author', 'Автор', 'entity', 30, 'Автор формулировки — ссылка на запись ветви «Кто» (UID).'),
    ('concept_feature_year', 'Год', 'integer', 40, 'Год публикации или фиксации признака.')
  ) v(code, title, vtype, ord, def);

insert into app.parameter_set_items(set_id, parameter_id, sort_order, input_kind, summary_order, hint, research_enabled)
select s.id, p.id, v.ord, v.ikind, v.sord, v.hint, false
  from (values
    ('concept_slogan_row', 'concept_slogan_ru', 10, 'textarea', 1, 'Слоган или принцип на русском'),
    ('concept_slogan_row', 'concept_slogan_original', 20, 'textarea', null, 'Формулировка в оригинале'),
    ('concept_slogan_row', 'concept_slogan_author', 30, 'entity', null, 'Выберите автора из ветви «Кто»'),
    ('concept_slogan_row', 'concept_slogan_year', 40, 'number', null, 'Например, 1988'),
    ('concept_feature_row', 'concept_feature_ru', 10, 'textarea', 1, 'Признак на русском'),
    ('concept_feature_row', 'concept_feature_original', 20, 'textarea', null, 'Формулировка в оригинале'),
    ('concept_feature_row', 'concept_feature_author', 30, 'entity', null, 'Выберите автора из ветви «Кто»'),
    ('concept_feature_row', 'concept_feature_year', 40, 'number', null, 'Например, 1988')
  ) v(set_code, param_code, ord, ikind, sord, hint)
  join app.parameter_sets s on s.code = v.set_code
  join app.parameters p on p.code = v.param_code;

insert into app.parameters(code, title_ru, value_type, row_set_id, sort_order, is_published, is_visible, definition)
select v.code, v.title, 'table', s.id, v.ord, true, true, v.def
  from (values
    ('concept_slogans', 'Слоганы', 'concept_slogan_row', 4, 'Программные слоганы и принципы понятия: русский текст, оригинал, автор и год.'),
    ('concept_features', 'Признаки', 'concept_feature_row', 5, 'Характерные признаки понятия: русский текст, оригинал, автор и год.')
  ) v(code, title, row_set, ord, def)
  join app.parameter_sets s on s.code = v.row_set;

insert into app.parameter_set_items(set_id, parameter_id, sort_order, input_kind, hint, research_enabled)
select s.id, p.id, p.sort_order, 'table', p.definition, false
  from app.parameter_sets s
  join app.parameters p on p.code in ('concept_slogans', 'concept_features')
 where s.code = 'classification_names';
