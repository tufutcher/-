-- Full migration + synthetic tests. Run unchanged in Supabase SQL Editor; ALL changes are rolled back.
-- Drawclub: one canonical row per member and date. Archive old reports without deleting them.
-- Requires Owner permissions, per-date XP, and weekly-workspace migrations.
begin;

create table if not exists public.daily_activities (
  id uuid primary key default gen_random_uuid(),
  activity_key text not null,
  member_id uuid references public.members(id) on delete cascade,
  display_name text not null,
  day date not null,
  draw boolean not null default false,
  reflect boolean not null default false,
  challenge_xp integer check(challenge_xp between 0 and 1000),
  unique(activity_key,day),
  check((member_id is not null and activity_key='member:'||member_id::text)
    or (member_id is null and activity_key like 'legacy:%'))
);
create index if not exists daily_activities_day_idx on public.daily_activities(day,activity_key);
create index if not exists daily_activities_member_idx on public.daily_activities(member_id,day);
alter table public.daily_activities enable row level security;
drop policy if exists "daily activities public read" on public.daily_activities;
create policy "daily activities public read" on public.daily_activities for select to anon,authenticated using(true);
revoke all on public.daily_activities from public,anon,authenticated;
grant select on public.daily_activities to anon,authenticated;

create table if not exists public.daily_activity_migration_state (
  singleton boolean primary key default true check(singleton),
  migrated_at timestamptz not null default now(),
  row_count integer not null,
  xp_total bigint not null,
  overlapping_rows bigint not null,
  legacy_rows integer not null
);
alter table public.daily_activity_migration_state enable row level security;
revoke all on public.daily_activity_migration_state from public,anon,authenticated;

-- Stop concurrent archive edits during the initial copy. Reruns must never
-- overwrite later corrections or resurrect explicitly cleared activity dates.
lock table public.members, public.weekly_reports, public.weekly_report_items, public.daily_activities in share row exclusive mode;
do $$
declare expected_count int; expected_xp bigint; raw_count bigint; legacy_count int;
begin
  if exists(select 1 from public.daily_activity_migration_state) then return; end if;
  if exists(select 1 from public.daily_activities) then raise exception 'Daily activity rows already exist without migration marker'; end if;
  -- Match getChallengeXpForDate: the existing per-date override takes precedence,
  -- otherwise +5. Historical deep reflections were already merged by the UI.
  create temporary table dc_old_activity_raw on commit drop as
    select case when i.member_id is not null then 'member:'||i.member_id::text
                else 'legacy:'||coalesce(nullif(i.display_name,''),i.id::text) end as activity_key,
      i.member_id, coalesce(m.display_name,i.display_name,'') as display_name,
      d.day::date as day, d.draw, d.reflect, d.challenge_xp
    from public.weekly_report_items i
    left join public.members m on m.id=i.member_id
    cross join lateral (
      select x.day, true as draw, false as reflect, null::integer as challenge_xp
        from unnest(i.checkin_dates) as x(day)
      union all
      select x.day,false,true,null::integer
        from unnest(i.reflection_dates) as x(day)
      union all
      select x.day,false,true,null::integer
        from unnest(i.deep_reflection_dates) as x(day)
      union all
      select x.day,false,false,
        case when (i.challenge_xp_overrides->>x.day::text) ~ '^[0-9]{1,4}$' then
          case when (i.challenge_xp_overrides->>x.day::text)::integer between 0 and 1000
               then (i.challenge_xp_overrides->>x.day::text)::integer else 5 end
        else 5 end
        from unnest(i.challenge_dates) as x(day)
    ) d where d.day is not null;
  create temporary table dc_old_activity_expected on commit drop as
    select activity_key,member_id,max(display_name) as display_name,day,
      bool_or(draw) as draw,bool_or(reflect) as reflect,max(challenge_xp) as challenge_xp
    from dc_old_activity_raw group by activity_key,member_id,day;
  select count(*),coalesce(sum(draw::int*10+reflect::int*10+coalesce(challenge_xp,0)),0),
    count(*) filter(where member_id is null)
    into expected_count,expected_xp,legacy_count from dc_old_activity_expected;
  select count(*) into raw_count from dc_old_activity_raw;
  insert into public.daily_activities(activity_key,member_id,display_name,day,draw,reflect,challenge_xp)
    select activity_key,member_id,display_name,day,draw,reflect,challenge_xp from dc_old_activity_expected;
  if exists(
    (select activity_key,member_id,day,draw,reflect,challenge_xp from dc_old_activity_expected
     except select activity_key,member_id,day,draw,reflect,challenge_xp from public.daily_activities)
    union all
    (select activity_key,member_id,day,draw,reflect,challenge_xp from public.daily_activities
     except select activity_key,member_id,day,draw,reflect,challenge_xp from dc_old_activity_expected)
  ) then raise exception 'Daily migration parity check failed'; end if;
  insert into public.daily_activity_migration_state(singleton,row_count,xp_total,overlapping_rows,legacy_rows)
  values(true,expected_count,expected_xp,raw_count-expected_count,legacy_count);
