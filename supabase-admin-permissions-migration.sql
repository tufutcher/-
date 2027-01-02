-- Drawclub administrator roles, destructive-action verification, audit log and recovery bin.
-- Run once in Supabase SQL Editor after the existing annual-recap/member-purge migrations.
-- Existing member/check-in/report data is preserved. "屠夫" is bound to the immutable auth user id
-- by resolving the exact unique profile row during this migration.

begin;

do $$
begin
  if to_regclass('public.members') is null
    or to_regclass('public.weekly_reports') is null
    or to_regclass('public.weekly_report_items') is null then
    raise exception 'Run the existing weekly-report/member migrations before this administrator-permissions migration';
  end if;
  if to_regclass('public.annual_recap_art') is null then
    raise exception 'Run supabase-annual-cloud-art-migration.sql before this administrator-permissions migration';
  end if;
  if not exists(
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'member_id'
  ) or not exists(
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'members' and column_name = 'normalized_name'
  ) then
    raise exception 'Expected profiles.member_id and members.normalized_name; install the member identity schema first';
  end if;
end;
$$;

alter table public.profiles add column if not exists admin_role text;

-- The previous annual-art migration installed this trigger; remove it before
-- promoting 屠夫 so its legacy is_admin guard cannot block the Owner migration.
drop trigger if exists guard_drawclub_admin_flag on public.profiles;

do $$
declare
  owner_id uuid;
  owner_count integer;
begin
  select count(*) into owner_count from public.profiles where username = '屠夫';
  if owner_count <> 1 then
    raise exception 'Expected exactly one profiles row named 屠夫; found %', owner_count;
  end if;

  select id into owner_id from public.profiles where username = '屠夫';

  update public.profiles
  set admin_role = case
    when id = owner_id then 'owner'
    when coalesce(is_admin, false) then 'admin'
    else 'member'
  end;

  update public.profiles set is_admin = true where id = owner_id;
end;
$$;

alter table public.profiles alter column admin_role set default 'member';
alter table public.profiles alter column admin_role set not null;
alter table public.profiles drop constraint if exists profiles_admin_role_check;
alter table public.profiles add constraint profiles_admin_role_check
  check (admin_role in ('member','admin','owner'));

create or replace function public.guard_drawclub_admin_role()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op = 'INSERT' then
      if coalesce(new.is_admin, false) or coalesce(new.admin_role, 'member') <> 'member' then
        raise exception 'Administrator role is managed by the project owner';
      end if;
    elsif tg_op = 'UPDATE' then
      if new.is_admin is distinct from old.is_admin or new.admin_role is distinct from old.admin_role then
        raise exception 'Administrator role is managed by the project owner';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_drawclub_admin_role on public.profiles;
create trigger guard_drawclub_admin_role
before insert or update of is_admin, admin_role on public.profiles
for each row execute function public.guard_drawclub_admin_role();

-- Protect member identity links: clients may only attach a profile to the
-- member record matching the username used during registration, and may not
-- reassign that link later. This prevents proxy ownership from being changed
-- through the otherwise permissive "update own profile" policy.
create or replace function public.guard_drawclub_profile_member_id()
returns trigger language plpgsql set search_path = '' as $$
declare
  expected_name text;
begin
  if current_user in ('anon','authenticated') then
    if tg_op = 'INSERT' then
      if new.member_id is not null then
        expected_name := pg_catalog.lower(
          pg_catalog.regexp_replace(
            pg_catalog.btrim(coalesce(new.username,'')),
            '[[:space:]]+',
            '',
            'g'
          )
        );
        if not exists(
          select 1 from public.members m
          where m.id = new.member_id and m.normalized_name = expected_name
        ) then
          raise exception 'Profile member link must match the registered username';
        end if;
      end if;
    elsif new.member_id is distinct from old.member_id then
      raise exception 'Member identity is managed by the project; contact an administrator';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_drawclub_profile_member_id on public.profiles;
