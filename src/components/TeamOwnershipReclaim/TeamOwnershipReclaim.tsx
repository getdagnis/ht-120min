import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { Check, ClockCounterClockwise } from 'phosphor-react';
import { Button } from '../Button/Button';
import { Modal } from '../Modal/Modal';
import { NoticeDialog } from '../Modal/NoticeDialog';
import { useNoticeDialog } from '../Modal/useNoticeDialog';
import { supabase } from '../../lib/supabase';
import type { UserProfile } from '../../hooks/useAuth';
import styles from './TeamOwnershipReclaim.module.sass';

interface TeamOwnershipReclaimProps {
  profile: UserProfile | null;
  onClaimed?: () => void;
}

interface ClaimableTeamRow {
  id: string;
  name: string;
  ht_team_id: number | null;
  active: boolean | null;
  is_placeholder: boolean | null;
  joined_via_oauth: boolean | null;
  hattrick_user_id: number | null;
  tournaments:
    | {
        name: string;
        slug: string;
        status: string | null;
        is_test?: boolean | null;
        registration_type?: string | null;
      }
    | {
        name: string;
        slug: string;
        status: string | null;
        is_test?: boolean | null;
        registration_type?: string | null;
      }[]
    | null;
}

function getTournament(row: ClaimableTeamRow) {
  return Array.isArray(row.tournaments) ? row.tournaments[0] : row.tournaments;
}

function getDismissKey(userId: number) {
  return `team_ownership_reclaim_ask_next_time_${userId}`;
}

export function TeamOwnershipReclaim({ profile, onClaimed }: TeamOwnershipReclaimProps) {
  const uiText = useTranslations('PublicUI.TeamOwnershipReclaim');
  const { notice, showNotice: alert, closeNotice } = useNoticeDialog();
  const [teamRows, setTeamRows] = useState<ClaimableTeamRow[]>([]);
  const [isFetching, setIsFetching] = useState(false);
  const [isClaiming, setIsClaiming] = useState(false);
  const [isDismissed, setIsDismissed] = useState(false);

  const verifiedTeamIds = useMemo(() => {
    return Array.from(new Set((profile?.teams_json ?? []).map((team) => Number(team.teamId)).filter(Boolean)));
  }, [profile?.teams_json]);

  const hasEligibleProfile = Boolean(profile?.hattrick_user_id && verifiedTeamIds.length > 0);
  const currentUserId = profile?.hattrick_user_id ?? null;

  const linkedTeamIds = useMemo(() => {
    return new Set(
      teamRows
        .filter(
          (team) =>
            team.ht_team_id &&
            team.hattrick_user_id === currentUserId &&
            team.joined_via_oauth === true,
        )
        .map((team) => team.ht_team_id),
    );
  }, [currentUserId, teamRows]);

  const claimableTeams = useMemo(() => {
    if (!hasEligibleProfile) {
      return [];
    }

    return teamRows.filter((team) => {
      const tournament = getTournament(team);
      const isActiveParticipation =
        Boolean(tournament) &&
        (!tournament?.status || ['planning', 'recruiting', 'open', 'waiting', 'active', 'ongoing', 'paused'].includes(tournament.status));
      return (
        team.ht_team_id &&
        !team.is_placeholder &&
        !linkedTeamIds.has(team.ht_team_id) &&
        team.hattrick_user_id == null &&
        Boolean(tournament) &&
        tournament?.registration_type !== 'sandbox' &&
        !tournament?.is_test &&
        team.joined_via_oauth !== true &&
        isActiveParticipation
      );
    });
  }, [hasEligibleProfile, linkedTeamIds, teamRows]);

  useEffect(() => {
    if (!hasEligibleProfile) {
      return;
    }

    let cancelled = false;

    async function fetchClaimableTeams() {
      setIsFetching(true);
      try {
        const { data, error } = await supabase
          .from('current_teams')
          .select(
            `
            id,
            name,
            ht_team_id,
            active,
            is_placeholder,
            joined_via_oauth,
            hattrick_user_id,
            tournaments:current_tournaments!teams_tournament_id_fkey(
              name,
              slug,
              status,
              is_test,
              registration_type
            )
          `,
          )
          .in('ht_team_id', verifiedTeamIds)
          .eq('active', true);

        if (!cancelled && !error) {
          setTeamRows((data as ClaimableTeamRow[] | null) ?? []);
        }
      } finally {
        if (!cancelled) setIsFetching(false);
      }
    }

    void fetchClaimableTeams();

    return () => {
      cancelled = true;
    };
  }, [hasEligibleProfile, verifiedTeamIds]);

  const isLoading = isFetching && hasEligibleProfile;
  const isRememberedDismissal = profile?.hattrick_user_id
    ? sessionStorage.getItem(getDismissKey(profile.hattrick_user_id)) === 'true'
    : false;
  const isOpen = !isDismissed && !isRememberedDismissal && !isLoading && claimableTeams.length > 0;

  const askNextTime = () => {
    if (profile?.hattrick_user_id) {
      sessionStorage.setItem(getDismissKey(profile.hattrick_user_id), 'true');
    }
    setIsDismissed(true);
  };

  const claimTeams = async () => {
    const teamIds = Array.from(new Set(claimableTeams.map((team) => team.ht_team_id).filter(Boolean)));
    if (teamIds.length === 0) return;

    setIsClaiming(true);
    try {
      const response = await fetch('/api/auth/complete', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'claim_teams', teamIds }),
      });
      const result = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        throw new Error(result?.error || 'Unable to reclaim team ownership.');
      }

      setTeamRows([]);
      onClaimed?.();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Unable to reclaim team ownership.');
    } finally {
      setIsClaiming(false);
    }
  };

  return (
    <>
    <Modal
      isOpen={isOpen}
      onClose={askNextTime}
      title={uiText('someOfYourTeamsAreAlreadyRegistered')}
      maxWidth="720px"
      useContentPanel={false}
    >
      <div className={styles.content}>
        <p className={styles.intro}>
          {uiText('someOfYourTeamsAreAlreadyRegisteredWithHT')}
        </p>

        <ul className={styles.teamList}>
          {claimableTeams.map((team) => {
            const tournament = getTournament(team);
            return (
              <li key={team.id} className={styles.teamItem}>
                <div>
                  <strong>{team.name}</strong>
                  <span>{uiText('iD')} {team.ht_team_id}</span>
                </div>
                {tournament && (
                  <a href={`/t/${tournament.slug}`} target="_blank" rel="noreferrer">
                    {tournament.name}
                  </a>
                )}
              </li>
            );
          })}
        </ul>

        <div className={styles.actions}>
          <Button variant="primary" size="md" onClick={claimTeams} disabled={isClaiming}>
            <Check size={18} weight="bold" />
            {uiText('yes')}
          </Button>
          <Button variant="outlineWhite" size="md" onClick={askNextTime} disabled={isClaiming}>
            <ClockCounterClockwise size={18} weight="bold" />
            {uiText('askNextTime')}
          </Button>
        </div>
      </div>
    </Modal>
    <NoticeDialog message={notice} onClose={closeNotice} />
    </>
  );
}
