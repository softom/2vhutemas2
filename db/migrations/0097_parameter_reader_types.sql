alter table app.parameters
  add column is_visible boolean not null default true,
  add column text_format text check (text_format is null or (text_format in ('color','pictogram') and value_type='text'));

update app.parameters set text_format=case code when 'concept_color' then 'color' else 'pictogram' end
where code in ('concept_color','concept_icon') and value_type='text';

create or replace function app.api_value_type(p_parameter uuid) returns text language sql stable as $$
  select case when p.value_type='entity' and p.value_entity_type_id=(select id from app.entity_types where code='place')
              then 'place' else coalesce(p.text_format,p.value_type) end
  from app.parameters p where p.id=p_parameter
$$;
