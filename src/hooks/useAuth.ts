import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { getTournamentNextMatchDate } from '../utils/tournament-next-match';
import { sortFeaturedFirst } from '../utils/tournament-sorting';
import { clearMainAuthSession } from '../utils/auth-storage';
import { orderExoticHfiTournaments } from '../constants/exotic-hfi-campaign';

export interface AvatarLayer {
  x?: number;
  y?: number;
  image: string;
}

export interface Avatar {
  backgroundImage: string;
  layers: AvatarLayer[];
}

export interface HattrickTeam {
  teamId: number;
  teamName: string;
  isPrimaryClub?: boolean;
  logoUrl?: string;
  foundedDate?: string;
  countryId?: number;
  countryName?: string;
  regionId?: number;
  regionName?: string;
  leagueSystemId?: number;
  leagueName?: string;
  leagueId?: number;
  leagueLevel?: number;
  leagueLevelUnitId?: number;
  leagueLevelUnitName?: string;
  teamRank?: number;
  powerRating?: number;
  powerGlobalRank?: number;
  powerLeagueRank?: number;
  powerRegionRank?: number;
  youthTeamName?: string;
  arenaId?: number;
  arenaName?: string;
  fanclubSize?: number;
  trophies?: Array<{
    typeId: number;
    kind: string;
    season?: number;
    gainedDate?: string;
    leagueLevel?: number;
    leagueLevelUnitName?: string;
    cupLeagueLevel?: number;
    cupLevel?: number;
    cupLevelIndex?: number;
  }>;
}

export interface UserProfile {
  hattrick_user_id: number;
  manager_name: string;
  country_id?: number;
  country_name?: string;
  league_id?: number;
  avatar_json?: Avatar;
  teams_json?: HattrickTeam[];
  created_at: string;
}

export interface ActiveTournament {
  id: string;
  name: string;
  slug: string;
  is_featured: boolean;
  created_at: string;
  nextMatchDate: Date | null;
}

export interface FinishedTournament {
  id: string;
  name: string;
  slug: string;
  is_featured: boolean;
  created_at: string;
}

export interface OrganizerTournament {
  id: string;
  name: string;
  slug: string;
  is_featured: boolean;
  status: string | null;
  created_at: string;
  rounds: OrganizerTournamentRound[];
}

export interface OrganizerTournamentRound {
  round_number: number | null;
  matches: OrganizerTournamentMatch[] | null;
}

export interface OrganizerTournamentMatch {
  completed: boolean | null;
  status: string | null;
}

export interface TestTournament {
  id: string;
  name: string;
  slug: string;
  organizer_id: number | null;
  is_featured: boolean;
  status: string | null;
  created_at: string;
}

interface DBTeamMatch {
  id: string;
  completed: boolean;
  home_team_id: string | null;
  away_team_id: string | null;
  home_team: { country_name: string } | null;
}

interface DBRound {
  id: string;
  created_at: string;
  round_number: number;
  season_number?: number | null;
  matches: DBTeamMatch[] | null;
}

interface DBTournament {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  is_featured?: boolean | null;
  status?: string | null;
  is_archived?: boolean | null;
  is_test?: boolean | null;
  registration_type?: string | null;
  season?: number | null;
  rounds: DBRound[] | null;
}

interface DBTeamJoin {
  tournament_id: string;
  tournaments: DBTournament | null;
}

interface DBOrganizerTournament {
  id: string;
  organizer_id?: number | null;
  name: string;
  slug: string;
  is_featured?: boolean | null;
  status: string | null;
  is_archived?: boolean | null;
  is_test?: boolean | null;
  registration_type?: string | null;
  created_at: string;
  rounds?: OrganizerTournamentRound[] | null;
}

interface DBWarning {
  round_id: string;
  team_id: string;
}

