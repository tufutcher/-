-- Run once in Supabase SQL Editor. Preserves existing member and check-in records.
begin;
alter table public.members add column if not exists join_date date;
alter table public.profiles add column if not exists join_date date;
create table if not exists public.annual_recap_settings (
  year integer primary key check (year between 1900 and 2200),
  stats_start date,
  check (stats_start is null or extract(year from stats_start) = year)
);
alter table public.annual_recap_settings enable row level security;
drop policy if exists "annual settings readable" on public.annual_recap_settings;
create policy "annual settings readable" on public.annual_recap_settings for select to anon, authenticated using (true);
grant select on public.annual_recap_settings to anon, authenticated;
create or replace function public.save_annual_recap_settings(p_year integer,p_start date,p_changes jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare change jsonb; target uuid; entered date;
begin
  if not exists (select 1 from public.profiles where id=auth.uid() and is_admin is true) then
    raise exception 'Administrator required';
  end if;
  if p_year not between 1900 and 2200 or (p_start is not null and extract(year from p_start) <> p_year) then
    raise exception 'Invalid statistics period';
  end if;
  for change in select * from pg_catalog.jsonb_array_elements(coalesce(p_changes,'[]'::jsonb)) loop
    target := (change->>'id')::uuid;
    entered := nullif(change->>'date','')::date;
    if entered > current_date then raise exception 'Join date cannot be in the future'; end if;
    if change->>'type' = 'member' then
      update public.members set join_date=entered where id=target;
    elsif change->>'type' = 'profile' then
      update public.profiles set join_date=entered where id=target and member_id is null;
    else raise exception 'Invalid member type';
    end if;
    if not found then raise exception 'Member not found: %', target; end if;
  end loop;
  insert into public.annual_recap_settings(year,stats_start) values (p_year,p_start)
  on conflict(year) do update set stats_start=excluded.stats_start;
end;
$$;
revoke all on function public.save_annual_recap_settings(integer,date,jsonb) from public,anon;
grant execute on function public.save_annual_recap_settings(integer,date,jsonb) to authenticated;
commit;
