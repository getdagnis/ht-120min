'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { ArrowUpRight, CalendarBlank, Medal, Trophy, UsersThree } from 'phosphor-react';
import { useLocale } from '../../i18n/LocaleProvider';
import { toLocalePath } from '../../next/locale-path';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../hooks/useAuth';
import { Avatar } from '../../components/Avatar/Avatar';
import { Button } from '../../components/Button/Button';
import { NoticeDialog } from '../../components/Modal/NoticeDialog';
import { useNoticeDialog } from '../../components/Modal/useNoticeDialog';
import { ModalTeamCard } from '../../components/ModalTeamCard/ModalTeamCard';
import { SectionCard } from '../../components/Card/SectionCard';
import { getCanonicalCountryName, getCountryFlagUrl, getLeagueFlagUrl } from '../../utils/ht-data';
import { getLeagueWorldDetails } from '../../../shared/worlddetails';
import styles from './ProfilePage.module.sass';

interface ProfileTeam {
  id: string;
  name: string;
  ht_team_id: number;
  logo_url: string | null;
  country_id: number | null;
  country_name: string | null;
  league_id: number | null;
  tournament_name: string;
  tournament_slug: string;
}

interface DBTeamWithTournament {
  id: string;
  name: string;
  ht_team_id: number;
  logo_url: string | null;
  country_id: number | null;
  country_name: string | null;
  league_id: number | null;
  tournaments: {
    name: string;
    slug: string;
  } | null;
}

