-- V2. Apply during the coordinated cutover described in docs/tournament-lifecycle.md.
-- Calendar reads perform no writes. Preserve every existing team, edition and fixture ID.
BEGIN;

CREATE FUNCTION public.ht_season(at_time timestamptz DEFAULT statement_timestamp())
RETURNS integer LANGUAGE sql STABLE PARALLEL SAFE SET search_path='' AS $$
  SELECT 94 + floor(((at_time AT TIME ZONE 'Europe/Stockholm')::date - date '2026-03-30') / 112.0)::integer
$$;

-- An edition number is the tournament's own label. The HT key identifies the
-- calendar interval of the last actual activity. Null keeps training clocks local.
ALTER TABLE public.tournaments ADD COLUMN ht_season integer;
ALTER TABLE public.teams ADD COLUMN roster_ht_season integer;
ALTER TABLE public.tournament_seasons ADD COLUMN ht_season integer;
DROP TRIGGER initial_season_roster ON public.tournament_seasons;
DROP FUNCTION public.initial_season_roster();
DROP TRIGGER record_season_participation ON public.teams;
DROP FUNCTION public.record_season_participation();

-- Only identify the live edition. Never renumber or regenerate an old archive.
-- For an undated cup use its creation date, unless a newer registration or
-- planned opening identifies activity. Review undated cups before cutover.
WITH evidence AS (
  SELECT t.id, t.status, s.status AS edition_status,
    public.ht_season(t.created_at) AS created,
    public.ht_season(s.planned_start_slot) AS planned,
    (SELECT max(public.ht_season(COALESCE(m.chpp_match_date,m.scheduled_for,r.reserved_slot_date)))
     FROM public.rounds r LEFT JOIN public.matches m ON m.round_id=r.id
     WHERE r.tournament_id=t.id AND r.season_number=t.season) AS scheduled,
    (SELECT max(public.ht_season(m.created_at)) FROM public.teams m
     WHERE m.tournament_id=t.id AND m.active AND NOT COALESCE(m.is_placeholder,false)) AS joined
  FROM public.tournaments t LEFT JOIN public.tournament_seasons s
    ON s.tournament_id=t.id AND s.season_number=t.season
  WHERE NOT COALESCE(t.is_test,false) AND t.registration_type IS DISTINCT FROM 'sandbox'
)
UPDATE public.tournaments t SET ht_season=least(
  CASE WHEN e.status='finished' OR e.edition_status='finished' THEN public.ht_season()-1 ELSE public.ht_season() END,
  COALESCE(e.scheduled,greatest(e.planned,e.joined,e.created),public.ht_season()-1)
) FROM evidence e WHERE t.id=e.id;

UPDATE public.tournament_seasons s SET ht_season=t.ht_season
FROM public.tournaments t WHERE s.tournament_id=t.id AND s.season_number=t.season
  AND t.ht_season=public.ht_season() AND s.status<>'finished';

-- Stamp existing roster choices once. No update to any playing or waiting flag.
UPDATE public.teams m SET roster_ht_season=t.ht_season
FROM public.tournaments t WHERE t.id=m.tournament_id AND t.ht_season IS NOT NULL
  AND (m.active OR m.reserve_active);
SET CONSTRAINTS ALL IMMEDIATE;

CREATE FUNCTION public.stamp_new_cup() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  NEW.ht_season:=CASE WHEN NOT COALESCE(NEW.is_test,false)
    AND NEW.registration_type IS DISTINCT FROM 'sandbox' THEN public.ht_season() END;
  RETURN NEW;
END $$;
CREATE TRIGGER stamp_new_cup BEFORE INSERT ON public.tournaments
FOR EACH ROW EXECUTE FUNCTION public.stamp_new_cup();

