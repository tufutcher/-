-- GENERATED PREFLIGHT: full migration plus synthetic smoke test, always ROLLBACK.
-- Copy this file to SQL Editor and Run unchanged. Do not change the final ROLLBACK.
-- Atomic weekly editing, optimistic concurrency and Owner role management.
-- Apply after supabase-admin-permissions-migration.sql and the per-date XP migration.
begin;

create table if not exists public.weekly_save_receipts (
  actor_id uuid not null,
  request_id uuid not null,
  payload_hash text not null,
  created_at timestamptz not null default now(),
  primary key(actor_id, request_id)
);
alter table public.weekly_save_receipts enable row level security;
revoke all on public.weekly_save_receipts from public, anon, authenticated;

-- Internal helper includes all existing fields, not just the new grid fields.
create or replace function public.drawclub_weekly_snapshot(p_report_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object('report', to_jsonb(r), 'items', coalesce(
    (select jsonb_agg(to_jsonb(i) order by i.id)
     from public.weekly_report_items i where i.report_id = r.id), '[]'::jsonb))
  from public.weekly_reports r where r.id = p_report_id;
$$;
revoke all on function public.drawclub_weekly_snapshot(uuid) from public, anon, authenticated;

create or replace function public.get_drawclub_weekly_workspace(p_report_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s jsonb; start_day date; end_day date;
begin
  perform public.drawclub_require_admin();
  s := public.drawclub_weekly_snapshot(p_report_id);
  if s is null then raise exception 'Report no longer exists'; end if;
  start_day := (s->'report'->>'start_date')::date;
  end_day := (s->'report'->>'end_date')::date;
  return s || jsonb_build_object(
    'version', md5(s::text),
    'members', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.id, 'display_name', m.display_name, 'join_date', m.join_date)
      order by m.display_name, m.id) from public.members m), '[]'::jsonb),
    'website_days', coalesce((
      select jsonb_agg(to_jsonb(d) order by d.member_id,d.day)
      from (select distinct coalesce(c.member_id,p.member_id) as member_id,
              (c.created_at at time zone 'Asia/Shanghai')::date as day
            from public.checkins c left join public.profiles p on p.id=c.user_id
            where coalesce(c.member_id,p.member_id) is not null
              and (c.user_id is not null or c.source is distinct from 'weekly_report')
              and c.created_at >= (start_day::timestamp at time zone 'Asia/Shanghai')
              and c.created_at < ((end_day+1)::timestamp at time zone 'Asia/Shanghai')) d
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.get_drawclub_weekly_workspace(uuid) from public, anon;
grant execute on function public.get_drawclub_weekly_workspace(uuid) to authenticated;

create or replace function public.save_drawclub_weekly_workspace(
  p_report_id uuid, p_expected text, p_request_id uuid,
  p_patch jsonb, p_items jsonb, p_remove_ids uuid[] default '{}'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s jsonb; fingerprint text; previous_hash text;
  r public.weekly_reports%rowtype; desired public.weekly_reports%rowtype;
  old_item public.weekly_report_items%rowtype; new_item public.weekly_report_items%rowtype;
  raw jsonb; member_row public.members%rowtype;
  desired_id uuid; submitted_ids uuid[] := '{}'; submitted_members uuid[] := '{}';
  removals uuid[] := coalesce(p_remove_ids,'{}'); changed_count integer := 0;
begin
  perform public.drawclub_require_admin();
  if p_report_id is null or p_request_id is null or p_expected is null
    or jsonb_typeof(p_patch) is distinct from 'object'
    or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items)>500 or cardinality(removals)>500 then
    raise exception 'Invalid report save payload';
  end if;

  -- All old and new writers are serialized while we compare and update a report.
  -- The checkins lock also prevents a proxy insert racing a real check-in.
  lock table public.weekly_reports, public.weekly_report_items, public.checkins
    in share row exclusive mode;
  fingerprint := md5(jsonb_build_array(p_report_id,p_expected,p_patch,p_items,to_jsonb(removals))::text);
  select payload_hash into previous_hash from public.weekly_save_receipts
    where actor_id=auth.uid() and request_id=p_request_id;
  if found then
    if previous_hash is distinct from fingerprint then raise exception 'Request id already used'; end if;
    return public.get_drawclub_weekly_workspace(p_report_id) || jsonb_build_object('replayed',true);
  end if;

  s := public.drawclub_weekly_snapshot(p_report_id);
  if s is null or md5(s::text) is distinct from p_expected then
    raise exception 'WEEKLY_CONFLICT: report changed; reload and reconcile your draft' using errcode='40001';
  end if;
  select * into r from public.weekly_reports where id=p_report_id;
  desired := jsonb_populate_record(r,p_patch);
  if desired.start_date is null or desired.end_date is null or desired.end_date < desired.start_date
     or desired.end_date-desired.start_date>365 then raise exception 'Invalid report date range'; end if;

  if cardinality(removals)>0 then
    perform public.drawclub_require_owner();
    if exists(select 1 from unnest(removals) as x(id) where x.id is null or not exists
      (select 1 from public.weekly_report_items i where i.id=x.id and i.report_id=p_report_id)) then
      raise exception 'Invalid explicit removal';
    end if;
  end if;

  perform set_config('app.drawclub_operation_id',p_request_id::text,true);
  -- Only whitelisted report fields may be changed; no identity or role changes.
  update public.weekly_reports set
    title=desired.title, start_date=desired.start_date,end_date=desired.end_date,
    theme_color=desired.theme_color,event_notes=desired.event_notes,contributors=desired.contributors,
    poster_columns=desired.poster_columns,poster_name_font=desired.poster_name_font,
    poster_card_font=desired.poster_card_font,poster_event_font=desired.poster_event_font,
    hide_member_text=desired.hide_member_text
  where id=p_report_id and
    (title,start_date,end_date,theme_color,event_notes,contributors,poster_columns,poster_name_font,poster_card_font,poster_event_font,hide_member_text)
    is distinct from
    (desired.title,desired.start_date,desired.end_date,desired.theme_color,desired.event_notes,desired.contributors,
     desired.poster_columns,desired.poster_name_font,desired.poster_card_font,desired.poster_event_font,desired.hide_member_text);

  for raw in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(raw) is distinct from 'object' then raise exception 'Invalid member row'; end if;
    desired_id := nullif(raw->>'id','')::uuid;
    if desired_id is not null then
      if desired_id=any(submitted_ids) or desired_id=any(removals) then raise exception 'Duplicate or removed row'; end if;
      select * into old_item from public.weekly_report_items where id=desired_id and report_id=p_report_id;
      if not found then raise exception 'Member row no longer exists'; end if;
      if nullif(raw->>'member_id','')::uuid is distinct from old_item.member_id then
        raise exception 'Existing member identity cannot be reassigned';
      end if;
    else
      old_item := null;
    end if;
    new_item := jsonb_populate_record(old_item,raw);
    if new_item.member_id is not null then
      if new_item.member_id=any(submitted_members) then raise exception 'Duplicate member in report'; end if;
      submitted_members := array_append(submitted_members,new_item.member_id);
      select * into member_row from public.members where id=new_item.member_id;
      if not found then raise exception 'Member no longer exists'; end if;
    elsif desired_id is null then
      raise exception 'A new item must reference an existing member';
    end if;
    if desired_id is null and exists(select 1 from public.weekly_report_items
      where report_id=p_report_id and member_id=new_item.member_id) then raise exception 'Member already exists'; end if;

    if new_item.checkin_dates is null or new_item.reflection_dates is null or new_item.challenge_dates is null
       or cardinality(new_item.checkin_dates)>366 or cardinality(new_item.reflection_dates)>366
       or cardinality(new_item.challenge_dates)>366 or jsonb_typeof(new_item.challenge_xp_overrides) is distinct from 'object'
       or exists(select 1 from jsonb_each(new_item.challenge_xp_overrides) e
         where jsonb_typeof(e.value)<>'number' or (e.value::text)::numeric not between 0 and 1000
           or (e.value::text)::numeric<>trunc((e.value::text)::numeric)
           or not exists(select 1 from unnest(new_item.challenge_dates) as d(day) where e.key=d.day::text)) then
      raise exception 'Invalid activity dates or XP override';
    end if;

    if desired_id is null then
      insert into public.weekly_report_items(
        report_id,member_id,display_name,checkin_dates,reflection_dates,deep_reflection_dates,
        challenge_dates,challenge_xp_overrides,cover_image_url,cover_storage_path,summary,nickname_title,sort_order)
      values(p_report_id,new_item.member_id,member_row.display_name,new_item.checkin_dates,new_item.reflection_dates,'{}',
        new_item.challenge_dates,new_item.challenge_xp_overrides,new_item.cover_image_url,new_item.cover_storage_path,
        new_item.summary,new_item.nickname_title,new_item.sort_order)
      returning id into desired_id;
      changed_count:=changed_count+1;
    else
      update public.weekly_report_items set
        checkin_dates=new_item.checkin_dates,reflection_dates=new_item.reflection_dates,deep_reflection_dates='{}',
        challenge_dates=new_item.challenge_dates,challenge_xp_overrides=new_item.challenge_xp_overrides,
        cover_image_url=new_item.cover_image_url,cover_storage_path=new_item.cover_storage_path,
        summary=new_item.summary,nickname_title=new_item.nickname_title,sort_order=new_item.sort_order
      where id=desired_id and
        (checkin_dates,reflection_dates,deep_reflection_dates,challenge_dates,challenge_xp_overrides,
         cover_image_url,cover_storage_path,summary,nickname_title,sort_order)
        is distinct from
        (new_item.checkin_dates,new_item.reflection_dates,'{}',new_item.challenge_dates,new_item.challenge_xp_overrides,
         new_item.cover_image_url,new_item.cover_storage_path,new_item.summary,new_item.nickname_title,new_item.sort_order);
      if found then changed_count:=changed_count+1; end if;
    end if;
    submitted_ids:=array_append(submitted_ids,desired_id);
  end loop;

  -- A missing row is NEVER treated as deletion. Only explicit Owner-verified ids
  -- can remove an item. Claimed/real check-ins are never removed by this save.
  if cardinality(removals)>0 then
    delete from public.checkins c where c.weekly_report_id=p_report_id
      and c.weekly_report_item_id=any(removals) and c.source='weekly_report'
      and c.user_id is null and c.claimed_at is null
      and not exists(select 1 from public.checkin_images im where im.checkin_id=c.id);
    if exists(select 1 from public.checkins c where c.weekly_report_item_id=any(removals)) then
      raise exception 'Member item has linked check-ins; removal requires separate reviewed action';
    end if;
    delete from public.weekly_report_items where report_id=p_report_id and id=any(removals);
  end if;

  -- Reconcile only synthetic unclaimed empty placeholders. Never delete artwork.
  delete from public.checkins c using public.weekly_report_items i
    where i.id=c.weekly_report_item_id and i.report_id=p_report_id and i.id=any(submitted_ids)
      and c.weekly_report_id=p_report_id and c.source='weekly_report' and c.user_id is null and c.claimed_at is null
      and not exists(select 1 from public.checkin_images im where im.checkin_id=c.id)
      and not exists(select 1 from unnest(i.checkin_dates) as d(day)
        where d.day::date=(c.created_at at time zone 'Asia/Shanghai')::date);

  insert into public.checkins(user_id,username,note,member_id,source,weekly_report_id,weekly_report_item_id,proxy_note,created_at)
  select null,i.display_name,coalesce(nullif(i.summary,''),'周报代录打卡'),i.member_id,'weekly_report',p_report_id,i.id,
    coalesce(nullif(i.summary,''),'周报代录打卡'),(d.day::date::timestamp+interval '12 hours') at time zone 'Asia/Shanghai'
  from public.weekly_report_items i
  cross join lateral (select distinct day from unnest(i.checkin_dates) as dates(day)) d
  where i.report_id=p_report_id and i.id=any(submitted_ids) and i.member_id is not null
    and not exists(select 1 from public.checkins c left join public.profiles p on p.id=c.user_id
      where coalesce(c.member_id,p.member_id)=i.member_id
        and c.created_at >= (d.day::date::timestamp at time zone 'Asia/Shanghai')
        and c.created_at < ((d.day::date+1)::timestamp at time zone 'Asia/Shanghai'));

  insert into public.weekly_save_receipts(actor_id,request_id,payload_hash) values(auth.uid(),p_request_id,fingerprint);
  return public.get_drawclub_weekly_workspace(p_report_id) || jsonb_build_object('changed_count',changed_count);
end;
$$;
revoke all on function public.save_drawclub_weekly_workspace(uuid,text,uuid,jsonb,jsonb,uuid[]) from public, anon;
grant execute on function public.save_drawclub_weekly_workspace(uuid,text,uuid,jsonb,jsonb,uuid[]) to authenticated;

-- Old tabs must fail closed rather than perform the previous multi-request save.
-- Report creation remains available; editing/deletion use guarded RPCs.
revoke update, delete on public.weekly_reports from public, anon, authenticated;
revoke insert, update, delete on public.weekly_report_items from public, anon, authenticated;
-- Older proxy RPCs should not remain alternative editor paths.
revoke execute on function public.admin_sync_weekly_report_proxies(uuid,uuid,uuid[]) from authenticated;
revoke execute on function public.admin_remove_weekly_report_items(uuid,uuid[]) from authenticated;

create or replace function public.drawclub_set_admin_role(p_user_id uuid,p_role text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.drawclub_require_owner();
  if p_user_id is null or p_user_id=auth.uid() or p_role not in ('member','admin') or p_role is null then
    raise exception 'Invalid administrator role change';
  end if;
  update public.profiles set admin_role=p_role,is_admin=(p_role='admin')
    where id=p_user_id and admin_role<>'owner';
  if not found then raise exception 'Account not found or protected'; end if;
end;
$$;
revoke all on function public.drawclub_set_admin_role(uuid,text) from public,anon;
grant execute on function public.drawclub_set_admin_role(uuid,text) to authenticated;

create or replace function public.drawclub_set_join_date(p_id uuid,p_type text,p_date date,p_expected date)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.drawclub_require_admin();
  if p_date>current_date then raise exception 'Join date cannot be in the future'; end if;
  if p_type='member' then
    update public.members set join_date=p_date where id=p_id and join_date is not distinct from p_expected;
  elsif p_type='profile' then
    update public.profiles set join_date=p_date where id=p_id and member_id is null and join_date is not distinct from p_expected;
  else raise exception 'Invalid member type'; end if;
  if not found then raise exception 'Member changed; refresh and retry' using errcode='40001'; end if;
end;
$$;
revoke all on function public.drawclub_set_join_date(uuid,text,date,date) from public,anon;
grant execute on function public.drawclub_set_join_date(uuid,text,date,date) to authenticated;


do $$
declare
  actor uuid; mid uuid; test_name text; test_report_id uuid; start_day date:=current_date-14; request_id uuid:=gen_random_uuid();
  s jsonb; saved jsonb; repeated jsonb; payload jsonb; old_version text; proxy_count int;
begin
  select id into actor from public.profiles where admin_role='owner' limit 1;
  if actor is null then raise exception 'Smoke test needs an Owner'; end if;
  -- Test the RPC as the existing Owner, scoped to this transaction only.
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  test_name:='[ROLLBACK TEST] '||gen_random_uuid()::text;
  insert into public.members(display_name,normalized_name) values(test_name,lower(replace(test_name,' ',''))) returning id into mid;
  insert into public.weekly_reports(title,start_date,end_date,theme_color,event_notes,contributors,
    poster_columns,poster_name_font,poster_card_font,poster_event_font,challenge_multiplier,challenge_xp,hide_member_text)
  values('[ROLLBACK TEST ONLY]',start_day,start_day+1,'#0caec4','','',9,28,16,10,1,5,true)
  returning id into test_report_id;
  s:=public.get_drawclub_weekly_workspace(test_report_id);
  old_version:=s->>'version';
  payload:=jsonb_build_array(jsonb_build_object('id',null,'member_id',mid,'display_name',test_name,
    'checkin_dates',jsonb_build_array(start_day,start_day+1),
    'reflection_dates',jsonb_build_array(start_day),'challenge_dates',jsonb_build_array(start_day+1),
    'challenge_xp_overrides',jsonb_build_object((start_day+1)::text,17),'cover_image_url','','cover_storage_path','',
    'summary','','nickname_title','','sort_order',0));
  saved:=public.save_drawclub_weekly_workspace(test_report_id,old_version,request_id,'{}',payload,'{}');
  if jsonb_array_length(saved->'items')<>1 or (saved->'items'->0->'challenge_xp_overrides'->>((start_day+1)::text)) is distinct from '17' then
    raise exception 'Smoke test failed: saved items';
  end if;
  select count(*) into proxy_count from public.checkins c where c.weekly_report_id=test_report_id;
  if proxy_count<>2 then raise exception 'Smoke test failed: expected 2 proxy checkins, got %',proxy_count; end if;
  repeated:=public.save_drawclub_weekly_workspace(test_report_id,old_version,request_id,'{}',payload,'{}');
  if (repeated->>'replayed') is distinct from 'true' then raise exception 'Smoke test failed: duplicate request'; end if;
  select count(*) into proxy_count from public.checkins c where c.weekly_report_id=test_report_id;
  if proxy_count<>2 then raise exception 'Smoke test failed: duplicate proxy rows'; end if;
  begin
    perform public.save_drawclub_weekly_workspace(test_report_id,old_version,gen_random_uuid(),'{}','[]','{}');
    raise exception 'Smoke test failed: stale version was accepted';
  exception when serialization_failure then null;
  end;
  saved:=public.save_drawclub_weekly_workspace(test_report_id,saved->>'version',gen_random_uuid(),'{}','[]','{}');
  if jsonb_array_length(saved->'items')<>1 then raise exception 'Smoke test failed: omitted item was deleted'; end if;
  raise notice 'PASS: atomic save, proxy sync, idempotent retry, stale-version rejection and no implicit deletion. Rolling back.';
end;
$$;
rollback;
