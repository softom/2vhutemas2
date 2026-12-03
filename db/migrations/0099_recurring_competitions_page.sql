do $$
declare
 page_uid constant uuid := '39ee9267-1a0e-4928-b608-24bf91f68107';
 layout_uid uuid;
 news_type uuid;
 competition_type uuid;
begin
 select id into strict news_type from app.entity_types where code='news';
 select id into strict competition_type from app.entity_types where code='recurring_competition';
  alter table app.layouts drop constraint layouts_check;
  execute format($check$alter table app.layouts add constraint layouts_check check (
    (repeat_mode is null and num_nonnulls(source_type_id,filter_type_id,filter_text,first_slot_id,last_slot_id)=0)
    or (repeat_mode is not null and num_nonnulls(source_type_id,first_slot_id,last_slot_id)=3 and (
      (page_id,source_type_id) in (
        ('39ee9267-1a0e-4928-b608-24bf91f68102'::uuid,'00000000-0000-4000-a000-0000000000e2'::uuid),
        ('39ee9267-1a0e-4928-b608-24bf91f68103'::uuid,'00000000-0000-4000-a000-0000000000e1'::uuid))
      or (page_id=%L and source_type_id=%L and repeat_mode='journal') or (page_id=%L and source_type_id=%L))))$check$,'39ee9267-1a0e-4928-b608-24bf91f68105',news_type,page_uid,competition_type);
 insert into app.pages(id,name) values(page_uid,'Регулярные конкурсы');
 insert into app.layouts(page_id,name,grid_columns,explicit_card_slots)
 values(page_uid,'Регулярные конкурсы · журнал',4,true) returning id into layout_uid;
 insert into app.page_layout(layout_id,widget_id,sort_order,row_start,column_start,column_span,row_span,call_params)
 select layout_uid,w.id,n,r,c,width,1,case when k='record_compact' then '{"entity_id":{"alias":".this"}}'::jsonb else '{}'::jsonb end
 from (values (1,'site_menu',1,1,4),(2,'record_compact',2,1,1),(3,'record_compact',2,2,1),
 (4,'record_compact',2,3,1),(5,'record_compact',2,4,1),(6,'site_footer',3,1,4)) s(n,k,r,c,width)
 join app.widgets w on w.renderer_key=k;
 update app.layouts set repeat_mode='journal',source_type_id=competition_type,
 first_slot_id=(select id from app.page_layout where layout_id=layout_uid and sort_order=2),
 last_slot_id=(select id from app.page_layout where layout_id=layout_uid and sort_order=5)
 where id=layout_uid;
 update app.pages set current_layout_id=layout_uid where id=page_uid;
end $$;