-- These two simple, lockable views retain base column order for existing
-- %ROWTYPE consumers. There is no second roster, cache, job or rollover.
-- Derive the projection once at migration time, including local schema additions.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(CASE
    WHEN attname='season' THEN 't.season + greatest(0, public.ht_season()-t.ht_season) AS season'
    WHEN attname='status' THEN 'CASE WHEN t.ht_season<public.ht_season() AND t.status NOT IN (''stopped'',''archived'',''paused'') THEN ''planning'' ELSE t.status END AS status'
    WHEN attname='valid_users' THEN 'CASE WHEN t.ht_season<public.ht_season() THEN 0 ELSE t.valid_users END AS valid_users'
    WHEN attname IN ('registration_closed_at','schedule_generated_at','schedule_locked_at','schedule_start_slot','last_fixtures_refresh')
      THEN format('CASE WHEN t.ht_season<public.ht_season() THEN NULL ELSE t.%I END AS %I',attname,attname)
    ELSE format('t.%I',attname) END, ', ' ORDER BY attnum) INTO cols
    FROM pg_attribute WHERE attrelid='public.tournaments'::regclass AND attnum>0 AND NOT attisdropped;
  EXECUTE 'CREATE VIEW public.current_tournaments WITH (security_invoker=true) AS SELECT '||cols||' FROM public.tournaments t';

  SELECT string_agg(CASE
    WHEN attname IN ('active','actively_waiting') THEN format(
      'CASE WHEN m.roster_ht_season<>public.ht_season() THEN false ELSE m.%I END AS %I',attname,attname)
    WHEN attname='reserve_active' THEN 'CASE WHEN m.roster_ht_season<>public.ht_season() THEN
      (m.active OR m.reserve_active) AND NOT COALESCE(m.is_placeholder,false) ELSE m.reserve_active END AS reserve_active'
    WHEN attname='lobby_status' THEN 'CASE WHEN m.roster_ht_season<>public.ht_season() THEN ''hanging_around'' ELSE m.lobby_status END AS lobby_status'
    WHEN attname IN ('reserve_joined_at','pending_entry_round_id','replacement_for_team_id','join_story','reserve_origin')
      THEN format('CASE WHEN m.roster_ht_season<>public.ht_season() THEN NULL ELSE m.%I END AS %I',attname,attname)
    ELSE format('m.%I',attname) END, ', ' ORDER BY attnum) INTO cols
    FROM pg_attribute WHERE attrelid='public.teams'::regclass AND attnum>0 AND NOT attisdropped;
  EXECUTE 'CREATE VIEW public.current_teams WITH (security_invoker=true) AS SELECT '||cols||' FROM public.teams m';
END $$;
REVOKE ALL ON public.current_teams,public.current_tournaments FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.current_teams,public.current_tournaments TO service_role;
-- Do not widen browser access to either base table. RLS and base privileges
-- still apply, and only the public fields can be requested on the views.
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
    WHERE attrelid='public.current_tournaments'::regclass AND attnum>0 AND NOT attisdropped
      AND attname=ANY(string_to_array('id,slug,name,created_at,scoring_mode,is_private,description,show_description,is_featured,thumbnail_index,chpp_only_join,country_limit,country_limit_format,max_country_active_teams,allow_manager_country_size_exception,default_theme,league_category,registration_type,include_week15_weekend_friendly,organizer_name,organizer_id,image_url,season,is_test,is_archived,allow_reserve_registration,status,last_fixtures_refresh,forum_id,max_teams,schedule_mode,schedule_start_slot,schedule_locked_at,registration_closed_at,schedule_generated_at,valid_users,updated_at,ht_season',','));
  EXECUTE 'GRANT SELECT ('||cols||') ON public.current_tournaments TO anon,authenticated';
END $$;
DO $$
DECLARE cols text;
BEGIN
  SELECT string_agg(quote_ident(attname),',') INTO cols FROM pg_attribute
    WHERE attrelid='public.current_teams'::regclass AND attnum>0 AND NOT attisdropped
      AND attname=ANY(string_to_array('id,tournament_id,name,ht_team_id,active,replacement_for_team_id,created_at,logo_url,joined_via_oauth,country_name,country_id,manager_name,is_placeholder,hattrick_user_id,league_level,league_id,gender_id,join_story,reserve_active,actively_waiting,lobby_status,reserve_joined_at,team_rank,power_rating,power_global_rank,power_league_rank,power_region_rank,roster_ht_season',','));
  EXECUTE 'GRANT SELECT ('||cols||') ON public.current_teams TO anon,authenticated';