export const useAuth = () => {
  // Keep the hydration render identical to the server. The profile refresh below
  // restores the locally remembered manager after the app is interactive.
  const [managerName, setManagerName] = useState<string | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [activeTournaments, setActiveTournaments] = useState<ActiveTournament[]>([]);
  const [finishedTournaments, setFinishedTournaments] = useState<FinishedTournament[]>([]);
  const [organizerTournaments, setOrganizerTournaments] = useState<OrganizerTournament[]>([]);
  const [stoppedTournaments, setStoppedTournaments] = useState<OrganizerTournament[]>([]);
  const [testTournaments, setTestTournaments] = useState<TestTournament[]>([]);
  const [loading, setLoading] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [recoveryManagerName, setRecoveryManagerName] = useState<string | null>(null);
  const [authenticatedUserId, setAuthenticatedUserId] = useState<number | null>(null);

  const fetchProfile = useCallback(async (uid: number) => {
    setLoading(true);
    try {
      // #1 fetch manager profile
      const { data: profileData } = await supabase
        .from('profiles')
        .select('*')
        .eq('hattrick_user_id', uid)
        .maybeSingle();

      if (profileData) {
        setProfile(profileData as UserProfile);
        setManagerName(profileData.manager_name);
        localStorage.setItem('my_ht_manager_name', profileData.manager_name);
      }

      // #2 fetch user's active tournaments
      const { data: teamsDataRaw, error: teamsError } = await supabase
        .from('current_teams')
        .select(`
          tournament_id, 
          tournaments:current_tournaments!teams_tournament_id_fkey(
            id, 
            name, 
            slug, 
            created_at,
            is_featured,
            status,
            is_archived,
            is_test,
            registration_type,
            season,
            rounds (
              id,
              created_at,
              round_number,
              season_number,
              matches (
                id,
                completed,
                status,
                home_team_id,
                away_team_id,
                scheduled_for,
                home_team:teams!matches_home_team_id_fkey(country_name)
              )
            )
          )
        `)
        .eq('hattrick_user_id', uid)
        .eq('active', true);

      if (teamsError) throw teamsError;
      const teamsData = teamsDataRaw as unknown as DBTeamJoin[] | null;

      const tournamentIds = Array.from(new Set((teamsData ?? []).map((t) => t.tournament_id).filter(Boolean)));
      let warnings: DBWarning[] | null = null;
      if (tournamentIds.length > 0) {
        const { data: warningsRaw } = await supabase
          .from('fixture_warnings')
          .select('round_id, team_id')
          .in('tournament_id', tournamentIds)
          .eq('active', true);

        warnings = warningsRaw as unknown as DBWarning[] | null;
      }

      const toursMap = new Map<string, ActiveTournament>();
      const finishedToursMap = new Map<string, FinishedTournament>();

      for (const t of teamsData ?? []) {
        const tournament = t.tournaments;
        if (!tournament) continue;
        if (
          tournament.status === 'stopped' ||
          tournament.status === 'archived' ||
          tournament.is_archived ||
          tournament.is_test ||
          tournament.registration_type === 'sandbox'
        ) {
          continue;
        }

        if (tournament.status === 'finished') {
          finishedToursMap.set(tournament.id, {
            id: tournament.id,
            name: tournament.name,
            slug: tournament.slug,
            is_featured: Boolean(tournament.is_featured),
            created_at: tournament.created_at,
          });
          continue;
        }

        toursMap.set(tournament.id, {
          id: tournament.id,
          name: tournament.name,
          slug: tournament.slug,
          is_featured: Boolean(tournament.is_featured),
          created_at: tournament.created_at,
          nextMatchDate: getTournamentNextMatchDate(
            (tournament.rounds ?? []).filter(
              (round) => (round.season_number ?? tournament.season ?? 1) === (tournament.season ?? 1),
            ),
            warnings,
          ),
        });
      }

      const sortedTours = sortFeaturedFirst(Array.from(toursMap.values()), (a, b) => {
        if (!a.nextMatchDate && !b.nextMatchDate) return 0;
        if (!a.nextMatchDate) return 1; // Far future
        if (!b.nextMatchDate) return -1;
        return a.nextMatchDate.getTime() - b.nextMatchDate.getTime();
      });

      setActiveTournaments(sortedTours);
      setFinishedTournaments(
        sortFeaturedFirst(Array.from(finishedToursMap.values()), (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()),
      );

      const { data: organizerDataRaw } = await supabase
        .from('current_tournaments')
        .select(`
          id,
          organizer_id,
          name,
          slug,
          status,
          is_archived,
          is_test,
          registration_type,
          created_at,
          is_featured,
          rounds ( round_number, is_unscored, matches ( completed, status ) )
        `)
        .eq('organizer_id', uid)
        .neq('status', 'archived')
        .order('created_at', { ascending: false });

      const organizerRows = ((organizerDataRaw as unknown as DBOrganizerTournament[] | null) ?? []).filter(
        (tournament) => tournament.status !== 'archived' && !tournament.is_archived,
      );

      let delegatedRows: DBOrganizerTournament[] = [];
      try {
        const managedResponse = await fetch('/api/app?route=managed-tournaments', { credentials: 'include' });
        if (managedResponse.ok) {
          const managedPayload = (await managedResponse.json()) as { tournaments?: DBOrganizerTournament[] };
          delegatedRows = managedPayload.tournaments || [];
        }
      } catch {
        // the organizer query remains the compatibility fallback for older sessions
      }

      const managedRows = Array.from(
        new Map([...organizerRows, ...delegatedRows].map((tournament) => [tournament.id, tournament])).values(),
      ).filter((tournament) => tournament.status !== 'archived' && !tournament.is_archived);

      const mapMenuTournament = (tournament: DBOrganizerTournament) => ({
        id: tournament.id,
        organizer_id: tournament.organizer_id ?? null,
        name: tournament.name,
        slug: tournament.slug,
        is_featured: Boolean(tournament.is_featured),
        status: tournament.status,
        created_at: tournament.created_at,
        rounds: tournament.rounds ?? [],
      });

      const testTours = managedRows
        .filter((tournament) => tournament.registration_type === 'sandbox' || tournament.is_test)
        .map(mapMenuTournament);

      const organizerTours = managedRows
        .filter(
          (tournament) =>
            tournament.status !== 'stopped' && tournament.registration_type !== 'sandbox' && !tournament.is_test,
        )
        .map((tournament) => ({
          id: tournament.id,
          name: tournament.name,
          slug: tournament.slug,
          is_featured: Boolean(tournament.is_featured),
          status: tournament.status,
          created_at: tournament.created_at,
          rounds: tournament.rounds ?? [],
        }));

      const stoppedTours = managedRows
        .filter(
          (tournament) =>
            tournament.status === 'stopped' &&
            tournament.registration_type !== 'sandbox' &&
            !tournament.is_test,
        )
        .map(mapMenuTournament);

      setOrganizerTournaments(
        orderExoticHfiTournaments(organizerTours),
      );
      setStoppedTournaments(
        sortFeaturedFirst(stoppedTours, (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
      );
      setTestTournaments(
        sortFeaturedFirst(testTours, (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
      );
    } catch (err) {
      console.error('Error fetching profile:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (authReady) return;
    const hattrickUserId = localStorage.getItem('my_ht_user_id') ? Number(localStorage.getItem('my_ht_user_id')) : null;
    if (!hattrickUserId) {
      const timer = setTimeout(() => setAuthReady(true), 0);
      return () => clearTimeout(timer);
    }

    let active = true;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch('/api/auth/complete', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'session_status' }),
          });
          if (!response.ok) throw new Error('Session check failed');
          const session = await response.json() as { userId: number | null };
          if (!active) return;
          if (session.userId !== hattrickUserId) {
            setRecoveryManagerName(localStorage.getItem('my_ht_manager_name') || 'manager');
            return;
          }
          setAuthenticatedUserId(hattrickUserId);
          await fetchProfile(hattrickUserId);
        } catch (error) {
          console.error('Could not verify manager session:', error);
        } finally {
          if (active) setAuthReady(true);
        }
      })();
    }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [authReady, fetchProfile]);

  useEffect(() => {
    const refreshMembership = () => {
      if (authenticatedUserId) void fetchProfile(authenticatedUserId);
    };
    window.addEventListener('ht120:tournament-membership-changed', refreshMembership);
    return () => window.removeEventListener('ht120:tournament-membership-changed', refreshMembership);
  }, [fetchProfile, authenticatedUserId]);

  const logout = () => {
    clearMainAuthSession();
    setAuthenticatedUserId(null);
    setRecoveryManagerName(null);
    setManagerName(null);
    setProfile(null);
    setActiveTournaments([]);
    setFinishedTournaments([]);
    setOrganizerTournaments([]);
    setStoppedTournaments([]);
    setTestTournaments([]);
  };

  return {
    managerName,
    profile,
    activeTournaments,
    finishedTournaments,
    organizerTournaments,
    stoppedTournaments,
    testTournaments,
    loading,
    authReady,
    recoveryManagerName,
    logout,
    refreshProfile: () => {
      if (authenticatedUserId) void fetchProfile(authenticatedUserId);
    },
  };
};
