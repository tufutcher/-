-- Separate login/display name from permanent auth user and roster identity.
-- Requires admin permissions, daily activity and goal migrations.
begin;

create table if not exists public.drawclub_login_names (
  username text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  reserved_at timestamptz not null default now()
);
alter table public.drawclub_login_names enable row level security;
revoke all on public.drawclub_login_names from public,anon,authenticated;
insert into public.drawclub_login_names(username,user_id)
select username,id from public.profiles on conflict(username) do nothing;
do $$ begin
  if exists(select 1 from public.profiles p join public.drawclub_login_names n on n.username=p.username where n.user_id<>p.id)
    then raise exception 'Conflicting login name reservations'; end if;
  -- Old login used a synthetic address. Never return real personal emails to anonymous clients.
  if exists(select 1 from public.profiles p left join auth.users u on u.id=p.id
    where u.email is null or lower(u.email) !~ '^[a-z0-9]+@drawclub[.]app$')
    then raise exception 'Existing profile lacks a supported synthetic login email; review identity before migration'; end if;
end $$;

-- Preserve any pre-existing shared identities for manual review, but protect clean
-- installations (and recovered accounts) with a unique Member binding.
do $$ begin
  if not exists(select 1 from public.profiles where member_id is not null group by member_id having count(*)>1) then
    create unique index if not exists drawclub_profile_member_single_idx on public.profiles(member_id) where member_id is not null;
  else
    raise notice 'Existing shared Member bindings retained; Owner operations will reject shared sources/occupied targets';
  end if;
end $$;

create or replace function public.drawclub_valid_username(p_name text)
returns text language plpgsql immutable set search_path='' as $$
declare n text:=btrim(p_name);
begin
  if n is null or length(n) not between 1 and 48 or n ~ '[[:cntrl:]<>]' or
     strpos(n,'&')>0 or strpos(n,'"')>0 or strpos(n,chr(39))>0 or strpos(n,chr(96))>0
     or regexp_replace(translate(n,U&'\00A0\3000\200B\FEFF','    '),'[[:space:]]','','g')=''
    then raise exception 'IDENTITY_INVALID_NAME'; end if;
  return n;
end $$;
revoke all on function public.drawclub_valid_username(text) from public,anon,authenticated;

create or replace function public.drawclub_resolve_login(p_username text)
returns text language sql stable security definer set search_path='' as $$
  select u.email from public.profiles p join auth.users u on u.id=p.id
  where p.username=btrim(p_username) and lower(u.email) ~ '^[a-z0-9]+@drawclub[.]app$'
$$;
revoke all on function public.drawclub_resolve_login(text) from public,anon,authenticated;
grant execute on function public.drawclub_resolve_login(text) to anon,authenticated;

create or replace function public.drawclub_username_available(p_username text)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare n text:=public.drawclub_valid_username(p_username);
begin
  return not exists(select 1 from public.drawclub_login_names where username=n and user_id is distinct from auth.uid())
    and not exists(select 1 from public.profiles where username=n and id is distinct from auth.uid());
end $$;
revoke all on function public.drawclub_username_available(text) from public,anon,authenticated;
grant execute on function public.drawclub_username_available(text) to anon,authenticated;

-- Atomic signup completion: no automatic Member claim, and invite is consumed only once.
create or replace function public.drawclub_register_profile(p_username text,p_invite text)
returns uuid language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); n text:=public.drawclub_valid_username(p_username); existing text;
begin
  if actor is null or not exists(select 1 from auth.users where id=actor and lower(email) ~ '^[a-z0-9]+@drawclub[.]app$')
    then raise exception 'IDENTITY_LOGIN_REQUIRED'; end if;
  lock table public.profiles in share row exclusive mode;
  select username into existing from public.profiles where id=actor;
  if found then
    if existing=n then return actor; end if;
    raise exception 'IDENTITY_ALREADY_REGISTERED';
  end if;
  if not public.drawclub_username_available(n) then raise exception 'IDENTITY_NAME_TAKEN'; end if;
  -- Existing invitation table is used; the condition and increment are one locked update.
  update public.invite_codes set used_count=coalesce(used_count,0)+1
    where code=p_invite and active=true and coalesce(used_count,0)<coalesce(max_uses,1);
  if not found then raise exception 'IDENTITY_INVITE_INVALID'; end if;
  insert into public.drawclub_login_names(username,user_id) values(n,actor) on conflict(username) do nothing;
  if not exists(select 1 from public.drawclub_login_names where username=n and user_id=actor) then raise exception 'IDENTITY_NAME_TAKEN'; end if;
  insert into public.profiles(id,username,member_id) values(actor,n,null);
  return actor;
