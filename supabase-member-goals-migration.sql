-- Creative goals and automatically derived reflection days. No source data is rewritten.
begin;

-- Only actual user-authored nonblank notes count, never proxy_note or a placeholder.
create or replace view public.drawclub_note_reflections with (security_invoker=true) as
select distinct
  case when coalesce(c.member_id,p.member_id) is not null then 'member:'||coalesce(c.member_id,p.member_id)::text
       else 'profile:'||c.user_id::text end as activity_key,
  coalesce(c.member_id,p.member_id) as member_id,
  case when coalesce(c.member_id,p.member_id) is null then c.user_id end as profile_id,
  (c.created_at at time zone 'Asia/Shanghai')::date as day
from public.checkins c left join public.profiles p on p.id=c.user_id
where c.user_id is not null and c.created_at is not null
  and regexp_replace(translate(coalesce(c.note,''), U&'\00A0\3000\200B\FEFF','    '),'[[:space:]]','','g') <> '';

create or replace view public.drawclub_effective_daily_activities with (security_invoker=true) as
with combined as (
  select a.activity_key,a.member_id,null::uuid as profile_id,a.day,a.display_name,a.draw,a.reflect,a.challenge_xp
  from public.daily_activities a
  union all
  select n.activity_key,n.member_id,n.profile_id,n.day,coalesce(m.display_name,p.username,'成员'),false,true,null::integer
  from public.drawclub_note_reflections n
  left join public.members m on m.id=n.member_id
  left join public.profiles p on p.id=n.profile_id
)
select activity_key, member_id, profile_id, day, max(display_name) as display_name,
  bool_or(draw) as draw, bool_or(reflect) as reflect, max(challenge_xp) as challenge_xp
from combined group by activity_key,member_id,profile_id,day;
revoke all on public.drawclub_note_reflections, public.drawclub_effective_daily_activities from public,anon,authenticated;
grant select on public.drawclub_note_reflections,public.drawclub_effective_daily_activities to anon,authenticated;

-- Goal definitions are immutable versions; stopping/replacing a version preserves its history.
-- Recurring definitions represent calendar periods without generating report/goal copies.
create table if not exists public.member_goals (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  period text not null check(period in ('week','month','year','custom')),
  metric text not null check(metric in ('draw','artwork','tags','streak','reflect','challenge')),
  tags text[] not null default '{}',
  target integer not null check(target between 1 and 100000),
  start_date date not null,
  end_date date not null,
  repeats boolean not null default false,
  is_public boolean not null default false,
  retired_on date,
  created_at timestamptz not null default now(),
  check(end_date>=start_date and end_date-start_date<=365),
  check(not repeats or period<>'custom'),
  check((metric='tags' and cardinality(tags) between 1 and 3) or (metric<>'tags' and cardinality(tags)=0)),
  check(metric in ('artwork','tags') or target<=end_date-start_date+1)
);
create index if not exists member_goals_user_idx on public.member_goals(user_id,created_at desc);
alter table public.member_goals enable row level security;
revoke all on public.member_goals from public,anon,authenticated;
grant select on public.member_goals to anon,authenticated;
drop policy if exists "member goals own or current public" on public.member_goals;
create policy "member goals own or current public" on public.member_goals for select to anon,authenticated
using (user_id=auth.uid() or (is_public and retired_on is null
  and exists(select 1 from public.profiles p where p.id=member_goals.user_id)
  and start_date<=(now() at time zone 'Asia/Shanghai')::date
  and (repeats or end_date>=(now() at time zone 'Asia/Shanghai')::date)));

