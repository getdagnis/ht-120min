import { getFixtureWeekendFlag } from '../_lib/fixture-challenge.js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { hasSuperAdminBypassCookie } from '../_lib/superadmin-bypass.js';
import { isForgeAdminRequest } from '../_lib/forge-session.js';
import { getServiceSupabase } from '../_lib/supabase.js';
import { prepareDueLengthScheduleRounds } from '../_lib/length-schedule-service.js';
import { isForgeEnabled } from '../../forge-availability.js';
import { compareTournamentListing } from '../../../utils/tournament-collections.js';
import { getMatchDateForRound } from '../../../utils/match-schedule.js';
import { getRoundDisplayLabel } from '../../../../shared/round-display.js';
import {
  acceptChppChallengeDirect,
  parseChppChallengeOffers,
  parseChppOutgoingChallenges,
  sendChppChallengeDirect,
  viewChppChallenges,
  withdrawChppChallengeDirect,
} from '../_lib/chpp-challenges.js';
import {
  fetchManagerTeamsFromChpp,
  getManagerChppCredentials,
  type ManagerChppCredentials,
} from '../_lib/matchmaker.js';
import { resolveChallengeManagementStatus } from '../_lib/fixture-challenge.js';
import {
  findExactPendingIncomingChallenge,
  findExactPendingOutgoingChallenge,
  hasExactAgreedChallenge,
  isForgeFixtureAlreadyBooked,
  isForgeFixtureMisarranged,
  resolveForgeFixtureActionTarget,
  resolveForgeTeamActions,
  prepareForgeTournamentRoundsIndependently,
  selectCurrentForgeRound,
  type ForgeFixtureRecord,
  type ForgeFixtureTeam,
  type ForgeMatchSide,
  type ForgeTeamChallengeInspection,
} from '../_lib/forge-matches.js';
import { bookingWorkerMode, chooseWorkerFixture, hasRealBookingConfirmation, isAmbiguousChallengeFailure, isWorkerTournamentId, REAL_BOOKING_CONFIRMATION, validFixtureIds, workerInitialAction } from '../_lib/auto-booking-worker.js';
import {
  internationalBookingOpensAt,
  nextAutoBookingAttemptAt,
  shouldWaitForInternationalBookingWindow,
} from '../_lib/auto-booking-schedule.js';

type ForgeTournamentRow = {
  id: string;
  name: string;
  slug: string | null;
  season: number | null;
  status: string | null;
  is_archived: boolean | null;
  is_test: boolean | null;
  scoring_mode: string | null;
  created_at?: string;
  schedule_start_slot?: string | null;
  registration_closed_at?: string | null;
};

type ForgeTeamRow = {
  id: string;
  name: string;
  country_id: number | null;
  country_name: string | null;
  manager_name: string | null;
  hattrick_user_id: number | null;
  ht_team_id: number | null;
  active: boolean | null;
  is_placeholder: boolean | null;
  oauth_scope: string | null;
  can_manage_challenges: boolean | null;
};

type ForgeMatchRow = {
  schedule_slot_type: string | null;
  round: { round_source: string; round_participants: Array<{ team_id: string }> } | null;
  id: string;
  round_id: string;
  home_team_id: string | null;
  away_team_id: string | null;
  home_slot_id: string | null;
  away_slot_id: string | null;
  home_slot_assignment_id: string | null;
  away_slot_assignment_id: string | null;
  status: string | null;
  completed: boolean | null;
  ht_match_id: number | null;
  scheduled_for: string | null;
  home_team: ForgeTeamRow | ForgeTeamRow[] | null;
  away_team: ForgeTeamRow | ForgeTeamRow[] | null;
};

type ForgeRoundRow = {
  id: string;
  tournament_id: string;
  created_at: string;
  season_number: number;
  round_number: number;
  round_source?: string | null;
  is_unscored?: boolean;
  reserved_slot_kind?: string | null;
  reserved_slot_date?: string | null;
  phase: 'regular' | 'postseason';
  phase_status: 'pending' | 'materialized' | 'completed';
  matches?: Array<{
    completed: boolean | null;
    status?: string | null;
    ht_match_id?: number | null;
    scheduled_for?: string | null;
  }> | null;
};

type ForgeProfileRow = {
  hattrick_user_id: number;
  oauth_scope?: string | null;
  teams_json?: unknown;
};

type SavedFlags = { home: number[]; away: number[]; fetchedAt: string };
type LatestRating = { score: number; grade: string; matchId: string; htMatchId: number | null; matchDate: string | null };

function savedFlagsByTeam(profiles: ForgeProfileRow[]) {
  const flags = new Map<string, SavedFlags>();
  for (const profile of profiles) {
    if (!Array.isArray(profile.teams_json)) continue;
    for (const entry of profile.teams_json) {
      if (!entry || typeof entry !== 'object') continue;
      const team = entry as Record<string, unknown>;
      const teamId = Number(team.teamId);
      if (!Number.isSafeInteger(teamId) || teamId <= 0 || typeof team.flagsFetchedAt !== 'string') continue;
      const ids = (value: unknown) => Array.isArray(value)
        ? value.filter((id): id is number => Number.isSafeInteger(id) && id > 0)
        : [];
      flags.set(`${profile.hattrick_user_id}:${teamId}`, {
        home: ids(team.homeFlagLeagueIds),
        away: ids(team.awayFlagLeagueIds),
        fetchedAt: team.flagsFetchedAt,
      });
    }
  }
  return flags;
}

async function loadLatestRatings(
  supabase: ReturnType<typeof getServiceSupabase>,
  teamIds: string[],
) {
  const latest = new Map<string, LatestRating>();
  if (!teamIds.length) return latest;
  const ratings: Array<{ team_id: string; score: number; grade: string; match_id: string }> = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.from('match_120m_ratings')
      .select('team_id, score, grade, match_id')
      .in('team_id', teamIds)
      .order('match_id', { ascending: true })
      .order('team_id', { ascending: true })
      .range(offset, offset + 499);
    if (error) throw error;
    ratings.push(...(data || []));
    if (!data || data.length < 500) break;
  }
  const matchIds = [...new Set(ratings.map((rating) => rating.match_id))];
  const ratingsByMatch = new Map<string, typeof ratings>();
  for (const rating of ratings) {
    const group = ratingsByMatch.get(rating.match_id) || [];
    group.push(rating);
    ratingsByMatch.set(rating.match_id, group);
  }
  for (let offset = 0; offset < matchIds.length; offset += 200) {
    const { data, error } = await supabase.from('matches')
      .select('id, ht_match_id, chpp_match_date, scheduled_for')
      .in('id', matchIds.slice(offset, offset + 200));
    if (error) throw error;
    for (const match of data || []) {
      const matchDate = match.chpp_match_date || match.scheduled_for || null;
      for (const rating of ratingsByMatch.get(match.id) || []) {
        const previous = latest.get(rating.team_id);
        if (previous && (previous.matchDate || '') > (matchDate || '')) continue;
        if (previous && previous.matchDate === matchDate && previous.matchId >= match.id) continue;
        latest.set(rating.team_id, {
          score: rating.score,
          grade: rating.grade,
          matchId: match.id,
          htMatchId: match.ht_match_id,
          matchDate,
        });
      }
    }
  }
  return latest;
}

type ForgeTournamentOverviewTeamRow = {
  id: string;
  tournament_id: string;
  name: string;
  ht_team_id: number | null;
  manager_name: string | null;
  hattrick_user_id: number | null;
  country_name: string | null;
  active: boolean | null;
  reserve_active: boolean | null;
  is_placeholder: boolean | null;
};

type ForgeOverviewProfileRow = {
  hattrick_user_id: number;
  manager_name: string | null;
  country_name: string | null;
  last_seen_at: string | null;
};

type ForgeOverviewMatchRow = {
  id: string;
  round_id: string;
  status: string | null;
  completed: boolean | null;
  ht_match_id: number | null;
  scheduled_for: string | null;
  chpp_match_date: string | null;
  schedule_slot_type: string | null;
  home_team_id: string | null;
  away_team_id: string | null;
  home_team: { country_name: string | null } | Array<{ country_name: string | null }> | null;
};

type ForgeAutoArrangePreferenceRow = {
  tournament_id: string;
  season_number: number;
  team_id: string;
  hattrick_user_id: number;
  enabled: boolean;
};

type ForgeTournamentOverviewTeam = {
  id: string;
  name: string;
  htTeamId: number | null;
  managerName: string | null;
  managerCountryName: string | null;
  managerLastSeenAt: string | null;
  autoArrangeEnabled: boolean;
};

type ChallengeSnapshot = {
  inspection: ForgeTeamChallengeInspection;
  challengeManagement: 'enabled' | 'reauthorization_required' | 'unknown';
  credentials: ManagerChppCredentials | null;
  ownershipVerified: boolean;
};

type ManagerCache = {
  credentials: Map<number, Promise<ManagerChppCredentials | null>>;
  ownership: Map<number, Promise<Set<number> | null>>;
};

const TERMINAL_TOURNAMENT_STATUSES = new Set(['finished', 'archived', 'cancelled', 'disabled']);