END $$;
GRANT SELECT (ht_season) ON public.tournaments,public.tournament_seasons TO anon,authenticated;
GRANT SELECT (roster_ht_season) ON public.teams TO anon,authenticated;

-- The first deliberate operation can use the current edition even after
-- several idle seasons. Never copy or clear team rows, rounds or bookings.
CREATE FUNCTION public.cup_edition(p_id uuid,p_expected integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cup public.tournaments;
BEGIN
  PERFORM pg_advisory_xact_lock(120,113);
  SELECT * INTO cup FROM public.current_tournaments WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR cup.season IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'Current season changed. Refresh and try again.' USING ERRCODE='40001';
  END IF;
  IF cup.ht_season IS NULL THEN RETURN; END IF;
  IF cup.ht_season<public.ht_season() THEN
    UPDATE public.tournaments SET season=cup.season,ht_season=public.ht_season(),status=cup.status,
      registration_closed_at=NULL,schedule_generated_at=NULL,schedule_locked_at=NULL,
      schedule_start_slot=NULL,valid_users=0 WHERE id=p_id;
  END IF;
  INSERT INTO public.tournament_seasons(tournament_id,season_number,status,season_scoring_mode,ht_season)
    VALUES(p_id,cup.season,'planned',cup.scoring_mode,public.ht_season())
    ON CONFLICT(tournament_id,season_number) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION public.cup_edition(uuid,integer) FROM PUBLIC,anon,authenticated;

-- Stamp only an explicit participation action. Name, logo, rating or ownership
-- edits cannot bring last season's choice back into this one.
CREATE FUNCTION public.stamp_cup_choice() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE cup public.tournaments;
BEGIN
  IF NEW.tournament_id IS NULL THEN NEW.roster_ht_season:=NULL; RETURN NEW; END IF;
  SELECT * INTO cup FROM public.current_tournaments WHERE id=NEW.tournament_id;
  IF cup.ht_season IS NULL THEN NEW.roster_ht_season:=NULL; RETURN NEW; END IF;
  IF current_user IN ('anon','authenticated') THEN
    RAISE EXCEPTION 'Use the authorized tournament action' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND OLD.roster_ht_season IS DISTINCT FROM public.ht_season() THEN
    NEW.replacement_for_team_id:=NULL;
    NEW.lobby_status:=CASE WHEN NEW.actively_waiting THEN 'ready_to_join' ELSE 'hanging_around' END;
  END IF;
  NEW.roster_ht_season:=public.ht_season();
  IF NEW.active OR NEW.actively_waiting THEN
    PERFORM public.cup_edition(NEW.tournament_id,cup.season);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a_calendar_choice BEFORE INSERT OR UPDATE OF active,reserve_active,actively_waiting,roster_ht_season
ON public.teams FOR EACH ROW EXECUTE FUNCTION public.stamp_cup_choice();

-- Store first participation identity once. A later departure, paused week or
-- unrelated edit never changes what was recorded. No copy of the waiting list.
CREATE FUNCTION public.remember_cup_player() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO public.season_participants(season_id,team_id,registered,waiting,identity_json)
    SELECT s.id,NEW.id,true,false,public.season_identity(NEW)
    FROM public.tournaments t JOIN public.tournament_seasons s
      ON s.tournament_id=t.id AND s.season_number=t.season
    WHERE t.id=NEW.tournament_id AND s.ht_season=public.ht_season()
    ON CONFLICT(season_id,team_id) DO UPDATE SET registered=true,waiting=false
      WHERE NOT season_participants.registered;
  RETURN NULL;
END $$;
CREATE TRIGGER remember_cup_player AFTER INSERT OR UPDATE OF active,reserve_active ON public.teams
FOR EACH ROW WHEN (NEW.active AND NOT COALESCE(NEW.is_placeholder,false))
EXECUTE FUNCTION public.remember_cup_player();
REVOKE ALL ON FUNCTION public.stamp_new_cup(),public.stamp_cup_choice(),public.remember_cup_player() FROM PUBLIC,anon,authenticated;

-- Move the existing service operations to the same calendar reads, keeping
-- their permission checks, locks, row types, and physical write targets.
-- Only change relation references in SELECT/FROM and JOIN clauses.
DO $$
DECLARE f record; def text; olddef text; target text;
BEGIN
  FOR f IN SELECT oid,proname FROM pg_proc WHERE pronamespace='public'::regnamespace
    AND prokind='f' AND proname IN (
      'join_cup_season','set_season_lobby_status','leave_cup_or_season','cup_team_has_commitment',
      'save_verified_tournament_registration','save_admin_tournament_registration','register_creation_roster',
      'change_tournament_lobby_status','change_tournament_team_membership','change_tournament_team_membership_with_context',
      'enforce_country_size_allowance','enforce_tournament_commitment','enforce_tournament_membership',
      'refresh_tournament_valid_users','transition_tournament_publication','planning_membership_tournament_ids',
      'waiting_team_admission_error','process_ready_waiting_teams','activate_waiting_team','get_waiting_admission_plan',
      'get_length_round_preparation_plan','prepare_due_length_regular_round','apply_length_round_transition',
      'apply_length_round_transition_before_organizer','apply_length_round_transition_with_membership',
      'get_organizer_round_context','create_organizer_regular_round','save_verified_organizer_round',
      'save_unscored_verified_organizer_round','extend_generated_round_with_verified_pairs',
      'apply_reviewed_length_round_repair','admit_length_schedule_reserves_before_137',
      'generate_length_tournament_schedule','generate_tournament_schedule','reschedule_tournament_rounds',
      'repair_length_schedule_round','recover_length_schedule_round_one','reset_current_season_to_planning_before_137',
      'save_length_schedule_results','set_tournament_team_departure','set_team_rating_sharing','fixture_rating_sharing_action',
      'fill_past_team_slot_with_reserve_before_137','fill_vacant_current_season_slot_with_reserve_before_137',
      'fill_vacant_team_slot_in_current_season','vacate_team_slot_in_current_season',
      'swap_current_season_team_with_reserve_before_137','move_current_season_team_as_site_admin',
      'move_inactive_team_to_reserve','promote_team_into_current_season_as_site_admin',
      'replace_known_team_in_current_season','replace_or_fill_known_team_in_current_season',
      'submit_tournament_preference_survey','require_published_schedule','remove_empty_future_fixtures',
      'set_round_season_number','record_fixture_order_status','guard_pending_team_writes'
    )
  LOOP
    olddef:=pg_get_functiondef(f.oid);
    def:=regexp_replace(olddef,'\m(FROM|JOIN)([[:space:]]+)public\.(teams|tournaments)\M',
      '\1\2public.current_\3','gi');
    -- DELETE targets always remain base tables.
    def:=regexp_replace(def,'DELETE([[:space:]]+)FROM([[:space:]]+)public\.current_', 'DELETE\1FROM\2public.','gi');
    IF f.proname IN ('refresh_tournament_valid_users','transition_tournament_publication') THEN
      def:=regexp_replace(def,'FROM public\.current_teams([[:space:]]+)WHERE teams\.', 'FROM public.current_teams teams\1WHERE teams.','gi');
    END IF;
    IF f.proname IN ('enforce_tournament_commitment','transition_tournament_publication','enforce_tournament_membership') THEN
      -- Never release an application from a different HT season.
      def:=regexp_replace(def,'(UPDATE public\.teams tm SET active=false[^;]*?\mWHERE\M)',
        '\1 (tm.roster_ht_season IS NULL OR tm.roster_ht_season=public.ht_season()) AND','gi');
    END IF;
    IF f.proname IN ('enforce_tournament_membership','enforce_country_size_allowance') THEN
      def:=replace(def,'OLD.active IS NOT DISTINCT FROM NEW.active',
        'OLD.roster_ht_season IS NOT DISTINCT FROM NEW.roster_ht_season AND OLD.active IS NOT DISTINCT FROM NEW.active');
    END IF;
    IF f.proname='change_tournament_team_membership' THEN
      def:=replace(def,'SET actively_waiting=p_ready,','SET active=false,reserve_active=true,actively_waiting=p_ready,');
    END IF;
    IF f.proname IN ('join_cup_season','transition_tournament_publication') THEN
      target:=CASE WHEN f.proname='join_cup_season' THEN 'PERFORM pg_advisory_xact_lock(120,113);' ELSE 'PERFORM pg_catalog.pg_advisory_xact_lock(120,113);' END;
      IF strpos(def,target)=0 THEN RAISE EXCEPTION 'Unexpected lock in %',f.proname; END IF;
      def:=replace(def,target,'PERFORM public.cup_edition(p_tournament_id,p_season_number);');
    END IF;
    IF f.proname='join_cup_season' THEN
      def:=regexp_replace(def,'-- A newly created cup[^$]+?END IF;','');
      IF def LIKE '%t.season=1 AND%' THEN RAISE EXCEPTION 'Unexpected Join function'; END IF;
    END IF;
    IF def<>olddef THEN EXECUTE def; END IF;
  END LOOP;
END $$;

-- Existing service-only credential access, with effective roster flags.
DO $$
DECLARE def text:=pg_get_viewdef('public.cup_team_access'::regclass,true);
BEGIN
  def:=regexp_replace(def,'\m(FROM|JOIN)([[:space:]]+)(public\.)?teams m\M','\1\2public.current_teams m','gi');
  IF strpos(def,'current_teams')=0 THEN RAISE EXCEPTION 'Unexpected team access definition'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.cup_team_access WITH (security_invoker=true) AS '||def;
END $$;

-- A v1 edition has no HT key and remains read-only. V2 can load its own
-- previous match facts on demand. A calendar change never generates a report.
DO $$
DECLARE def text;
BEGIN
  def:=pg_get_functiondef('public.season_report_source(uuid,integer)'::regprocedure);
  def:=replace(def,'AND s.status=''finished''','AND s.ht_season<public.ht_season()');
  def:=replace(def,'''scoringMode'',COALESCE','''scheduleMode'',t.schedule_mode,''scoringMode'',COALESCE');
  IF strpos(def,'s.ht_season<')=0 THEN RAISE EXCEPTION 'Unexpected report source'; END IF;
  EXECUTE def;
  def:=pg_get_functiondef('public.save_season_report(uuid,integer,jsonb)'::regprocedure);
  def:=replace(def,'AND status=''finished''','AND ht_season<public.ht_season()');
  IF strpos(def,'ht_season<')=0 THEN RAISE EXCEPTION 'Unexpected report writer'; END IF;
  EXECUTE def;
END $$;
DROP FUNCTION public.close_cup_season(uuid,integer);
DROP FUNCTION public.open_tournament_season(uuid,integer,jsonb,timestamptz);
DROP FUNCTION IF EXISTS public.withdraw_next_round_tournament_join(uuid,uuid,bigint);
DROP FUNCTION IF EXISTS public.cancel_next_round_tournament_join(uuid,uuid);
DROP FUNCTION IF EXISTS public.queue_tournament_reserve_for_next_round(uuid,uuid,uuid);
DROP FUNCTION IF EXISTS public.move_tournament_reserve_to_past(uuid,uuid);
DROP FUNCTION IF EXISTS public.apply_length_round_transition_with_joins(uuid,integer,uuid,uuid,jsonb,uuid[],uuid);
NOTIFY pgrst,'reload schema';
COMMIT;