create trigger guard_drawclub_profile_member_id
before insert or update of member_id on public.profiles
for each row execute function public.guard_drawclub_profile_member_id();

create or replace function public.guard_drawclub_owner_profile_delete()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.admin_role = 'owner' then
    raise exception 'The Drawclub owner profile cannot be deleted';
  end if;
  return old;
end;
$$;
drop trigger if exists guard_drawclub_owner_profile_delete on public.profiles;
create trigger guard_drawclub_owner_profile_delete
before delete on public.profiles
for each row execute function public.guard_drawclub_owner_profile_delete();

create or replace function public.drawclub_current_role()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select p.admin_role from public.profiles p where p.id = auth.uid()), 'member');
$$;

create or replace function public.drawclub_is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.drawclub_current_role() in ('admin','owner');
$$;

create or replace function public.drawclub_owner_recent()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.drawclub_current_role() = 'owner'
    and exists (
      select 1
      from jsonb_array_elements(
        coalesce(
          nullif(current_setting('request.jwt.claims', true), '')::jsonb -> 'amr',
          '[]'::jsonb
        )
      ) as auth_method(value)
      where auth_method.value ->> 'method' = 'password'
        and coalesce(nullif(auth_method.value ->> 'timestamp', '')::bigint, 0)
          >= floor(extract(epoch from now()))::bigint - 300
    );
$$;

create or replace function public.drawclub_require_admin()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.drawclub_is_admin() then
    raise exception 'Administrator required' using errcode = '42501';
  end if;
end;
$$;

create or replace function public.drawclub_require_owner()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.drawclub_current_role() <> 'owner' then
    raise exception 'Owner permission required' using errcode = '42501';
  end if;
  if not public.drawclub_owner_recent() then
    raise exception 'Password verification expired; verify again' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.drawclub_current_role() from public;
revoke all on function public.drawclub_is_admin() from public;
revoke all on function public.drawclub_owner_recent() from public;
revoke all on function public.drawclub_require_admin() from public;
revoke all on function public.drawclub_require_owner() from public;
grant execute on function public.drawclub_current_role() to anon, authenticated;
grant execute on function public.drawclub_is_admin() to anon, authenticated;
grant execute on function public.drawclub_owner_recent() to authenticated;

create table if not exists public.admin_recycle_bin (
  id uuid primary key default gen_random_uuid(),
  operation_id uuid not null,
  table_name text not null,
  record_id text not null,
  row_data jsonb not null,
  actor_id uuid,
  actor_name text not null default '管理员',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '30 days'),
  restored_at timestamptz
);
create index if not exists admin_recycle_bin_operation_idx
  on public.admin_recycle_bin(operation_id, created_at);
create index if not exists admin_recycle_bin_created_idx
  on public.admin_recycle_bin(created_at desc);

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  operation_id uuid not null,
  actor_id uuid,
  actor_name text not null default '管理员',
  action text not null,
  table_name text not null,
  record_id text,
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_log_created_idx
  on public.admin_audit_log(created_at desc);
create index if not exists admin_audit_log_operation_idx
  on public.admin_audit_log(operation_id, created_at);

alter table public.admin_recycle_bin enable row level security;
alter table public.admin_audit_log enable row level security;
revoke all on public.admin_recycle_bin from anon, authenticated;
revoke all on public.admin_audit_log from anon, authenticated;
grant select on public.admin_recycle_bin to authenticated;
grant select on public.admin_audit_log to authenticated;
drop policy if exists "drawclub owner reads recycle bin" on public.admin_recycle_bin;
create policy "drawclub owner reads recycle bin" on public.admin_recycle_bin
for select to authenticated using (public.drawclub_current_role() = 'owner');
drop policy if exists "drawclub owner reads audit log" on public.admin_audit_log;
create policy "drawclub owner reads audit log" on public.admin_audit_log
for select to authenticated using (public.drawclub_current_role() = 'owner');