function readString(value: unknown) {
  if (Array.isArray(value)) return String(value[0] ?? '').trim();
  return String(value ?? '').trim();
}

function relationOne<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] || null : value || null;
}

function isRelevantTournament(tournament: Pick<ForgeTournamentRow, 'status' | 'is_archived' | 'is_test'>) {
  return !tournament.is_test && !tournament.is_archived && !TERMINAL_TOURNAMENT_STATUSES.has(tournament.status || '');
}

function requireForgeAdmin(req: VercelRequest, res: VercelResponse) {
  if (!isForgeEnabled()) {
    res.status(404).json({ error: 'Not found.' });
    return false;
  }
  if (isForgeAdminRequest(req.headers.cookie) || hasSuperAdminBypassCookie(req.headers.cookie)) return true;
  res.status(401).json({ error: 'Forge authorization required.' });
  return false;
}

async function loadTournament(supabase: ReturnType<typeof getServiceSupabase>, tournamentId: string) {
  const { data, error } = await supabase
    .from('current_tournaments')
    .select('id, name, slug, season, status, is_archived, is_test, scoring_mode')
    .eq('id', tournamentId)
    .maybeSingle();
  if (error) throw error;
  const tournament = data as ForgeTournamentRow | null;
  if (!tournament || !isRelevantTournament(tournament)) return null;
  return tournament;
}

async function loadMaterializedRounds(
  supabase: ReturnType<typeof getServiceSupabase>,
  tournament: ForgeTournamentRow,
) {
  const { data, error } = await supabase
    .from('rounds')
    .select('id, tournament_id, created_at, season_number, round_number, round_source, is_unscored, reserved_slot_kind, reserved_slot_date, phase, phase_status, matches(id, completed, status, ht_match_id, scheduled_for)')
    .eq('tournament_id', tournament.id)
    .eq('season_number', tournament.season || 1)
    .eq('phase', 'regular')
    .in('phase_status', ['materialized', 'completed'])
    .order('round_number', { ascending: true });
  if (error) throw error;
  return (data || []) as ForgeRoundRow[];
}

function selectForgeRound(rounds: ForgeRoundRow[], roundNumber?: number | null) {
  if (roundNumber !== null && roundNumber !== undefined) {
    return rounds.find((round) => round.round_number === roundNumber) || null;
  }
  return selectCurrentForgeRound(rounds);
}

async function loadCurrentRound(
  supabase: ReturnType<typeof getServiceSupabase>,
  tournament: ForgeTournamentRow,
  roundNumber?: number | null,
) {
  return selectForgeRound(await loadMaterializedRounds(supabase, tournament), roundNumber);
}