const formatJoinDate = (value: string) =>
  new Date(value).toLocaleDateString('lv-LV', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

const ProfileTournamentList = ({
  tournaments,
  emptyMessage,
}: {
  tournaments: { id: string; name: string; slug: string; status?: string | null }[];
  emptyMessage: string;
}) => {
  const { locale } = useLocale();

  if (tournaments.length === 0) return <p className={styles.emptyMessage}>{emptyMessage}</p>;

  return (
    <div className={styles.tournamentList}>
      {tournaments.map((tournament) => (
        <Link key={tournament.id} href={toLocalePath(locale, `/t/${tournament.slug}`)} className={styles.tournamentRow}>
          <span className={styles.tournamentName}>{tournament.name}</span>
          {tournament.status && <span className={styles.tournamentStatus}>{tournament.status}</span>}
        </Link>
      ))}
    </div>
  );
};

export const ProfilePage: React.FC = () => {
  const uiText = useTranslations('PublicUI.ProfilePage');
  const t = useTranslations('ManagerProfiles');
  const { locale } = useLocale();
  const {
    profile,
    activeTournaments,
    finishedTournaments,
    organizerTournaments,
    testTournaments,
    stoppedTournaments,
    refreshProfile,
    authReady,
    loading,
  } = useAuth();
  const [teams, setTeams] = useState<ProfileTeam[]>([]);
  const [teamsLoaded, setTeamsLoaded] = useState(false);
  const [deletingTestTournaments, setDeletingTestTournaments] = useState(false);
  const { notice, showNotice, closeNotice } = useNoticeDialog();

  useEffect(() => {
    if (!profile?.hattrick_user_id) return;

    let cancelled = false;
    void supabase
      .from('current_teams')
      .select('id, name, ht_team_id, logo_url, country_id, country_name, league_id, tournaments:current_tournaments!teams_tournament_id_fkey(name, slug)')
      .eq('hattrick_user_id', profile.hattrick_user_id)
      .eq('active', true)
      .then(({ data }) => {
        if (cancelled) return;
        const rows = (data as unknown as DBTeamWithTournament[] | null) || [];
        setTeams(
          rows.map((team) => ({
            id: team.id,
            name: team.name,
            ht_team_id: team.ht_team_id,
            logo_url: team.logo_url,
            country_id: team.country_id,
            country_name: team.country_name,
            league_id: team.league_id,
            tournament_name: team.tournaments?.name || 'Unknown tournament',
            tournament_slug: team.tournaments?.slug || '',
          })),
        );
        setTeamsLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [profile?.hattrick_user_id]);

  if (!authReady || loading) {
    return (
      <main className={styles.page}>
        <SectionCard title={t('myProfile')}>
          <p>{t('loadingProfile')}</p>
        </SectionCard>
      </main>
    );
  }

  if (!profile) {
    return (
      <main className={styles.page}>
        <SectionCard title={t('myProfile')}>
          <div className={styles.loginState}>
            <p>{t('signIn')}</p>
            <Button
              size="sm"
              onClick={() => {
                document.cookie = `auth_return_url=${encodeURIComponent(window.location.pathname)}; path=/; max-age=300`;
                window.location.href = '/api/auth/init';
              }}
            >
              {uiText('signInWithHattrick')}
            </Button>
          </div>
        </SectionCard>
      </main>
    );
  }

  const countryName = getCanonicalCountryName(profile.country_name, profile.country_id);
  const countryFlagUrl = getCountryFlagUrl(profile.country_id, countryName);
  const league = getLeagueWorldDetails(profile.league_id);
  const leagueFlagUrl = getLeagueFlagUrl(profile.league_id);
  const createdTestTournaments = testTournaments.filter(
    (tournament) => Number(tournament.organizer_id) === profile.hattrick_user_id,
  );
  const summaryItems = [
    { label: uiText('teams'), value: teams.length, icon: <UsersThree size={18} weight="bold" /> },
    { label: uiText('playing'), value: activeTournaments.length, icon: <Trophy size={18} weight="bold" /> },
    {
      label: uiText('organizing'),
      value: organizerTournaments.length + testTournaments.length,
      icon: <Medal size={18} weight="bold" />,
    },
  ];

  return (
    <main className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <p className={styles.eyebrow}>{t('memberArea')}</p>
          <h1>{t('myProfile')}</h1>
        </div>
        <span className={styles.pageHint}>{t('pageHint')}</span>
      </header>

      <div className={styles.profileGrid}>
        <aside className={styles.sidebar}>
          <section className={styles.identityCard}>
            <Avatar avatar={profile.avatar_json || null} variant="rect" className={styles.avatar} />
            <h2>{profile.manager_name}</h2>
            <a
              className={styles.externalLink}
              href={`https://www.hattrick.org/goto.ashx?path=/Club/Manager/?userId=${profile.hattrick_user_id}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {uiText('hattrickManagerProfile')} <ArrowUpRight size={14} />
            </a>

            <div className={styles.profileMeta}>
              <div>
                <CalendarBlank size={17} weight="bold" />
                <span>{uiText('joined')} {formatJoinDate(profile.created_at)}</span>
              </div>
              {countryName && (
                <div>
                  {countryFlagUrl && <img src={countryFlagUrl} alt="" className={styles.flag} />}
                  <span>{countryName}</span>
                </div>
              )}
              {league && (
                <div>
                  {leagueFlagUrl && <img src={leagueFlagUrl} alt="" className={styles.flag} />}
                  <span>{league.leagueName}</span>
                </div>
              )}
            </div>

            <div className={styles.summaryGrid}>
              {summaryItems.map((item) => (
                <div key={item.label} className={styles.summaryItem}>
                  {item.icon}
                  <strong>{item.value}</strong>
                  <span>{item.label}</span>
                </div>
              ))}
            </div>
          </section>
        </aside>

        <div className={styles.mainColumn}>
          <SectionCard title={uiText('registeredTeams')} variant="grass">
            {!teamsLoaded ? (
              <p className={styles.emptyMessage}>{t('loadingTeams')}</p>
            ) : teams.length > 0 ? (
              <div className={styles.teamList}>
                {teams.map((team) => (
                  <ModalTeamCard
                    key={team.id}
                    team={{
                      teamId: team.ht_team_id,
                      teamName: team.name,
                      logoUrl: team.logo_url,
                      countryId: team.country_id,
                      countryName: team.country_name,
                      leagueId: team.league_id,
                    }}
                    status={
                      team.tournament_slug ? (
                        <Link href={toLocalePath(locale, `/t/${team.tournament_slug}`)}>
                          {t('activeIn')} {team.tournament_name}
                        </Link>
                      ) : (
                        team.tournament_name
                      )
                    }
                  />
                ))}
              </div>
            ) : (
              <p className={styles.emptyMessage}>{t('noActiveTeams')}</p>
            )}
          </SectionCard>

          <SectionCard title={uiText('participatingTournaments')}>
            <div className={styles.tournamentGroup}>
              <h3>{t('active')}</h3>
              <ProfileTournamentList tournaments={activeTournaments} emptyMessage={uiText('noActiveTournaments')} />
            </div>
            <div className={styles.tournamentGroup}>
              <h3>{t('history')}</h3>
              <ProfileTournamentList tournaments={finishedTournaments} emptyMessage={uiText('noFinishedTournamentsYet')} />
            </div>
          </SectionCard>

          <SectionCard title={uiText('organizedManagedTournaments')}>
            <div id="organized-tournaments" className={styles.anchorTarget} />
            <ProfileTournamentList tournaments={organizerTournaments} emptyMessage={uiText('noOrganizedTournamentsYet')} />
          </SectionCard>

          {testTournaments.length > 0 && (
            <SectionCard title={uiText('testTournaments')}>
              <ProfileTournamentList tournaments={testTournaments} emptyMessage={uiText('noTestTournaments')} />
              <div className={styles.testTournamentActions}>
                {createdTestTournaments.length === 0 && (
                  <p className={styles.emptyMessage}>{uiText('delegatedTestTournamentsCannotBeDeletedHere')}</p>
                )}
                <Button
                  type="button"
                  variant="secondaryDanger"
                  size="sm"
                  disabled={createdTestTournaments.length === 0 || deletingTestTournaments}
                  onClick={async () => {
                    if (createdTestTournaments.length === 0 || deletingTestTournaments) return;
                    const confirmed = window.confirm(
                      'Permanently delete all test tournaments you created, including archived ones? This also deletes their teams, fixtures, and tournament data.',
                    );
                    if (!confirmed) return;

                    setDeletingTestTournaments(true);
                    try {
                      const response = await fetch('/api/app?route=delete-owned-test-tournaments', {
                        method: 'POST',
                        credentials: 'include',
                      });
                      const payload = (await response.json()) as { error?: string; deletedCount?: number };
                      if (!response.ok) throw new Error(payload.error || 'Could not delete test tournaments.');
                      refreshProfile();
                    } catch (error) {
                      showNotice(error instanceof Error ? error.message : 'Could not delete test tournaments.');
                    } finally {
                      setDeletingTestTournaments(false);
                    }
                  }}
                >
                  {deletingTestTournaments ? uiText('deleting') : uiText('deleteAllCreatedTestTournaments')}
                </Button>
              </div>
            </SectionCard>
          )}

          <SectionCard title={uiText('achievements')}>
            <div className={styles.achievementList}>
              <div className={styles.achievementItem}>
                <span className={styles.achievementIcon}>🥇</span>
                <div>
                  <strong>{t('member')}</strong>
                  <span>{t('joined', { date: formatJoinDate(profile.created_at) })}</span>
                </div>
              </div>
              {teams.length > 0 && (
                <div className={styles.achievementItem}>
                  <span className={styles.achievementIcon}>🏆</span>
                  <div>
                    <strong>{t('participant')}</strong>
                    <span>
                      {teams.length} {uiText('activeRegisteredTeam')}{teams.length === 1 ? '' : uiText('s')}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </SectionCard>

          {stoppedTournaments.length > 0 && (
            <SectionCard title={uiText('stoppedTournaments')}>
              <ProfileTournamentList tournaments={stoppedTournaments} emptyMessage={uiText('noStoppedTournaments')} />
            </SectionCard>
          )}
        </div>
      </div>
      <NoticeDialog message={notice} onClose={closeNotice} />
    </main>
  );
};
