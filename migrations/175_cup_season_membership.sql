-- Expand first. See docs/tournament-lifecycle.md for preflight and cutover.
BEGIN;

-- Existing teams.id remains the tournament membership key, including every
-- historical fixture FK. Do not merge ambiguous legacy identities.
CREATE TABLE public.cup_clubs (
  ht_team_id bigint PRIMARY KEY CHECK (ht_team_id > 0),
  manager_id bigint,
  name text NOT NULL
);
ALTER TABLE public.cup_clubs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cup_clubs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.cup_clubs TO service_role;
ALTER TABLE public.teams ADD COLUMN club_id bigint REFERENCES public.cup_clubs(ht_team_id);

DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM public.teams m JOIN public.tournaments t ON t.id=m.tournament_id
    WHERE NOT COALESCE(t.is_test,false) AND t.registration_type IS DISTINCT FROM 'sandbox'
      AND NOT COALESCE(m.is_placeholder,false) AND m.ht_team_id>0
    GROUP BY m.ht_team_id HAVING count(DISTINCT m.hattrick_user_id) FILTER (WHERE m.joined_via_oauth)>1
      OR count(*)<>count(DISTINCT m.tournament_id)
  ) THEN RAISE EXCEPTION 'Resolve duplicate memberships or conflicting verified club owners before migrating'; END IF;
END $$;

INSERT INTO public.cup_clubs(ht_team_id,manager_id,name)
SELECT m.ht_team_id, max(m.hattrick_user_id) FILTER (WHERE m.joined_via_oauth),
  COALESCE(min(m.name) FILTER (WHERE m.joined_via_oauth),min(m.name))
FROM public.teams m JOIN public.tournaments t ON t.id=m.tournament_id
WHERE NOT COALESCE(t.is_test,false) AND t.registration_type IS DISTINCT FROM 'sandbox'
  AND NOT COALESCE(m.is_placeholder,false) AND m.ht_team_id>0 GROUP BY m.ht_team_id;

UPDATE public.teams m SET club_id=m.ht_team_id FROM public.tournaments t
WHERE t.id=m.tournament_id AND NOT COALESCE(t.is_test,false) AND t.registration_type IS DISTINCT FROM 'sandbox'
  AND NOT COALESCE(m.is_placeholder,false) AND m.ht_team_id>0;
SET CONSTRAINTS ALL IMMEDIATE;
CREATE UNIQUE INDEX one_cup_membership ON public.teams(tournament_id,club_id) WHERE club_id IS NOT NULL;

CREATE FUNCTION public.link_cup_club() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  NEW.club_id:=NULL;
  IF NEW.ht_team_id>0 AND NOT COALESCE(NEW.is_placeholder,false) AND EXISTS(
    SELECT 1 FROM public.tournaments t WHERE t.id=NEW.tournament_id AND NOT COALESCE(t.is_test,false)
      AND t.registration_type IS DISTINCT FROM 'sandbox') THEN
    INSERT INTO public.cup_clubs(ht_team_id,name) VALUES(NEW.ht_team_id,NEW.name)
      ON CONFLICT DO NOTHING;
    NEW.club_id:=NEW.ht_team_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER link_cup_club BEFORE INSERT OR UPDATE OF tournament_id,ht_team_id,is_placeholder,club_id
ON public.teams FOR EACH ROW EXECUTE FUNCTION public.link_cup_club();

ALTER TABLE public.tournament_seasons
  ADD COLUMN has_report boolean GENERATED ALWAYS AS (snapshot_json IS NOT NULL) STORED,
  ADD COLUMN season_scoring_mode text;
UPDATE public.tournament_seasons s SET season_scoring_mode=COALESCE(s.snapshot_json->>'scoringMode',t.scoring_mode)
FROM public.tournaments t WHERE s.tournament_id=t.id;

