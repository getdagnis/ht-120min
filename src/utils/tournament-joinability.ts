import { isCurrentParticipantTeam } from './team-state.js';

interface TournamentJoinabilityTeam {
  active: boolean;
  reserve_active?: boolean | null;
  is_placeholder?: boolean | null;
}

interface TournamentJoinabilityInput {
  hasJoined: boolean;
  isGenerated: boolean;
  maxTeams: number | null | undefined;
  teams: TournamentJoinabilityTeam[];
  status?: string | null;
  registrationClosedAt?: string | null;
  nextRegularRoundAvailable?: boolean;
  pendingTeamsCount?: number;
  scheduleMode?: string | null;
}

interface TournamentRegistrationStateInput {
  isGenerated: boolean;
  status?: string | null;
  registrationClosedAt?: string | null;
  nextRegularRoundAvailable?: boolean;
}

interface AdditionalTeamJoinInput {
  isLoggedIn: boolean;
  isRegistrationOpen: boolean;
  maxTeams: number | null | undefined;
  activeTeamsCount: number;
  pendingTeamsCount?: number;
}

export function isTournamentRegistrationOpen({
  isGenerated,
  status,
  registrationClosedAt,
  nextRegularRoundAvailable = false,
}: TournamentRegistrationStateInput) {
  return (
    !registrationClosedAt &&
    (isGenerated
      ? status === 'active' && nextRegularRoundAvailable
      : ['planning', 'recruiting', 'open', 'waiting'].includes(status ?? ''))
  );
}

export function canViewerJoinTournament({
  hasJoined,
  isGenerated,
  teams,
  status,
  registrationClosedAt,
  nextRegularRoundAvailable = false,
  scheduleMode,
}: TournamentJoinabilityInput) {
  if (hasJoined) return false;
  if (status === 'stopped' || status === 'finished' || status === 'archived') return false;
  // Registration closure is authoritative for every tournament shape. A
  // generated season may still have a replacement/odd-team vacancy, but that
  // vacancy is organizer-managed once registration has been closed.
  if (registrationClosedAt) return false;
  if (status === 'active' && !isGenerated) return false;

  const activeRealTeams = teams.filter(isCurrentParticipantTeam);
  if (isGenerated && scheduleMode === 'length') {
    // Registration is to Waiting; a full playing field does not close the queue.
    return nextRegularRoundAvailable && status === 'active';
  }
  const hasInactiveRealSpot = teams.some(
    (team) => !team.active && !team.reserve_active && !team.is_placeholder,
  );
  const hasOddGeneratedByeSpot = isGenerated && activeRealTeams.length % 2 !== 0;

  if (isGenerated) {
    return hasInactiveRealSpot || hasOddGeneratedByeSpot;
  }

  // An eligible team can wait in the Lobby even when the roster is full.
  return true;
}

export function canViewerJoinAnotherTeam({
  isLoggedIn,
  isRegistrationOpen,
}: AdditionalTeamJoinInput) {
  return isLoggedIn && isRegistrationOpen;
}

export function canViewerJoinReserve({
  allowReserveRegistration,
  canJoinDirectly,
  status,
  isTest,
  isSandbox,
}: {
  allowReserveRegistration: boolean;
  canJoinDirectly: boolean;
  status?: string | null;
  isTest: boolean;
  isSandbox: boolean;
}) {
  return allowReserveRegistration && !canJoinDirectly && !isTest && !isSandbox &&
    !['stopped', 'finished', 'archived'].includes(status ?? '');
}