create or replace function public.capture_drawclub_admin_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor uuid;
  actor_label text;
  operation uuid;
  before_row jsonb;
  after_row jsonb;
  row_key text;
  action_name text;
begin
  actor := auth.uid();
  if actor is null or not public.drawclub_is_admin() then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;

  operation := nullif(current_setting('app.drawclub_operation_id', true), '')::uuid;
  if operation is null then
    operation := gen_random_uuid();
    perform set_config('app.drawclub_operation_id', operation::text, true);
  end if;

  select coalesce(p.username, '管理员') into actor_label
  from public.profiles p where p.id = actor;
  actor_label := coalesce(actor_label, '管理员');

  if tg_op = 'INSERT' then
    after_row := to_jsonb(new);
    action_name := 'INSERT';
    if tg_table_name = 'annual_recap_art' then
      row_key := concat_ws(':', after_row ->> 'year', after_row ->> 'member_key', after_row ->> 'side');
    else
      row_key := coalesce(after_row ->> 'id', after_row ->> 'year',
        after_row ->> 'username', after_row ->> 'display_name');
    end if;
  elsif tg_op = 'UPDATE' then
    before_row := to_jsonb(old);
    after_row := to_jsonb(new);
    action_name := 'UPDATE';
    if tg_table_name = 'annual_recap_art' then
      row_key := concat_ws(':', after_row ->> 'year', after_row ->> 'member_key', after_row ->> 'side');
    else
      row_key := coalesce(after_row ->> 'id', after_row ->> 'year',
        after_row ->> 'username', after_row ->> 'display_name');
    end if;

    if tg_table_name = 'annual_recap_art'
      and before_row ->> 'object_path' is not null
      and before_row ->> 'object_path' is distinct from after_row ->> 'object_path' then
      insert into public.admin_recycle_bin(operation_id, table_name, record_id, row_data, actor_id, actor_name)
      values (
        operation, tg_table_name,
        concat_ws(':', before_row ->> 'year', before_row ->> 'member_key', before_row ->> 'side'),
        before_row, actor, actor_label
      );
    end if;
  else
    before_row := to_jsonb(old);
    action_name := 'DELETE';
    if tg_table_name = 'annual_recap_art' then
      row_key := concat_ws(':', before_row ->> 'year', before_row ->> 'member_key', before_row ->> 'side');
    else
      row_key := coalesce(before_row ->> 'id', before_row ->> 'year',
        before_row ->> 'username', before_row ->> 'display_name');
    end if;

    insert into public.admin_recycle_bin(operation_id, table_name, record_id, row_data, actor_id, actor_name)
    values (operation, tg_table_name, coalesce(row_key, 'unknown'), before_row, actor, actor_label);
  end if;

  insert into public.admin_audit_log(
    operation_id, actor_id, actor_name, action, table_name, record_id, before_data, after_data
  ) values (
    operation, actor, actor_label, action_name, tg_table_name, row_key, before_row, after_row
  );

  if tg_op = 'DELETE' then return old; else return new; end if;
end;
$$;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'profiles','members','checkins','checkin_images',
    'weekly_reports','weekly_report_items',
    'annual_recap_art','annual_recap_settings'
  ] loop
    if to_regclass('public.' || tbl) is not null then
      execute format('drop trigger if exists drawclub_admin_audit on public.%I', tbl);
      execute format(
        'create trigger drawclub_admin_audit after insert or update or delete on public.%I for each row execute function public.capture_drawclub_admin_change()',
        tbl
      );
    end if;
  end loop;
end;
$$;

-- Rebuild DELETE policies so ordinary admins cannot delete user data or whole reports.
do $$
declare pol record;
begin
  for pol in
    select tablename, policyname from pg_policies
    where schemaname = 'public'
      and tablename in ('checkins','checkin_images')
      and cmd in ('DELETE','ALL')
  loop
    execute format('drop policy %I on public.%I', pol.policyname, pol.tablename);
  end loop;