end;
$$;

-- Existing audit/recycle trigger understands UUID ids; additionally retain
-- canonical dates cleared by normal editing as tombstones (not hard deletions).
drop trigger if exists drawclub_admin_audit on public.daily_activities;
create trigger drawclub_admin_audit after insert or update or delete on public.daily_activities
for each row execute function public.capture_drawclub_admin_change();

create table if not exists public.daily_activity_save_receipts (
  actor_id uuid not null, request_id uuid not null, payload_hash text not null,
  created_at timestamptz not null default now(),
  primary key(actor_id,request_id)
);
alter table public.daily_activity_save_receipts enable row level security;
revoke all on public.daily_activity_save_receipts from public,anon,authenticated;

create or replace function public.drawclub_daily_snapshot(p_start date,p_end date)
returns jsonb language sql security definer set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(a) order by a.activity_key,a.day),'[]'::jsonb)
  from public.daily_activities a where a.day between p_start and p_end;
$$;
revoke all on function public.drawclub_daily_snapshot(date,date) from public,anon,authenticated;

create or replace function public.get_drawclub_daily_workspace(p_start date,p_end date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare snapshot_rows jsonb;
begin
  perform public.drawclub_require_admin();
  if p_start is null or p_end is null or p_end<p_start or p_end-p_start>365 then raise exception 'Invalid daily date range'; end if;
  snapshot_rows:=public.drawclub_daily_snapshot(p_start,p_end);
  return jsonb_build_object('start_date',p_start,'end_date',p_end,'rows',snapshot_rows,'version',md5(snapshot_rows::text),
    'members',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'display_name',m.display_name,'join_date',m.join_date)
       order by m.display_name,m.id) from public.members m),'[]'::jsonb),
    'website_days',coalesce((select jsonb_agg(to_jsonb(d) order by d.member_id,d.day)
      from (select distinct coalesce(c.member_id,p.member_id) as member_id,
        (c.created_at at time zone 'Asia/Shanghai')::date as day
        from public.checkins c left join public.profiles p on p.id=c.user_id
        where coalesce(c.member_id,p.member_id) is not null
          and (c.user_id is not null or c.source is distinct from 'weekly_report')
          and c.created_at >= (p_start::timestamp at time zone 'Asia/Shanghai')
          and c.created_at < ((p_end+1)::timestamp at time zone 'Asia/Shanghai')) d),'[]'::jsonb));
end;
$$;
revoke all on function public.get_drawclub_daily_workspace(date,date) from public,anon;
grant execute on function public.get_drawclub_daily_workspace(date,date) to authenticated;

