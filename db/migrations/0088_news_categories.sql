begin;
create table if not exists app.news_categories (
  id uuid primary key default gen_random_uuid(),
  title_ru text not null check (btrim(title_ru) <> ''),
  short_title text not null check (btrim(short_title) <> ''),
  description text not null check (btrim(description) <> ''),
  color text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  icon text not null check (icon in ('building-2','app-window','network','trophy','file-text','book-open')),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid references app.contributors(id), updated_by uuid references app.contributors(id)
);
-- Technical seeds intentionally carry NULL contributor UIDs.
insert into app.news_categories(id,title_ru,short_title,description,color,icon,sort_order) values
('00bad958-ec67-5a13-a6fd-6dd35f891ef8','Архитектурные проекты','Архитектура','Проекты, новые стадии и существенные сведения об архитектурных объектах; сравнение с уже известным.','#A9381F','building-2',10),
('9117a9a7-5c3d-5c12-9166-2bf629d17c12','Программное обеспечение','ПО','Профильные программы, версии, плагины, функции, совместимость и условия доступа.','#8A6414','app-window',20),
('d1a1387c-1daf-54d8-8086-0352820ebc6e','Искусственный интеллект','ИИ','Модели, методы, исследования, эксперименты и влияние ИИ на проектирование, профессию и культуру; не только инструменты.','#2F5D9E','network',30),
('88581555-2a26-5a0a-8183-637999ccf6f0','Конкурсы','Конкурсы','Объявления, условия, сроки, изменения и итоги конкурсов, включая доступность для студентов.','#79545C','trophy',40),
('20f97606-107c-55d7-ac71-5e14efa9dc7f','Материалы сайта','На сайте','Новые публикации и содержательные обновления материалов Вх².','#3C7A4B','file-text',50),
('a3d47d57-d5e8-5adc-86c9-0b6a53b42a9a','Исследования и знания','Знания','Архитектурная наука, материалы, конструкции, история, реставрация и искусствоведение; исследования ИИ относятся к ИИ.','#5A5047','book-open',60)
on conflict(id) do nothing;
alter table app.entities add column if not exists news_category_id uuid references app.news_categories(id) on delete restrict;
create index if not exists entities_news_category_idx on app.entities(news_category_id) where news_category_id is not null;
do $$
declare news_type uuid;
begin
  select id into strict news_type from app.entity_types where code='news';
  if not exists(select from pg_constraint where conrelid='app.entities'::regclass and conname='news_category_type') then
    execute format('alter table app.entities add constraint news_category_type check(news_category_id is null or type_id is not distinct from %L::uuid)', news_type);
  end if;
end $$;
create or replace function app.news_category_stamp() returns trigger language plpgsql as $$
begin
  new.updated_by := nullif(current_setting('app.contributor_id',true),'')::uuid;
  new.updated_at := now();
  if tg_op='INSERT' then new.created_by := new.updated_by; end if;
  return new;
end $$;
create or replace trigger news_category_stamp before insert or update on app.news_categories
for each row execute function app.news_category_stamp();
grant select on app.news_categories to app_api;
commit;
