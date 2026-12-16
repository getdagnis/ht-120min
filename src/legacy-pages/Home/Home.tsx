'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { supabase } from '../../lib/supabase';
import { Button } from '../../components/Button/Button';
import { Card } from '../../components/Card/Card';
import { HeroCard } from '../../components/Card/HeroCard';
import { TournamentCard } from '../../components/Card/TournamentCard';
import { TournamentCardContent } from '../../components/Card/TournamentCardContent';
import { SectionCard } from '../../components/Card/SectionCard';
import { FaqRenderer } from '../../components/Faq/FaqRenderer';
import { MottoWidget } from '../../components/MottoWidget/MottoWidget';
import { ReusableWidget } from '../../components/ReusableWidget/ReusableWidget';
import { TinderWidget } from '../../components/TinderWidget/TinderWidget';
import { SupportersWall } from '../../components/SupportersWall/SupportersWall';
import { SidebarPollWidget } from '../../components/SidebarPollWidget/SidebarPollWidget';
import { WelcomeModal } from '../../components/WelcomeModal/WelcomeModal';
import { FundraiserModal } from '../../components/Fundraiser/FundraiserModal';
import { GlobalChatWidget } from '../../components/GlobalChatWidget/GlobalChatWidget';
import { GlobalActivityWidget } from '../../components/GlobalActivityWidget/GlobalActivityWidget';
import { Link as ScrollTo, Element } from 'react-scroll';
import { getMatchDateForRound } from '../../utils/match-schedule';
import { getTournamentNextMatchDate } from '../../utils/tournament-next-match';
import { getPublishedFaqSections } from '../../constants/faq-essential';
import { dismissWelcome, hasDismissedWelcome, HOME_WELCOME_KEY, WELCOME_MODALS_ENABLED } from '../../utils/welcome-modals';
import { Trophy, Heartbeat, CaretLeft, ArrowRight, Star, FolderOpen, ChatText } from 'phosphor-react';
import styles from './Home.module.sass';
import type { HomeInitialData } from '../../app/_data/public-data';
import { useLocale } from '../../i18n/LocaleProvider';
import { toLocalePath } from '../../next/locale-path';
import { NewsArticle, type NewsPost } from '../../components/TournamentTabs/NewsTab';
import { buildNewsArticlePreview } from '../../utils/news-preview';
import { useAuth } from '../../hooks/useAuth';
import { useTranslations } from 'next-intl';
import { isCurrentParticipantTeam } from '../../utils/team-state';
import { formatTournamentName } from '../../utils/tournament-names';
import {
  compareTournamentListing,
  groupHomepageCollections,
  selectCollectionHomepageMembers,
} from '../../utils/tournament-collections';
import type { PublicCollection } from '../../utils/tournament-collections';
import { loadTournamentListingSignals } from '../../utils/tournament-listing-signals';

const FORUM_LINK = 'https://www.hattrick.org/goto.ashx?path=/Forum/Read.aspx?n=1&nm=32&t=17685273&v=0';
const SHOW_FAQ = true;
const EXOTIC_HFI_ANCHOR_ID = 'exotic-small-hfi-leagues';

interface DBTeamMatch {
  id: string;
  completed: boolean;
  home_goals: number | null;
  away_goals: number | null;
  went_120: boolean;
  status: 'not_arranged' | 'arranged' | 'ongoing' | 'misarranged' | 'finished';
  home_team_id: string | null;
  away_team_id: string | null;
  scheduled_for?: string | null;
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
  schedule_start_slot?: string | null;
  registration_closed_at?: string | null;
  description?: string | null;
  show_description?: boolean | null;
  is_featured?: boolean | null;
  is_private: boolean;
  is_test?: boolean | null;
  status?: string | null;
  is_archived?: boolean | null;
  season: number;
  thumbnail_index?: number;
  image_url?: string;
  rounds: DBRound[] | null;
  teams: {
    id: string;
    name: string;
    ht_team_id: number;
    joined_via_oauth: boolean;
    active?: boolean | null;
    reserve_active?: boolean | null;
    is_placeholder?: boolean | null;
  }[];
}

interface DBWarning {
  round_id: string;
  team_id: string;
}