-- Membership rows remain reusable after withdrawal. Preserve the participant's
-- public identity for this season independently of later profile changes.
CREATE TABLE public.season_participants (
  season_id uuid NOT NULL REFERENCES public.tournament_seasons(id) ON DELETE CASCADE,
  team_id uuid NOT NULL,
  registered boolean NOT NULL,
  waiting boolean NOT NULL,
  identity_json jsonb NOT NULL,
  PRIMARY KEY(season_id,team_id),
  CHECK (NOT (registered AND waiting))
);
ALTER TABLE public.season_participants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.season_participants FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.season_participants TO service_role;

CREATE FUNCTION public.season_identity(m public.teams) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('id',m.id,'name',m.name,'ht_team_id',m.ht_team_id,
    'hattrick_user_id',m.hattrick_user_id,'manager_name',m.manager_name,'logo_url',m.logo_url,
    'country_id',m.country_id,'country_name',m.country_name,'league_id',m.league_id,
    'team_rank',m.team_rank,'power_rating',m.power_rating,'replacement_for_team_id',m.replacement_for_team_id,
    'league_level',m.league_level,'joined_via_oauth',m.joined_via_oauth,'is_placeholder',m.is_placeholder)
$$;

-- Backfill from actual season evidence, never today's roster for a past season.
WITH evidence AS (
  SELECT s.id season_id, u.team_id FROM public.tournament_seasons s
  JOIN public.rounds r ON r.tournament_id=s.tournament_id AND r.season_number=s.season_number
  JOIN public.matches f ON f.round_id=r.id
  CROSS JOIN LATERAL unnest(ARRAY[f.home_team_id,f.away_team_id,f.reserve_team_id]) u(team_id)
  UNION
  SELECT sl.tournament_season_id,a.team_id FROM public.tournament_season_slots sl
  JOIN public.tournament_season_slot_assignments a ON a.tournament_season_slot_id=sl.id
  UNION
  SELECT s.id,m.id FROM public.tournament_seasons s JOIN public.teams m ON m.tournament_id=s.tournament_id
  JOIN public.tournaments t ON t.id=s.tournament_id AND t.season=s.season_number
  WHERE m.active OR m.actively_waiting
  UNION
  SELECT s.id,m.id FROM public.tournament_seasons s
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.snapshot_json->'participants','[]')) p
  JOIN public.teams m ON m.id::text=p->>'teamId' AND m.tournament_id=s.tournament_id
)
INSERT INTO public.season_participants
SELECT s.id,m.id,COALESCE(CASE WHEN t.season=s.season_number THEN m.active ELSE old.p IS NOT NULL END,false),
  COALESCE(t.season=s.season_number AND m.actively_waiting,false),
  public.season_identity(m) || CASE WHEN old.p IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('name',old.p->>'teamName','manager_name',old.p->>'managerName',
      'logo_url',old.p->>'logoUrl','hattrick_user_id',old.p->'hattrickUserId') END
FROM evidence e JOIN public.tournament_seasons s ON s.id=e.season_id
JOIN public.tournaments t ON t.id=s.tournament_id
JOIN public.teams m ON m.id=e.team_id AND m.tournament_id=t.id
LEFT JOIN LATERAL (SELECT p FROM jsonb_array_elements(COALESCE(s.snapshot_json->'participants','[]')) p
  WHERE p->>'teamId'=m.id::text LIMIT 1) old ON true
WHERE NOT COALESCE(m.is_placeholder,false);

-- All existing admission, publication, slot and departure transactions write
-- the current roster through teams. Capture those changes in the same transaction.
CREATE FUNCTION public.record_season_participation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE sid uuid;
BEGIN
  IF NEW.tournament_id IS NULL OR NEW.is_placeholder THEN RETURN NULL; END IF;
  SELECT s.id INTO sid FROM public.tournaments t JOIN public.tournament_seasons s
    ON s.tournament_id=t.id AND s.season_number=t.season
    WHERE t.id=NEW.tournament_id AND s.status<>'finished';
  IF sid IS NULL THEN RETURN NULL; END IF;
  IF NEW.active OR NEW.actively_waiting THEN
    INSERT INTO public.season_participants AS p VALUES(sid,NEW.id,COALESCE(NEW.active,false),
      COALESCE(NEW.actively_waiting,false),public.season_identity(NEW))
    ON CONFLICT(season_id,team_id) DO UPDATE SET registered=excluded.registered,waiting=excluded.waiting,
      identity_json=CASE WHEN p.waiting AND excluded.registered THEN excluded.identity_json ELSE p.identity_json END
      WHERE (p.registered,p.waiting) IS DISTINCT FROM (excluded.registered,excluded.waiting);
  ELSE
    UPDATE public.season_participants SET registered=false,waiting=false
      WHERE season_id=sid AND team_id=NEW.id AND (registered OR waiting);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER record_season_participation AFTER INSERT OR UPDATE OF active,reserve_active,actively_waiting,lobby_status
