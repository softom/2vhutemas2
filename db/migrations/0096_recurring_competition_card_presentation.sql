-- Включение набора «Регулярный конкурс — сведения» в отображение карточки ветви «Что».
--
-- У ветви `what` (режим `card`, компонент `indicators`) состав показываемых наборов
-- в правой колонке «Показатели» задан списком `settings.parameter_set_ids`.
-- Без включения UUID набора `recurring_competition_basic` (из миграции 0095)
-- в этот список карточка регулярного конкурса скрывает его параметры.
-- Новых таблиц нет; миграция идемпотентна.

update app.type_presentation_items i
   set settings = jsonb_set(
         coalesce(i.settings, '{}'::jsonb),
         '{parameter_set_ids}',
         coalesce(i.settings->'parameter_set_ids', '[]'::jsonb) || to_jsonb(ps.id::text)
       )
  from app.type_presentations p
  join app.entity_types t on t.id = p.type_id
  cross join app.parameter_sets ps
 where i.presentation_id = p.id
   and t.code = 'what'
   and p.mode = 'card'
   and i.component = 'indicators'
   and ps.code = 'recurring_competition_basic'
   and not (coalesce(i.settings->'parameter_set_ids', '[]'::jsonb) ? ps.id::text);
