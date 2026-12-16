import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowClockwise, ArrowsOut } from 'phosphor-react';
import { supabase } from '../../lib/supabase';
import { getFlagUrl } from '../../utils/ht-data';
import { Button } from '../Button/Button';
import styles from './SupportersWall.module.sass';
import { useLocale } from '../../i18n/LocaleProvider';
import { toLocalePath } from '../../next/locale-path';
import { fundraiserProduct, type FundraiserWallSupporter } from '../../../shared/fundraiser';
import { PIONEERS, PRODUCT_MESSAGES, selectWallEntries } from './supporters-wall-data';

const pioneerCupS1 = {
  '3220516': {
    label: 'Queens of the Pacific Cup 🇬🇺',
    href: '/t/queens-of-the-pacific-cup',
  },
  '3220504': {
    label: 'Queens of the Pacific Cup 🇬🇺',
    href: '/t/queens-of-the-pacific-cup',
  },
  '3220508': {
    label: 'Queens of the Pacific Cup 🇬🇺',
    href: '/t/queens-of-the-pacific-cup',
  },
  '3220514': {
    label: 'Queens of the Pacific Cup 🇬🇺',
    href: '/t/queens-of-the-pacific-cup',
  },
  '3220511': {
    label: 'Queens of the Pacific Cup 🇬🇺',
    href: '/t/queens-of-the-pacific-cup',
  },
  '6319513': {
    label: 'Oops, I Did Extra Time Again',
    href: '/t/oops-i-did-extra-time-again',
  },
  '6282071': {
    label: 'Oops, I Did Extra Time Again',
    href: '/t/oops-i-did-extra-time-again',
  },
  '13458196': {
    label: 'Oops, I Did Extra Time Again',
    href: '/t/oops-i-did-extra-time-again',
  },
} as const;

const MESSAGES = {
  founding: ['Supported HT-120min when it matters most — in the beginning! 🍺💪'],
};

type SupporterLookup = {
  manager_name?: string | null;
  country_name?: string | null;
  country_id?: number | null;
  team_name?: string | null;
};

interface SupportersWallProps {
  variant?: 'compact' | 'full';
}

function isWallSupporter(value: unknown): value is FundraiserWallSupporter {
  if (!value || typeof value !== 'object') return false;
  const supporter = value as Partial<FundraiserWallSupporter>;
  return Number.isSafeInteger(supporter.managerId) && Number(supporter.managerId) > 0 &&
    typeof supporter.name === 'string' && supporter.name.trim().length > 0 &&
    Array.isArray(supporter.itemKeys) && supporter.itemKeys.length > 0 &&
    supporter.itemKeys.every((key) => typeof key === 'string' && Boolean(fundraiserProduct(key))) &&
    (supporter.message == null || typeof supporter.message === 'string');
}