ON public.teams FOR EACH ROW EXECUTE FUNCTION public.record_season_participation();

-- Cover creation flows that save the initial roster before the season row.
CREATE FUNCTION public.initial_season_roster() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO public.season_participants
    SELECT NEW.id,m.id,COALESCE(m.active,false),m.actively_waiting,public.season_identity(m)
    FROM public.teams m JOIN public.tournaments t ON t.id=m.tournament_id
    WHERE t.id=NEW.tournament_id AND t.season=NEW.season_number AND NOT COALESCE(m.is_placeholder,false)
      AND (m.active OR m.actively_waiting);
  RETURN NULL;
END $$;
CREATE TRIGGER initial_season_roster AFTER INSERT ON public.tournament_seasons
FOR EACH ROW EXECUTE FUNCTION public.initial_season_roster();

-- Record guests at the point where they enter a round. A later name change
-- or manager transfer cannot change their identity in this competition.
CREATE FUNCTION public.record_round_guest() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO public.season_participants
    SELECT s.id,m.id,false,false,public.season_identity(m) FROM public.rounds r
    JOIN public.tournament_seasons s ON s.tournament_id=r.tournament_id AND s.season_number=r.season_number
    JOIN public.teams m ON m.tournament_id=r.tournament_id AND m.id=NEW.team_id
    WHERE r.id=NEW.round_id AND s.status<>'finished'
    ON CONFLICT(season_id,team_id) DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER record_round_guest AFTER INSERT ON public.round_participants
FOR EACH ROW WHEN (NEW.participation='round_only') EXECUTE FUNCTION public.record_round_guest();

-- Distinct signature during rollout so the previous client can drain.
CREATE FUNCTION public.close_cup_season(p_tournament_id uuid,p_season_number integer)
RETURNS public.tournament_seasons LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result public.tournament_seasons;
BEGIN
  PERFORM pg_advisory_xact_lock(120,113);
  PERFORM 1 FROM public.tournaments WHERE id=p_tournament_id AND season=p_season_number FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current season changed'; END IF;
  UPDATE public.tournament_seasons SET status='finished', finished_at=now(),updated_at=now(),
    season_scoring_mode=(SELECT scoring_mode FROM public.tournaments WHERE id=p_tournament_id)
    WHERE tournament_id=p_tournament_id AND season_number=p_season_number AND status='ongoing'
    RETURNING * INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION 'Season is no longer ongoing'; END IF;
  UPDATE public.tournaments SET status='finished' WHERE id=p_tournament_id;
  RETURN result;
END $$;