async function loadTournamentOptions(supabase: ReturnType<typeof getServiceSupabase>) {
  const { data: tournamentRows, error: tournamentError } = await supabase
    .from('current_tournaments')
    .select('id, name, slug, season, status, is_archived, is_test, scoring_mode, created_at, schedule_start_slot, registration_closed_at')
    .order('name', { ascending: true });
  if (tournamentError) throw tournamentError;

  const tournaments = ((tournamentRows || []) as ForgeTournamentRow[]).filter(isRelevantTournament);
  if (tournaments.length === 0) return [];

  const tournamentIds = tournaments.map((tournament) => tournament.id);
  const seasonByTournament = new Map(tournaments.map((tournament) => [tournament.id, tournament.season || 1]));
  const { data: rounds, error: roundsError } = await supabase
    .from('rounds')
    .select('id, tournament_id, created_at, season_number, round_number, round_source, is_unscored, reserved_slot_kind, reserved_slot_date, phase, phase_status')
    .in('tournament_id', tournamentIds)
    .order('round_number', { ascending: true });
  if (roundsError) throw roundsError;

  const currentSeasonRounds = ((rounds || []) as ForgeRoundRow[])
    .filter((round) => seasonByTournament.get(round.tournament_id) === round.season_number);
  const roundIds = currentSeasonRounds.map((round) => round.id);
  const [matchesResult, teamsResult] = await Promise.all([
    roundIds.length > 0
      ? supabase.from('matches')
          .select('id, round_id, status, completed, ht_match_id, scheduled_for, chpp_match_date, schedule_slot_type, home_team_id, away_team_id, home_team:teams!matches_home_team_id_fkey(country_name)')
          .in('round_id', roundIds)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('current_teams')
      .select('id, tournament_id, name, ht_team_id, manager_name, hattrick_user_id, country_name, active, reserve_active, is_placeholder')
      .in('tournament_id', tournamentIds)
      .eq('active', true),
  ]);
  if (matchesResult.error) throw matchesResult.error;
  if (teamsResult.error) throw teamsResult.error;

  const matchRows = (matchesResult.data || []) as ForgeOverviewMatchRow[];
  const teamRows = ((teamsResult.data || []) as ForgeTournamentOverviewTeamRow[])
    .filter((team) => team.active === true && team.reserve_active !== true && !team.is_placeholder);
  const teamIds = teamRows.map((team) => team.id);
  const managerIds = [...new Set(teamRows
    .map((team) => team.hattrick_user_id)
    .filter((managerId): managerId is number => managerId !== null)
    .map(Number))];
  const seasonNumbers = [...new Set(tournaments.map((tournament) => tournament.season || 1))];
  const [profilesResult, preferencesResult] = await Promise.all([
    managerIds.length > 0
      ? supabase.from('profiles')
          .select('hattrick_user_id, manager_name, country_name, last_seen_at')
          .in('hattrick_user_id', managerIds)
      : Promise.resolve({ data: [], error: null }),
    teamIds.length > 0 && managerIds.length > 0
      ? supabase.from('tournament_team_auto_arrange_preferences')
          .select('tournament_id, season_number, team_id, hattrick_user_id, enabled')
          .in('tournament_id', tournamentIds)
          .in('season_number', seasonNumbers)
          .in('team_id', teamIds)
          .in('hattrick_user_id', managerIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (profilesResult.error) throw profilesResult.error;
  if (preferencesResult.error) throw preferencesResult.error;

  const profileByManager = new Map(
    ((profilesResult.data || []) as ForgeOverviewProfileRow[])
      .map((profile) => [Number(profile.hattrick_user_id), profile]),
  );
  const autoArrangeByTeamManager = new Map(
    ((preferencesResult.data || []) as ForgeAutoArrangePreferenceRow[]).map((preference) => [
      `${preference.tournament_id}:${preference.season_number}:${preference.team_id}:${Number(preference.hattrick_user_id)}`,
      preference.enabled,
    ]),
  );
  const teamsByTournament = new Map<string, ForgeTournamentOverviewTeam[]>();
  const tournamentById = new Map(tournaments.map((tournament) => [tournament.id, tournament]));
  const teamById = new Map(teamRows.map((team) => [team.id, team]));
  for (const team of teamRows) {
    const managerId = team.hattrick_user_id === null ? null : Number(team.hattrick_user_id);
    const profile = managerId === null ? null : profileByManager.get(managerId);
    const season = tournamentById.get(team.tournament_id)?.season || 1;
    const autoArrangeEnabled = managerId === null
      ? true
      : autoArrangeByTeamManager.get(`${team.tournament_id}:${season}:${team.id}:${managerId}`) ?? true;
    const tournamentTeams = teamsByTournament.get(team.tournament_id) || [];
    tournamentTeams.push({
      id: team.id,
      name: team.name,
      htTeamId: team.ht_team_id,
      managerName: profile?.manager_name || team.manager_name,
      managerCountryName: profile?.country_name || team.country_name,
      managerLastSeenAt: profile?.last_seen_at || null,
      autoArrangeEnabled,
    });
    teamsByTournament.set(team.tournament_id, tournamentTeams);
  }

  const matchesByRound = new Map<string, ForgeOverviewMatchRow[]>();
  for (const match of matchRows) {
    const roundMatches = matchesByRound.get(match.round_id) || [];
    roundMatches.push(match);
    matchesByRound.set(match.round_id, roundMatches);
  }

  const sortableOptions = tournaments.flatMap((tournament) => {
    const season = tournament.season || 1;
    const tournamentRounds = currentSeasonRounds
      .filter((candidate) => candidate.tournament_id === tournament.id && candidate.season_number === season)
      .map((candidate) => ({
        ...candidate,
        matches: (matchesByRound.get(candidate.id) || []).map((match) => ({
          completed: match.completed,
          status: match.status,
          ht_match_id: match.ht_match_id,
          scheduled_for: match.scheduled_for,
        })),
      }));
    const bookingRounds = tournamentRounds.filter(
      (candidate) => candidate.phase === 'regular' && candidate.phase_status === 'materialized',
    );
    const round = selectCurrentForgeRound(bookingRounds)
      || bookingRounds.find((candidate) => candidate.matches?.length);
    const roundMatches = round ? matchesByRound.get(round.id) || [] : [];
    if (!round || roundMatches.length === 0) return [];
    const fixtures = roundMatches.filter((match) => match.home_team_id && match.away_team_id);
    const isBooked = (match: ForgeOverviewMatchRow) => Boolean(match.ht_match_id)
      || match.completed === true
      || ['arranged', 'finished', 'ongoing'].includes(match.status || '');
    const isMisarranged = (match: ForgeOverviewMatchRow) => match.status === 'misarranged';
    const isAutoArrangeOff = (match: ForgeOverviewMatchRow) => [match.home_team_id, match.away_team_id]
      .some((teamId) => {
        if (!teamId) return false;
        const team = teamById.get(teamId);
        if (team?.hattrick_user_id == null) return false;
        return autoArrangeByTeamManager.get(`${tournament.id}:${season}:${teamId}:${Number(team.hattrick_user_id)}`) === false;
      });
    const bookedCount = fixtures.filter((match) => !isMisarranged(match) && isBooked(match)).length;
    const misarrangedCount = fixtures.filter(isMisarranged).length;
    const openFixtures = fixtures.filter((match) => !isBooked(match) && !isMisarranged(match));
    const pendingAutoArrangeOffCount = openFixtures.filter(isAutoArrangeOff).length;
    const readyToBookCount = openFixtures.length - pendingAutoArrangeOffCount;
    const roundDate = roundMatches
      .map((match) => match.scheduled_for)
      .filter((value): value is string => Boolean(value))
      .sort((left, right) => left.localeCompare(right))[0] || null;

    const countedRounds = tournamentRounds.filter(candidate => !candidate.is_unscored);
    const tournamentMatches = countedRounds.flatMap((candidate) => matchesByRound.get(candidate.id) || []);
    const completedRounds = countedRounds.filter((candidate) => {
      const matches = matchesByRound.get(candidate.id) || [];
      return matches.length > 0 && matches.every((match) => match.completed || match.status === 'misarranged');
    }).length;
    const sortedStartDate = countedRounds
      .flatMap((candidate) => (matchesByRound.get(candidate.id) || []).map((match) => getMatchDateForRound(
        candidate,
        {
          scheduled_for: match.scheduled_for,
          chpp_match_date: match.chpp_match_date,
          ht_match_id: match.ht_match_id,
          schedule_slot_type: match.schedule_slot_type,
        },
        relationOne(match.home_team)?.country_name,
      )))
      .sort((left, right) => left.getTime() - right.getTime())[0];
    const listingSummary = {
      id: tournament.id,
      slug: tournament.slug || '',
      name: tournament.name,
      created_at: tournament.created_at || '',
      season,
      status: tournament.status,
      registration_closed_at: tournament.registration_closed_at,
      rounds: countedRounds.map((candidate) => ({
        round_number: candidate.round_number,
        matches: matchesByRound.get(candidate.id) || [],
      })),
      totalRounds: countedRounds.length,
      completedRounds,
      totalMatches: tournamentMatches.length,
      completedMatches: tournamentMatches.filter((match) => match.completed || match.status === 'misarranged').length,
      teamCount: teamRows.filter((team) => team.tournament_id === tournament.id).length,
      startedAt: sortedStartDate || tournament.schedule_start_slot || tournament.created_at || null,
      plannedStartDate: tournament.schedule_start_slot,
    };
    const option = {
      id: tournament.id,
      name: tournament.name,
      slug: tournament.slug,
      season,
      status: tournament.status,
      currentRoundNumber: round?.round_number ?? null,
      currentRoundLabel: round ? getRoundDisplayLabel(round, tournamentRounds) : null,
      roundDate,
      matchCount: fixtures.length,
      bookedCount,
      misarrangedCount,
      pendingAutoArrangeOffCount,
      readyToBookCount,
      teams: teamsByTournament.get(tournament.id) || [],
    };
    return [{ option, listingSummary }];
  });

  return sortableOptions
    .sort((left, right) => compareTournamentListing(left.listingSummary, right.listingSummary))
    .map(({ option }) => option);
}

function toFixtureTeam(team: ForgeTeamRow | null): ForgeFixtureTeam | null {
  if (!team) return null;
  return {
    id: team.id,
    name: team.name,
    managerName: team.manager_name,
    managerHtId: team.hattrick_user_id,
    htTeamId: team.ht_team_id,
    active: team.active !== false,
    isPlaceholder: team.is_placeholder === true,
  };
}

function toFixture(match: ForgeMatchRow): ForgeFixtureRecord {
  const roster = new Set(match.round?.round_source === 'organizer' ? match.round.round_participants.map(row => row.team_id) : []);
  const side = (team: ForgeTeamRow | null) => {
    const value = toFixtureTeam(team);
    return value && roster.has(value.id) ? { ...value, active: true } : value;
  };
  return {
    id: match.id,
    roundId: match.round_id,
    status: match.status,
    completed: match.completed === true,
    home: side(relationOne(match.home_team)),
    away: side(relationOne(match.away_team)),
  };
}

function emptyFixtureTeam(fixtureId: string, side: ForgeMatchSide): ForgeFixtureTeam {
  return {
    id: `${fixtureId}-${side}`,
    name: 'BYE',
    managerName: null,
    managerHtId: null,
    htTeamId: null,
    active: false,
    isPlaceholder: true,
  };
}

function defaultInspection(reason: string, state: ForgeTeamChallengeInspection['state']): ForgeTeamChallengeInspection {
  return { state, reason, outgoing: [], incoming: [] };
}

async function inspectTeamChallenge(
  supabase: ReturnType<typeof getServiceSupabase>,
  team: ForgeTeamRow | null,
  oauthScope: string | null,
  consumerKey: string | undefined,
  consumerSecret: string | undefined,
  cache: ManagerCache,
  isWeekendFriendly: 0 | 1,
): Promise<ChallengeSnapshot> {
  if (!team || !team.hattrick_user_id || !team.ht_team_id) {
    return {
      inspection: defaultInspection('This fixture side has no active Hattrick team or manager.', 'chpp_error'),
      challengeManagement: 'unknown',
      credentials: null,
      ownershipVerified: false,
    };
  }
  if (!consumerKey || !consumerSecret) {
    return {
      inspection: defaultInspection('CHPP server configuration is missing.', 'chpp_error'),
      challengeManagement: 'unknown',
      credentials: null,
      ownershipVerified: false,
    };
  }

  const managerId = Number(team.hattrick_user_id);
  const credentialsPromise = cache.credentials.get(managerId) || Promise.resolve(getManagerChppCredentials(supabase, managerId));
  cache.credentials.set(managerId, credentialsPromise);
  const credentials = await credentialsPromise;
  if (!credentials) {
    return {
      inspection: defaultInspection('No stored CHPP credentials for this manager.', 'credentials_missing'),
      challengeManagement: resolveChallengeManagementStatus(oauthScope, team.can_manage_challenges),
      credentials: null,
      ownershipVerified: false,
    };
  }

  const ownershipPromise = cache.ownership.get(managerId) || Promise.resolve(
    fetchManagerTeamsFromChpp(consumerKey, consumerSecret, credentials, managerId)
      .then((result) => new Set(result.teams.map((candidate) => candidate.teamId)))
      .catch(() => null),
  );
  cache.ownership.set(managerId, ownershipPromise);
  const ownedTeamIds = await ownershipPromise;
  if (!ownedTeamIds) {
    return {
      inspection: defaultInspection('CHPP ownership check failed.', 'chpp_error'),
      challengeManagement: resolveChallengeManagementStatus(oauthScope, team.can_manage_challenges),
      credentials,
      ownershipVerified: false,
    };
  }
  if (!ownedTeamIds.has(Number(team.ht_team_id))) {
    return {
      inspection: defaultInspection('The stored manager credentials no longer own this Hattrick team.', 'ownership_mismatch'),
      challengeManagement: resolveChallengeManagementStatus(oauthScope, team.can_manage_challenges),
      credentials,
      ownershipVerified: false,
    };
  }

  const challengeManagement = resolveChallengeManagementStatus(oauthScope, team.can_manage_challenges);
  if (challengeManagement === 'reauthorization_required') {
    return {
      inspection: defaultInspection('CHPP manage_challenges permission is missing; reauthorize this manager.', 'permission_missing'),
      challengeManagement,
      credentials,
      ownershipVerified: true,
    };
  }

  try {
    const view = await viewChppChallenges({
      consumerKey,
      consumerSecret,
      oauthToken: credentials.oauth_token,
      oauthTokenSecret: credentials.oauth_token_secret,
      teamId: Number(team.ht_team_id),
      isWeekendFriendly,
    });
    if (view.httpStatus < 200 || view.httpStatus >= 300) {
      return {
        inspection: defaultInspection(`CHPP challenge state failed (${view.httpStatus}).`, challengeManagement === 'unknown' ? 'permission_missing' : 'chpp_error'),
        challengeManagement,
        credentials,
        ownershipVerified: true,
      };
    }
    if (view.parsed.errorCode !== undefined && view.parsed.errorCode !== 0) {
      return {
        inspection: defaultInspection(view.parsed.errorMessage || `CHPP challenge state failed (${view.parsed.errorCode}).`, challengeManagement === 'unknown' ? 'permission_missing' : 'chpp_error'),
        challengeManagement,
        credentials,
        ownershipVerified: true,
      };
    }
    return {
      inspection: {
        state: 'ready',
        reason: 'CHPP challenge state loaded.',
        outgoing: parseChppOutgoingChallenges(view.rawXml),
        incoming: parseChppChallengeOffers(view.rawXml),
      },
      challengeManagement,
      credentials,
      ownershipVerified: true,
    };
  } catch (error) {
    return {
      inspection: defaultInspection(error instanceof Error ? error.message : 'CHPP challenge state could not be loaded.', 'chpp_error'),
      challengeManagement,
      credentials,
      ownershipVerified: true,
    };
  }
}

async function loadFixtureRows(
  supabase: ReturnType<typeof getServiceSupabase>,
  roundId: string,
  matchIds?: string[],
) {
  const rows: ForgeMatchRow[] = [];
  for (let offset = 0; ; offset += 500) {
    let query = supabase
      .from('matches')
      .select(`
      id,
      round_id,
      home_team_id,
      away_team_id,
      home_slot_id,
      away_slot_id,
      home_slot_assignment_id,
      away_slot_assignment_id,
      status,
      completed,
      ht_match_id,
      scheduled_for,
      schedule_slot_type,
      round:rounds(round_source,round_participants(team_id)),
      home_team:teams!matches_home_team_id_fkey(id, name, country_id, country_name, manager_name, hattrick_user_id, ht_team_id, active, is_placeholder, oauth_scope, can_manage_challenges),
      away_team:teams!matches_away_team_id_fkey(id, name, country_id, country_name, manager_name, hattrick_user_id, ht_team_id, active, is_placeholder, oauth_scope, can_manage_challenges)
    `)
      .eq('round_id', roundId);
    if (matchIds) query = query.in('id', matchIds);
    const { data, error } = await query.order('id', { ascending: true }).range(offset, offset + 499);
    if (error) throw error;
    rows.push(...((data || []) as unknown as ForgeMatchRow[]));
    if (!data || data.length < 500) break;
  }
  return rows;
}

async function buildMatchesResponse(
  supabase: ReturnType<typeof getServiceSupabase>,
  tournament: ForgeTournamentRow,
  options: {
    roundNumber?: number | null;
    action?: { type: 'challenge' | 'accept'; matchId: string; actingSide: ForgeMatchSide; message: string };
    mode?: 'full' | 'base' | 'states';
    matchIds?: string[];
  } = {},
) {
  const materializedRounds = await loadMaterializedRounds(supabase, tournament);
  const round = selectForgeRound(materializedRounds, options.roundNumber);
  const roundOptions = [...materializedRounds]
    .sort((a, b) => {
      const first = Date.parse(a.reserved_slot_date || ''), second = Date.parse(b.reserved_slot_date || '');
      return Number.isFinite(first) && Number.isFinite(second)
        ? first - second || a.round_number - b.round_number : a.round_number - b.round_number;
    })
    .map((candidate) => ({
      roundNumber: candidate.round_number,
      roundLabel: getRoundDisplayLabel(candidate, materializedRounds),
      fixtureCount: candidate.matches?.length || 0,
      hasUnfinishedFixtures: candidate.phase_status === 'materialized'
        && Boolean(candidate.matches?.some((match) => match.completed !== true && match.status !== 'misarranged')),
    }))
    .filter((candidate) => candidate.fixtureCount > 0);
  if (!round) {
    return {
      tournament: { id: tournament.id, name: tournament.name, slug: tournament.slug, season: tournament.season || 1 },
      currentRound: null,
      roundOptions,
      fixtures: [],
      fixtureErrors: [],
      action: options.action || null,
    };
  }

  const matchRows = await loadFixtureRows(supabase, round.id, options.matchIds);
  const fixtureErrors: Array<{ matchId: string; error: string }> = [];
  const fixtureTeams = matchRows.flatMap((match) => [relationOne(match.home_team), relationOne(match.away_team)])
    .filter((team): team is ForgeTeamRow => Boolean(team?.hattrick_user_id && !team.is_placeholder));
  const teamIds = [...new Set(fixtureTeams.map((team) => team.id))];
  const ratedTeamIds = [...new Set(matchRows
    .flatMap((match) => [relationOne(match.home_team), relationOne(match.away_team)])
    .filter((team): team is ForgeTeamRow => Boolean(team && !team.is_placeholder))
    .map((team) => team.id))];
  const managerIdsForPreferences = [...new Set(fixtureTeams.map((team) => Number(team.hattrick_user_id)))];
  const { data: preferenceRows, error: preferencesError } = teamIds.length > 0
    ? await supabase
        .from('tournament_team_auto_arrange_preferences')
        .select('team_id, hattrick_user_id, enabled')
        .eq('tournament_id', tournament.id)
        .eq('season_number', tournament.season || 1)
        .in('team_id', teamIds)
        .in('hattrick_user_id', managerIdsForPreferences)
    : { data: [], error: null };
  if (preferencesError) throw preferencesError;
  const autoArrangeByTeamManager = new Map(
    ((preferenceRows || []) as Array<{ team_id: string; hattrick_user_id: number; enabled: boolean }>)
      .map((preference) => [`${preference.team_id}:${Number(preference.hattrick_user_id)}`, preference.enabled]),
  );
  const managerIds = [...new Set(
    matchRows
      .flatMap((match) => [relationOne(match.home_team)?.hattrick_user_id, relationOne(match.away_team)?.hattrick_user_id])
      .filter((managerId): managerId is number => Number.isSafeInteger(managerId)),
  )];
  const { data: profiles, error: profilesError } = managerIds.length > 0
    ? await supabase.from('profiles')
        .select(options.mode === 'base' ? 'hattrick_user_id, teams_json' : 'hattrick_user_id, oauth_scope')
        .in('hattrick_user_id', managerIds)
    : { data: [], error: null };
  if (profilesError) throw profilesError;
  const profileRows = (profiles || []) as ForgeProfileRow[];
  const scopeByManager = new Map(profileRows.map((profile) => [Number(profile.hattrick_user_id), profile.oauth_scope]));
  const flagsByTeam = options.mode === 'base' ? savedFlagsByTeam(profileRows) : new Map<string, SavedFlags>();
  const latestRatings = options.mode === 'base'
    ? await loadLatestRatings(supabase, ratedTeamIds)
    : new Map<string, LatestRating>();
  const cache: ManagerCache = { credentials: new Map(), ownership: new Map() };
  const consumerKey = process.env.CHPP_CONSUMER_KEY;
  const consumerSecret = process.env.CHPP_CONSUMER_SECRET;
  const fixtures = [];

  for (const row of matchRows) {
    try {
    const fixture = toFixture(row);
    const homeTeamRow = relationOne(row.home_team);
    const awayTeamRow = relationOne(row.away_team);
    const homeAutoArrangeEnabled = fixture.home?.managerHtId
      ? autoArrangeByTeamManager.get(`${fixture.home.id}:${fixture.home.managerHtId}`) ?? true
      : null;
    const awayAutoArrangeEnabled = fixture.away?.managerHtId
      ? autoArrangeByTeamManager.get(`${fixture.away.id}:${fixture.away.managerHtId}`) ?? true
      : null;
    const [homeSnapshot, awaySnapshot] = options.mode === 'base' ? [null, null] : await Promise.all([
      inspectTeamChallenge(
        supabase,
        homeTeamRow,
        scopeByManager.get(Number(homeTeamRow?.hattrick_user_id)) || homeTeamRow?.oauth_scope,
        consumerKey,
        consumerSecret,
        cache,
        getFixtureWeekendFlag(row.schedule_slot_type),
      ),
      inspectTeamChallenge(
        supabase,
        awayTeamRow,
        scopeByManager.get(Number(awayTeamRow?.hattrick_user_id)) || awayTeamRow?.oauth_scope,
        consumerKey,
        consumerSecret,
        cache,
        getFixtureWeekendFlag(row.schedule_slot_type),
      ),
    ]);
    const homeOpponentHtId = fixture.away?.htTeamId || 0;
    const awayOpponentHtId = fixture.home?.htTeamId || 0;
    const homeOutgoing = homeSnapshot && homeOpponentHtId ? findExactPendingOutgoingChallenge(homeSnapshot.inspection.outgoing, homeOpponentHtId) : null;
    const awayOutgoing = awaySnapshot && awayOpponentHtId ? findExactPendingOutgoingChallenge(awaySnapshot.inspection.outgoing, awayOpponentHtId) : null;
    const homeIncoming = homeSnapshot && homeOpponentHtId ? findExactPendingIncomingChallenge(homeSnapshot.inspection.incoming, homeOpponentHtId) : null;
    const awayIncoming = awaySnapshot && awayOpponentHtId ? findExactPendingIncomingChallenge(awaySnapshot.inspection.incoming, awayOpponentHtId) : null;
    const agreed = (homeOpponentHtId > 0 && awayOpponentHtId > 0
      && homeSnapshot && hasExactAgreedChallenge(homeSnapshot.inspection.outgoing, homeSnapshot.inspection.incoming, homeOpponentHtId))
      || (homeOpponentHtId > 0 && awayOpponentHtId > 0
        && awaySnapshot && hasExactAgreedChallenge(awaySnapshot.inspection.outgoing, awaySnapshot.inspection.incoming, awayOpponentHtId));
    if (agreed) fixture.status = 'arranged';

    const checkingActions = {
      chppState: 'CHECKING', chppReason: 'Checking Hattrick challenge state.',
      canChallenge: false, canAccept: false, canWithdraw: false,
      challengeDisabledReason: 'Checking Hattrick challenge state.',
      acceptDisabledReason: 'Checking Hattrick challenge state.', trainingMatchId: null,
    };
    const homeActions = homeSnapshot ? resolveForgeTeamActions({
      fixture,
      side: 'home',
      inspection: homeSnapshot.inspection,
      outgoing: homeOutgoing,
      incoming: homeIncoming,
      opponentOutgoing: awayOutgoing,
    }) : checkingActions;
    const awayActions = awaySnapshot ? resolveForgeTeamActions({
      fixture,
      side: 'away',
      inspection: awaySnapshot.inspection,
      outgoing: awayOutgoing,
      incoming: awayIncoming,
      opponentOutgoing: homeOutgoing,
    }) : checkingActions;
    const byeActions = {
      chppState: 'BYE',
      chppReason: 'No opposing team is scheduled for this fixture side.',
      canChallenge: false,
      canAccept: false,
      canWithdraw: false,
      challengeDisabledReason: 'A BYE has no Hattrick challenge action.',
      acceptDisabledReason: 'A BYE has no incoming challenge.',
      trainingMatchId: null,
    };

    fixtures.push({
      id: fixture.id,
      status: fixture.status || 'not_arranged',
      completed: fixture.completed,
      htMatchId: row.ht_match_id,
      scheduledFor: row.scheduled_for,
      home: {
        side: 'home',
        ...(fixture.home || emptyFixtureTeam(fixture.id, 'home')),
        countryId: homeTeamRow?.country_id ?? null,
        countryName: homeTeamRow?.country_name ?? null,
        autoArrangeEnabled: homeAutoArrangeEnabled,
        savedFlags: homeTeamRow?.hattrick_user_id && homeTeamRow.ht_team_id
          ? flagsByTeam.get(`${homeTeamRow.hattrick_user_id}:${homeTeamRow.ht_team_id}`) ?? null : null,
        latest120mRating: homeTeamRow ? latestRatings.get(homeTeamRow.id) ?? null : null,
        ...(fixture.home ? homeActions : byeActions),
      },
      away: {
        side: 'away',
        ...(fixture.away || emptyFixtureTeam(fixture.id, 'away')),
        countryId: awayTeamRow?.country_id ?? null,
        countryName: awayTeamRow?.country_name ?? null,
        autoArrangeEnabled: awayAutoArrangeEnabled,
        savedFlags: awayTeamRow?.hattrick_user_id && awayTeamRow.ht_team_id
          ? flagsByTeam.get(`${awayTeamRow.hattrick_user_id}:${awayTeamRow.ht_team_id}`) ?? null : null,
        latest120mRating: awayTeamRow ? latestRatings.get(awayTeamRow.id) ?? null : null,
        ...(fixture.away ? awayActions : byeActions),
      },
    });
    } catch (error) {
      console.error('Forge fixture state check failed:', row.id, error);
      fixtureErrors.push({ matchId: row.id, error: 'Could not check this fixture. Retry its state.' });
    }
  }

  return {
    tournament: { id: tournament.id, name: tournament.name, slug: tournament.slug, season: tournament.season || 1, scoringMode: tournament.scoring_mode },
    currentRound: {
      id: round.id,
      roundNumber: round.round_number,
      roundLabel: getRoundDisplayLabel(round, materializedRounds),
      phase: round.phase,
      phaseStatus: round.phase_status,
    },
    roundOptions,
    fixtures,
    fixtureErrors,
    action: options.action || null,
  };
}

async function resolveActionContext(
  supabase: ReturnType<typeof getServiceSupabase>,
  tournamentId: string,
  matchId: string,
  actingSide: ForgeMatchSide,
  roundNumber?: number | null,
) {
  const tournament = await loadTournament(supabase, tournamentId);
  if (!tournament) return { error: 'Tournament not found or not active.' } as const;
  const round = await loadCurrentRound(supabase, tournament, roundNumber);
  if (!round) return { error: 'There is no current materialized round.' } as const;
  if (round.phase_status !== 'materialized') return { error: 'This round is already complete and cannot be booked.' } as const;
  const rows = await loadFixtureRows(supabase, round.id, [matchId]);
  const row = rows.find((candidate) => candidate.id === matchId);
  if (!row) return { error: 'Fixture not found in the current materialized round.' } as const;
  const fixture = toFixture(row);
  const target = resolveForgeFixtureActionTarget(fixture, actingSide);
  if (!target || !target.team.htTeamId || !target.opponent.htTeamId || !target.team.managerHtId) {
    return { error: 'This fixture side does not have two valid Hattrick teams and managers.' } as const;
  }
  if (!target.team.active || target.team.isPlaceholder || !target.opponent.active || target.opponent.isPlaceholder) {
    return { error: 'This fixture contains an inactive or placeholder team.' } as const;
  }
  if (isForgeFixtureAlreadyBooked(fixture)) return { error: 'This fixture is already arranged.' } as const;
  if (isForgeFixtureMisarranged(fixture)) return { error: 'This fixture is misarranged; pairings were not changed.' } as const;
  return { tournament, round, row, fixture, target } as const;
}

async function executeAction(req: VercelRequest, res: VercelResponse) {
  const tournamentId = readString(req.body?.tournamentId);
  const matchId = readString(req.body?.matchId);
  const roundNumberValue = Number(readString(req.body?.roundNumber));
  const roundNumber = Number.isSafeInteger(roundNumberValue) && roundNumberValue > 0 ? roundNumberValue : null;
  const actingSide = readString(req.body?.actingSide) as ForgeMatchSide;
  const action = readString(req.body?.action) as 'challenge' | 'accept' | 'withdraw' | 'reverse';
  if (!tournamentId || !matchId || !roundNumber || !['home', 'away'].includes(actingSide) || !['challenge', 'accept', 'withdraw', 'reverse'].includes(action)) {
    return res.status(400).json({ error: 'tournamentId, matchId, roundNumber, actingSide, and action are required.' });
  }

  const supabase = getServiceSupabase();
  const context = await resolveActionContext(supabase, tournamentId, matchId, actingSide, roundNumber);
  if ('error' in context) return res.status(409).json({ error: context.error });

  if (req.body?.bulkAutoArrange === true && (action === 'challenge' || action === 'accept')) {
    const sides = [context.target.team, context.target.opponent];
    const { data: preferences, error: preferenceError } = await supabase
      .from('tournament_team_auto_arrange_preferences')
      .select('team_id, hattrick_user_id, enabled')
      .eq('tournament_id', tournamentId)
      .eq('season_number', context.tournament.season || 1)
      .in('team_id', sides.map((side) => side.id));
    if (preferenceError) throw preferenceError;
    if ((preferences || []).some((preference) => preference.enabled === false && sides.some(
      (side) => side.id === preference.team_id && side.managerHtId === Number(preference.hattrick_user_id),
    ))) {
      return res.status(409).json({ error: 'Auto-arrange is off for a fixture team.' });
    }
  }

  if (action === 'reverse') {
    const { row, fixture } = context;
    if (!row.home_team_id || !row.away_team_id || !fixture.home || !fixture.away || row.status !== 'not_arranged' || row.completed || row.ht_match_id) {
      return res.status(409).json({ error: 'Only an unbooked two-team fixture can be reversed.' });
    }
    const consumerKey = process.env.CHPP_CONSUMER_KEY;
    const consumerSecret = process.env.CHPP_CONSUMER_SECRET;
    if (!consumerKey || !consumerSecret) return res.status(500).json({ error: 'CHPP configuration is missing.' });
    for (const side of [fixture.home, fixture.away]) {
      if (!side.managerHtId || !side.htTeamId) return res.status(409).json({ error: 'Both fixture teams need Hattrick identities.' });
      const credentials = await getManagerChppCredentials(supabase, side.managerHtId);
      if (!credentials) return res.status(409).json({ error: `Cannot verify ${side.name}'s challenge state.` });
      const view = await viewChppChallenges({
        consumerKey, consumerSecret,
        oauthToken: credentials.oauth_token,
        oauthTokenSecret: credentials.oauth_token_secret,
        teamId: side.htTeamId,
        isWeekendFriendly: getFixtureWeekendFlag(context.row.schedule_slot_type),
      });
      if (view.httpStatus < 200 || view.httpStatus >= 300 || (view.parsed.errorCode !== undefined && view.parsed.errorCode !== 0)) {
        return res.status(502).json({ error: `Cannot verify ${side.name}'s challenge state.` });
      }
      const opponentId = side.id === fixture.home.id ? fixture.away.htTeamId : fixture.home.htTeamId;
      const outgoing = parseChppOutgoingChallenges(view.rawXml);
      const incoming = parseChppChallengeOffers(view.rawXml);
      if (opponentId && (findExactPendingOutgoingChallenge(outgoing, opponentId)
        || findExactPendingIncomingChallenge(incoming, opponentId)
        || hasExactAgreedChallenge(outgoing, incoming, opponentId))) {
        return res.status(409).json({ error: 'Withdraw pending challenges before reversing this fixture.' });
      }
    }
    const { data: reversed, error: reverseError } = await supabase.from('matches').update({
      home_team_id: row.away_team_id,
      away_team_id: row.home_team_id,
      home_slot_id: row.away_slot_id,
      away_slot_id: row.home_slot_id,
      home_slot_assignment_id: row.away_slot_assignment_id,
      away_slot_assignment_id: row.home_slot_assignment_id,
    })
      .eq('id', matchId)
      .eq('round_id', context.round.id)
      .eq('home_team_id', row.home_team_id)
      .eq('away_team_id', row.away_team_id)
      .eq('status', 'not_arranged')
      .eq('completed', false)
      .is('ht_match_id', null)
      .select('id, home_team_id, away_team_id')
      .maybeSingle();
    if (reverseError) throw reverseError;
    if (!reversed) return res.status(409).json({ error: 'Fixture changed during reversal; refresh and retry.' });
    if (req.body?.compactResponse === true) return res.status(200).json({
      action: { type: 'reverse', matchId, actingSide, message: 'Fixture venue reversed. Refreshing this fixture.' },
    });
    return res.status(200).json(await buildMatchesResponse(supabase, context.tournament, {
      roundNumber: context.round.round_number,
      action: { type: 'reverse', matchId, actingSide, message: 'Fixture venue reversed.' },
    }));
  }

  const teamRow = relationOne(actingSide === 'home' ? context.row.home_team : context.row.away_team);
  const profile = await supabase.from('profiles').select('oauth_scope').eq('hattrick_user_id', context.target.team.managerHtId).maybeSingle();
  if (profile.error) throw profile.error;
  const challengeManagement = resolveChallengeManagementStatus(profile.data?.oauth_scope || teamRow?.oauth_scope, teamRow?.can_manage_challenges);
  if (challengeManagement === 'reauthorization_required') {
    return res.status(409).json({ error: 'CHPP manage_challenges permission is missing; reauthorize this manager.' });
  }

  const consumerKey = process.env.CHPP_CONSUMER_KEY;
  const consumerSecret = process.env.CHPP_CONSUMER_SECRET;
  if (!consumerKey || !consumerSecret) return res.status(500).json({ error: 'CHPP configuration is missing.' });
  const credentials = await getManagerChppCredentials(supabase, context.target.team.managerHtId);
  if (!credentials) return res.status(409).json({ error: 'CHPP credentials are missing for this manager.' });

  const ownedTeams = await fetchManagerTeamsFromChpp(consumerKey, consumerSecret, credentials, context.target.team.managerHtId);
  if (!ownedTeams.teams.some((team) => team.teamId === context.target.team.htTeamId)) {
    return res.status(403).json({ error: 'The stored manager credentials do not own the acting fixture team.' });
  }

  const view = await viewChppChallenges({
    consumerKey,
    consumerSecret,
    oauthToken: credentials.oauth_token,
    oauthTokenSecret: credentials.oauth_token_secret,
    teamId: context.target.team.htTeamId,
    isWeekendFriendly: getFixtureWeekendFlag(context.row.schedule_slot_type),
  });
  if (view.httpStatus < 200 || view.httpStatus >= 300) return res.status(502).json({ error: `CHPP challenge state failed (${view.httpStatus}).` });
  if (view.parsed.errorCode !== undefined && view.parsed.errorCode !== 0) {
    return res.status(502).json({ error: view.parsed.errorMessage || 'CHPP challenge state failed.' });
  }

  const outgoing = parseChppOutgoingChallenges(view.rawXml);
  const incoming = parseChppChallengeOffers(view.rawXml);
  const opponentHtTeamId = context.target.opponent.htTeamId;
  const existingOutgoing = findExactPendingOutgoingChallenge(outgoing, opponentHtTeamId);
  const existingAgreed = hasExactAgreedChallenge(outgoing, incoming, opponentHtTeamId);
  const existingIncoming = findExactPendingIncomingChallenge(incoming, opponentHtTeamId);

  if (action === 'withdraw') {
    if (existingAgreed) return res.status(409).json({ error: 'This fixture challenge is already accepted.' });
    if (!existingOutgoing?.trainingMatchId) return res.status(409).json({ error: 'No pending outgoing challenge to this opponent was found.' });
    const withdrawn = await withdrawChppChallengeDirect({
      consumerKey,
      consumerSecret,
      oauthToken: credentials.oauth_token,
      oauthTokenSecret: credentials.oauth_token_secret,
      teamId: context.target.team.htTeamId,
      trainingMatchId: existingOutgoing.trainingMatchId,
      isWeekendFriendly: getFixtureWeekendFlag(context.row.schedule_slot_type),
    });
    if (!withdrawn.success) return res.status(502).json({ error: withdrawn.errorMessage || 'Hattrick could not withdraw this challenge.' });
    if (req.body?.compactResponse === true) return res.status(200).json({
      action: { type: 'withdraw', matchId, actingSide, message: 'Challenge withdrawn. Refreshing this fixture.' },
    });
    return res.status(200).json(await buildMatchesResponse(supabase, context.tournament, {
      roundNumber: context.round.round_number,
      action: { type: 'withdraw', matchId, actingSide, message: 'Challenge withdrawn.' },
    }));
  }

  if (action === 'challenge') {
    if (existingAgreed) return res.status(409).json({ error: 'This fixture already has an accepted Hattrick challenge.' });
    if (existingOutgoing) return res.status(409).json({ error: 'A challenge to this exact opponent is already outgoing.' });
    if (existingIncoming) return res.status(409).json({ error: 'A challenge from this exact opponent is waiting for acceptance.' });
    const requestedMatchPlace = req.body?.matchPlace;
    if (requestedMatchPlace !== undefined && requestedMatchPlace !== 0 && requestedMatchPlace !== 1) {
      return res.status(400).json({ error: 'matchPlace must be 0 (home) or 1 (away).' });
    }
    const sent = await sendChppChallengeDirect({
      consumerKey,
      consumerSecret,
      oauthToken: credentials.oauth_token,
      oauthTokenSecret: credentials.oauth_token_secret,
      teamId: context.target.team.htTeamId,
      opponentTeamId: opponentHtTeamId,
      matchType: 1,
      matchPlace: requestedMatchPlace ?? context.target.matchPlace,
      isWeekendFriendly: getFixtureWeekendFlag(context.row.schedule_slot_type),
    });
    if (!sent.success) return res.status(502).json({ error: sent.errorMessage || 'Hattrick could not send this challenge.', errorCode: sent.errorCode });
    if (req.body?.compactResponse === true) return res.status(200).json({
      action: { type: 'challenge', matchId, actingSide, message: 'Challenge sent. Refreshing this fixture from Hattrick.' },
    });
    return res.status(200).json(await buildMatchesResponse(supabase, context.tournament, {
      roundNumber: context.round.round_number,
      action: {
        type: 'challenge',
        matchId,
        actingSide,
        message: 'Challenge sent. The fixture state was re-read from Hattrick.',
      },
    }));
  }

  if (existingAgreed) return res.status(409).json({ error: 'This fixture challenge is already accepted.' });
  if (!existingIncoming?.trainingMatchId) return res.status(409).json({ error: 'No pending incoming challenge from the exact fixture opponent was found.' });
  const accepted = await acceptChppChallengeDirect({
    consumerKey,
    consumerSecret,
    oauthToken: credentials.oauth_token,
    oauthTokenSecret: credentials.oauth_token_secret,
    teamId: context.target.team.htTeamId,
    trainingMatchId: existingIncoming.trainingMatchId,
    isWeekendFriendly: getFixtureWeekendFlag(context.row.schedule_slot_type),
  });
  if (!accepted.success) return res.status(502).json({ error: accepted.errorMessage || 'Hattrick could not accept this challenge.', errorCode: accepted.errorCode });
  if (req.body?.compactResponse === true) return res.status(200).json({
    action: { type: 'accept', matchId, actingSide, message: 'Challenge accepted. Refreshing this fixture.' },
  });
  return res.status(200).json(await buildMatchesResponse(supabase, context.tournament, {
    roundNumber: context.round.round_number,
    action: {
      type: 'accept',
      matchId,
      actingSide,
      message: 'Challenge accepted. Fixture refresh was requested by the Matches UI.',
    },
  }));
}

export async function runAutoBookingWorker(req: VercelRequest, res: VercelResponse) {
  const tournamentId = readString(req.body?.tournamentId);
  const mode = bookingWorkerMode(req.body?.mode);
  if (!isWorkerTournamentId(tournamentId)) return res.status(400).json({ error: 'A valid tournamentId UUID is required.' });

  const supabase = getServiceSupabase();
  const tournament = await loadTournament(supabase, tournamentId);
  if (!tournament) return res.status(404).json({ error: 'Tournament not found, inactive, or archived.' });
  if (tournament.slug === 'around-the-world' && mode === 'real') {
    return res.status(409).json({ error: 'Export the current round CSV and use the manual booking controls for this tournament.' });
  }
  const round = await loadCurrentRound(supabase, tournament);
  if (!round || round.phase_status !== 'materialized') {
    return res.status(409).json({ error: 'There is no materialized round to inspect.' });
  }

  if (mode === 'real') {
    if (!hasRealBookingConfirmation(req.body?.confirmRealChpp)) {
      return res.status(400).json({ error: `Real CHPP actions require confirmRealChpp: "${REAL_BOOKING_CONFIRMATION}".` });
    }
    const { data: setting, error } = await supabase.from('tournament_season_auto_booking_settings')
      .select('enabled').eq('tournament_id', tournament.id).eq('season_number', tournament.season || 1).maybeSingle();
    if (error) throw error;
    if (setting?.enabled !== true) return res.status(409).json({ error: 'Automatic booking must be enabled for this season before real worker actions.' });
  }

  const startedAt = new Date().toISOString();
  const { data: run, error: claimError } = await supabase.from('forge_booking_worker_runs').insert({
    tournament_id: tournament.id, season_number: tournament.season || 1, round_id: round.id,
    mode, status: 'running', outcome: {}, started_at: startedAt,
  }).select('id').single();
  if (claimError) {
    if (claimError.code === '23505') return res.status(409).json({ error: 'A booking worker run is already active for this tournament season.' });
    throw claimError;
  }

  let finalStatus: 'dry_run' | 'booked' | 'pending' | 'skipped' | 'failed' = mode === 'dry_run' ? 'dry_run' : 'skipped';
  let outcome: Record<string, unknown> = {};
  let fixtureId: string | null = null;
  try {
    const rows = await loadFixtureRows(supabase, round.id);
    const skipFixtureIds = new Set(validFixtureIds(req.body?.skipFixtureIds));
    const candidate = rows.find((row) => row.home_team_id && row.away_team_id && !row.completed && !row.ht_match_id
      && row.status !== 'misarranged' && !['arranged', 'ongoing', 'finished'].includes(row.status || '')
      && !skipFixtureIds.has(row.id));
    if (!candidate) {
      const proposedNext = Date.parse(readString(req.body?.nextCandidateAttemptAt));
      const fallbackNext = nextAutoBookingAttemptAt({
        scheduled_for: null, schedule_slot_type: null, home_country_id: null, away_country_id: null,
      }, new Date(), 'no_outstanding');
      outcome = {
        result: 'no_outstanding_fixture',
        explanation: 'No unbooked fixture is due for a check.',
        nextAttemptAt: Number.isFinite(proposedNext) && proposedNext > Date.now()
          ? new Date(Math.min(proposedNext, Date.now() + 2 * 60 * 60 * 1000)).toISOString()
          : fallbackNext.toISOString(),
      };
    } else {
      fixtureId = candidate.id;
      const bookingSchedule = {
        scheduled_for: candidate.scheduled_for,
        schedule_slot_type: candidate.schedule_slot_type,
        home_country_id: relationOne(candidate.home_team)?.country_id ?? null,
        away_country_id: relationOne(candidate.away_team)?.country_id ?? null,
      };
      const now = new Date();
      const opensAt = internationalBookingOpensAt(bookingSchedule);
      const opensAtLabel = opensAt ? new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Stockholm', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(opensAt) : null;
      if (mode === 'real' && shouldWaitForInternationalBookingWindow(bookingSchedule, now)) {
        finalStatus = 'skipped';
        outcome = {
          fixtureId: candidate.id,
          result: 'schedule_deferred',
          explanation: 'The first Hattrick challenge-state check is scheduled for Wednesday at 10:00 Hattrick time.',
          nextAttemptAt: nextAutoBookingAttemptAt(bookingSchedule, now, 'preliminary_check')?.toISOString() || null,
        };
        return res.status(200).json({ runId: run.id, mode, status: finalStatus, ...outcome });
      }
      const readState = async () => buildMatchesResponse(supabase, tournament, {
        roundNumber: round.round_number, mode: 'states', matchIds: [candidate.id],
      });
      const firstState = await readState();
      const fixture = firstState.fixtures.find((item) => item.id === candidate.id);
      const checkError = firstState.fixtureErrors.find((item) => item.matchId === candidate.id)?.error;
      if (!fixture || checkError) {
        finalStatus = 'failed';
        outcome = {
          fixtureId: candidate.id,
          result: 'state_check_failed',
          reason: checkError || 'Hattrick state unavailable.',
          nextAttemptAt: nextAutoBookingAttemptAt(
            bookingSchedule, now, opensAt && now < opensAt ? 'preliminary_check' : 'transient_error',
          )?.toISOString(),
        };
      } else if (mode === 'real' && opensAt && now < opensAt) {
        finalStatus = 'skipped';
        outcome = {
          fixtureId: candidate.id,
          result: 'preliminary_check',
          explanation: `State checked; booking actions wait until ${opensAtLabel} Hattrick time.`,
          nextAttemptAt: nextAutoBookingAttemptAt(bookingSchedule, now, 'preliminary_check')?.toISOString(),
        };
      } else {
        const eligible = chooseWorkerFixture([fixture]);
        const action = eligible ? workerInitialAction(eligible) : null;
        if (!eligible || !action) {
          finalStatus = 'skipped';
          const persistentBlock = [fixture.home, fixture.away].some((side) =>
            side.autoArrangeEnabled === false || [
              'CHPP CREDENTIALS MISSING', 'CHPP PERMISSION MISSING', 'CHPP OWNERSHIP MISMATCH',
            ].includes(side.chppState));
          const challengePending = [fixture.home, fixture.away].some((side) =>
            ['INCOMING CHALLENGE', 'OUTGOING CHALLENGE'].includes(side.chppState));
          outcome = {
            fixtureId: candidate.id,
            result: 'no_safe_action',
            reason: fixture.home.autoArrangeEnabled !== true || fixture.away.autoArrangeEnabled !== true
              ? 'Manager auto-arrange consent is off or unavailable.' : 'No exact-opponent challenge action is ready.',
            nextAttemptAt: nextAutoBookingAttemptAt(
              bookingSchedule, now, persistentBlock ? 'persistent_block' : challengePending ? 'pending' : 'no_safe_action',
            )?.toISOString(),
          };
        } else if (mode === 'dry_run') {
          finalStatus = 'dry_run';
          outcome = { fixtureId: candidate.id, result: 'would_act', action: action.action, actingSide: action.side };
        } else {
          const invoke = async (act: 'challenge' | 'accept', side: 'home' | 'away') => {
            let statusCode = 200;
            let body: Record<string, unknown> = {};
            const response = {
              status(code: number) { statusCode = code; return this; },
              json(value: Record<string, unknown>) { body = value; return this; },
            } as unknown as VercelResponse;
            await executeAction({ ...req, body: {
              tournamentId, roundNumber: round.round_number, matchId: candidate.id,
              actingSide: side, action: act, compactResponse: true, bulkAutoArrange: true,
            } } as VercelRequest, response);
            return { statusCode, body };
          };

          const firstAction = await invoke(action.action, action.side);
          if (firstAction.statusCode >= 400 && action.action === 'challenge'
            && isAmbiguousChallengeFailure(firstAction.body.errorCode)) {
            const stateAfter70 = await readState();
            const refreshed = stateAfter70.fixtures.find((item) => item.id === candidate.id);
            const booked = Boolean(refreshed && (refreshed.htMatchId || refreshed.completed
              || ['arranged', 'ongoing', 'finished'].includes(refreshed.status)));
            finalStatus = booked ? 'booked' : 'pending';
            outcome = {
              fixtureId: candidate.id,
              result: booked ? 'booking_confirmed_after_error_70' : 'error_70_unresolved',
              actionAttempted: true,
              errorCode: 70,
              explanation: booked ? 'Hattrick confirmed the fixture after its ambiguous response.' : 'Hattrick error 70; state was rechecked and no booking was confirmed.',
              ...(booked ? {} : { nextAttemptAt: nextAutoBookingAttemptAt(bookingSchedule, now, 'error_70')?.toISOString() }),
            };
          } else if (firstAction.statusCode >= 400) {
            finalStatus = 'failed';
            const persistentBlock = firstAction.statusCode === 409 || firstAction.statusCode === 400;
            outcome = {
              fixtureId: candidate.id,
              result: 'action_failed',
              action: action.action,
              actionAttempted: firstAction.statusCode >= 500,
              error: firstAction.body.error || 'CHPP action failed.',
              ...(firstAction.body.errorCode === undefined ? {} : { errorCode: firstAction.body.errorCode }),
              httpStatus: firstAction.statusCode,
              nextAttemptAt: nextAutoBookingAttemptAt(bookingSchedule, now, persistentBlock ? 'persistent_block' : 'transient_error')?.toISOString(),
            };
          } else {
            const afterChallenge = await readState();
            const refreshed = afterChallenge.fixtures.find((item) => item.id === candidate.id);
            const receiver = refreshed?.home.canAccept ? 'home' : refreshed?.away.canAccept ? 'away' : null;
            let acceptFailure: Record<string, unknown> | null = null;
            if (action.action === 'challenge' && receiver) {
              const accepted = await invoke('accept', receiver);
              if (accepted.statusCode >= 400) acceptFailure = { ...accepted.body, httpStatus: accepted.statusCode };
            }
            const finalState = await readState();
            const finalFixture = finalState.fixtures.find((item) => item.id === candidate.id);
            const booked = Boolean(finalFixture && (finalFixture.htMatchId || finalFixture.completed
              || ['arranged', 'ongoing', 'finished'].includes(finalFixture.status)));
            finalStatus = booked ? 'booked' : 'pending';
            outcome = {
              fixtureId: candidate.id,
              result: booked ? 'booking_confirmed' : acceptFailure ? 'challenge_sent_accept_failed' : 'challenge_pending',
              action: action.action,
              actionAttempted: true,
              explanation: booked ? 'The fixture is booked.' : acceptFailure ? 'Challenge was sent, but acceptance failed; the fixture will be checked again.' : 'Challenge sent; waiting for the exact opponent to accept.',
              ...(booked ? {} : { nextAttemptAt: nextAutoBookingAttemptAt(bookingSchedule, now, 'pending')?.toISOString() }),
              ...(acceptFailure ? {
                error: acceptFailure.error || 'Acceptance failed.',
                ...(acceptFailure.errorCode === undefined ? {} : { errorCode: acceptFailure.errorCode }),
              } : {}),
            };
          }
        }
      }
    }
    return res.status(200).json({ runId: run.id, mode, status: finalStatus, ...outcome });
  } catch (error) {
    finalStatus = 'failed';
    outcome = { result: 'worker_failed', reason: error instanceof Error ? error.message : 'Unknown worker failure.' };
    throw error;
  } finally {
    const { error } = await supabase.from('forge_booking_worker_runs').update({
      fixture_id: fixtureId, status: finalStatus, outcome, finished_at: new Date().toISOString(),
    }).eq('id', run.id);
    if (error) console.error('Could not persist Forge booking worker outcome:', error);
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireForgeAdmin(req, res)) return;
  try {
    if (req.method === 'POST' && req.body?.action === 'refresh-rounds') {
      const supabase = getServiceSupabase();
      const { data: rows, error } = await supabase.from('current_tournaments')
        .select('id, name, season, status, is_archived, is_test, schedule_mode')
        .eq('schedule_mode', 'length')
        .order('name', { ascending: true });
      if (error) throw error;
      const outcomes = await prepareForgeTournamentRoundsIndependently(
        (rows || []).filter(isRelevantTournament),
        (tournament) => prepareDueLengthScheduleRounds(
          supabase,
          tournament.id,
          Math.max(1, Number(tournament.season) || 1),
        ),
      );
      return res.status(200).json({
        preparedCount: outcomes.reduce((count, item) => count + item.preparedRounds.length, 0),
        failedCount: outcomes.filter((item) => item.error).length,
        tournaments: outcomes,
      });
    }
    if (req.method === 'GET' && readString(req.query.setting) === 'auto-booking') {
      const supabase = getServiceSupabase();
      const tournament = await loadTournament(supabase, readString(req.query.tournamentId));
      if (!tournament) return res.status(404).json({ error: 'Tournament not found or not active.' });
      const season = tournament.season || 1;
      const { data, error } = await supabase.from('tournament_season_auto_booking_settings')
        .select('enabled').eq('tournament_id', tournament.id).eq('season_number', season).maybeSingle();
      if (error) throw error;
      const { data: runs, error: runsError } = await supabase.from('forge_booking_worker_runs')
        .select('id, fixture_id, status, outcome, started_at, finished_at')
        .eq('tournament_id', tournament.id)
        .eq('season_number', season)
        .eq('mode', 'real')
        .order('started_at', { ascending: false })
        .limit(10);
      if (runsError) throw runsError;
      const fixtureIds = [...new Set((runs || []).map((run) => run.fixture_id).filter((id): id is string => Boolean(id)))];
      const fixturesById = new Map<string, { home: string | null; away: string | null }>();
      if (fixtureIds.length) {
        const { data: fixtures, error: fixturesError } = await supabase.from('matches')
          .select('id, home_team:teams!matches_home_team_id_fkey(name), away_team:teams!matches_away_team_id_fkey(name)')
          .in('id', fixtureIds);
        if (fixturesError) throw fixturesError;
        for (const fixture of fixtures || []) {
          const home = relationOne(fixture.home_team as { name: string } | { name: string }[] | null)?.name || null;
          const away = relationOne(fixture.away_team as { name: string } | { name: string }[] | null)?.name || null;
          fixturesById.set(fixture.id, { home, away });
        }
      }
      const activity = (runs || []).map((run) => {
        const outcome = run.outcome && typeof run.outcome === 'object' ? run.outcome as Record<string, unknown> : {};
        const result = typeof outcome.result === 'string' ? outcome.result : run.status;
        const actualAction = outcome.actionAttempted === true || [
          'booking_confirmed', 'booking_confirmed_after_error_70', 'booking_pending',
          'challenge_pending', 'challenge_sent_accept_failed', 'error_70_unresolved',
        ].includes(result);
        const nextAttemptAt = typeof outcome.nextAttemptAt === 'string' && Number.isFinite(Date.parse(outcome.nextAttemptAt))
          ? outcome.nextAttemptAt : null;
        const explanationValue = [outcome.explanation, outcome.reason, outcome.error]
          .find((value): value is string => typeof value === 'string' && value.length > 0);
        const explanation = explanationValue?.slice(0, 240) || null;
        const errorCode = typeof outcome.errorCode === 'number' || typeof outcome.errorCode === 'string'
          ? outcome.errorCode : null;
        return {
          id: run.id,
          fixtureId: run.fixture_id,
          fixture: run.fixture_id ? fixturesById.get(run.fixture_id) || null : null,
          status: run.status,
          result,
          action: typeof outcome.action === 'string' ? outcome.action : null,
          actualAction,
          errorCode,
          explanation,
          startedAt: run.started_at,
          finishedAt: run.finished_at,
          nextAttemptAt,
        };
      });
      return res.status(200).json({ enabled: data?.enabled === true, season, activity });
    }
    if (req.method === 'POST' && req.body?.action === 'set-auto-booking') {
      if (typeof req.body?.tournamentId !== 'string' || !req.body.tournamentId.trim() || typeof req.body?.enabled !== 'boolean') {
        return res.status(400).json({ error: 'Invalid automatic booking setting.' });
      }
      const supabase = getServiceSupabase();
      const tournament = await loadTournament(supabase, req.body.tournamentId);
      if (!tournament) return res.status(404).json({ error: 'Tournament not found or not active.' });
      if (tournament.slug === 'around-the-world' && req.body.enabled === true) {
        return res.status(409).json({ error: 'Automatic booking is unavailable for this tournament; export the current round CSV before booking.' });
      }
      const season = tournament.season || 1;
      const { error } = await supabase.from('tournament_season_auto_booking_settings').upsert({
        tournament_id: tournament.id, season_number: season, enabled: req.body.enabled, updated_at: new Date().toISOString(),
      }, { onConflict: 'tournament_id,season_number' });
      if (error) throw error;
      return res.status(200).json({ enabled: req.body.enabled, season });
    }
    if (req.method === 'POST' && req.body?.action === 'run-auto-booking-worker') {
      return await runAutoBookingWorker(req, res);
    }
    if (req.method === 'POST') return await executeAction(req, res);
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed.' });

    const supabase = getServiceSupabase();
    const tournamentId = readString(req.query.tournamentId);
    if (!tournamentId) return res.status(200).json({ tournaments: await loadTournamentOptions(supabase) });
    const tournament = await loadTournament(supabase, tournamentId);
    if (!tournament) return res.status(404).json({ error: 'Tournament not found or not active.' });
    const requestedRound = Number(readString(req.query.roundNumber));
    const roundNumber = Number.isSafeInteger(requestedRound) && requestedRound > 0 ? requestedRound : null;
    const mode = readString(req.query.view);
    if (mode && mode !== 'base' && mode !== 'states') return res.status(400).json({ error: 'Invalid matches view.' });
    let matchIds: string[] | undefined;
    if (mode === 'states') {
      matchIds = readString(req.query.matchIds).split(',').map(id => id.trim());
      if (!roundNumber || !matchIds.length || matchIds.length > 4 || matchIds.some(id => !id || id.length > 100)
        || new Set(matchIds).size !== matchIds.length) {
        return res.status(400).json({ error: 'Choose one to four fixture IDs from a materialized round.' });
      }
    }
    const payload = await buildMatchesResponse(supabase, tournament, {
      roundNumber, mode: mode === 'base' || mode === 'states' ? mode : 'full', matchIds,
    });
    if (matchIds) {
      const found = new Set(payload.fixtures.map(fixture => fixture.id));
      const failed = new Set(payload.fixtureErrors.map(item => item.matchId));
      for (const matchId of matchIds) if (!found.has(matchId) && !failed.has(matchId)) {
        payload.fixtureErrors.push({ matchId, error: 'Fixture is no longer in this round.' });
      }
    }
    return res.status(200).json(payload);
  } catch (error) {
    console.error('Forge matches request failed:', error);
    return res.status(500).json({ error: 'Forge Matches data could not be loaded.' });
  }
}
