export interface SeasonClosureMatch {
  id: string;
  home_team_id: string | null;
  away_team_id: string | null;
  ht_match_id: number | null;
  completed: boolean | null;
  status: string | null;
  schedule_resolution: string | null;
  scheduled_for: string | null;
  chpp_match_date: string | null;
}

export interface SeasonClosureRound {
  id: string;
  round_number: number;
  phase: string;
  phase_status: string;
  is_unscored: boolean | null;
  reserved_slot_date: string | null;
  matches: SeasonClosureMatch[];
}

export interface SeasonClosureIssue {
  roundNumber: number;
  matchId: string | null;
  reason: 'round_unfinished' | 'result_missing' | 'unplayed';
}

const timestamp = (value: string | null) => value ? Date.parse(value) : NaN;

export function reviewSeasonClosure(
  rounds: SeasonClosureRound[],
  championTeamId: string | null,
  now: number,
) {
  const counted = rounds.filter((round) => !round.is_unscored);
  const hasPostseason = counted.some((round) => round.phase === 'postseason');
  const championshipBlocked = hasPostseason && (
    !championTeamId || counted.some((round) => round.phase === 'postseason' && round.phase_status !== 'completed')
  );
  const issues: SeasonClosureIssue[] = [];
  let futureOrLive = counted.some((round) => !Number.isFinite(timestamp(round.reserved_slot_date)) || timestamp(round.reserved_slot_date) > now);

  for (const round of counted) {
    if (round.phase_status !== 'completed') {
      issues.push({ roundNumber: round.round_number, matchId: null, reason: 'round_unfinished' });
    }
    for (const match of round.matches) {
      const scheduled = timestamp(match.scheduled_for);
      const confirmed = timestamp(match.chpp_match_date);
      if (scheduled > now || confirmed > now) futureOrLive = true;
      if (!match.home_team_id || !match.away_team_id || match.completed || match.status === 'finished' ||
        match.schedule_resolution === 'finalized_unplayed') continue;
      issues.push({
        roundNumber: round.round_number,
        matchId: match.id,
        reason: match.ht_match_id ? 'result_missing' : 'unplayed',
      });
      const kickoff = Math.max(Number.isFinite(confirmed) ? confirmed : -Infinity,
        Number.isFinite(scheduled) ? scheduled : -Infinity);
      if (match.ht_match_id &&
        (!Number.isFinite(kickoff) || kickoff > now - 4 * 60 * 60 * 1000)) futureOrLive = true;
    }
  }

  return {
    issues,
    canFinishNormally: issues.length === 0 && !championshipBlocked,
    canFinishIncomplete: issues.length > 0 && !championshipBlocked && !futureOrLive,
    championshipBlocked,
    futureOrLive,
  };
}
