-- Type selected when the working layout was created in the page editor.
alter table app.layouts add column draft_type_id uuid references app.entity_types(id);
alter table app.layouts add constraint draft_type_card_page check
 (draft_type_id is null or page_id='39ee9267-1a0e-4928-b608-24bf91f68101');
grant insert(draft_type_id) on app.layouts to app_api;
