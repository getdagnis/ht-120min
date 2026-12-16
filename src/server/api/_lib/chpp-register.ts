import { isExclusiveTournament } from '../../../utils/tournament-lifecycle.js';
import { getServiceSupabase } from './supabase.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChppTeamOption } from './chpp-xml.js';
import type { TournamentJoinStory } from '../../../types/tournament-activity.js';

interface TeamTournamentCheck {
  tournament_id: string;
  tournaments:
    | { name: string; slug: string; status: string; is_test?: boolean | null; registration_type?: string | null }
    | { name: string; slug: string; status: string; is_test?: boolean | null; registration_type?: string | null }[]
    | null;
}

export interface ActiveTournamentConflict {
  tournamentId: string;
  name: string;
  slug: string;
}

function getTournamentCheck(row: TeamTournamentCheck) {
  return Array.isArray(row.tournaments) ? row.tournaments[0] : row.tournaments;
}

function isBlockingTournament(tournament: ReturnType<typeof getTournamentCheck>) {
  return Boolean(tournament && isExclusiveTournament(tournament));
}

/**
 * Uses the same membership definition as registration so picker guidance
 * cannot promise a team is selectable when the final write will reject it.
 */
export async function getActiveTournamentConflicts(
  supabase: SupabaseClient,
  teamIds: number[],
  targetTournamentId: string,
  affectedPlanningIds?: Set<string>,
): Promise<Map<number, ActiveTournamentConflict>> {
  if (teamIds.length === 0) return new Map();

  const { data, error } = await supabase
    .from('current_teams')
    .select('ht_team_id, tournament_id, tournaments:current_tournaments!teams_tournament_id_fkey(name, slug, status, is_test, registration_type)')
    .in('ht_team_id', teamIds)
    .eq('active', true)
    .eq('reserve_active', false)
    .neq('tournament_id', targetTournamentId);

  if (error) throw new Error(error.message);

  const conflicts = new Map<number, ActiveTournamentConflict>();
  for (const row of (data ?? []) as unknown as Array<TeamTournamentCheck & { ht_team_id: number | null }>) {
    const tournament = getTournamentCheck(row);
    if (tournament?.status === 'planning') affectedPlanningIds?.add(row.tournament_id);
    if (!row.ht_team_id || !isBlockingTournament(tournament) || !tournament) continue;
    conflicts.set(row.ht_team_id, {
      tournamentId: row.tournament_id,
      name: tournament.name,
      slug: tournament.slug,
    });
  }
  return conflicts;
}

export async function registerOAuthTeam(
  supabase: SupabaseClient,
  input: {
    tournamentId: string;
    team: ChppTeamOption;
    managerName: string;
    hattrickUserId: number | null;
    seasonNumber: number;
    logoUrl?: string;
    countryId?: number | null;
    countryName?: string;
    teamRank?: number | null;
    powerRating?: number | null;
    powerGlobalRank?: number | null;
    powerLeagueRank?: number | null;
    powerRegionRank?: number | null;
    joinStory?: TournamentJoinStory | null;
    skipMembershipCheck?: boolean;
    affectedPlanningIds?: Set<string>;
  },
) {
  if (input.affectedPlanningIds) {
    await getActiveTournamentConflicts(supabase, [input.team.teamId], input.tournamentId, input.affectedPlanningIds);
  }
  const registrationValues = {
    name: input.team.teamName,
    ht_team_name: input.team.teamName,
    manager_name: input.managerName,
    hattrick_user_id: input.hattrickUserId,
    country_id: input.countryId ?? null,
    country_name: input.countryName ?? null,
    league_id: input.team.leagueId ?? null,
    gender_id: input.team.genderId ?? null,
    league_level: input.team.leagueLevel ?? null,
    team_rank: input.teamRank ?? null,
    power_rating: input.powerRating ?? null,
    power_global_rank: input.powerGlobalRank ?? null,
    power_league_rank: input.powerLeagueRank ?? null,
    power_region_rank: input.powerRegionRank ?? null,
    logo_url: input.logoUrl ?? null,
  };
  const { data, error } = await supabase.rpc('join_cup_season', {
    p_tournament_id: input.tournamentId,
    p_season_number: input.seasonNumber,
    p_values: { ...registrationValues, ht_team_id: input.team.teamId, join_story: input.joinStory ?? null },
    p_skip_membership: Boolean(input.skipMembershipCheck),
  });
  if (error) throw new Error(error.message);
  if (!data?.id || typeof data.waiting !== 'boolean') throw new Error('Registration was not saved.');
  return { id: String(data.id), waiting: data.waiting as boolean };
}