interface Tournament extends DBTournament {
  hasNewsArticle?: boolean;
  updated_at?: string | null;
  scoring_mode: string | null | undefined;
  league_category: string | null | undefined;
  country_limit: string | null;
  country_limit_format?: 'country_id' | 'league_id' | null;
  max_teams: number | null;
  validatedTeamCount: number;
  totalRounds: number;
  completedRounds: number;
  totalMatches: number;
  completedMatches: number;
  activityScore: number;
  teamCount: number;
  nextMatchDate: Date | null;
  plannedStartDate: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  is_featured: boolean;
}

interface TopTeam {
  name: string;
  ht_team_id: number;
  achievements120min: number;
}

interface TopTournament {
  name: string;
  slug: string;
  completedMatches: number;
}

interface HomeWeeklyPost {
  id: string;
  tournament_id: string;
  tournament_slug: string;
  tournament_name: string;
  tournament_display_name: string;
  title: string | null;
  content: string;
  image_url: string | null;
  author_name: string;
  author_team_id: string | null;
  author_ht_user_id: number | null;
  author_team_name: string | null;
  tournament_image_url: string | null;
  tournament_league_category: string | null | undefined;
  tournament_country_limit: string | number | null | undefined;
  tournament_country_limit_format: 'country_id' | 'league_id' | null | undefined;
  is_admin: boolean | null;
  created_at: string;
}

interface HomeWeeklyRawPost {
  id: string;
  tournament_id: string;
  title: string | null;
  content: string;
  author_name: string;
  author_team_id: string | null;
  author_ht_user_id: number | null;
  is_admin: boolean | null;
  created_at: string;
  tournament:
    | {
        id: string;
        name: string;
        slug: string;
        is_private: boolean;
        is_test?: boolean | null;
        status?: string | null;
        is_archived?: boolean | null;
        image_url?: string | null;
        country_limit?: string | number | null;
        country_limit_format?: 'country_id' | 'league_id' | null;
        league_category?: string | null;
      }
    | {
        id: string;
        name: string;
        slug: string;
        is_private: boolean;
        is_test?: boolean | null;
        status?: string | null;
        is_archived?: boolean | null;
        image_url?: string | null;
        country_limit?: string | number | null;
        country_limit_format?: 'country_id' | 'league_id' | null;
        league_category?: string | null;
      }[]
    | null;
}

const firstRelation = <T,>(value: T | T[] | null | undefined): T | null => {
  if (!value) return null;
  return Array.isArray(value) ? value[0] || null : value;
};

function reviveInitialTournament(tournament: HomeInitialData['featuredTournaments'][number]): Tournament {
  return {
    ...tournament,
    nextMatchDate: tournament.nextMatchDate ? new Date(tournament.nextMatchDate) : null,
    plannedStartDate: tournament.plannedStartDate ? new Date(tournament.plannedStartDate) : null,
    startedAt: tournament.startedAt ? new Date(tournament.startedAt) : null,
    finishedAt: tournament.finishedAt ? new Date(tournament.finishedAt) : null,
  } as Tournament;
}

const ForumWidget = () => {
  const t = useTranslations('Home');

  return (
    <ReusableWidget
      title={t('forumTitle')}
      icon={<ChatText size={20} weight="bold" />}
      footer={
        <a href="https://www.hattrick.org/goto.ashx?path=/Forum/Overview.aspx?v=0&f=1558036" target="_blank">
          {t('forumLink')} <ArrowRight size={12} weight="bold" />
        </a>
      }
    >
      <p>{t('forumDescription')}</p>
    </ReusableWidget>
  );
};