end $$;
revoke all on function public.drawclub_register_profile(text,text) from public,anon,authenticated;
grant execute on function public.drawclub_register_profile(text,text) to authenticated;

-- Direct REST clients cannot create an uninvited profile or silently change identity.
create or replace function public.drawclub_guard_identity_profile()
returns trigger language plpgsql set search_path='' as $$
begin
  if current_user in ('anon','authenticated') then
    if tg_op='INSERT' then raise exception 'Complete registration using the registration function'; end if;
    if new.id is distinct from old.id or new.username is distinct from old.username or new.member_id is distinct from old.member_id then
      raise exception 'Use verified identity operation';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists drawclub_guard_identity_profile on public.profiles;
create trigger drawclub_guard_identity_profile before insert or update of id,username,member_id on public.profiles
for each row execute function public.drawclub_guard_identity_profile();

-- A stale or modified browser cannot claim another roster member by changing a check-in member_id.
create or replace function public.drawclub_guard_checkin_identity()
returns trigger language plpgsql set search_path='' as $$
declare linked uuid; n text;
begin
  if current_user not in ('anon','authenticated') then return new; end if;
  if new.user_id is null then
    if tg_op='UPDATE' then
      if old.user_id is not null then raise exception 'Check-in ownership cannot be removed'; end if;
      if new.member_id is distinct from old.member_id or new.username is distinct from old.username then raise exception 'Proxy identity is managed by the project'; end if;
    elsif not public.drawclub_is_admin() or new.source is distinct from 'weekly_report' then
      raise exception 'Only administrators can create proxy records';
    end if;
    return new; -- existing admin-only proxy RLS still applies
  end if;
  if new.user_id is distinct from auth.uid() then raise exception 'Check-in ownership mismatch'; end if;
  select member_id,username into linked,n from public.profiles where id=auth.uid();
  if not found then raise exception 'Complete registration first'; end if;
  if tg_op='UPDATE' then
    if old.user_id is null then
      if linked is null or old.member_id is distinct from linked or old.source is distinct from 'weekly_report'
        or old.claimed_at is not null then raise exception 'Proxy does not belong to this account'; end if;
    elsif old.user_id is distinct from new.user_id then raise exception 'Check-in ownership mismatch'; end if;
  end if;
  new.member_id:=linked; new.username:=n;
  return new;
end $$;
drop trigger if exists drawclub_guard_checkin_identity on public.checkins;
create trigger drawclub_guard_checkin_identity before insert or update of user_id,member_id,username on public.checkins
for each row execute function public.drawclub_guard_checkin_identity();

-- Private helper; owner and self use the same reservation/update rule.
create or replace function public.drawclub_rename_identity(p_user uuid,p_old text,p_name text)
returns text language plpgsql security definer set search_path='' as $$
declare n text:=public.drawclub_valid_username(p_name); previous text;
begin
  select username into previous from public.profiles where id=p_user for update;
  if not found then raise exception 'IDENTITY_PROFILE_MISSING'; end if;
  if previous=n then return n; end if;
  if previous is distinct from p_old then raise exception 'IDENTITY_STALE' using errcode='40001'; end if;
  if exists(select 1 from public.drawclub_login_names where username=n and user_id<>p_user)
    or exists(select 1 from public.profiles where username=n and id<>p_user) then raise exception 'IDENTITY_NAME_TAKEN'; end if;
  insert into public.drawclub_login_names(username,user_id) values(previous,p_user) on conflict(username) do nothing;
  if not exists(select 1 from public.drawclub_login_names where username=previous and user_id=p_user) then raise exception 'IDENTITY_NAME_TAKEN'; end if;
  insert into public.drawclub_login_names(username,user_id) values(n,p_user) on conflict(username) do nothing;
  if not exists(select 1 from public.drawclub_login_names where username=n and user_id=p_user) then raise exception 'IDENTITY_NAME_TAKEN'; end if;
  update public.profiles set username=n where id=p_user;
  -- Existing check-in names remain denormalized historical labels; UI prefers the current profile.
  return n;