export const SupportersWall: React.FC<SupportersWallProps> = ({ variant = 'compact' }) => {
  const uiText = useTranslations('PublicUI.SupportersWall');
  const commonText = useTranslations('common');
  const router = useRouter();
  const t = useTranslations('Home');
  const { locale } = useLocale();
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [bmcSupporters, setBmcSupporters] = useState<FundraiserWallSupporter[]>([]);
  const [lookupById, setLookupById] = useState<Record<string, SupporterLookup>>({});
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let requestId = 0;
    const loadSupporters = async () => {
      const currentRequest = ++requestId;
      let purchasesLoaded = false;
      try {
        const response = await fetch('/api/app?route=fundraiser&view=wall', { cache: 'no-store' });
        if (!response.ok) throw new Error('Supporter list unavailable');
        const payload = await response.json() as { supporters?: unknown };
        if (!Array.isArray(payload.supporters)) throw new Error('Invalid supporter list');
        if (!payload.supporters.every(isWallSupporter)) throw new Error('Invalid supporter list');
        const purchases = payload.supporters as FundraiserWallSupporter[];
        if (currentRequest !== requestId) return;
        setBmcSupporters(purchases);
        setLoadError(false);
        purchasesLoaded = true;
        const supportIds = [...new Set([...PIONEERS.map(({ id }) => Number(id)),
          ...purchases.map(({ managerId }) => managerId)])];
        const profileMap: Record<string, SupporterLookup> = {};
        const teamMap: Record<string, SupporterLookup> = {};
        for (let index = 0; index < supportIds.length; index += 100) {
          const batch = supportIds.slice(index, index + 100);
          const [{ data: profilesData }, { data: teamsData }] = await Promise.all([
            supabase.from('profiles').select('hattrick_user_id, manager_name, country_name, country_id')
              .in('hattrick_user_id', batch),
            supabase.from('current_teams').select('hattrick_user_id, name').in('hattrick_user_id', batch)
              .eq('active', true).not('is_placeholder', 'is', true),
          ]);
          for (const profile of profilesData ?? []) {
            profileMap[String(profile.hattrick_user_id)] = {
              manager_name: profile.manager_name,
              country_name: profile.country_name,
              country_id: profile.country_id,
            };
          }
          for (const team of teamsData ?? []) {
            const id = String(team.hattrick_user_id);
            if (!teamMap[id]) teamMap[id] = { team_name: team.name };
          }
        }
        if (currentRequest !== requestId) return;
        setLookupById(Object.fromEntries(supportIds.map((id) => [String(id), {
          ...profileMap[String(id)], ...teamMap[String(id)],
        }])));
      } catch {
        if (currentRequest === requestId && !purchasesLoaded) setLoadError(true);
      }
    };

    void loadSupporters();
    window.addEventListener('focus', loadSupporters);
    return () => {
      requestId += 1;
      window.removeEventListener('focus', loadSupporters);
    };
  }, []);

  const renderPioneerMessage = useCallback(
    (supporterId: string) => {
      const cup = pioneerCupS1[supporterId as keyof typeof pioneerCupS1];
      if (!cup) return MESSAGES.founding[0];

      return (
        <>
          {uiText('anHonoraryPioneerMemberOfHT120minAndParticipant')}{' '}
          <Link href={toLocalePath(locale, cup.href)} className={styles.cupLink}>
            {cup.label}
          </Link>{' '}
          {uiText('inSeason1')}
        </>
      );
    },
    [locale, uiText],
  );

  const displayedSupporters = useMemo(() => {
    return selectWallEntries(bmcSupporters, variant, shuffleSeed).map((supporter) => {
      const lookup = lookupById[supporter.id];
      const flagUrl = lookup?.country_name ? getFlagUrl(lookup.country_name, lookup.country_id) : null;
      return {
        ...supporter,
        name: lookup?.manager_name || supporter.name,
        team: lookup?.team_name || supporter.team,
        country: lookup?.country_name || supporter.country,
        flag: flagUrl ? '' : supporter.flag,
        flagUrl,
      };
    });
  }, [bmcSupporters, lookupById, variant, shuffleSeed]);

  return (
    <div className={`${styles.wallWrapper} ${variant === 'full' ? styles.fullPage : ''}`}>
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <h2>{t('supportersTitle')}</h2>
        </div>
        <p className={styles.intro}>{t('supportersIntro')}</p>
        {loadError && <p className={styles.loadError} role="status">Supporter purchases are temporarily unavailable.</p>}
      </div>

      <div className={styles.grid}>
        {displayedSupporters.map((s, idx) => {
          const productMessage = s.itemKeys.map((key) => PRODUCT_MESSAGES[key]).join(' · ');
          const message = s.isManualSupporter
            ? <>{MESSAGES.founding[0]}{productMessage && <> {productMessage}</>}</>
            : s.personalMessage || productMessage || renderPioneerMessage(s.id);
          return (
          <div
            key={`${s.id}-${shuffleSeed}`}
            className={`${styles.supporterCard} ${s.isPioneer && s.isSupporter ? styles.dualBadge : ''} ${variant === 'full' ? styles.largeCard : ''}`}
            style={{ animationDelay: `${idx * 0.1}s` }}
          >
            <div className={styles.badges}>
              {s.isSupporter && <div className={`${styles.badge} ${styles.supporterBadge}`}>Supporter 🍺</div>}
              {s.isPioneer && <div className={`${styles.badge} ${styles.pioneerBadge}`}>Pioneer User 🏆</div>}
            </div>
            <div className={styles.cardFrame}>
              <div className={styles.name}>{s.name}</div>
              {(s.team || s.flagUrl || s.flag) && <div className={styles.team}>
                {s.team} {s.flagUrl ? <img src={s.flagUrl} alt="" className={styles.flag} /> : <span>{s.flag}</span>}
              </div>}
              <p className={styles.thankYou}>“{message}”</p>
            </div>
          </div>
          );
        })}
      </div>

      {variant === 'compact' && (
        <>
          <div className={styles.actions}>
            {displayedSupporters.length > 1 && <Button
              variant="outlineWhite"
              size="sm"
              onClick={() => setShuffleSeed(Math.floor(Math.random() * 0x1_0000_0000) || 1)}
              className={styles.actionBtn}
            >
              <ArrowClockwise size={18} /> {t('supportersShuffle')}
            </Button>}
            <Button
              variant="outlineWhite"
              size="sm"
              onClick={() => router.push(toLocalePath(locale, '/supporters'))}
              className={styles.actionBtn}
            >
              <ArrowsOut size={18} /> {t('supportersShowAll')}
            </Button>
          </div>
          <div className={styles.tipAction}>
            <Button
              variant="secondaryYellow"
              size="md"
              className={styles.tipBtn}
              onClick={() => window.open('https://buymeacoffee.com/dagnis', '_blank', 'noopener,noreferrer')}
            >
              {commonText('tipDevBeer')}
              <span className={styles.btnBeer} aria-hidden="true">🍺</span>
            </Button>
          </div>
        </>
      )}
    </div>
  );
};