end;
$$;

create policy "users delete own checkins" on public.checkins
for delete to authenticated using (
  user_id = auth.uid() and public.drawclub_current_role() <> 'owner'
);
create policy "members delete own unclaimed weekly proxies" on public.checkins
for delete to authenticated using (
  source = 'weekly_report' and user_id is null and claimed_at is null
  and member_id = (select p.member_id from public.profiles p where p.id = auth.uid())
);
drop policy if exists "drawclub admins insert weekly proxies" on public.checkins;
create policy "drawclub admins insert weekly proxies" on public.checkins
for insert to authenticated with check (
  public.drawclub_is_admin() and source = 'weekly_report'
  and user_id is null and claimed_at is null
  and exists(select 1 from public.weekly_reports r where r.id = checkins.weekly_report_id)
  and exists(
    select 1 from public.weekly_report_items w
    where w.id = checkins.weekly_report_item_id
      and w.report_id = checkins.weekly_report_id
      and w.member_id = checkins.member_id
  )
);

create policy "users delete own images" on public.checkin_images
for delete to authenticated using (
  user_id = auth.uid() and public.drawclub_current_role() <> 'owner'
);

-- Rebuild report-table policies as public-read, admin-edit and owner-delete.
do $$
declare
  tbl text;
  pol record;
begin
  foreach tbl in array array['members','weekly_reports','weekly_report_items'] loop
    if to_regclass('public.' || tbl) is not null then
      execute format('alter table public.%I enable row level security', tbl);
      for pol in
        select policyname from pg_policies
        where schemaname = 'public' and tablename = tbl
      loop
        execute format('drop policy %I on public.%I', pol.policyname, tbl);
      end loop;
    end if;
  end loop;
end;
$$;

do $$
begin
  if to_regclass('public.members') is not null then
    drop policy if exists "drawclub members public read" on public.members;
    drop policy if exists "drawclub members insert" on public.members;
    drop policy if exists "drawclub members update" on public.members;
    drop policy if exists "drawclub members owner delete" on public.members;
    create policy "drawclub members public read" on public.members for select to anon, authenticated using (true);
    create policy "drawclub members insert" on public.members for insert to authenticated with check (true);
    create policy "drawclub members update" on public.members for update to authenticated using (public.drawclub_is_admin()) with check (public.drawclub_is_admin());
    create policy "drawclub members owner delete" on public.members for delete to authenticated using (public.drawclub_owner_recent());
    grant select on public.members to anon, authenticated;
    grant insert, update, delete on public.members to authenticated;
  end if;

  if to_regclass('public.weekly_reports') is not null then
    drop policy if exists "drawclub weekly reports public read" on public.weekly_reports;
    drop policy if exists "drawclub weekly reports admin insert" on public.weekly_reports;
    drop policy if exists "drawclub weekly reports admin update" on public.weekly_reports;
    drop policy if exists "drawclub weekly reports owner delete" on public.weekly_reports;
    create policy "drawclub weekly reports public read" on public.weekly_reports for select to anon, authenticated using (true);
    create policy "drawclub weekly reports admin insert" on public.weekly_reports for insert to authenticated with check (public.drawclub_is_admin());
    create policy "drawclub weekly reports admin update" on public.weekly_reports for update to authenticated using (public.drawclub_is_admin()) with check (public.drawclub_is_admin());
    create policy "drawclub weekly reports owner delete" on public.weekly_reports for delete to authenticated using (public.drawclub_owner_recent());
    grant select on public.weekly_reports to anon, authenticated;
    grant insert, update, delete on public.weekly_reports to authenticated;
  end if;

  if to_regclass('public.weekly_report_items') is not null then
    drop policy if exists "drawclub weekly items public read" on public.weekly_report_items;
    drop policy if exists "drawclub weekly items admin insert" on public.weekly_report_items;
    drop policy if exists "drawclub weekly items admin update" on public.weekly_report_items;
    drop policy if exists "drawclub weekly items owner delete" on public.weekly_report_items;
    create policy "drawclub weekly items public read" on public.weekly_report_items for select to anon, authenticated using (true);
    create policy "drawclub weekly items admin insert" on public.weekly_report_items for insert to authenticated with check (public.drawclub_is_admin());
    create policy "drawclub weekly items admin update" on public.weekly_report_items for update to authenticated using (public.drawclub_is_admin()) with check (public.drawclub_is_admin());
    create policy "drawclub weekly items owner delete" on public.weekly_report_items for delete to authenticated using (public.drawclub_owner_recent());
    grant select on public.weekly_report_items to anon, authenticated;
    grant insert, update, delete on public.weekly_report_items to authenticated;
  end if;