end $$;
revoke all on function public.drawclub_rename_identity(uuid,text,text) from public,anon,authenticated;

-- Identity changes have their own complete rollback evidence; never offer partial restore
-- through the generic recycle bin after merging two sets of daily activity rows.
create table if not exists public.drawclub_identity_operations (
  id uuid primary key,
  actor_id uuid not null,
  user_id uuid not null,
  mode text not null,
  request_hash text not null,
  before_data jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.drawclub_identity_operations enable row level security;
revoke all on public.drawclub_identity_operations from public,anon,authenticated;
grant select on public.drawclub_identity_operations to authenticated;
drop policy if exists "owner identity history" on public.drawclub_identity_operations;
create policy "owner identity history" on public.drawclub_identity_operations for select to authenticated
using(public.drawclub_current_role()='owner');

create or replace function public.drawclub_rename_self(p_expected text,p_username text)
returns text language plpgsql security definer set search_path='' as $$
declare previous public.profiles%rowtype; n text; op uuid:=gen_random_uuid();
begin
  if auth.uid() is null then raise exception 'IDENTITY_LOGIN_REQUIRED'; end if;
  lock table public.profiles in share row exclusive mode;
  select * into previous from public.profiles where id=auth.uid();
  if not found then raise exception 'IDENTITY_PROFILE_MISSING'; end if;
  perform set_config('app.drawclub_operation_id',op::text,true);
  n:=public.drawclub_rename_identity(auth.uid(),p_expected,p_username);
  if previous.username is distinct from n then
    insert into public.drawclub_identity_operations(id,actor_id,user_id,mode,request_hash,before_data,result)
      values(op,auth.uid(),auth.uid(),'self_rename',md5(jsonb_build_array(auth.uid(),previous.username,n)::text),
        jsonb_build_object('profile',to_jsonb(previous)),
        jsonb_build_object('operation_id',op,'completed',true,'old_username',previous.username,'username',n));
  end if;
  return n;
end $$;
revoke all on function public.drawclub_rename_self(text,text) from public,anon,authenticated;
grant execute on function public.drawclub_rename_self(text,text) to authenticated;

-- Full affected data snapshot is private. No passwords, auth email or goal contents.
create or replace function public.drawclub_identity_plan(p_user uuid,p_target uuid,p_mode text,p_name text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare account public.profiles%rowtype; src uuid; target public.members%rowtype;
  n text; source_keys text[]; target_key text; snap jsonb; warnings text[]:='{}'; merge_source boolean;
begin
  if p_mode not in ('rename','bind','merge') then raise exception 'IDENTITY_INVALID_MODE'; end if;
  select * into account from public.profiles where id=p_user;
  if not found then raise exception 'IDENTITY_PROFILE_MISSING'; end if;
  src:=account.member_id;
  n:=case when p_name is null or p_name=account.username then account.username else public.drawclub_valid_username(p_name) end;
  if exists(select 1 from public.drawclub_login_names where username=n and user_id<>p_user)
    or exists(select 1 from public.profiles where username=n and id<>p_user) then raise exception 'IDENTITY_NAME_TAKEN'; end if;
  if p_mode='rename' then
    return jsonb_build_object('user',p_user,'mode',p_mode,'username',n,'old_username',account.username,
      'source_id',src,'target_id',src,'snapshot',jsonb_build_object('profile',to_jsonb(account)));
  end if;
  if p_target is null then raise exception 'IDENTITY_SELECT_MEMBER'; end if;
  select * into target from public.members where id=p_target;
  if not found then raise exception 'IDENTITY_MEMBER_MISSING'; end if;
  if exists(select 1 from public.profiles where member_id=p_target and id<>p_user)
    or exists(select 1 from public.checkins where member_id=p_target and user_id is not null and user_id<>p_user)
    then raise exception 'IDENTITY_MEMBER_OCCUPIED'; end if;
  -- Shared source records are never moved as though two accounts are one person.
  if src is not null and src<>p_target and exists(select 1 from public.profiles where member_id=src and id<>p_user)
    then raise exception 'IDENTITY_SOURCE_SHARED'; end if;
  merge_source:=p_mode='merge';
  if merge_source and (src is null or src=p_target or not exists(select 1 from public.members where id=src)) then raise exception 'IDENTITY_NO_DUPLICATE'; end if;
  if exists(select 1 from public.checkins where user_id=p_user and member_id is not null and member_id is distinct from src and member_id<>p_target)
    then raise exception 'IDENTITY_CHECKIN_CONFLICT'; end if;
  if merge_source and exists(select 1 from public.checkins where member_id=src and user_id is not null and user_id<>p_user)
    then raise exception 'IDENTITY_SOURCE_SHARED'; end if;
  -- An account-only move must not silently claim archived proxies from another identity.
  if not merge_source and exists(select 1 from public.checkins c where c.user_id=p_user and c.member_id is distinct from p_target
    and (c.weekly_report_item_id is not null or c.claimed_at is not null))
    then raise exception 'IDENTITY_CLAIMED_PROXY_CONFLICT'; end if;
  -- Preserve both historical poster cards; require explicit human resolution if they
  -- coexist in the same old poster instead of deleting one of the summaries or covers.
  if merge_source and exists(select 1 from public.weekly_report_items a join public.weekly_report_items b on a.report_id=b.report_id
    where a.member_id=src and b.member_id=p_target) then raise exception 'IDENTITY_ARCHIVE_CONFLICT'; end if;
  if merge_source and exists(select 1 from public.checkins c join public.weekly_report_items w on w.id=c.weekly_report_item_id
    where (c.member_id=src or c.user_id=p_user) and w.member_id is distinct from src and w.member_id is distinct from p_target)
    then raise exception 'IDENTITY_ARCHIVE_CONFLICT'; end if;
  if merge_source and exists(select 1 from public.checkins c join public.weekly_report_items w on w.id=c.weekly_report_item_id
    where w.member_id=src and c.member_id is distinct from src and c.user_id is distinct from p_user)
    then raise exception 'IDENTITY_ARCHIVE_CONFLICT'; end if;
  -- Unknown member FK tables may cascade: block, never guess.
  if merge_source and exists(select 1 from pg_constraint c where c.confrelid='public.members'::regclass and c.contype='f'
    and c.conrelid not in ('public.profiles'::regclass,'public.checkins'::regclass,'public.weekly_report_items'::regclass,'public.daily_activities'::regclass))
    then raise exception 'IDENTITY_UNKNOWN_MEMBER_REFERENCE'; end if;
  target_key:='member:'||p_target::text;
  source_keys:=array['profile:'||p_user::text];
  if merge_source then source_keys:=array_append(source_keys,'member:'||src::text); end if;
  if exists(select 1 from public.annual_recap_art where member_key=any(source_keys||array[target_key])
    group by year,side having count(*)>1) then raise exception 'IDENTITY_ANNUAL_ART_CONFLICT'; end if;

  snap:=jsonb_build_object(
    'profile',to_jsonb(account),
    'members',coalesce((select jsonb_agg(to_jsonb(m) order by id) from public.members m where id in(src,p_target)),'[]'::jsonb),
    'checkins',coalesce((select jsonb_agg(to_jsonb(c) order by id) from public.checkins c where user_id=p_user or member_id=p_target or (merge_source and member_id=src)),'[]'::jsonb),
    'activities',coalesce((select jsonb_agg(to_jsonb(a) order by id) from public.daily_activities a where member_id=p_target or (merge_source and member_id=src)),'[]'::jsonb),
    'weekly_items',coalesce((select jsonb_agg(to_jsonb(w) order by id) from public.weekly_report_items w where member_id=p_target or (merge_source and member_id=src)),'[]'::jsonb),
    'annual_art',coalesce((select jsonb_agg(to_jsonb(a) order by year,member_key,side) from public.annual_recap_art a where member_key=any(source_keys||array[target_key])),'[]'::jsonb));
  return jsonb_build_object('user',p_user,'mode',p_mode,'username',n,'old_username',account.username,
    'source_id',src,'target_id',p_target,'target_name',target.display_name,'source_keys',to_jsonb(source_keys),
    'moved_checkins',(select count(*) from public.checkins where (user_id=p_user or (merge_source and member_id=src)) and member_id is distinct from p_target),
    'target_draw_days',(select count(*) from public.daily_activities where member_id=p_target and draw),
    'target_reflect_days',(select count(*) from public.daily_activities where member_id=p_target and reflect),
    'source_activity_rows',(select count(*) from public.daily_activities where merge_source and member_id=src),
    'overlap_days',(select count(*) from public.daily_activities a join public.daily_activities b on a.day=b.day where merge_source and a.member_id=src and b.member_id=p_target),
    'source_archives',(select count(*) from public.weekly_report_items where merge_source and member_id=src),
    'moved_art',(select count(*) from public.annual_recap_art where member_key=any(source_keys)),
    'snapshot',snap);
end $$;
revoke all on function public.drawclub_identity_plan(uuid,uuid,text,text) from public,anon,authenticated;

create or replace function public.drawclub_preview_identity(p_user uuid,p_target uuid,p_mode text,p_username text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare plan jsonb;
begin
  if public.drawclub_current_role()<>'owner' then raise exception 'Owner permission required' using errcode='42501'; end if;
  plan:=public.drawclub_identity_plan(p_user,p_target,p_mode,p_username);
  return (plan-'snapshot')||jsonb_build_object('version',md5(plan::text));
end $$;
revoke all on function public.drawclub_preview_identity(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.drawclub_preview_identity(uuid,uuid,text,text) to authenticated;

create or replace function public.drawclub_commit_identity(
  p_user uuid,p_target uuid,p_mode text,p_username text,p_expected text,p_request uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare plan jsonb; src uuid; n text; fingerprint text; previous public.drawclub_identity_operations%rowtype;
  result jsonb; old_day public.daily_activities%rowtype; target_name text; source_keys text[];
begin
  perform public.drawclub_require_owner();
  if p_request is null or p_expected is null then raise exception 'IDENTITY_PREVIEW_REQUIRED'; end if;
  lock table public.members,public.profiles,public.checkins,public.weekly_report_items,public.daily_activities,public.annual_recap_art in share row exclusive mode;
  fingerprint:=md5(jsonb_build_array(p_user,p_target,p_mode,p_username,p_expected)::text);
  select * into previous from public.drawclub_identity_operations where id=p_request;
  if found then
    if previous.actor_id<>auth.uid() or previous.request_hash<>fingerprint then raise exception 'IDENTITY_REQUEST_CONFLICT'; end if;
    return previous.result||jsonb_build_object('replayed',true);
  end if;
  plan:=public.drawclub_identity_plan(p_user,p_target,p_mode,p_username);
  if md5(plan::text)<>p_expected then raise exception 'IDENTITY_STALE' using errcode='40001'; end if;
  perform set_config('app.drawclub_operation_id',p_request::text,true);
  src:=(plan->>'source_id')::uuid;
  n:=public.drawclub_rename_identity(p_user,plan->>'old_username',plan->>'username');
  if p_mode<>'rename' then
    target_name:=plan->>'target_name';
    select array_agg(value) into source_keys from jsonb_array_elements_text(plan->'source_keys') as e(value);
    -- The account and all its authored check-ins retain their auth user ID and images.
    update public.profiles set member_id=p_target where id=p_user;
    update public.checkins set member_id=p_target where user_id=p_user and member_id is distinct from p_target;
    if p_mode='merge' then
      -- Keep both source/target underlying dates in the before snapshot; active canonical
      -- dates use OR for drawing/reflection and max, not sum, for challenge XP.
      for old_day in select * from public.daily_activities where member_id=src order by day loop
        update public.daily_activities a set draw=a.draw or old_day.draw,
          reflect=a.reflect or old_day.reflect,challenge_xp=greatest(a.challenge_xp,old_day.challenge_xp),display_name=target_name
          where a.member_id=p_target and a.day=old_day.day;
        if found then delete from public.daily_activities where id=old_day.id;
        else update public.daily_activities set member_id=p_target,activity_key='member:'||p_target::text,display_name=target_name where id=old_day.id; end if;
      end loop;
      update public.checkins set member_id=p_target where member_id=src;
      update public.weekly_report_items set member_id=p_target where member_id=src;
      update public.members set join_date=(select join_date from public.members where id=src)
        where id=p_target and join_date is null;
      -- All known member references were moved; no physical image deletion.
      delete from public.members where id=src;
    end if;
    if src is null then
      update public.members set join_date=(select join_date from public.profiles where id=p_user)
        where id=p_target and join_date is null;
    end if;
    update public.annual_recap_art set member_key='member:'||p_target::text,revision=gen_random_uuid(),updated_at=now(),updated_by=auth.uid()
      where member_key=any(source_keys);
  end if;
  result:=(plan-'snapshot')||jsonb_build_object('operation_id',p_request,'completed',true);
  insert into public.drawclub_identity_operations(id,actor_id,user_id,mode,request_hash,before_data,result)
    values(p_request,auth.uid(),p_user,p_mode,fingerprint,plan->'snapshot',result);
  -- Generic recovery restores rows individually, which would double-count merged data.
  -- Preserve audit and snapshot, but prevent this operation's deleted rows being restored in isolation.
  update public.admin_recycle_bin set restored_at=now() where operation_id=p_request and restored_at is null;
  return result;
end $$;
revoke all on function public.drawclub_commit_identity(uuid,uuid,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.drawclub_commit_identity(uuid,uuid,text,text,text,uuid) to authenticated;
notify pgrst,'reload schema';

-- Synthetic test fixtures only. No real identity is changed; the entire transaction rolls back.
do $$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); own uuid; src uuid; dst uuid; occupied uuid;
  d date:=(now() at time zone 'Asia/Shanghai')::date-7; tag text:=replace(gen_random_uuid()::text,'-','');
  oldname text; newname text; bname text; code text;
  c uuid; report_id uuid;
begin
  select id into own from public.profiles where admin_role='owner' limit 1;
  if own is null then raise exception 'Preflight needs an existing Owner'; end if;
  oldname:='testOld_'||tag; newname:='testNew_'||tag; bname:='testB_'||tag; code:='identityTest_'||tag;
  insert into auth.users(id,email,aud,role,raw_user_meta_data) values
    (a,replace(a::text,'-','')||'@drawclub.app','authenticated','authenticated',jsonb_build_object('username',oldname)),
    (b,replace(b::text,'-','')||'@drawclub.app','authenticated','authenticated',jsonb_build_object('username',bname));
  insert into public.members(display_name,normalized_name) values('test source '||tag,'testsource'||tag) returning id into src;
  insert into public.members(display_name,normalized_name) values('test target '||tag,'testtarget'||tag) returning id into dst;
  insert into public.members(display_name,normalized_name) values('test occupied '||tag,'testoccupied'||tag) returning id into occupied;
  insert into public.profiles(id,username,member_id) values(a,oldname,src) on conflict(id) do update set username=excluded.username,member_id=excluded.member_id;
  -- A synthetic registration may have no auth-created profile; test app completion exactly once.
  delete from public.profiles where id=b;
  insert into public.drawclub_login_names(username,user_id) values(oldname,a);
  insert into public.invite_codes(code,active,max_uses,used_count) values(code,true,1,0);
  insert into public.daily_activities(activity_key,member_id,display_name,day,draw,reflect,challenge_xp) values
    ('member:'||src,src,'test source',d,true,false,0),
    ('member:'||dst,dst,'test target',d,false,true,15),
    ('member:'||src,src,'test source',d+1,true,true,null);
  insert into public.checkins(user_id,member_id,username,note,created_at) values(a,src,oldname,'test reflection',(d::timestamp+interval '12 hours') at time zone 'Asia/Shanghai') returning id into c;
  insert into public.member_goals(id,user_id,period,metric,target,start_date,end_date) values(gen_random_uuid(),a,'custom','draw',1,d,d+30);
  insert into public.annual_recap_art(year,member_key,side) values(extract(year from d)::integer,'member:'||src,'first');
  perform set_config('drawclub.test.a',a::text,true);
  perform set_config('drawclub.test.b',b::text,true);
  perform set_config('drawclub.test.owner',own::text,true);
  perform set_config('drawclub.test.src',src::text,true);
  perform set_config('drawclub.test.dst',dst::text,true);
  perform set_config('drawclub.test.occupied',occupied::text,true);
  perform set_config('drawclub.test.oldname',oldname,true);
  perform set_config('drawclub.test.newname',newname,true);
  perform set_config('drawclub.test.bname',bname,true);
  perform set_config('drawclub.test.code',code,true);
  perform set_config('drawclub.test.checkin',c::text,true);
  perform set_config('drawclub.test.day',d::text,true);
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('drawclub.test.b'),true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('drawclub.test.b'),'role','authenticated')::text,true);
do $$
declare b uuid:=current_setting('drawclub.test.b')::uuid; n text:=current_setting('drawclub.test.bname'); inv text:=current_setting('drawclub.test.code');
begin
  if public.drawclub_register_profile(n,inv)<>b or public.drawclub_register_profile(n,inv)<>b then raise exception 'FAIL: registration idempotency'; end if;
  if not exists(select 1 from public.profiles where id=b and member_id is null) then raise exception 'FAIL: registration auto-linked'; end if;
  begin
    update public.profiles set member_id=current_setting('drawclub.test.dst')::uuid where id=b;
    raise exception 'FAIL: unauthorized direct link';
  exception when raise_exception then if sqlerrm='FAIL: unauthorized direct link' then raise; end if; end;
  begin
    perform public.drawclub_preview_identity(b,current_setting('drawclub.test.dst')::uuid,'bind',n);
    raise exception 'FAIL: non-owner preview';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

-- Confirm atomic invite consumption and prepare an occupied target for collision test.
do $$
begin
  if (select used_count from public.invite_codes where code=current_setting('drawclub.test.code'))<>1 then raise exception 'FAIL: invite double consumption'; end if;
  update public.profiles set member_id=current_setting('drawclub.test.occupied')::uuid where id=current_setting('drawclub.test.b')::uuid;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('drawclub.test.a'),true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('drawclub.test.a'),'role','authenticated')::text,true);
do $$
declare a uuid:=current_setting('drawclub.test.a')::uuid; src uuid:=current_setting('drawclub.test.src')::uuid;
  n text:=current_setting('drawclub.test.newname'); oldn text:=current_setting('drawclub.test.oldname'); cid uuid;
begin
  -- Rename is VOLATILE; the login directory is STABLE. Separate statements so
  -- the directory observes the completed write, just as a subsequent login RPC does.
  if public.drawclub_rename_self(oldn,n) is distinct from n then
    raise exception 'FAIL: rename RPC returned wrong username';
  end if;
  if public.drawclub_resolve_login(n) is distinct from (replace(a::text,'-','')||'@drawclub.app') then
    raise exception 'FAIL: new username did not resolve to the original synthetic account';
  end if;
  if public.drawclub_resolve_login(oldn) is not null then
    raise exception 'FAIL: old username still resolves after rename';
  end if;
  if not exists(select 1 from public.profiles where id=a and username=n and member_id=src) then raise exception 'FAIL: self rename affected binding'; end if;
  -- A forged member_id on one's own check-in is normalized to the real account binding.
  insert into public.checkins(user_id,member_id,username,note,created_at)
    values(a,current_setting('drawclub.test.dst')::uuid,'spoof name','test',now()) returning id into cid;
  if not exists(select 1 from public.checkins where id=cid and member_id=src and username=n) then raise exception 'FAIL: check-in identity spoof'; end if;
  begin
    update public.profiles set username=oldn where id=a;
    raise exception 'FAIL: direct rename';
  exception when raise_exception then if sqlerrm='FAIL: direct rename' then raise; end if; end;
end $$;
reset role;

-- Authenticated Owner, with a recent password AMR, only against synthetic fixtures.
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('drawclub.test.owner'),true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('drawclub.test.owner'),'role','authenticated','amr',jsonb_build_array(jsonb_build_object('method','password','timestamp',floor(extract(epoch from now()))::bigint)))::text,true);
do $$
declare a uuid:=current_setting('drawclub.test.a')::uuid; src uuid:=current_setting('drawclub.test.src')::uuid; dst uuid:=current_setting('drawclub.test.dst')::uuid;
  n text:=current_setting('drawclub.test.newname'); d date:=current_setting('drawclub.test.day')::date; plan jsonb; result jsonb; request uuid:=gen_random_uuid();
