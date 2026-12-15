BEGIN;

ALTER TABLE public.tournament_seasons
  ADD COLUMN results_incomplete boolean NOT NULL DEFAULT false;

CREATE FUNCTION public.finish_tournament_season(
  p_tournament_id uuid,
  p_season_number integer,
  p_allow_incomplete boolean DEFAULT false
)
RETURNS public.tournament_seasons
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  tournament_row public.tournaments%ROWTYPE;
  season_row public.tournament_seasons%ROWTYPE;
  incomplete boolean := false;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(120,113);

  IF p_tournament_id IS NULL OR p_season_number IS NULL OR p_season_number < 1 THEN
    RAISE EXCEPTION 'Invalid season closure request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO tournament_row FROM public.tournaments
    WHERE id = p_tournament_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament not found' USING ERRCODE = 'P0002';
  END IF;
  IF tournament_row.season IS DISTINCT FROM p_season_number THEN
    RAISE EXCEPTION 'The current season changed. Refresh and try again.' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO season_row FROM public.tournament_seasons
    WHERE tournament_id = p_tournament_id AND season_number = p_season_number FOR UPDATE;
  IF NOT FOUND OR season_row.status IS DISTINCT FROM 'ongoing' OR tournament_row.status = 'finished' THEN
    RAISE EXCEPTION 'This season is no longer open for closure.' USING ERRCODE = '55000';
  END IF;

  IF tournament_row.schedule_mode = 'length' THEN
    PERFORM 1 FROM public.rounds r
      WHERE r.tournament_id = p_tournament_id AND r.season_number = p_season_number
      ORDER BY r.id FOR UPDATE;
    PERFORM 1 FROM public.matches m
      JOIN public.rounds r ON r.id = m.round_id
      WHERE r.tournament_id = p_tournament_id AND r.season_number = p_season_number
      ORDER BY m.id FOR UPDATE OF m;

    IF EXISTS (
      SELECT 1 FROM public.rounds r WHERE r.tournament_id = p_tournament_id
        AND r.season_number = p_season_number AND r.phase = 'postseason'
    ) AND (
      season_row.champion_team_id IS NULL OR EXISTS (
        SELECT 1 FROM public.rounds r WHERE r.tournament_id = p_tournament_id
          AND r.season_number = p_season_number AND r.phase = 'postseason'
          AND NOT COALESCE(r.is_unscored, false) AND r.phase_status IS DISTINCT FROM 'completed'
      )
    ) THEN
      RAISE EXCEPTION 'Resolve the championship before finishing the season.' USING ERRCODE = '55000';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.rounds r WHERE r.tournament_id = p_tournament_id
        AND r.season_number = p_season_number AND NOT COALESCE(r.is_unscored, false)
        AND r.phase_status IS DISTINCT FROM 'completed'
    ) OR EXISTS (
      SELECT 1 FROM public.matches m JOIN public.rounds r ON r.id = m.round_id
        WHERE r.tournament_id = p_tournament_id AND r.season_number = p_season_number
          AND NOT COALESCE(r.is_unscored, false)
          AND m.home_team_id IS NOT NULL AND m.away_team_id IS NOT NULL
          AND m.completed IS DISTINCT FROM true AND m.status IS DISTINCT FROM 'finished'
          AND (m.ht_match_id IS NOT NULL OR m.schedule_resolution IS DISTINCT FROM 'finalized_unplayed')
    ) INTO incomplete;

    IF incomplete AND p_allow_incomplete IS NOT TRUE THEN
      RAISE EXCEPTION 'Some rounds or results remain unresolved. Review them before finishing.' USING ERRCODE = '55000';
    END IF;
    IF incomplete AND (
      EXISTS (
        SELECT 1 FROM public.rounds r WHERE r.tournament_id = p_tournament_id
          AND r.season_number = p_season_number AND NOT COALESCE(r.is_unscored, false)
          AND (r.reserved_slot_date IS NULL OR r.reserved_slot_date > now())
      ) OR EXISTS (
        SELECT 1 FROM public.matches m JOIN public.rounds r ON r.id = m.round_id
          WHERE r.tournament_id = p_tournament_id AND r.season_number = p_season_number
            AND NOT COALESCE(r.is_unscored, false) AND (
              m.scheduled_for > now() OR m.chpp_match_date > now() OR
              (m.ht_match_id IS NOT NULL AND m.completed IS DISTINCT FROM true
                AND m.status IS DISTINCT FROM 'finished'
                AND (GREATEST(m.chpp_match_date, m.scheduled_for) IS NULL OR
                  GREATEST(m.chpp_match_date, m.scheduled_for) > now() - interval '4 hours'))
            )
      )
    ) THEN
      RAISE EXCEPTION 'A round or fixture may still be upcoming or in progress.' USING ERRCODE = '55000';
    END IF;
  END IF;

  UPDATE public.tournament_seasons SET
    status = 'finished',
    finished_at = COALESCE(finished_at, now()),
    results_incomplete = incomplete,
    updated_at = now()
  WHERE id = season_row.id
  RETURNING * INTO season_row;
  UPDATE public.tournaments SET status = 'finished' WHERE id = p_tournament_id;
  RETURN season_row;
END $$;

REVOKE ALL ON FUNCTION public.finish_tournament_season(uuid, integer, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_tournament_season(uuid, integer, boolean)
  TO service_role;

COMMIT;

-- applied!