create or replace function app.touch_layout_for_slot() returns trigger language plpgsql security definer
set search_path=pg_catalog,app as $$
declare target uuid;
begin
 if tg_op='UPDATE' and new.layout_id<>old.layout_id then raise exception 'Cannot move a slot between layouts' using errcode='23514'; end if;
 if tg_op='DELETE' then target:=old.layout_id; else target:=new.layout_id; end if;
 update app.layouts set revision=revision+1 where id=target and (not assigned or current_setting('app.edit_layout',true)=target::text);
 if not found then raise exception 'Layout is absent or immutable' using errcode='23514'; end if;
 if tg_op='DELETE' then return old; end if; return new;
end $$;

create or replace function app.protect_layout_version() returns trigger language plpgsql as $$
begin
 if tg_op='UPDATE' and current_setting('app.edit_layout',true)=old.id::text
    and new.revision=old.revision+1 and (to_jsonb(new)-'revision')=(to_jsonb(old)-'revision') then
  return new;
 end if;
 if old.assigned and (tg_op='DELETE' or new is distinct from old) then
  raise exception 'Assigned layout is immutable' using errcode='23514';
 end if;
 if tg_op='DELETE' then return old; end if;
 return new;
end $$;
