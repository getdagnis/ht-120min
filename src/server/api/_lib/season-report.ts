import { buildSeasonHistorySnapshot, type SeasonHistoryMatch } from '../../../utils/season-history.js';
import { buildSeasonFixturesSnapshot } from '../../../utils/season-fixtures.js';
import type { Team, SeasonSlot, SeasonSlotAssignment } from '../../../utils/standings.js';

type ArchiveRound = Parameters<typeof buildSeasonFixturesSnapshot>[1][number];
type SourceMatch = Omit<ArchiveRound['matches'][number], 'home_team' | 'away_team' | 'match_date'> &
  SeasonHistoryMatch & { reserve_team_id?: string | null; reserve_replaces_team_id?: string | null };

export interface SeasonSource {
  scheduleMode?: string;
  teams: Team[];
  rounds: Array<Omit<ArchiveRound, 'matches'> & { matches: SourceMatch[] }>;
  slots: SeasonSlot[];
  assignments: SeasonSlotAssignment[];
  scoringMode: Parameters<typeof buildSeasonHistorySnapshot>[2];
}

// The source contains only this season's roster and fixture participants.
// Never look up an old result through today's Active/Lobby lists.
function withParticipants(source: SeasonSource) {
  const identities = new Map(source.teams.map(team => [team.id, team]));
  return source.rounds.map(round => ({
    ...round,
    matches: round.matches.map(match => {
      const participant = (id: string | null) => {
        if (!id) return null;
        const actual = match.reserve_replaces_team_id === id && match.reserve_team_id || id;
        const team = identities.get(actual);
        return team?.ht_team_id != null ? { ...team, ht_team_id: team.ht_team_id } : null;
      };
      return { ...match, home_team: participant(match.home_team_id), away_team: participant(match.away_team_id),
        match_date: match.chpp_match_date || match.scheduled_for ? new Date((match.chpp_match_date || match.scheduled_for)!) : null };
    }),
  }));
}

export function archiveSeason(number: number, source: SeasonSource) {
  return buildSeasonFixturesSnapshot(number, withParticipants(source));
}

export function generateSeasonReport(source: SeasonSource) {
  const matches = withParticipants(source)
    .filter(round => round.phase !== 'postseason' && !round.is_unscored)
    .flatMap(round => round.matches.map(match => ({
      ...match, roundNumber: round.round_number, scheduledFor: match.chpp_match_date || match.scheduled_for,
      homeTeamName: match.home_team?.name, awayTeamName: match.away_team?.name,
    })));
  return buildSeasonHistorySnapshot(source.teams, matches, source.scoringMode, source.scheduleMode === 'length' ? [] : source.slots, source.assignments);
}