CREATE FUNCTION public.open_tournament_season(p_tournament_id uuid,p_season_number integer,p_archive jsonb,p_planned_start timestamptz)
RETURNS public.tournament_seasons LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.tournaments; result public.tournament_seasons;
BEGIN
  PERFORM pg_advisory_xact_lock(120,113);
  SELECT * INTO t FROM public.tournaments WHERE id=p_tournament_id AND season=p_season_number AND status='finished' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Current season changed'; END IF;
  UPDATE public.tournament_seasons SET fixtures_snapshot_json=COALESCE(fixtures_snapshot_json,p_archive)
    WHERE tournament_id=t.id AND season_number=t.season AND status='finished';
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a finished season'; END IF;

  -- Clear only the live roster projection while the old season is closed.
  -- Its roster, match sides, slots and results remain untouched.
  PERFORM set_config('ht120.membership_write','true',true);
  PERFORM set_config('ht120.defer_valid_users_refresh','true',true);
  UPDATE public.teams SET active=false,reserve_active=NOT COALESCE(is_placeholder,false),
    actively_waiting=false,lobby_status='hanging_around',reserve_joined_at=NULL,
    pending_entry_round_id=NULL,replacement_for_team_id=NULL
    WHERE tournament_id=t.id AND (active OR reserve_active);
  PERFORM set_config('ht120.defer_valid_users_refresh','false',true);
  PERFORM set_config('ht120.membership_write','false',true);

  INSERT INTO public.tournament_seasons(tournament_id,season_number,status,planned_start_slot,season_scoring_mode)
    VALUES(t.id,t.season+1,'planned',p_planned_start,t.scoring_mode) RETURNING * INTO result;
  UPDATE public.tournaments SET season=t.season+1,valid_users=0,
    status=CASE WHEN t.is_test OR t.registration_type='sandbox' THEN 'waiting' ELSE 'planning' END,
    schedule_start_slot=p_planned_start,schedule_locked_at=NULL,registration_closed_at=NULL,schedule_generated_at=NULL
    WHERE id=t.id;
  RETURN result;
END $$;

CREATE FUNCTION public.season_report_source(p_tournament_id uuid,p_season_number integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object(
    'scoringMode',COALESCE(s.season_scoring_mode,t.scoring_mode),
    'teams',COALESCE((SELECT jsonb_agg(f.identity_json || jsonb_build_object('active',f.registered)
      ORDER BY f.team_id) FROM (
        SELECT p.team_id,p.identity_json,p.registered FROM public.season_participants p WHERE p.season_id=s.id
        UNION ALL
        -- A one-round guest can play without ever occupying a roster place.
        SELECT m.id,public.season_identity(m),false FROM public.teams m
        WHERE m.tournament_id=t.id AND NOT EXISTS (
          SELECT 1 FROM public.season_participants p WHERE p.season_id=s.id AND p.team_id=m.id
        ) AND m.id IN (
          SELECT unnest(ARRAY[g.home_team_id,g.away_team_id,g.reserve_team_id])
          FROM public.rounds r JOIN public.matches g ON g.round_id=r.id
          WHERE r.tournament_id=t.id AND r.season_number=s.season_number
        )
      ) f),'[]'),
    'rounds',COALESCE((SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object(
      'round_participants',COALESCE((SELECT jsonb_agg(jsonb_build_object('team_id',rp.team_id,'participation',rp.participation))
        FROM public.round_participants rp WHERE rp.round_id=r.id),'[]'),
      'matches',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.matches m WHERE m.round_id=r.id),'[]')
    ) ORDER BY r.round_number) FROM public.rounds r WHERE r.tournament_id=t.id AND r.season_number=s.season_number),'[]'),
    'slots',COALESCE((SELECT jsonb_agg(sl ORDER BY sl.slot_index) FROM public.tournament_season_slots sl WHERE sl.tournament_season_id=s.id),'[]'),
    'assignments',COALESCE((SELECT jsonb_agg(a) FROM public.tournament_season_slot_assignments a
      JOIN public.tournament_season_slots sl ON sl.id=a.tournament_season_slot_id WHERE sl.tournament_season_id=s.id),'[]')
  ) FROM public.tournament_seasons s JOIN public.tournaments t ON t.id=s.tournament_id
  WHERE s.tournament_id=p_tournament_id AND s.season_number=p_season_number AND s.status='finished'
$$;

