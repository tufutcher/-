-- Run after the workspace migration, in SQL Editor as database administrator.
-- The test uses an isolated synthetic report and rolls back all test changes.
-- No real member data is updated. Do not replace the final ROLLBACK.
begin;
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
