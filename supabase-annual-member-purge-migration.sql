-- Run once in Supabase SQL Editor. Installing this function does not delete any data.
-- Delete only the exact canonical member selected in the annual roster.
begin;
create or replace function public.admin_purge_annual_member(p_key text,p_expected jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  kind text; ident text; target uuid; member_ids uuid[] := '{}';
  user_ids uuid[] := '{}'; checkin_ids uuid[] := '{}'; item_ids uuid[] := '{}';
  image_ids uuid[] := '{}'; art_paths text[] := '{}'; avatar_paths text[] := '{}';
  art_avatar_paths text[] := '{}'; result jsonb; plan jsonb;
begin
  if not exists (select 1 from public.profiles where id=auth.uid() and is_admin is true) then
    raise exception 'Administrator required';
  end if;
  if p_key is null or pg_catalog.strpos(p_key,':')=0 then raise exception 'Invalid member key'; end if;
  kind := pg_catalog.split_part(p_key,':',1);
  ident := pg_catalog.substr(p_key,pg_catalog.strpos(p_key,':')+1);
  -- Prevent concurrent writes from changing the confirmed set during deletion.
  if p_expected is not null then
    lock table public.members,public.profiles,public.checkins,public.weekly_report_items,public.checkin_images in share row exclusive mode;
  end if;
  if kind in ('member','profile','orphan-checkin') then
    target := ident::uuid;
  end if;
  if kind='member' then
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into member_ids from public.members where id=target;
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into user_ids from public.profiles where member_id=target;
    -- Refuse ambiguous cross-member ownership instead of deleting someone else's rows.
    if exists(select 1 from public.checkins c where c.member_id=target and c.user_id is not null and
      exists(select 1 from public.profiles p where p.id=c.user_id and p.member_id is distinct from target)) then
      raise exception 'Conflicting member linkage; review profile bindings first';
    end if;
    if exists(select 1 from public.checkins where user_id=any(user_ids) and member_id is not null and member_id<>target) then
      raise exception 'Conflicting check-in linkage; review profile bindings first';
    end if;
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into checkin_ids from public.checkins
      where member_id=target or (member_id is null and user_id=any(user_ids));
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into item_ids from public.weekly_report_items where member_id=target;
  elsif kind='profile' then
    if exists(select 1 from public.profiles where id=target and member_id is not null) then raise exception 'Profile is linked to a member; refresh the roster'; end if;
    if exists(select 1 from public.checkins where user_id=target and member_id is not null) then raise exception 'Conflicting check-in linkage; review profile bindings first'; end if;
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into user_ids from public.profiles where id=target;
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into checkin_ids from public.checkins where user_id=target and member_id is null;
  elsif kind='legacy' then
    -- Exactly the same legacy grouping as buildAnnualRoster; never match named registered members.
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into item_ids from public.weekly_report_items
      where member_id is null and coalesce(nullif(display_name,''),id::text)=ident;
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into checkin_ids from public.checkins
      where weekly_report_item_id=any(item_ids) and member_id is null and user_id is null;
    if exists(select 1 from public.checkins where weekly_report_item_id=any(item_ids) and (member_id is not null or user_id is not null)) then
      raise exception 'Legacy record is linked to another member; review bindings first';
    end if;
  elsif kind='orphan-checkin' then
    select coalesce(array_agg(id order by id),'{}'::uuid[]) into checkin_ids from public.checkins where id=target and member_id is null and user_id is null;
    if exists(select 1 from public.checkins where id=target and weekly_report_item_id is not null) then
      raise exception 'This record belongs to a weekly report; clear the corresponding report member first';
    end if;
  else raise exception 'Invalid member type';
  end if;
  if auth.uid()=any(user_ids) or (kind='profile' and target=auth.uid()) or exists(select 1 from public.profiles where id=any(user_ids) and is_admin is true) then
    raise exception 'Administrator accounts cannot be purged here';
  end if;
  if cardinality(member_ids)+cardinality(user_ids)+cardinality(checkin_ids)+cardinality(item_ids)=0 then raise exception 'No matching records; refresh the roster'; end if;
  -- A stale link must never cause another roster entry to be removed as a side effect.
  if exists(select 1 from public.checkins where weekly_report_item_id=any(item_ids) and not (id=any(checkin_ids))) then
    raise exception 'A weekly record is linked to a check-in outside the selected member';
  end if;
  if exists(select 1 from public.checkins where id=any(checkin_ids) and weekly_report_item_id is not null and
    exists(select 1 from public.weekly_report_items w where w.id=weekly_report_item_id and not (w.id=any(item_ids)))) then
    raise exception 'A check-in is linked to a weekly record outside the selected member';
  end if;
  if exists(select 1 from public.checkin_images where user_id=any(user_ids) and not (checkin_id=any(checkin_ids))) then
    raise exception 'An image belongs to a check-in outside the selected member';
  end if;
  if exists(select 1 from public.checkin_images i join public.profiles p on p.id=i.user_id
    where i.checkin_id=any(checkin_ids) and not (p.id=any(user_ids))) then
    raise exception 'An image is linked to another profile; review bindings first';
  end if;
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into image_ids from public.checkin_images where checkin_id=any(checkin_ids) or user_id=any(user_ids);
  plan := jsonb_build_object('key',p_key,'members',to_jsonb(member_ids),'profiles',to_jsonb(user_ids),'checkins',to_jsonb(checkin_ids),'items',to_jsonb(item_ids),'images',to_jsonb(image_ids));
  if p_expected is null then return plan; end if;
  if p_expected is distinct from plan then raise exception 'Records changed after confirmation; refresh and confirm again'; end if;

  select coalesce(array_agg(distinct path),'{}'::text[]) into art_paths from (
    select storage_path as path from public.checkin_images where id=any(image_ids)
    union select cover_storage_path from public.weekly_report_items where id=any(item_ids)
  ) t where path is not null and path<>'';
  -- Current avatars live in art/avatars; older avatars may be in a separate bucket.
  select coalesce(array_agg(distinct pg_catalog.split_part(pg_catalog.split_part(avatar_url,'/storage/v1/object/public/art/',2),'?',1)),'{}'::text[])
    into art_avatar_paths from public.profiles where id=any(user_ids) and avatar_url like '%/storage/v1/object/public/art/avatars/%';
  select coalesce(array_agg(distinct pg_catalog.split_part(pg_catalog.split_part(avatar_url,'/storage/v1/object/public/avatars/',2),'?',1)),'{}'::text[])
    into avatar_paths from public.profiles where id=any(user_ids) and avatar_url like '%/storage/v1/object/public/avatars/%';
  art_paths := art_paths || art_avatar_paths;

  -- Everything in public tables is transactional. Auth identities are deliberately untouched.
  delete from public.checkin_images where id=any(image_ids);
  delete from public.checkins where id=any(checkin_ids);
  delete from public.weekly_report_items where id=any(item_ids);
  delete from public.profiles where id=any(user_ids);
  delete from public.members where id=any(member_ids);

  -- Never delete files still referenced by another member, report or avatar.
  select coalesce(array_agg(distinct s.name),'{}'::text[]) into art_paths from storage.objects s
    where s.bucket_id='art' and s.name=any(art_paths)
      and not exists(select 1 from public.checkin_images i where i.storage_path=s.name or i.image_url like '%/storage/v1/object/public/art/'||s.name)
      and not exists(select 1 from public.weekly_report_items w where w.cover_storage_path=s.name or w.cover_image_url like '%/storage/v1/object/public/art/'||s.name)
      and not exists(select 1 from public.profiles p where pg_catalog.split_part(p.avatar_url,'?',1) like '%/storage/v1/object/public/art/'||s.name);
  select coalesce(array_agg(distinct s.name),'{}'::text[]) into avatar_paths from storage.objects s
    where s.bucket_id='avatars' and s.name=any(avatar_paths)
      and not exists(select 1 from public.profiles p where pg_catalog.split_part(p.avatar_url,'?',1) like '%/storage/v1/object/public/avatars/'||s.name);
  return plan || jsonb_build_object('art_paths',to_jsonb(art_paths),'avatar_paths',to_jsonb(avatar_paths));
end;
$$;
revoke all on function public.admin_purge_annual_member(text,jsonb) from public,anon;
grant execute on function public.admin_purge_annual_member(text,jsonb) to authenticated;
commit;