create or replace function public.save_drawclub_daily_workspace(
  p_start date,p_end date,p_expected text,p_request_id uuid,p_changes jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  fingerprint text; previous_hash text; current_rows jsonb;
  raw jsonb; m public.members%rowtype; old_row public.daily_activities%rowtype;
  mid uuid; d date; new_draw boolean; new_reflect boolean; new_xp integer;
  changed_keys text[]:='{}'; k text;
begin
  perform public.drawclub_require_admin();
  if p_start is null or p_end is null or p_end<p_start or p_end-p_start>365 or p_expected is null or p_request_id is null
    or jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes)>50000 then raise exception 'Invalid daily save payload'; end if;
  -- Serialize this short transaction including legacy member purges and check-ins.
  lock table public.members, public.checkins, public.daily_activities in share row exclusive mode;
  fingerprint:=md5(jsonb_build_array(p_start,p_end,p_expected,p_changes)::text);
  select payload_hash into previous_hash from public.daily_activity_save_receipts
    where actor_id=auth.uid() and request_id=p_request_id;
  if found then
    if previous_hash is distinct from fingerprint then raise exception 'Request id already used'; end if;
    return public.get_drawclub_daily_workspace(p_start,p_end)||jsonb_build_object('replayed',true);
  end if;
  current_rows:=public.drawclub_daily_snapshot(p_start,p_end);
  if md5(current_rows::text) is distinct from p_expected then
    raise exception 'WEEKLY_CONFLICT: daily records changed; reload and reconcile your draft' using errcode='40001';
  end if;
  perform set_config('app.drawclub_operation_id',p_request_id::text,true);
  for raw in select value from jsonb_array_elements(p_changes) loop
    if jsonb_typeof(raw) is distinct from 'object' or jsonb_typeof(raw->'draw') is distinct from 'boolean'
      or jsonb_typeof(raw->'reflect') is distinct from 'boolean'
      or not (raw ? 'challenge_xp') or coalesce(jsonb_typeof(raw->'challenge_xp'),'null') not in ('null','number') then
      raise exception 'Invalid activity change';
    end if;
    mid:=(raw->>'member_id')::uuid; d:=(raw->>'day')::date;
    new_draw:=(raw->>'draw')::boolean; new_reflect:=(raw->>'reflect')::boolean;
    if raw->>'challenge_xp' is not null and ((raw->>'challenge_xp')::numeric not between 0 and 1000
      or trunc((raw->>'challenge_xp')::numeric)<>(raw->>'challenge_xp')::numeric) then raise exception 'Invalid challenge XP'; end if;
    new_xp:=(raw->>'challenge_xp')::numeric::integer;
    if mid is null or d is null or d not between p_start and p_end then raise exception 'Activity is outside this date range'; end if;
    k:='member:'||mid::text;
    if (k||'|'||d::text)=any(changed_keys) then raise exception 'Duplicate activity change'; end if;
    changed_keys:=array_append(changed_keys,k||'|'||d::text);
    select * into m from public.members where id=mid;
    if not found then raise exception 'Member no longer exists'; end if;
    select * into old_row from public.daily_activities where activity_key=k and day=d;
    if found then
      if (old_row.draw,old_row.reflect,old_row.challenge_xp) is not distinct from (new_draw,new_reflect,new_xp) then continue; end if;
      update public.daily_activities set draw=new_draw,reflect=new_reflect,challenge_xp=new_xp,display_name=m.display_name
        where id=old_row.id;
    elsif new_draw or new_reflect or new_xp is not null then
      insert into public.daily_activities(activity_key,member_id,display_name,day,draw,reflect,challenge_xp)
        values(k,mid,m.display_name,d,new_draw,new_reflect,new_xp);
    else continue;
    end if;
    -- Real/claimed check-ins and any row with images are never deleted.
    -- Reuse the existing proxy marker so users can fill in their original art records.
    if new_draw then
      if not exists(select 1 from public.checkins c left join public.profiles p on p.id=c.user_id
         where coalesce(c.member_id,p.member_id)=mid
           and c.created_at>=(d::timestamp at time zone 'Asia/Shanghai')
           and c.created_at<((d+1)::timestamp at time zone 'Asia/Shanghai')) then
        insert into public.checkins(user_id,username,note,member_id,source,proxy_note,created_at)
          values(null,m.display_name,'创作数据代录打卡',mid,'weekly_report','创作数据代录打卡',
                 (d::timestamp+interval '12 hours') at time zone 'Asia/Shanghai');
      end if;
    elsif old_row.draw is true then
      delete from public.checkins c where c.member_id=mid and c.source='weekly_report'
        and c.user_id is null and c.claimed_at is null
        and c.created_at>=(d::timestamp at time zone 'Asia/Shanghai')
        and c.created_at<((d+1)::timestamp at time zone 'Asia/Shanghai')
        and not exists(select 1 from public.checkin_images im where im.checkin_id=c.id);
    end if;
  end loop;
  insert into public.daily_activity_save_receipts(actor_id,request_id,payload_hash) values(auth.uid(),p_request_id,fingerprint);
  return public.get_drawclub_daily_workspace(p_start,p_end);