end;
$$;

-- Remove legacy permissive Storage policies confirmed in the live project.
-- PostgreSQL permissive policies are OR-combined; leaving either admin policy
-- would bypass the Owner-only protection.
drop policy if exists "admins can delete avatar objects" on storage.objects;
drop policy if exists "admins can delete art objects" on storage.objects;
drop policy if exists "annual art admin object delete" on storage.objects;
drop policy if exists "annual art owner object delete" on storage.objects;
create policy "annual art owner object delete" on storage.objects
for delete to authenticated using (
  bucket_id = 'annual-recap'
  and public.drawclub_owner_recent()
  and not exists (
    select 1 from public.annual_recap_art a where a.object_path = name
  )
  and not exists (
    select 1 from public.admin_recycle_bin r
    where r.table_name = 'annual_recap_art'
      and r.row_data ->> 'object_path' = name
      and r.expires_at > now()
  )
);

-- Owner moderation keeps original Storage objects for restoration. Non-owner
-- accounts retain their own-file deletion rights as ordinary members.
drop policy if exists "drawclub owner delete art files" on storage.objects;
drop policy if exists "users delete own art files" on storage.objects;
create policy "users delete own art files" on storage.objects
for delete to authenticated using (
  bucket_id = 'art' and owner = auth.uid()
  and public.drawclub_current_role() <> 'owner'
);