/**
 * Register an emergency replacement candidate without touching the normal
 * participant roster, season slots, replacement links, or fixture rows.
 */
export async function registerReserveTeam(
  supabase: SupabaseClient,
  input: {
    tournamentId: string;
    team: ChppTeamOption;
    managerName: string;
    hattrickUserId: number;
    logoUrl?: string;
    countryId?: number | null;
    countryName?: string | null;
    teamRank?: number | null;
    powerRating?: number | null;
    powerGlobalRank?: number | null;
    powerLeagueRank?: number | null;
    powerRegionRank?: number | null;
    skipMembershipCheck?: boolean;
    adminActorId: number;
  },
) {
  if (!input.skipMembershipCheck) {
    const conflict = (await getActiveTournamentConflicts(supabase, [input.team.teamId], input.tournamentId)).get(
      input.team.teamId,
    );
    if (conflict) {
      throw new Error(
        `Team ${input.team.teamName} (${input.team.teamId}) is already active in another tournament: "${conflict.name}". It must leave that tournament first.`,
      );
    }
  }

  const { data: existing, error: existingError } = await supabase
    .from('current_teams')
    .select('id, active, reserve_active, reserve_origin, pending_entry_round_id')
    .eq('tournament_id', input.tournamentId)
    .eq('ht_team_id', input.team.teamId)
    .maybeSingle();
  if (existingError) throw new Error(existingError.message);
  if (existing?.active) throw new Error('This team is already a tournament participant.');
  if (existing?.pending_entry_round_id) throw new Error('This team is already registered to join from the next round.');
  if (existing && existing.reserve_active !== true) {
    const { data: occupied, error } = await supabase.rpc('cup_team_has_commitment', {
      p_tournament_id: input.tournamentId, p_team_id: existing.id,
    });
    if (error) throw new Error(error.message);
    if (occupied) throw new Error('This team still has a current slot or fixture.');
  }

  const values = {
    name: input.team.teamName,
    ht_team_name: input.team.teamName,
    manager_name: input.managerName,
    hattrick_user_id: input.hattrickUserId,
    country_id: input.countryId ?? null,
    country_name: input.countryName ?? null,
    league_id: input.team.leagueId ?? null,
    gender_id: input.team.genderId ?? null,
    league_level: input.team.leagueLevel ?? null,
    team_rank: input.teamRank ?? null,
    power_rating: input.powerRating ?? null,
    power_global_rank: input.powerGlobalRank ?? null,
    power_league_rank: input.powerLeagueRank ?? null,
    power_region_rank: input.powerRegionRank ?? null,
    logo_url: input.logoUrl ?? null,
    joined_via_oauth: true,
    active: false,
    reserve_active: true,
    reserve_joined_at: new Date().toISOString(),
    actively_waiting: false,
  };

  const { data: id, error } = await getServiceSupabase().rpc(
    'save_admin_tournament_registration', {
    p_values: existing ? values : { tournament_id: input.tournamentId, ht_team_id: input.team.teamId, ...values },
    p_existing_id: existing?.id ?? null,
    p_skip_membership: input.skipMembershipCheck === true,
    p_actor_id: input.adminActorId, p_placeholder: false,
  });
  if (error) throw new Error(error.message);
  if (!id) throw new Error(`Could not add ${input.team.teamName} to Waiting.`);
  return String(id);
}