end;
$$;
revoke all on function public.save_drawclub_daily_workspace(date,date,text,uuid,jsonb) from public,anon;
grant execute on function public.save_drawclub_daily_workspace(date,date,text,uuid,jsonb) to authenticated;

-- Block stale V3 editors from saving to reports as though these remain live stats.
revoke execute on function public.save_drawclub_weekly_workspace(uuid,text,uuid,jsonb,jsonb,uuid[]) from public,anon,authenticated;
-- Archive deletion must not erase check-in evidence.
revoke execute on function public.admin_delete_weekly_report(uuid) from public,anon,authenticated;

-- Legacy poster editor remains available, but never changes the canonical activity table.
create or replace function public.save_drawclub_archive_poster(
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

  -- An archive item with linked check-ins cannot be deleted. Keep historic evidence.
  if cardinality(removals)>0 then
    if exists(select 1 from public.checkins c where c.weekly_report_item_id=any(removals)) then
      raise exception 'Archive item has linked check-ins; keep the historical snapshot';
    end if;
    delete from public.weekly_report_items where report_id=p_report_id and id=any(removals);
  end if;

  insert into public.weekly_save_receipts(actor_id,request_id,payload_hash) values(auth.uid(),p_request_id,fingerprint);
  return public.get_drawclub_weekly_workspace(p_report_id) || jsonb_build_object('changed_count',changed_count);
end;
$$;
revoke all on function public.save_drawclub_archive_poster(uuid,text,uuid,jsonb,jsonb,uuid[]) from public, anon;
grant execute on function public.save_drawclub_archive_poster(uuid,text,uuid,jsonb,jsonb,uuid[]) to authenticated;


-- Member purge previews and recycle restore include the canonical rows.
create or replace function public.admin_purge_annual_member(p_key text, p_expected jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  kind text; ident text; target uuid; member_ids uuid[] := '{}';
  user_ids uuid[] := '{}'; checkin_ids uuid[] := '{}'; item_ids uuid[] := '{}';
  image_ids uuid[] := '{}'; activity_ids uuid[] := '{}'; art_paths text[] := '{}'; avatar_paths text[] := '{}';
  art_avatar_paths text[] := '{}'; plan jsonb;
begin
  if p_expected is null then perform public.drawclub_require_admin();
  else perform public.drawclub_require_owner(); end if;

  if p_key is null or pg_catalog.strpos(p_key, ':') = 0 then raise exception 'Invalid member key'; end if;
  kind := pg_catalog.split_part(p_key, ':', 1);
  ident := pg_catalog.substr(p_key, pg_catalog.strpos(p_key, ':') + 1);

  if p_expected is not null then
    lock table public.members, public.profiles, public.checkins, public.weekly_report_items, public.checkin_images, public.daily_activities in share row exclusive mode;
  end if;

  if kind in ('member','profile','orphan-checkin') then target := ident::uuid; end if;

  if kind = 'member' then
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into member_ids from public.members where id = target;
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into user_ids from public.profiles where member_id = target;
    if exists(
      select 1 from public.checkins c where c.member_id = target and c.user_id is not null
      and exists(select 1 from public.profiles p where p.id = c.user_id and p.member_id is distinct from target)
    ) then raise exception 'Conflicting member linkage; review profile bindings first'; end if;
    if exists(select 1 from public.checkins where user_id = any(user_ids) and member_id is not null and member_id <> target) then
      raise exception 'Conflicting check-in linkage; review profile bindings first';
    end if;
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into checkin_ids
      from public.checkins where member_id = target or (member_id is null and user_id = any(user_ids));
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into item_ids
      from public.weekly_report_items where member_id = target;
  elsif kind = 'profile' then
    if exists(select 1 from public.profiles where id = target and member_id is not null) then
      raise exception 'Profile is linked to a member; refresh the roster';
    end if;
    if exists(select 1 from public.checkins where user_id = target and member_id is not null) then
      raise exception 'Conflicting check-in linkage; review profile bindings first';
    end if;
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into user_ids from public.profiles where id = target;
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into checkin_ids from public.checkins where user_id = target and member_id is null;
  elsif kind = 'legacy' then
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into item_ids
      from public.weekly_report_items
      where member_id is null and coalesce(nullif(display_name, ''), id::text) = ident;
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into checkin_ids
      from public.checkins where weekly_report_item_id = any(item_ids) and member_id is null and user_id is null;
    if exists(select 1 from public.checkins where weekly_report_item_id = any(item_ids) and (member_id is not null or user_id is not null)) then
      raise exception 'Legacy record is linked to another member; review bindings first';
    end if;
  elsif kind = 'orphan-checkin' then
    select coalesce(array_agg(id order by id), '{}'::uuid[]) into checkin_ids
      from public.checkins where id = target and member_id is null and user_id is null;
    if exists(select 1 from public.checkins where id = target and weekly_report_item_id is not null) then
      raise exception 'This record belongs to a weekly report; clear the corresponding report member first';
    end if;
  else raise exception 'Invalid member type';
  end if;

  if kind='member' then
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into activity_ids from public.daily_activities where member_id=target;
  elsif kind='legacy' then
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into activity_ids from public.daily_activities where activity_key=p_key and member_id is null;
  end if;

  if auth.uid() = any(user_ids)
    or (kind = 'profile' and target = auth.uid())
    or exists(select 1 from public.profiles where id = any(user_ids) and (admin_role in ('admin','owner') or is_admin is true)) then
    raise exception 'Administrator accounts cannot be purged here';
  end if;

  if cardinality(member_ids) + cardinality(user_ids) + cardinality(checkin_ids) + cardinality(item_ids) + cardinality(activity_ids) = 0 then
    raise exception 'No matching records; refresh the roster';
  end if;
  if exists(select 1 from public.checkins where weekly_report_item_id = any(item_ids) and not (id = any(checkin_ids))) then
    raise exception 'A weekly record is linked to a check-in outside the selected member';
  end if;
  if exists(
    select 1 from public.checkins c where c.id = any(checkin_ids) and c.weekly_report_item_id is not null
    and exists(select 1 from public.weekly_report_items w where w.id = c.weekly_report_item_id and not (w.id = any(item_ids)))
  ) then raise exception 'A check-in is linked to a weekly record outside the selected member'; end if;
  if exists(select 1 from public.checkin_images where user_id = any(user_ids) and not (checkin_id = any(checkin_ids))) then
    raise exception 'An image belongs to a check-in outside the selected member';
  end if;
  if exists(
    select 1 from public.checkin_images i join public.profiles p on p.id = i.user_id
    where i.checkin_id = any(checkin_ids) and not (p.id = any(user_ids))
  ) then raise exception 'An image is linked to another profile; review bindings first'; end if;

  select coalesce(array_agg(id order by id), '{}'::uuid[]) into image_ids
    from public.checkin_images where checkin_id = any(checkin_ids) or user_id = any(user_ids);

  plan := jsonb_build_object(
    'key', p_key, 'members', to_jsonb(member_ids), 'profiles', to_jsonb(user_ids),
    'checkins', to_jsonb(checkin_ids), 'items', to_jsonb(item_ids), 'images', to_jsonb(image_ids), 'activities', to_jsonb(activity_ids)
  );
  if p_expected is null then return plan; end if;
  if p_expected is distinct from plan then raise exception 'Records changed after confirmation; refresh and confirm again'; end if;

  select coalesce(array_agg(distinct path), '{}'::text[]) into art_paths from (
    select storage_path as path from public.checkin_images where id = any(image_ids)
    union select cover_storage_path from public.weekly_report_items where id = any(item_ids)
  ) t where path is not null and path <> '';
  select coalesce(array_agg(distinct pg_catalog.split_part(pg_catalog.split_part(avatar_url, '/storage/v1/object/public/art/', 2), '?', 1)), '{}'::text[])
    into art_avatar_paths from public.profiles where id = any(user_ids) and avatar_url like '%/storage/v1/object/public/art/avatars/%';
  select coalesce(array_agg(distinct pg_catalog.split_part(pg_catalog.split_part(avatar_url, '/storage/v1/object/public/avatars/', 2), '?', 1)), '{}'::text[])
    into avatar_paths from public.profiles where id = any(user_ids) and avatar_url like '%/storage/v1/object/public/avatars/%';
  art_paths := art_paths || art_avatar_paths;

  perform set_config('app.drawclub_operation_id', gen_random_uuid()::text, true);
  delete from public.daily_activities where id=any(activity_ids);
  delete from public.checkin_images where id = any(image_ids);
  delete from public.checkins where id = any(checkin_ids);
  delete from public.weekly_report_items where id = any(item_ids);
  delete from public.profiles where id = any(user_ids);
  delete from public.members where id = any(member_ids);

  -- Storage objects are intentionally retained so restored rows keep their images.
  return plan || jsonb_build_object('art_paths', to_jsonb(art_paths), 'avatar_paths', to_jsonb(avatar_paths));
end;
$$;
revoke all on function public.admin_purge_annual_member(text,jsonb) from public, anon;
grant execute on function public.admin_purge_annual_member(text,jsonb) to authenticated;

create or replace function public.restore_drawclub_recycle_operation(p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  item record;
  restored_count integer := 0;
  skipped_count integer := 0;
  inserted_count integer;
  table_order integer;
begin
  perform public.drawclub_require_owner();
  if p_operation_id is null then raise exception 'Operation id required'; end if;

  for item in
    select * from public.admin_recycle_bin
    where operation_id = p_operation_id and restored_at is null and expires_at > now()
    order by case table_name
      when 'members' then 10
      when 'weekly_reports' then 20
      when 'profiles' then 30
      when 'weekly_report_items' then 40
      when 'daily_activities' then 45
      when 'checkins' then 50
      when 'checkin_images' then 60
      when 'annual_recap_settings' then 70
      when 'annual_recap_art' then 80
      else 90
    end, created_at
  loop
    if item.table_name not in (
      'members','profiles','checkins','checkin_images',
      'weekly_reports','weekly_report_items','daily_activities',
      'annual_recap_art','annual_recap_settings'
    ) then
      skipped_count := skipped_count + 1;
      continue;
    end if;

    if item.table_name = 'annual_recap_art' then
      execute
        'insert into public.annual_recap_art select (jsonb_populate_record(null::public.annual_recap_art, $1)).* ' ||
        'on conflict (year,member_key,side) do update set object_path=excluded.object_path, filename=excluded.filename, ' ||
        'revision=excluded.revision, updated_at=excluded.updated_at, updated_by=excluded.updated_by'
        using item.row_data;
    else
      execute format(
        'insert into public.%I select (jsonb_populate_record(null::public.%I, $1)).* on conflict do nothing',
        item.table_name, item.table_name
      ) using item.row_data;
    end if;

    get diagnostics inserted_count = row_count;
    if inserted_count > 0 then
      update public.admin_recycle_bin set restored_at = now() where id = item.id;
      restored_count := restored_count + 1;
    else
      skipped_count := skipped_count + 1;
    end if;
  end loop;

  insert into public.admin_audit_log(
    operation_id, actor_id, actor_name, action, table_name, record_id, after_data
  )
  select gen_random_uuid(), auth.uid(), coalesce(p.username,'管理员'), 'RESTORE',
         'admin_recycle_bin', p_operation_id::text,
         jsonb_build_object('restored',restored_count,'skipped',skipped_count)
  from public.profiles p where p.id = auth.uid();

  return jsonb_build_object('restored',restored_count,'skipped',skipped_count);
end;
$$;
revoke all on function public.restore_drawclub_recycle_operation(uuid) from public, anon;
grant execute on function public.restore_drawclub_recycle_operation(uuid) to authenticated;

-- Synthetic smoke test: all writes below (including the migration) are rolled back.
do $$
declare
  actor uuid; mid uuid; test_name text; d date:=current_date-14;
  s jsonb; saved jsonb; replay jsonb; payload jsonb; cleared jsonb; request_id uuid:=gen_random_uuid();
  rid uuid; archive jsonb; plan jsonb; op uuid;
begin
  select id into actor from public.profiles where admin_role='owner' limit 1;
  if actor is null then raise exception 'Preflight needs an Owner'; end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated',
    'amr',jsonb_build_array(jsonb_build_object('method','password','timestamp',floor(extract(epoch from now()))::bigint)))::text,true);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  test_name:='[ROLLBACK TEST] '||gen_random_uuid()::text;
  insert into public.members(display_name,normalized_name) values(test_name,lower(replace(test_name,' ',''))) returning id into mid;

  s:=public.get_drawclub_daily_workspace(d,d+1);
  payload:=jsonb_build_array(
    jsonb_build_object('member_id',mid,'day',d,'draw',true,'reflect',true,'challenge_xp',0),
    jsonb_build_object('member_id',mid,'day',d+1,'draw',true,'reflect',false,'challenge_xp',17));
  saved:=public.save_drawclub_daily_workspace(d,d+1,s->>'version',request_id,payload);
  if (select count(*) from public.daily_activities where member_id=mid)<>2
    or not exists(select 1 from public.daily_activities where member_id=mid and day=d and draw and reflect and challenge_xp=0)
    or (select count(*) from public.checkins where member_id=mid and source='weekly_report')<>2
    then raise exception 'FAIL: daily save, XP zero or proxy sync'; end if;
  if not exists(select 1 from jsonb_array_elements(saved->'members') m where m.value->>'id'=mid::text)
    then raise exception 'FAIL: roster'; end if;
  replay:=public.save_drawclub_daily_workspace(d,d+1,s->>'version',request_id,payload);
  if replay->>'replayed' is distinct from 'true' or (select count(*) from public.checkins where member_id=mid)<>2
    then raise exception 'FAIL: idempotency'; end if;
  begin
    perform public.save_drawclub_daily_workspace(d,d+1,s->>'version',gen_random_uuid(),'[]');
    raise exception 'FAIL: stale version accepted';
  exception when serialization_failure then null; end;

  s:=public.get_drawclub_daily_workspace(d,d);
  cleared:=public.save_drawclub_daily_workspace(d,d,s->>'version',gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('member_id',mid,'day',d,'draw',false,'reflect',false,'challenge_xp',null)));
  if not exists(select 1 from public.daily_activities where member_id=mid and day=d and not draw and not reflect and challenge_xp is null)
    or (select count(*) from public.checkins where member_id=mid)<>1
    or not exists(select 1 from public.daily_activities where member_id=mid and day=d+1 and draw and challenge_xp=17)
    then raise exception 'FAIL: clearing one date affected another date'; end if;
  insert into public.weekly_reports(title,start_date,end_date,theme_color,event_notes,contributors,
    poster_columns,poster_name_font,poster_card_font,poster_event_font,challenge_multiplier,challenge_xp,hide_member_text)
  values('[ROLLBACK TEST ONLY]',d,d+1,'#0caec4','','',9,28,16,10,1,5,true)
  returning id into rid;
  archive:=public.get_drawclub_weekly_workspace(rid);
  archive:=public.save_drawclub_archive_poster(rid,archive->>'version',gen_random_uuid(),'{}',
    jsonb_build_array(jsonb_build_object('id',null,'member_id',mid,'display_name',test_name,
      'checkin_dates',jsonb_build_array(d),'reflection_dates','[]'::jsonb,'challenge_dates','[]'::jsonb,
      'challenge_xp_overrides','{}'::jsonb,'cover_image_url','','cover_storage_path','','summary','test',
      'nickname_title','','sort_order',0)),'{}');
  if jsonb_array_length(archive->'items')<>1 or
    (select count(*) from public.checkins where member_id=mid)<>1 or
    not exists(select 1 from public.daily_activities where member_id=mid and day=d and not draw)
    then raise exception 'FAIL: archive save affected daily data'; end if;

  plan:=public.admin_purge_annual_member('member:'||mid::text,null);
  if jsonb_array_length(plan->'activities')<>2 then raise exception 'FAIL: purge preview omits activities'; end if;
  perform public.admin_purge_annual_member('member:'||mid::text,plan);
  if exists(select 1 from public.daily_activities where member_id=mid) then raise exception 'FAIL: purge'; end if;
  select operation_id into op from public.admin_recycle_bin where table_name='members' and record_id=mid::text and restored_at is null;
  if op is null then raise exception 'FAIL: recycle bin'; end if;
  perform public.restore_drawclub_recycle_operation(op);
  if (select count(*) from public.daily_activities where member_id=mid)<>2
    then raise exception 'FAIL: daily restoration'; end if;
  raise notice 'PASS: migration, daily save, zero XP, proxy sync, idempotency, stale-version guard, single-day clear, archive isolation, purge and restore. Rolling back.';
end;
$$;
rollback;
