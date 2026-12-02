-- Тип «Регулярный конкурс» (указание пользователя 2026-12-01).
--
-- Отделяет регулярные ежегодные/периодические конкурсы и премии (IDA, LIT,
-- SIT, LIV, BLT, WAF, RIBA и др.) от разовых объектных/тематических конкурсов
-- (`competition`), встроенных в цепочку конкретного здания/проекта.
-- Дочерний узел «События» (`event`) рядом с `competition`: так объектные и
-- регулярные конкурсы отбираются в каталоге раздельно, сохраняя общую ветвь
-- «Событие» и наследование представлений (`compact`, `card`, `editor`).
-- Новых таблиц нет (правило 14, Р-39).

-- ── 1. Тип ───────────────────────────────────────────────────────────────────

insert into app.entity_types (parent_id, code, title_ru, sort_order)
select id, 'recurring_competition', 'Регулярный конкурс', 20
  from app.entity_types where code = 'event';

-- ── 2. Профильные параметры регулярного конкурса ─────────────────────────────

insert into app.parameters (code, title_ru, value_type, is_repeatable, definition, sort_order) values
  ('recurrence', 'Периодичность', 'option', false,
   'Как часто проводится регулярный конкурс или премия.', 2410),
  ('accepted_project_stage', 'Принимаемые работы', 'option', true,
   'На какой стадии принимаются работы (можно несколько): реализованные, в работе, концепции, прототипы.', 2420);

insert into app.parameter_options (parameter_id, code, title_ru, sort_order)
select p.id, x.code, x.title, x.sort
  from app.parameters p
  join (values
    ('recurrence', 'annual', 'Ежегодный', 10),
    ('recurrence', 'biennial', 'Раз в два года', 20),
    ('recurrence', 'triennial', 'Раз в три года', 30),
    ('recurrence', 'periodic', 'Периодический', 40),
    ('accepted_project_stage', 'built', 'Реализованные объекты', 10),
    ('accepted_project_stage', 'in_progress', 'В процессе реализации', 20),
    ('accepted_project_stage', 'conceptual', 'Концепции и проекты', 30),
    ('accepted_project_stage', 'prototype', 'Прототипы / изделия', 40)
  ) as x(parameter, code, title, sort) on x.parameter = p.code;

-- ── 3. Набор сведений и привязка к типу ──────────────────────────────────────

insert into app.parameter_sets (code, title_ru, note, sort_order) values
  ('recurring_competition_basic', 'Регулярный конкурс — сведения',
   'Страница, регистрация, периодичность, год основания, принимаемые стадии работ, состояние и условия актуального цикла.', 92);

insert into app.parameter_set_items (set_id, parameter_id, sort_order)
select s.id, p.id, x.sort
  from (values
    ('recurring_competition_basic', 'url', 10),
    ('recurring_competition_basic', 'registration_url', 20),
    ('recurring_competition_basic', 'recurrence', 30),
    ('recurring_competition_basic', 'founded', 40),
    ('recurring_competition_basic', 'accepted_project_stage', 50),
    ('recurring_competition_basic', 'competition_state', 60),
    ('recurring_competition_basic', 'submission_deadline', 70),
    ('recurring_competition_basic', 'results_date', 80),
    ('recurring_competition_basic', 'prize_fund', 90),
    ('recurring_competition_basic', 'eligibility', 100),
    ('recurring_competition_basic', 'entry_fee', 110)
  ) as x(set_code, code, sort)
  join app.parameter_sets s on s.code = x.set_code
  join app.parameters p on p.code = x.code;

insert into app.type_parameter_sets (type_id, set_id)
select t.id, s.id
  from app.entity_types t
  join app.parameter_sets s on s.code = 'recurring_competition_basic'
 where t.code = 'recurring_competition';