export const Home: React.FC<{ initialData?: HomeInitialData }> = ({ initialData }) => {
  const router = useRouter();
  const { locale } = useLocale();
  const t = useTranslations('Home');
  const [showWelcome, setShowWelcome] = useState(false);
  const [featuredTournaments, setFeaturedTournaments] = useState<Tournament[]>(() =>
    (initialData?.featuredTournaments || []).map(reviveInitialTournament),
  );
  const [activeTournaments, setActiveTournaments] = useState<Tournament[]>(() =>
    (initialData?.activeTournaments || []).map(reviveInitialTournament),
  );
  const [openTournaments, setOpenTournaments] = useState<Tournament[]>(() =>
    (initialData?.openTournaments || []).map(reviveInitialTournament),
  );
  const [collections, setCollections] = useState<PublicCollection<Tournament>[]>(() =>
    (initialData?.collections || []).map((collection) => ({
      ...collection,
      members: collection.members.map((member) => ({
        ...member,
        tournament: reviveInitialTournament(member.tournament),
      })),
    })),
  );
  const [topTeams, setTopTeams] = useState<TopTeam[]>(() => initialData?.topTeams || []);
  const [topActiveTournaments, setTopActiveTournaments] = useState<TopTournament[]>(
    () => initialData?.topActiveTournaments || [],
  );
  const [latestWeeklyPosts, setLatestWeeklyPosts] = useState<HomeWeeklyPost[]>(() => initialData?.weeklyPosts || []);
  const { profile } = useAuth();
  const faqContent = useMemo(() => getPublishedFaqSections(), []);
  const faqMessages = t.raw('faq') as {
    sections: Record<string, { title: string }>;
    items: Record<string, { question: string; answer: string }>;
  };
  const localizedFaqContent = faqContent.map((section) => ({
    ...section,
    title: faqMessages.sections[section.id]?.title ?? section.title,
    items: section.items.map((item) => ({
      ...item,
      question: faqMessages.items[item.id]?.question ?? item.question,
      answer: faqMessages.items[item.id]?.answer ?? item.answer,
    })),
  }));

  const showFaq = faqContent.length > 0 && SHOW_FAQ;
  const exoticHfiTournaments = collections.find((collection) => collection.slug === 'exotic-hfi')?.members || [];

  const fetchLatestWeeklyPosts = useCallback(async () => {
    const twoMonthsAgo = new Date();
    twoMonthsAgo.setMonth(twoMonthsAgo.getMonth() - 2);

    const { data, error } = await supabase
      .from('news_posts')
      .select(
        `
      id,
      tournament_id,
      title,
      content,
      image_url,
      author_name,
      author_team_id,
      author_ht_user_id,
      is_admin,
      created_at,
      tournament:current_tournaments!news_posts_tournament_id_fkey (
        id,
        name,
        slug,
        is_private,
        is_test,
        status,
        is_archived,
        image_url,
        country_limit,
        country_limit_format,
        league_category
      )
    `,
      )
      .eq('is_admin', true)
      .gte('created_at', twoMonthsAgo.toISOString())
      .order('created_at', { ascending: false })
      .limit(3);

    if (error) {
      console.error('Could not load 120min Weekly frontpage posts:', error.message);
      return;
    }

    const rows = ((data || []) as unknown as HomeWeeklyRawPost[])
      .map((post) => {
        const tournament = firstRelation(post.tournament);

        return {
          post,
          tournament,
        };
      })
      .filter(({ tournament }) => {
        return (
          tournament &&
          !tournament.is_private &&
          !tournament.is_test &&
          !tournament.is_archived &&
          tournament.status !== 'planning' && tournament.status !== 'stopped' &&
          tournament.status !== 'archived'
        );
      })
      .map(({ post, tournament }) => ({
        id: post.id,
        tournament_id: post.tournament_id,
        tournament_slug: tournament?.slug || '',
        tournament_name: tournament?.name || t('fallbackTournamentName'),
        tournament_display_name: formatTournamentName(tournament?.name || t('fallbackTournamentName'), {
          countryLimit: tournament?.country_limit,
          includeCountryFlag: true,
        }),
        title: post.title,
        content: post.content,
        image_url: post.image_url || null,
        author_name: post.author_name,
        author_team_id: null,
        author_ht_user_id: post.author_ht_user_id,
        author_team_name: null,
        tournament_image_url: tournament?.image_url || null,
        tournament_league_category: tournament?.league_category,
        tournament_country_limit: tournament?.country_limit,
        tournament_country_limit_format: tournament?.country_limit_format,
        is_admin: true,
        created_at: post.created_at,
      }));

    setLatestWeeklyPosts(rows);
  }, [t]);

  useEffect(() => {
    if (initialData?.weeklyPosts) return;
    const timer = window.setTimeout(() => {
      void fetchLatestWeeklyPosts();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [fetchLatestWeeklyPosts, initialData?.weeklyPosts]);

  useEffect(() => {
    if (window.location.hash !== `#${EXOTIC_HFI_ANCHOR_ID}` || exoticHfiTournaments.length === 0) return;

    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        document.getElementById(EXOTIC_HFI_ANCHOR_ID)?.scrollIntoView({ block: 'start' });
      });
    });

    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [exoticHfiTournaments.length]);

  useEffect(() => {
    if (!WELCOME_MODALS_ENABLED) return;
    const id = setTimeout(() => {
      if (!hasDismissedWelcome(HOME_WELCOME_KEY)) {
        setShowWelcome(true);
      }
    }, 0);

    return () => clearTimeout(id);
  }, []);

  const closeWelcome = () => {
    setShowWelcome(false);
  };

  const acceptWelcome = () => {
    dismissWelcome(HOME_WELCOME_KEY);
    setShowWelcome(false);
  };

  const fetchTournaments = useCallback(async () => {
    try {
      // Fetch tournaments with validated team counts
      const { data: tournaments, error: tError } = await supabase
        .from('current_tournaments')
        .select(
          `
          id, 
          name, 
          slug, 
          created_at,
          schedule_start_slot,
          registration_closed_at,
          description,
          show_description,
          is_featured,
          is_private,
          is_test,
          status,
          is_archived,
          season,
          thumbnail_index,
          image_url,
          country_limit,
          country_limit_format,
          scoring_mode,
          league_category,
          max_teams,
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
              chpp_match_date,
              home_team:teams!matches_home_team_id_fkey(country_name),
              away_team:teams!matches_away_team_id_fkey(country_name)
            )
          ),
          teams:current_teams!teams_tournament_id_fkey (
            id,
            name,
            ht_team_id,
            joined_via_oauth,
            active,
            reserve_active,
            is_placeholder
          )
        `,
        )
        .eq('is_private', false);

      if (tError) throw tError;

      if (tournaments) {
        const [collectionResult, membershipResult] = await Promise.all([
          supabase
            .from('tournament_collections')
            .select('id,slug,title,description,banner_url,homepage_group,display_order')
            .eq('is_published', true),
          supabase
            .from('tournament_collection_memberships')
            .select('collection_id,tournament_id,is_featured,display_order'),
        ]);
        if (collectionResult.error || membershipResult.error) throw new Error('Could not load collections.');
        const publishedCollectionIds = new Set((collectionResult.data || []).map((collection) => collection.id));
        const memberIds = new Set(
          (membershipResult.data || [])
            .filter((member) => publishedCollectionIds.has(member.collection_id))
            .map((member) => member.tournament_id),
        );
        const publicCards = new Map<string, Tournament>();
        const { data: warningsRaw } = await supabase
          .from('fixture_warnings')
          .select('round_id, team_id')
          .eq('active', true);
        const warnings = warningsRaw as unknown as DBWarning[] | null;

        const featured: Tournament[] = [];
        const active: Tournament[] = [];
        const open: Tournament[] = [];
        const team120Stats: Record<number, { name: string; count: number }> = {};
        const tournamentsData = tournaments as unknown as DBTournament[];
        const listingSignals = await loadTournamentListingSignals(
          supabase,
          tournamentsData
            .filter((t) => !t.is_test && !t.is_archived && t.status !== 'stopped' && t.status !== 'archived')
            .map((t) => t.id),
        );

        tournamentsData
          .filter((t) => !t.is_test && t.status !== 'stopped' && t.status !== 'archived' && !t.is_archived)
          .forEach((t: DBTournament) => {
            const currentRounds = (t.rounds ?? []).filter((round) => (round.season_number ?? t.season) === t.season);
            // Count validated teams
            const participantTeams = t.teams.filter(isCurrentParticipantTeam);
            const validatedTeamCount = participantTeams.filter((team) => team.joined_via_oauth).length;

            const totalRounds = currentRounds.length;
            const completedRounds =
              currentRounds.filter((round) => {
                const matches = round.matches ?? [];
                return matches.length > 0 && matches.every((m) => m.completed || m.status === 'misarranged');
              }).length ?? 0;
            const allMatches = currentRounds.flatMap((r) => r.matches ?? []);
            const totalMatches = allMatches.length;
            // Count finished or misarranged as completed
            const completedMatches = allMatches.filter((m) => m.completed || m.status === 'misarranged').length;
            const isClosed = totalMatches > 0 && totalMatches === completedMatches;
            const isGenerated = currentRounds.length > 0;
            const nextMatchDate = isGenerated && !isClosed ? getTournamentNextMatchDate(currentRounds, warnings) : null;
            const allMatchDates = currentRounds.flatMap((round) =>
              (round.matches ?? []).map((match) => getMatchDateForRound(round, match, match.home_team?.country_name)),
            );
            const completedMatchDates = currentRounds.flatMap((round) =>
              (round.matches ?? [])
                .filter((match) => match.completed || match.status === 'misarranged')
                .map((match) => getMatchDateForRound(round, match, match.home_team?.country_name)),
            );
            const plannedStartDate = t.schedule_start_slot ? new Date(t.schedule_start_slot) : null;
            const startedAt =
              allMatchDates.sort((a, b) => a.getTime() - b.getTime())[0] ?? plannedStartDate ?? new Date(t.created_at);
            const finishedAt = completedMatchDates.sort((a, b) => a.getTime() - b.getTime()).at(-1) ?? null;

            allMatches.forEach((m) => {
              if (m.completed && m.went_120) {
                const homeTeam = t.teams.find((team) => team.id === m.home_team_id);
                const awayTeam = t.teams.find((team) => team.id === m.away_team_id);

                if (homeTeam && homeTeam.ht_team_id) {
                  if (!team120Stats[homeTeam.ht_team_id])
                    team120Stats[homeTeam.ht_team_id] = { name: homeTeam.name, count: 0 };
                  team120Stats[homeTeam.ht_team_id].count++;
                }
                if (awayTeam && awayTeam.ht_team_id) {
                  if (!team120Stats[awayTeam.ht_team_id])
                    team120Stats[awayTeam.ht_team_id] = { name: awayTeam.name, count: 0 };
                  team120Stats[awayTeam.ht_team_id].count++;
                }
              }
            });

            const tournamentObj = {
              ...t,
              description: t.show_description ? (t.description || '').trim().slice(0, 600) || null : null,
              hasNewsArticle: listingSignals.hasNewsArticle.has(t.id),
              updated_at: listingSignals.updatedAt.get(t.id) || t.created_at,
              rounds: currentRounds,
              totalRounds,
              completedRounds,
              totalMatches,
              completedMatches,
              activityScore: completedMatches,
              teamCount: participantTeams.length,
              nextMatchDate,
              plannedStartDate,
              startedAt,
              finishedAt,
              validatedTeamCount,
              is_featured: Boolean(t.is_featured),
            };

            publicCards.set(t.id, tournamentObj as Tournament);
            if (tournamentObj.is_featured) featured.push(tournamentObj as Tournament);
            if (t.status === 'planning') return;
            if (t.status === 'recruiting') { open.push(tournamentObj as Tournament); return; }
            if (memberIds.has(t.id)) return;

            if (isGenerated && !isClosed && t.status !== 'finished') {
              active.push(tournamentObj as Tournament);
            } else if (!isGenerated && t.status !== 'finished') {
              open.push(tournamentObj as Tournament);
            }
          });

        setFeaturedTournaments(featured.sort(compareTournamentListing));
        setActiveTournaments(active.sort(compareTournamentListing));
        setOpenTournaments(open.sort(compareTournamentListing));
        setCollections(
          (collectionResult.data || [])
            .map((collection) => ({
              id: collection.id,
              slug: collection.slug,
              title: collection.title,
              description: collection.description,
              bannerUrl: collection.banner_url,
              homepageGroup: collection.homepage_group ?? null,
              displayOrder: collection.display_order,
              members: (membershipResult.data || [])
                .filter((member) => member.collection_id === collection.id)
                .flatMap((member) => {
                  const tournament = publicCards.get(member.tournament_id);
                  return tournament
                    ? [{ tournament, isFeatured: member.is_featured, displayOrder: member.display_order }]
                    : [];
                }),
            }))
            .sort((a, b) => a.displayOrder - b.displayOrder || a.slug.localeCompare(b.slug)),
        );

        const topTeamsList = Object.entries(team120Stats)
          .map(([id, data]) => ({ ht_team_id: parseInt(id), name: data.name, achievements120min: data.count }))
          .sort((a, b) => b.achievements120min - a.achievements120min)
          .slice(0, 10);
        setTopTeams(topTeamsList);

        const topActive = active
          .map((t) => ({ name: t.name, slug: t.slug, completedMatches: t.completedMatches ?? 0 }))
          .sort((a, b) => b.completedMatches - a.completedMatches)
          .slice(0, 10);
        setTopActiveTournaments(topActive);
      }
    } catch (err: unknown) {
      console.error('Error fetching tournaments:', err instanceof Error ? err.message : 'Unknown error');
    }
  }, []);

  useEffect(() => {
    if (initialData) return;
    const timer = setTimeout(() => {
      fetchTournaments();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchTournaments, initialData]);

  const renderTournamentCard = (t: Tournament, options: { join?: boolean } = {}) => {
    const tournamentHref = toLocalePath(locale, `/t/${t.slug}`);
    const card = (
      <TournamentCard
        id={t.id}
        className={styles.tournamentCard}
        thumbnailIndex={t.thumbnail_index}
        imageUrl={t.image_url}
        countryLimit={t.country_limit}
        countryLimitFormat={t.country_limit_format}
        scoringMode={t.scoring_mode}
        leagueCategory={t.league_category}
        joinHref={options.join ? tournamentHref : undefined}
      >
        <TournamentCardContent
          tournament={t}
          trailing={<CaretLeft size={18} weight="regular" className={styles.tArrow} />}
        />
      </TournamentCard>
    );

    return options.join ? (
      <div
        key={t.id}
        className={styles.tournamentLink}
        role="link"
        data-navigation-href={tournamentHref}
        tabIndex={0}
        onClick={(event) => {
          if (event.target instanceof HTMLElement && event.target.closest('a,button')) return;
          router.push(tournamentHref);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.currentTarget.click();
        }}
      >
        {card}
      </div>
    ) : (
      <Link key={t.id} href={tournamentHref} className={styles.tournamentLink}>
        {card}
      </Link>
    );
  };

  return (
    <div className={styles.home}>
      <WelcomeModal
        isOpen={showWelcome}
        onClose={closeWelcome}
        onPrimaryAction={acceptWelcome}
        imageSrc="/w16-planning-4.jpg"
        imageAlt={t('welcomeImageAlt')}
        title={t('welcomeTitle')}
        buttonLabel={t('welcomeProceed')}
      >
        <strong>
          {t('welcomeIntro')} <span className="nowrap">{t('welcomeHowTo')}</span>
        </strong>
        <ul>
          <li>
            👉{' '}
            {t.rich('welcomeCreateTournament', {
              link: (chunks) => <Link href={toLocalePath(locale, '/create')}>{chunks}</Link>,
            })}
          </li>
          <li>👉 {t('welcomeExploreManagement')}</li>
          <li>👉 {t('welcomeCreateRealCup')}</li>
          {/* <li>👉 If not into cups — post an ad in HT-Tinder!</li> */}
        </ul>

        <p>
          {t.rich('welcomeForumMore', {
            link: (chunks) => (
              <a href={FORUM_LINK} target="_blank" rel="noreferrer">
                {chunks}
              </a>
            ),
          })}
        </p>
      </WelcomeModal>

      <div className={styles.container}>
        <div className={styles.heroBand}>
          <HeroCard className={styles.heroCard}>
            <section className={styles.hero}>
              <h1 className={styles.hiddenH1}>{t('appName')}</h1>
              <img src="/hero-logo-2.png" alt={t('appName')} className={styles.heroImg} />
              <p className={styles.subtitle}>
                {t('heroSubtitle')}
              </p>
              <div className={styles.ctaBtns}>
                <Button
                  size="lg"
                  onClick={() => router.push(toLocalePath(locale, '/create'))}
                  variant="secondaryYellow"
                >
                  <Trophy size={22} weight="regular" /> {t('createTournament')}
                </Button>
                <ScrollTo to="opentours" smooth={true} duration={600} offset={-30}>
                  <Button size="lg" variant="secondaryHero">
                    <ArrowRight size={22} weight="regular" /> {t('joinTournament')}
                  </Button>
                </ScrollTo>
              </div>
            </section>
          </HeroCard>
        </div>
        <FundraiserModal />
        <MottoWidget />
        <Element name="opentours" />
        <div className={styles.mainGrid}>
          <div className={styles.leftColumn}>
            {featuredTournaments.length > 0 && (
              <section className={styles.activeSection}>
                <div className={styles.sectionHeader}>
                  <Star size={24} weight="regular" className={styles.sectionIcon} />
                  <h2>{t('featuredTournaments')}</h2>
                </div>
                <div className={styles.tournamentGrid}>
                  {[...featuredTournaments].sort(compareTournamentListing).map((t) => renderTournamentCard(t))}
                </div>
              </section>
            )}

            {groupHomepageCollections(collections).map((group) => (
              <section key={group.id} className={styles.activeSection}>
                <div className={styles.sectionHeader}>
                  <Trophy size={24} weight="regular" className={styles.sectionIcon} />
                  <h2>{group.title}</h2>
                </div>
                {group.collections.map((collection) => (
                  <div
                    key={collection.id}
                    id={collection.slug === 'exotic-hfi' ? EXOTIC_HFI_ANCHOR_ID : undefined}
                    className={`${styles.collectionEntry} ${styles.anchorTarget}`}
                  >
                    {collection.bannerUrl && (
                      <Link href={toLocalePath(locale, `/collection/${collection.slug}`)}>
                        <img className={styles.collectionBanner} src={collection.bannerUrl} alt={collection.title} />
                      </Link>
                    )}
                    <h3 className={collection.bannerUrl ? styles.collectionHeading : styles.collectionTitle}>
                      {collection.title}
                    </h3>
                    <div className={styles.tournamentGrid}>
                      {selectCollectionHomepageMembers(collection.members).map((member) =>
                        renderTournamentCard(member.tournament),
                      )}
                    </div>
                    <Button
                      type="button"
                      className={styles.collectionLink}
                      variant="showMore"
                      size="lg"
                      fullWidth
                      onClick={() => router.push(toLocalePath(locale, `/collection/${collection.slug}`))}
                    >
                      <ArrowRight size={22} weight="regular" />
                      {collection.slug === 'exotic-hfi'
                        ? t('allExoticHfiLeagues')
                        : t('allCollectionTournaments', { title: collection.title })}
                    </Button>
                  </div>
                ))}
              </section>
            ))}

            {activeTournaments.length > 0 && (
              <section className={styles.activeSection}>
                <div className={styles.sectionHeader}>
                  <Heartbeat size={24} weight="regular" className={styles.sectionIcon} />
                  <h2>{t('ongoingTournaments')}</h2>
                </div>
                <div className={styles.tournamentGrid}>
                  {[...activeTournaments].sort(compareTournamentListing).map((t) => renderTournamentCard(t))}
                </div>
              </section>
            )}

            {openTournaments.length > 0 && (
              <section className={styles.activeSection}>
                <div className={styles.sectionHeader}>
                  <FolderOpen size={24} className={styles.sectionIcon} />
                  <h2>{t('recruitingTournaments')}</h2>
                </div>

                <div className={styles.tournamentGrid}>
                  {[...openTournaments]
                    .sort(compareTournamentListing)
                    .map((t) => renderTournamentCard(t, { join: true }))}
                </div>
              </section>
            )}

            {latestWeeklyPosts.length > 0 && (
              <section className={styles.homeWeekly}>
                <div className={styles.homeWeeklyList}>
                  {latestWeeklyPosts.map((post) => {
                    const preview = buildNewsArticlePreview(post);
                    const normalizedPost: NewsPost = {
                      id: post.id,
                      tournament_id: post.tournament_id,
                      tournament_slug: post.tournament_slug,
                      tournament_name: post.tournament_name,
                      title: post.title,
                      content: post.content,
                      image_url: post.image_url,
                      author_name: post.author_name,
                      author_team_id: post.author_team_id,
                      author_ht_user_id: post.author_ht_user_id,
                      is_admin: Boolean(post.is_admin),
                      created_at: post.created_at,
                    };

                    return (
                      <SectionCard
                        key={post.id}
                        title={t('weeklySectionTitle')}
                        className={styles.homeWeeklyCard}
                      >
                        <NewsArticle
                          post={normalizedPost}
                          preview={preview}
                          tournamentImageUrl={post.tournament_image_url}
                          taglineLabel={post.tournament_display_name}
                          taglineHref={toLocalePath(locale, `/t/${post.tournament_slug}`)}
                          visitHref={toLocalePath(
                            locale,
                            preview.truncated ? `/t/${post.tournament_slug}?tab=news` : `/t/${post.tournament_slug}`,
                          )}
                          visitLabel={preview.truncated ? t('weeklyReadFull') : t('weeklyVisitCup')}
                        />
                      </SectionCard>
                    );
                  })}
                </div>
              </section>
            )}

            {showFaq && <FaqRenderer sections={localizedFaqContent} className={`${styles.faqRenderer} ${styles.faqDesktop}`} />}
          </div>

          <aside className={styles.rightColumn}>
            <div className={styles.tinderSlot}>
              <TinderWidget className={styles.marketplaceWrapper} />
            </div>
            <GlobalChatWidget myHtUserId={profile?.hattrick_user_id ?? null} />
            <GlobalActivityWidget initialEntries={initialData?.activity || []} locale={locale} />
            <ForumWidget />
            <div className={styles.sidebarRest}>
              <SidebarPollWidget myHtUserId={profile?.hattrick_user_id ? Number(profile.hattrick_user_id) : null} />
              <SupportersWall />
              <div className={styles.sectionHeader}>
                <Star size={24} weight="regular" className={styles.sectionIcon} />
                <h2>{t('monthlyBest')}</h2>
              </div>
              {topTeams.length > 0 && (
                <SectionCard title={t('topTenTeams')} className={styles.statsCard}>
                  <ol className={styles.statsList}>
                    {topTeams.map((team, idx) => (
                      <li key={team.ht_team_id}>
                        <div className={styles.statItem}>
                          <span className={styles.rank}>{idx + 1}.</span>
                          <span className={styles.name}>{team.name}</span>
                          <span className={styles.value}>{team.achievements120min}</span>
                        </div>
                      </li>
                    ))}
                  </ol>
                </SectionCard>
              )}

              {topActiveTournaments.length > 0 && (
                <SectionCard title={t('mostActive')} className={styles.statsCard}>
                  <ul className={styles.statsList}>
                    {topActiveTournaments.map((t) => (
                      <li key={t.slug}>
                        <div className={styles.statItem}>
                          <Link href={toLocalePath(locale, `/t/${t.slug}`)} className={styles.name}>
                            {t.name}
                          </Link>
                          <span className={styles.value}>{t.completedMatches}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </SectionCard>
              )}
            </div>
          </aside>
        </div>
        <h2 className={styles.featuresH2}>{t('perfectToolHeading')}</h2>
        <div className={styles.features}>
          <Card className={styles.feature}>
            <div className={styles.featureImg1} />
            <h3>{t('featureRunHeading')}</h3>
            <p>
              {t('featureRunDescription')}
            </p>
          </Card>
          <Card className={styles.feature}>
            <div className={styles.featureImg2} />
            <h3>{t('featureManagersHeading')}</h3>
            <p>
              {t('featureManagersDescription')}
            </p>
          </Card>
          <Card className={styles.feature}>
            <div className={styles.featureImg3} />
            <h3>{t('featureRivalriesHeading')}</h3>
            <p>
              {t('featureRivalriesDescription')}
            </p>
          </Card>
        </div>{' '}
        <div className={styles.ctaBtns}>
          <Button size="lg" onClick={() => router.push(toLocalePath(locale, '/create'))} variant="secondaryYellow">
            <Trophy size={22} weight="regular" /> {t('createTournament')}
          </Button>
          <ScrollTo to="opentours" smooth={true} duration={600} offset={-20}>
            <Button size="lg" variant="secondaryHero">
              <ArrowRight size={22} weight="regular" /> {t('joinTournament')}
            </Button>
          </ScrollTo>
        </div>
        {showFaq && <FaqRenderer sections={localizedFaqContent} className={`${styles.faqRenderer} ${styles.faqMobile}`} />}
      </div>
    </div>
  );
};
