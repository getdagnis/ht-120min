-- Contract only after the new API is serving all requests. Never edit 174.
BEGIN;
DROP FUNCTION IF EXISTS public.start_tournament_season_with_commitment(uuid,integer,text,jsonb,timestamptz);
DROP FUNCTION IF EXISTS public.start_tournament_season_with_commitment_before_137(uuid,integer,text,jsonb,timestamptz);
DROP FUNCTION IF EXISTS public.start_tournament_season(uuid,integer,text,jsonb,timestamptz);
DROP FUNCTION public.finish_tournament_season(uuid,integer,boolean);
DROP FUNCTION IF EXISTS public.request_next_round_tournament_join(uuid,jsonb);
ALTER TABLE public.tournament_seasons DROP COLUMN results_incomplete;

-- Keep the site's installed admission, slot, and override checks intact.
-- Remove only the obsolete marker references. Abort on unrecognized SQL.
DO $$
DECLARE f record; body text;
BEGIN
  FOR f IN SELECT oid,proname FROM pg_proc WHERE pronamespace='public'::regnamespace
    AND prokind='f' AND prosrc ILIKE '%reapply_season_number%' LOOP
    body:=pg_get_functiondef(f.oid);
    IF f.proname IN ('enforce_tournament_membership','enforce_tournament_commitment','transition_tournament_publication') THEN
      body:=replace(body,'active=false,reapply_season_number=NULL',
        'active=false,reserve_active=true,actively_waiting=false,lobby_status=''hanging_around'',reserve_joined_at=NULL');
      body:=replace(body,'(tm.active OR tm.reapply_season_number IS NOT NULL)','tm.active');
    END IF;
    body:=replace(body,'''reapply_season_number'',','');
    body:=replace(body,' OR v_team.reapply_season_number IS NOT NULL','');
    body:=regexp_replace(body,',[[:space:]]*reapply_season_number[[:space:]]*=[[:space:]]*NULL','','gi');
    IF body ILIKE '%reapply_season_number,%' AND body ILIKE '%sandbox%' THEN
      body:=regexp_replace(body,'reapply_season_number,[[:space:]]*is_placeholder','is_placeholder','gi');
      body:=regexp_replace(body,'FALSE,[[:space:]]*NULL,[[:space:]]*NULL,[[:space:]]*FALSE[[:space:]]*\);',
        'FALSE, NULL, FALSE);','gi');
    END IF;
    IF body ILIKE '%reapply_season_number%' THEN RAISE EXCEPTION 'Review legacy function % before cutover',f.proname; END IF;
    EXECUTE body;
  END LOOP;
  IF to_regprocedure('public.lock_tournament_membership()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS serialize_team_membership ON public.teams;
    CREATE TRIGGER serialize_team_membership BEFORE DELETE OR INSERT OR UPDATE OF
      active,reserve_active,ht_team_id,tournament_id,country_id,hattrick_user_id,is_placeholder
      ON public.teams FOR EACH STATEMENT EXECUTE FUNCTION public.lock_tournament_membership();
  END IF;
END $$;

-- Existing suggestions still represent members. Respect any explicit departure.
SELECT set_config('ht120.membership_write','true',true);
UPDATE public.teams m SET reserve_active=true,lobby_status='hanging_around',actively_waiting=false
FROM public.tournaments t WHERE t.id=m.tournament_id AND m.reapply_season_number=t.season
  AND NOT m.active AND NOT m.reserve_active AND NOT COALESCE(m.is_placeholder,false);
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE public.teams DROP COLUMN reapply_season_number;
COMMIT;

-- applied!