begin
  begin
    perform public.drawclub_preview_identity(a,current_setting('drawclub.test.occupied')::uuid,'bind',n);
    raise exception 'FAIL: occupied target accepted';
  exception when raise_exception then if sqlerrm<>'IDENTITY_MEMBER_OCCUPIED' then raise; end if; end;
  plan:=public.drawclub_preview_identity(a,dst,'merge',n);
  if (plan->>'overlap_days')::integer<>1 or (plan->>'source_activity_rows')::integer<>2 then raise exception 'FAIL: preview counts'; end if;
  begin
    perform public.drawclub_commit_identity(a,dst,'merge',n,'wrong-version',gen_random_uuid());
    raise exception 'FAIL: stale preview accepted';
  exception when serialization_failure then null; end;
  result:=public.drawclub_commit_identity(a,dst,'merge',n,plan->>'version',request);
  if result->>'completed'<>'true' then raise exception 'FAIL: merge result'; end if;
  result:=public.drawclub_commit_identity(a,dst,'merge',n,plan->>'version',request);
  if result->>'replayed'<>'true' then raise exception 'FAIL: merge retry'; end if;
  if exists(select 1 from public.members where id=src)
    or not exists(select 1 from public.profiles where id=a and member_id=dst and username=n)
    or (select count(*) from public.daily_activities where member_id=dst)<>2
    or not exists(select 1 from public.daily_activities where member_id=dst and day=d and draw and reflect and challenge_xp=15)
    or not exists(select 1 from public.checkins where id=current_setting('drawclub.test.checkin')::uuid and user_id=a and member_id=dst)
    or not exists(select 1 from public.annual_recap_art where member_key='member:'||dst and side='first')
    or not exists(select 1 from public.drawclub_identity_operations where id=request and jsonb_array_length(before_data->'activities')=3)
    then raise exception 'FAIL: merge integrity'; end if;
end $$;
reset role;
do $$ begin
  if not exists(select 1 from public.member_goals where user_id=current_setting('drawclub.test.a')::uuid) then raise exception 'FAIL: goals lost'; end if;
end $$;
set local role anon;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{"role":"anon"}',true);
do $$ begin
  if public.drawclub_resolve_login(current_setting('drawclub.test.newname')) is null
    or public.drawclub_resolve_login(current_setting('drawclub.test.oldname')) is not null
    or public.drawclub_username_available(current_setting('drawclub.test.oldname'))
    then raise exception 'FAIL: public login directory'; end if;
end $$;
reset role;
select 'IDENTITY PREFLIGHT PASSED — rolling back all changes' as result;
rollback;
