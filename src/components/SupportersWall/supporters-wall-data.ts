import type { FundraiserProductKey, FundraiserWallSupporter } from '../../../shared/fundraiser';

interface PioneerSeed {
  id: string;
  name: string;
  team: string;
  country: string;
  flag: string;
}

export const CCALM_ID = '3220516';
export const PIONEERS: PioneerSeed[] = [
  { id: CCALM_ID, name: 'CCalm', team: 'Tamuning Amazons', country: 'Guam', flag: '🇬🇺' },
  { id: '3220504', name: 'NinoMed', team: "'Nduje Amaranto", country: 'Guam', flag: '🇬🇺' },
  { id: '3220508', name: 'DavidLafata', team: 'The princesses of Zermatt', country: 'Guam', flag: '🇬🇺' },
  { id: '3220514', name: 'Spiderland', team: 'Challenger Deep FC', country: 'Guam', flag: '🇬🇺' },
  { id: '3220511', name: 'GM-Peter_D', team: 'Tottenham Amazons', country: 'Guam', flag: '🇬🇺' },
  { id: '6319513', name: 'jisa39', team: '', country: '', flag: '' },
  { id: '6282071', name: 'tobi_tob', team: '', country: '', flag: '' },
  { id: '13458196', name: 'Unsure', team: '', country: '', flag: '' },
];

export const PRODUCT_MESSAGES: Record<FundraiserProductKey, string> = {
  hfi: 'Supporter of Exotic HFI Series',
  flags: 'Supporter of Around the World — Flag Chasers',
  '120min': 'Supporter of 120min Strictly',
  general: 'Supporter of HT-120min',
};

export interface WallEntry extends PioneerSeed {
  isPioneer: boolean;
  isSupporter: boolean;
  isManualSupporter: boolean;
  itemKeys: FundraiserProductKey[];
  personalMessage: string | null;
}

function shuffleWithSeed<T>(items: T[], seed: number): T[] {
  const result = [...items];
  let state = seed || 1;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    const swapIndex = state % (index + 1);
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

export function selectWallEntries(
  purchases: FundraiserWallSupporter[], variant: 'compact' | 'full', shuffleSeed: number,
): WallEntry[] {
  const pioneerById = new Map(PIONEERS.map((pioneer) => [pioneer.id, pioneer]));
  const seen = new Set<string>();
  const supporters: WallEntry[] = [];

  for (const purchase of purchases) {
    const id = String(purchase.managerId);
    if (seen.has(id)) continue;
    seen.add(id);
    const pioneer = pioneerById.get(id);
    supporters.push({
      id, name: purchase.name, team: pioneer?.team ?? '', country: pioneer?.country ?? '',
      flag: pioneer?.flag ?? '', isPioneer: Boolean(pioneer), isSupporter: true,
      isManualSupporter: id === CCALM_ID, itemKeys: purchase.itemKeys,
      personalMessage: purchase.message ?? null,
    });
  }

  if (!seen.has(CCALM_ID)) {
    const ccalm = pioneerById.get(CCALM_ID)!;
    supporters.push({ ...ccalm, isPioneer: true, isSupporter: true,
      isManualSupporter: true, itemKeys: [], personalMessage: null });
    seen.add(CCALM_ID);
  }

  const pioneerOnly = PIONEERS.filter((pioneer) => !seen.has(pioneer.id)).map((pioneer): WallEntry => ({
    ...pioneer, isPioneer: true, isSupporter: false, isManualSupporter: false,
    itemKeys: [], personalMessage: null,
  }));
  if (variant === 'full') return [...supporters, ...pioneerOnly];

  const selectedSupporters = supporters.slice(0, 5);
  const selectedIds = new Set(selectedSupporters.map(({ id }) => id));
  const supporterById = new Map(supporters.map((supporter) => [supporter.id, supporter]));
  const availablePioneers = PIONEERS.filter(({ id }) => !selectedIds.has(id))
    .map((pioneer): WallEntry => supporterById.get(pioneer.id) ?? ({
      ...pioneer, isPioneer: true, isSupporter: false, isManualSupporter: false,
      itemKeys: [], personalMessage: null,
    }));
  return [...selectedSupporters, ...shuffleWithSeed(availablePioneers, shuffleSeed + 1)
    .slice(0, 6 - selectedSupporters.length)];
}