CREATE FUNCTION public.save_season_report(p_tournament_id uuid,p_season_number integer,p_snapshot jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE sid uuid;
BEGIN
  UPDATE public.tournament_seasons SET snapshot_json=p_snapshot,updated_at=now()
    WHERE tournament_id=p_tournament_id AND season_number=p_season_number AND status='finished' RETURNING id INTO sid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a finished season'; END IF;
  IF p_snapshot IS NULL THEN
    DELETE FROM public.tournament_announcement_dismissals WHERE tournament_id=p_tournament_id
      AND notice_key IN ('history-report-dismissed:'||sid,'history-report-viewed:'||sid);
  END IF;
END $$;

CREATE FUNCTION public.cup_team_has_commitment(p_tournament_id uuid,p_team_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.tournaments t JOIN public.rounds r
   ON r.tournament_id=t.id AND r.season_number=t.season JOIN public.matches m ON m.round_id=r.id
   WHERE t.id=p_tournament_id AND p_team_id IN (m.home_team_id,m.away_team_id) AND NOT m.completed)
 OR EXISTS(SELECT 1 FROM public.tournaments t JOIN public.tournament_seasons s
   ON s.tournament_id=t.id AND s.season_number=t.season JOIN public.tournament_season_slots sl ON sl.tournament_season_id=s.id
   WHERE t.id=p_tournament_id AND sl.current_team_id=p_team_id)
$$;
REVOKE ALL ON FUNCTION public.cup_team_has_commitment(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.cup_team_has_commitment(uuid,uuid) TO service_role;

-- Private service reads can use the verified manager's credentials without
-- copying them to each membership. Only legacy rows may need their old pair.
CREATE VIEW public.cup_team_access WITH (security_invoker=true) AS
SELECT m.id,m.tournament_id,m.ht_team_id,m.name,m.active,m.reserve_active,m.is_placeholder,
  m.hattrick_user_id,m.league_id,m.country_id,m.country_name,m.team_rank,m.power_rating,
  m.reserve_joined_at,m.reserve_origin,m.pending_entry_round_id,m.actively_waiting,m.lobby_status,
  m.manager_name,m.joined_via_oauth,m.logo_url,m.league_level,m.gender_id,
  COALESCE(p.oauth_token,m.oauth_token) AS oauth_token,
  COALESCE(p.oauth_token_secret,m.oauth_token_secret) AS oauth_token_secret
FROM public.teams m LEFT JOIN public.cup_clubs c ON c.ht_team_id=m.club_id
LEFT JOIN public.profiles p ON m.joined_via_oauth AND p.hattrick_user_id=m.hattrick_user_id
 AND (c.manager_id=p.hattrick_user_id OR (c.ht_team_id IS NOT NULL AND c.manager_id IS NULL
    AND p.teams_json::jsonb @> jsonb_build_array(jsonb_build_object('teamId',m.ht_team_id))))
 AND NULLIF(p.oauth_token,'') IS NOT NULL AND NULLIF(p.oauth_token_secret,'') IS NOT NULL;
REVOKE ALL ON public.cup_team_access FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.cup_team_access TO service_role;

DO $$
DECLARE body text; guard text:='OR NULLIF(candidate.oauth_token,'''') IS NULL OR NULLIF(candidate.oauth_token_secret,'''') IS NULL';
BEGIN
  body:=pg_get_functiondef('public.waiting_team_admission_error(uuid,uuid,uuid[],uuid[])'::regprocedure);
  IF strpos(body,guard)=0 THEN RAISE EXCEPTION 'Unexpected admission function. Inspect before migrating'; END IF;
  EXECUTE replace(body,guard,'OR NOT EXISTS (SELECT 1 FROM public.cup_team_access ca WHERE ca.id=candidate.id
    AND NULLIF(ca.oauth_token,'''') IS NOT NULL AND NULLIF(ca.oauth_token_secret,'''') IS NOT NULL)');
END $$;

-- Only the server supplies verified CHPP fields. Keep roster, capacity and
-- season checks under the same lock as publication and scheduled admission.
CREATE FUNCTION public.join_cup_season(p_tournament_id uuid,p_season_number integer,p_values jsonb,p_skip_membership boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.tournaments; m public.teams; candidate public.teams; scheduled boolean;
  wait_for_place boolean; saved uuid; club_owner bigint;
BEGIN
  SELECT * INTO candidate FROM jsonb_populate_record(NULL::public.teams,p_values);
  IF COALESCE(candidate.ht_team_id,0)<=0 OR COALESCE(candidate.hattrick_user_id,0)<=0
    OR NULLIF(candidate.name,'') IS NULL THEN RAISE EXCEPTION 'Verified club required'; END IF;
  PERFORM pg_advisory_xact_lock(120,113);
  SELECT * INTO t FROM public.tournaments WHERE id=p_tournament_id AND season=p_season_number FOR UPDATE;
  IF NOT FOUND OR t.registration_closed_at IS NOT NULL OR t.status IN ('finished','stopped','archived')
    OR t.is_archived OR t.is_test OR t.registration_type='sandbox' THEN
    RAISE EXCEPTION 'Registration is closed or the season changed'; END IF;
  -- A newly created cup may have no season row until its first schedule.
  IF t.season=1 AND t.status IN ('planning','recruiting','open','waiting') THEN
    INSERT INTO public.tournament_seasons(tournament_id,season_number,status,season_scoring_mode)
      VALUES(t.id,1,'planned',t.scoring_mode) ON CONFLICT(tournament_id,season_number) DO NOTHING;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tournament_seasons WHERE tournament_id=t.id AND season_number=t.season AND status<>'finished')
    THEN RAISE EXCEPTION 'Current season unavailable'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE hattrick_user_id=candidate.hattrick_user_id
    AND NULLIF(oauth_token,'') IS NOT NULL AND NULLIF(oauth_token_secret,'') IS NOT NULL)
    THEN RAISE EXCEPTION 'Reconnect your Hattrick account'; END IF;
  SELECT manager_id INTO club_owner FROM public.cup_clubs WHERE ht_team_id=candidate.ht_team_id;
  IF club_owner IS NOT NULL AND club_owner<>candidate.hattrick_user_id THEN
    RAISE EXCEPTION 'Club ownership needs verification'; END IF;
  SELECT * INTO m FROM public.teams WHERE tournament_id=t.id AND club_id=candidate.ht_team_id FOR UPDATE;
  IF m.joined_via_oauth AND m.hattrick_user_id IS DISTINCT FROM candidate.hattrick_user_id THEN
    RAISE EXCEPTION 'Club ownership changed'; END IF;
  IF m.hattrick_user_id=candidate.hattrick_user_id AND m.joined_via_oauth AND (m.active OR m.actively_waiting) THEN
    RETURN jsonb_build_object('id',m.id,'waiting',m.actively_waiting);
  END IF;
  scheduled:=t.schedule_generated_at IS NOT NULL OR EXISTS(
    SELECT 1 FROM public.rounds WHERE tournament_id=t.id AND season_number=t.season);
  IF scheduled AND t.schedule_mode='length' AND (t.status<>'active' OR NOT EXISTS(
    SELECT 1 FROM public.rounds r WHERE r.tournament_id=t.id AND r.season_number=t.season
      AND r.phase='regular' AND r.phase_status='pending' AND NOT r.is_unscored)) THEN
    RAISE EXCEPTION 'No upcoming regular round'; END IF;
  wait_for_place:=scheduled OR (COALESCE(t.max_teams,0)>0 AND
    (SELECT count(*) FROM public.teams WHERE tournament_id=t.id AND active AND NOT COALESCE(is_placeholder,false))>=t.max_teams);
  IF COALESCE(m.active,false) THEN wait_for_place:=false; END IF;
  IF NOT p_skip_membership AND EXISTS (
    SELECT 1 FROM public.teams other JOIN public.tournaments ot ON ot.id=other.tournament_id
      WHERE other.club_id=candidate.ht_team_id AND other.tournament_id<>t.id AND other.active
      AND public.tournament_is_exclusive(ot.status,ot.is_test,ot.registration_type)
  ) THEN RAISE EXCEPTION 'This club is committed to another tournament'; END IF;
  -- The waiting guard must be able to resolve this manager during the write.
  INSERT INTO public.cup_clubs(ht_team_id,manager_id,name)
    VALUES(candidate.ht_team_id,candidate.hattrick_user_id,candidate.name)
    ON CONFLICT(ht_team_id) DO UPDATE SET manager_id=excluded.manager_id,name=excluded.name
    WHERE cup_clubs.manager_id IS NULL OR cup_clubs.manager_id=excluded.manager_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Club ownership changed'; END IF;
  saved:=public.save_verified_tournament_registration(
    (p_values - ARRAY['oauth_token','oauth_token_secret','replacement_for_team_id','reserve_origin']) ||
    jsonb_build_object('tournament_id',t.id,'active',NOT wait_for_place,'reserve_active',wait_for_place,
      'joined_via_oauth',true,'actively_waiting',wait_for_place,
      'reserve_joined_at',CASE WHEN wait_for_place THEN now() END),
    m.id,p_skip_membership);
  IF saved IS NULL THEN RAISE EXCEPTION 'Registration was not saved'; END IF;
  RETURN jsonb_build_object('id',saved,'waiting',wait_for_place);
END $$;

CREATE FUNCTION public.set_season_lobby_status(p_tournament_id uuid,p_season_number integer,
  p_team_id uuid,p_status text,p_manager_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(120,113);
  PERFORM 1 FROM public.tournaments WHERE id=p_tournament_id AND season=p_season_number FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Season changed'; END IF;
  IF p_manager_id IS NOT NULL AND p_status='ready_to_join' THEN
    RAISE EXCEPTION 'Use Join to enter this season'; END IF;
  RETURN public.change_tournament_lobby_status(p_tournament_id,p_team_id,p_status,p_manager_id);
END $$;
REVOKE ALL ON FUNCTION public.set_season_lobby_status(uuid,integer,uuid,text,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_season_lobby_status(uuid,integer,uuid,text,bigint) TO service_role;

CREATE FUNCTION public.leave_cup_or_season(p_tournament_id uuid,p_season_number integer,p_team_id uuid,p_manager_id bigint,p_leave_cup boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.tournaments; m public.teams;
BEGIN
  PERFORM pg_advisory_xact_lock(120,113);
  SELECT * INTO t FROM public.tournaments WHERE id=p_tournament_id AND season=p_season_number FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Season changed'; END IF;
  SELECT * INTO m FROM public.teams WHERE id=p_team_id AND tournament_id=t.id AND hattrick_user_id=p_manager_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Membership unavailable' USING ERRCODE='42501'; END IF;
  IF m.active AND (t.registration_closed_at IS NOT NULL OR t.status IN ('stopped','finished','archived')
    OR t.schedule_generated_at IS NOT NULL OR EXISTS(SELECT 1 FROM public.rounds WHERE tournament_id=t.id AND season_number=t.season))
    THEN RAISE EXCEPTION 'Use the scheduled departure action'; END IF;
  IF NOT m.active AND NOT m.reserve_active THEN RAISE EXCEPTION 'Membership changed'; END IF;
  PERFORM set_config('ht120.membership_write','true',true);
  UPDATE public.teams SET active=false,reserve_active=NOT p_leave_cup,actively_waiting=false,
    lobby_status='hanging_around',reserve_joined_at=NULL,pending_entry_round_id=NULL WHERE id=m.id;
  PERFORM set_config('ht120.membership_write','false',true);
  IF m.active AND EXISTS (SELECT 1 FROM public.teams WHERE tournament_id=t.id AND actively_waiting) THEN
    PERFORM public.process_ready_waiting_teams(t.id);
  END IF;
  RETURN m.id;
END $$;

REVOKE ALL ON FUNCTION public.link_cup_club(),public.season_identity(public.teams),
  public.record_season_participation(),public.initial_season_roster(),public.record_round_guest() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.close_cup_season(uuid,integer),public.open_tournament_season(uuid,integer,jsonb,timestamptz),
  public.season_report_source(uuid,integer),public.save_season_report(uuid,integer,jsonb),
  public.join_cup_season(uuid,integer,jsonb,boolean),public.leave_cup_or_season(uuid,integer,uuid,bigint,boolean)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.close_cup_season(uuid,integer),public.open_tournament_season(uuid,integer,jsonb,timestamptz),
  public.season_report_source(uuid,integer),public.save_season_report(uuid,integer,jsonb),
  public.join_cup_season(uuid,integer,jsonb,boolean),public.leave_cup_or_season(uuid,integer,uuid,bigint,boolean)
  TO service_role;
COMMIT;

-- applied!