create or replace function public.save_member_goal(
  p_id uuid,p_replace uuid,p_period text,p_metric text,p_tags text[],p_target integer,
  p_start date,p_end date,p_repeats boolean,p_public boolean
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  today date:=(now() at time zone 'Asia/Shanghai')::date;
  first_day date; last_day date;
  old_goal public.member_goals%rowtype;
  existing public.member_goals%rowtype;
begin
  if actor is null or not exists(select 1 from public.profiles where id=actor) then raise exception 'GOAL_LOGIN_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,42731));
  -- Retry the same request id safely after an uncertain network response.
  select * into existing from public.member_goals where id=p_id;
  if found then
    if existing.user_id<>actor then raise exception 'GOAL_ID_CONFLICT'; end if;
    return existing.id;
  end if;
  if p_id is null or p_period is null or p_metric is null or p_target is null or p_repeats is null or p_public is null
    or p_period not in ('week','month','year','custom')
    or p_metric not in ('draw','artwork','tags','streak','reflect','challenge') then raise exception 'GOAL_INVALID'; end if;
  if p_period='custom' then
    first_day:=p_start; last_day:=p_end;
    if p_repeats or first_day is null or last_day is null or last_day<today or first_day>today+365
       or first_day<today-365 or last_day<first_day or last_day-first_day>365 then raise exception 'GOAL_INVALID_RANGE'; end if;
  elsif p_period='week' then
    first_day:=date_trunc('week',today::timestamp)::date; last_day:=first_day+6;
  elsif p_period='month' then
    first_day:=date_trunc('month',today::timestamp)::date; last_day:=(first_day+interval '1 month')::date-1;
  else
    first_day:=date_trunc('year',today::timestamp)::date; last_day:=(first_day+interval '1 year')::date-1;
  end if;
  if p_target<1 or p_target>100000 or (p_metric not in ('artwork','tags') and p_target>last_day-first_day+1)
    -- Recurring targets must also be possible in shorter periods.
    or (p_repeats and p_metric not in ('artwork','tags') and
        ((p_period='month' and p_target>28) or (p_period='year' and p_target>365))) then raise exception 'GOAL_INVALID_TARGET'; end if;
  p_tags:=coalesce(p_tags,'{}'::text[]);
  if p_metric='tags' then
    if cardinality(p_tags) not between 1 and 3 or exists(select 1 from unnest(p_tags) t where t is null or length(btrim(t)) not between 1 and 80 or t<>btrim(t))
      or (select count(distinct t) from unnest(p_tags) t)<>cardinality(p_tags) then raise exception 'GOAL_INVALID_TAGS'; end if;
  else p_tags:='{}'::text[];
  end if;
  if p_replace is not null then
    select * into old_goal from public.member_goals where id=p_replace and user_id=actor for update;
    if not found or old_goal.retired_on is not null or (not old_goal.repeats and old_goal.end_date<today) then raise exception 'GOAL_STALE'; end if;
    update public.member_goals set retired_on=today,is_public=false where id=p_replace;
  end if;
  if (select count(*) from public.member_goals where user_id=actor and retired_on is null and (repeats or end_date>=today))>=3 then raise exception 'GOAL_LIMIT'; end if;
  insert into public.member_goals(id,user_id,period,metric,tags,target,start_date,end_date,repeats,is_public)
    values(p_id,actor,p_period,p_metric,p_tags,p_target,first_day,last_day,p_repeats,p_public);
  return p_id;
end; $$;

create or replace function public.stop_member_goal(p_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); today date:=(now() at time zone 'Asia/Shanghai')::date;
begin
  if actor is null then raise exception 'GOAL_LOGIN_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text,42731));
  update public.member_goals set retired_on=today,is_public=false
  where id=p_id and user_id=actor and retired_on is null and (repeats or end_date>=today);
  if found then return true; end if;
  return exists(select 1 from public.member_goals where id=p_id and user_id=actor and retired_on is not null);
end; $$;
revoke all on function public.save_member_goal(uuid,uuid,text,text,text[],integer,date,date,boolean,boolean),
  public.stop_member_goal(uuid) from public,anon,authenticated;
grant execute on function public.save_member_goal(uuid,uuid,text,text,text[],integer,date,date,boolean,boolean),
  public.stop_member_goal(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