create or replace function public.admin_delete_checkin_db(target_checkin_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform public.drawclub_require_owner();
  if target_checkin_id is null or not exists(select 1 from public.checkins where id = target_checkin_id) then
    raise exception 'Check-in not found';
  end if;
  perform set_config('app.drawclub_operation_id', gen_random_uuid()::text, true);
  delete from public.checkin_images where checkin_id = target_checkin_id;
  delete from public.checkins where id = target_checkin_id;
  return true;
end;
$$;
revoke all on function public.admin_delete_checkin_db(uuid) from public, anon;
grant execute on function public.admin_delete_checkin_db(uuid) to authenticated;

create or replace function public.admin_purge_user_db(target_user_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform public.drawclub_require_owner();
  if target_user_id is null or target_user_id = auth.uid() then
    raise exception 'Cannot purge the current administrator';
  end if;
  if not exists(select 1 from public.profiles where id = target_user_id) then
    raise exception 'User profile not found';
  end if;
  if exists(select 1 from public.profiles where id = target_user_id and (admin_role in ('admin','owner') or is_admin is true)) then
    raise exception 'Administrator accounts cannot be purged here';
  end if;
  perform set_config('app.drawclub_operation_id', gen_random_uuid()::text, true);
  delete from public.checkin_images where user_id = target_user_id;
  delete from public.checkins where user_id = target_user_id;
  delete from public.profiles where id = target_user_id;
  return true;
end;
$$;
revoke all on function public.admin_purge_user_db(uuid) from public, anon;
grant execute on function public.admin_purge_user_db(uuid) to authenticated;

create or replace function public.admin_delete_weekly_report(p_report_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform public.drawclub_require_owner();
  if p_report_id is null or not exists(select 1 from public.weekly_reports where id = p_report_id) then
    raise exception 'Weekly report not found';
  end if;
  perform set_config('app.drawclub_operation_id', gen_random_uuid()::text, true);
  delete from public.checkins
  where weekly_report_id = p_report_id and source = 'weekly_report'
    and user_id is null and claimed_at is null;
  delete from public.weekly_report_items where report_id = p_report_id;
  delete from public.weekly_reports where id = p_report_id;
  return true;
end;
$$;
revoke all on function public.admin_delete_weekly_report(uuid) from public, anon;
grant execute on function public.admin_delete_weekly_report(uuid) to authenticated;

create or replace function public.admin_remove_weekly_report_items(
  p_report_id uuid,
  p_item_ids uuid[]
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  proxy_count integer := 0;
  item_count integer := 0;
begin
  perform public.drawclub_require_owner();
  if p_report_id is null or not exists(select 1 from public.weekly_reports where id = p_report_id) then
    raise exception 'Weekly report not found';
  end if;
  if p_item_ids is null or cardinality(p_item_ids) = 0 then
    raise exception 'No weekly report items selected';
  end if;
  if exists(
    select 1 from unnest(p_item_ids) as requested(id)
    where not exists(
      select 1 from public.weekly_report_items w
      where w.id = requested.id and w.report_id = p_report_id
    )
  ) then raise exception 'A selected item does not belong to this report'; end if;

  perform set_config('app.drawclub_operation_id', gen_random_uuid()::text, true);
  delete from public.checkins
  where weekly_report_id = p_report_id
    and weekly_report_item_id = any(p_item_ids)
    and source = 'weekly_report'
    and user_id is null
    and claimed_at is null;
  get diagnostics proxy_count = row_count;

  delete from public.weekly_report_items
  where report_id = p_report_id and id = any(p_item_ids);
  get diagnostics item_count = row_count;

  return jsonb_build_object('items_deleted',item_count,'proxy_checkins_deleted',proxy_count);
end;
$$;
revoke all on function public.admin_remove_weekly_report_items(uuid,uuid[]) from public, anon;
grant execute on function public.admin_remove_weekly_report_items(uuid,uuid[]) to authenticated;

create or replace function public.admin_sync_weekly_report_proxies(
  p_report_id uuid,
  p_item_id uuid,
  p_checkin_ids uuid[]
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  deleted_count integer := 0;
begin
  perform public.drawclub_require_admin();
  if p_report_id is null or p_item_id is null
    or not exists(select 1 from public.weekly_reports where id = p_report_id)
    or not exists(select 1 from public.weekly_report_items where id = p_item_id and report_id = p_report_id) then
    raise exception 'Weekly report item not found';
  end if;
  if p_checkin_ids is null or cardinality(p_checkin_ids) = 0 then return 0; end if;

  if exists(
    select 1 from unnest(p_checkin_ids) as requested(id)
    where not exists(
      select 1 from public.checkins c
      where c.id = requested.id
        and c.weekly_report_id = p_report_id
        and c.weekly_report_item_id = p_item_id
        and c.source = 'weekly_report'
        and c.user_id is null
        and c.claimed_at is null
    )
  ) then raise exception 'A selected proxy check-in is not eligible for synchronization'; end if;

  perform set_config('app.drawclub_operation_id', gen_random_uuid()::text, true);
  delete from public.checkins
  where id = any(p_checkin_ids)
    and weekly_report_id = p_report_id
    and weekly_report_item_id = p_item_id
    and source = 'weekly_report'
    and user_id is null
    and claimed_at is null;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;
revoke all on function public.admin_sync_weekly_report_proxies(uuid,uuid,uuid[]) from public, anon;
grant execute on function public.admin_sync_weekly_report_proxies(uuid,uuid,uuid[]) to authenticated;

create or replace function public.admin_purge_annual_member(p_key text, p_expected jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  kind text; ident text; target uuid; member_ids uuid[] := '{}';
  user_ids uuid[] := '{}'; checkin_ids uuid[] := '{}'; item_ids uuid[] := '{}';
  image_ids uuid[] := '{}'; art_paths text[] := '{}'; avatar_paths text[] := '{}';
  art_avatar_paths text[] := '{}'; plan jsonb;
begin
  if p_expected is null then perform public.drawclub_require_admin();
  else perform public.drawclub_require_owner(); end if;

  if p_key is null or pg_catalog.strpos(p_key, ':') = 0 then raise exception 'Invalid member key'; end if;
  kind := pg_catalog.split_part(p_key, ':', 1);
  ident := pg_catalog.substr(p_key, pg_catalog.strpos(p_key, ':') + 1);

  if p_expected is not null then
    lock table public.members, public.profiles, public.checkins, public.weekly_report_items, public.checkin_images in share row exclusive mode;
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

  if auth.uid() = any(user_ids)
    or (kind = 'profile' and target = auth.uid())
    or exists(select 1 from public.profiles where id = any(user_ids) and (admin_role in ('admin','owner') or is_admin is true)) then
    raise exception 'Administrator accounts cannot be purged here';
  end if;

  if cardinality(member_ids) + cardinality(user_ids) + cardinality(checkin_ids) + cardinality(item_ids) = 0 then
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
    'checkins', to_jsonb(checkin_ids), 'items', to_jsonb(item_ids), 'images', to_jsonb(image_ids)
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

create or replace function public.set_annual_recap_art(
  p_year integer, p_key text, p_side text, p_path text, p_filename text, p_expected uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous public.annual_recap_art%rowtype;
  updated public.annual_recap_art%rowtype;
begin
  perform public.drawclub_require_admin();
  if p_path is null then perform public.drawclub_require_owner(); end if;
  if p_year is null or p_year not between 1900 and 2200
    or p_key is null or length(p_key) not between 1 and 1024
    or p_side is null or p_side not in ('first','last') then
    raise exception 'Invalid annual artwork slot';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_year::text || ':' || p_key || ':' || p_side, 0));
  select * into previous from public.annual_recap_art
  where year = p_year and member_key = p_key and side = p_side;
  if previous.revision is distinct from p_expected then
    raise exception 'Artwork was changed by another editor; refresh before retrying' using errcode = '40001';
  end if;
  if p_path is not null and (
    p_path not like p_year::text || '/%'
    or not exists(select 1 from storage.objects o where o.bucket_id = 'annual-recap' and o.name = p_path)
  ) then raise exception 'Uploaded object not found'; end if;

  insert into public.annual_recap_art(year,member_key,side,object_path,filename,revision,updated_at,updated_by)
  values(p_year,p_key,p_side,p_path,case when p_path is null then null else left(p_filename,250) end,gen_random_uuid(),now(),auth.uid())
  on conflict(year,member_key,side) do update
    set object_path = excluded.object_path, filename = excluded.filename,
        revision = excluded.revision, updated_at = excluded.updated_at, updated_by = excluded.updated_by
  returning * into updated;

  return jsonb_build_object('row',to_jsonb(updated),'previous_path',previous.object_path);
end;
$$;
revoke all on function public.set_annual_recap_art(integer,text,text,text,text,uuid) from public, anon;
grant execute on function public.set_annual_recap_art(integer,text,text,text,text,uuid) to authenticated;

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
      when 'checkins' then 50
      when 'checkin_images' then 60
      when 'annual_recap_settings' then 70
      when 'annual_recap_art' then 80
      else 90
    end, created_at
  loop
    if item.table_name not in (
      'members','profiles','checkins','checkin_images',
      'weekly_reports','weekly_report_items',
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

commit;
