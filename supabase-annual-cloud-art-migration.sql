-- Install in Supabase SQL Editor. No existing pictures or user records are modified.
begin;
-- Existing application permissions use profiles.is_admin. Prevent ordinary browser
-- clients from granting themselves that privilege through the profile write policies.
create or replace function public.guard_drawclub_admin_flag()
returns trigger language plpgsql set search_path='' as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op='INSERT' then
      if coalesce(new.is_admin,false) then raise exception 'Administrator flag is managed by the project owner'; end if;
    elsif new.is_admin is distinct from old.is_admin then
      raise exception 'Administrator flag is managed by the project owner';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists guard_drawclub_admin_flag on public.profiles;
create trigger guard_drawclub_admin_flag before insert or update of is_admin on public.profiles
for each row execute function public.guard_drawclub_admin_flag();

insert into storage.buckets(id,name,public,file_size_limit)
values('annual-recap','annual-recap',false,20971520)
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit;

create table if not exists public.annual_recap_art (
  year integer not null check(year between 1900 and 2200),
  member_key text not null check(length(member_key) between 1 and 1024),
  side text not null check(side in ('first','last')),
  object_path text unique,
  filename text,
  revision uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key(year,member_key,side)
);
alter table public.annual_recap_art enable row level security;
revoke all on public.annual_recap_art from anon,authenticated;
grant select on public.annual_recap_art to authenticated;
drop policy if exists "annual art admin read" on public.annual_recap_art;
create policy "annual art admin read" on public.annual_recap_art for select to authenticated
using(exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_admin is true));

drop policy if exists "annual art admin object read" on storage.objects;
create policy "annual art admin object read" on storage.objects for select to authenticated
using(bucket_id='annual-recap' and exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_admin is true));
drop policy if exists "annual art admin object insert" on storage.objects;
create policy "annual art admin object insert" on storage.objects for insert to authenticated
with check(bucket_id='annual-recap' and exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_admin is true));
drop policy if exists "annual art admin object delete" on storage.objects;
create policy "annual art admin object delete" on storage.objects for delete to authenticated
using(bucket_id='annual-recap' and exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_admin is true)
and not exists(select 1 from public.annual_recap_art a where a.object_path=name));

-- Each upload has a new immutable object name. Serialize edits to the same slot
-- and compare revisions, so stale editors cannot silently overwrite another upload.
create or replace function public.set_annual_recap_art(
  p_year integer,p_key text,p_side text,p_path text,p_filename text,p_expected uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare previous public.annual_recap_art%rowtype; updated public.annual_recap_art%rowtype;
begin
  if not exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_admin is true) then
    raise exception 'Administrator required';
  end if;
  if p_year is null or p_year not between 1900 and 2200 or p_key is null or length(p_key) not between 1 and 1024 or p_side is null or p_side not in ('first','last') then
    raise exception 'Invalid annual artwork slot';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_year::text||':'||p_key||':'||p_side,0));
  select * into previous from public.annual_recap_art where year=p_year and member_key=p_key and side=p_side;
  if previous.revision is distinct from p_expected then
    raise exception 'Artwork was changed by another editor; refresh before retrying' using errcode='40001';
  end if;
  if p_path is not null and (p_path not like p_year::text||'/%' or not exists(select 1 from storage.objects o where o.bucket_id='annual-recap' and o.name=p_path)) then
    raise exception 'Uploaded object not found';
  end if;
  insert into public.annual_recap_art(year,member_key,side,object_path,filename,revision,updated_at,updated_by)
  values(p_year,p_key,p_side,p_path,case when p_path is null then null else left(p_filename,250) end,gen_random_uuid(),now(),auth.uid())
  on conflict(year,member_key,side) do update set object_path=excluded.object_path,filename=excluded.filename,revision=excluded.revision,updated_at=excluded.updated_at,updated_by=excluded.updated_by
  returning * into updated;
  -- Keep a tombstone when removed, so old IndexedDB images do not reappear.
  return jsonb_build_object('row',to_jsonb(updated),'previous_path',previous.object_path);
end;
$$;
revoke all on function public.set_annual_recap_art(integer,text,text,text,text,uuid) from public,anon;
grant execute on function public.set_annual_recap_art(integer,text,text,text,text,uuid) to authenticated;
commit;
