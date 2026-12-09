import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FundraiserWallSupporter } from '../shared/fundraiser.ts';
import {
  CCALM_ID, PIONEERS, PRODUCT_MESSAGES, selectWallEntries,
} from '../src/components/SupportersWall/supporters-wall-data.ts';

const purchase = (managerId: number): FundraiserWallSupporter => ({
  managerId, name: `Manager${managerId}`,
  itemKeys: ['flags'],
});

test('homepage shows at most five latest supporters and no pioneer-only users', () => {
  const purchases = [7, 6, 5, 4, 3, 2, 1].map(purchase);
  const entries = selectWallEntries(purchases, 'compact', 0);
  assert.deepEqual(entries.map(({ id }) => id), ['7', '6', '5', '4', '3']);
  assert.equal(entries.every(({ isSupporter }) => isSupporter), true);
  const shuffled = selectWallEntries(purchases, 'compact', 12);
  assert.deepEqual(new Set(shuffled.map(({ id }) => id)), new Set(entries.map(({ id }) => id)));
});

test('homepage omits pioneer-only users when fewer than five supporters exist', () => {
  const none = selectWallEntries([], 'compact', 7);
  assert.equal(none.length, 1);
  assert.equal(none[0].id, CCALM_ID);
  assert.equal(none[0].isManualSupporter, true);
  assert.equal(none[0].isPioneer, true);
  assert.equal(none[0].isSupporter, true);

  const one = selectWallEntries([purchase(42)], 'compact', 0);
  assert.deepEqual(one.map(({ id }) => id), ['42', CCALM_ID]);
});

test('full wall keeps every pioneer, deduplicates purchases and preserves dual distinctions', () => {
  const purchases = [purchase(42), purchase(3220504), purchase(42)];
  const entries = selectWallEntries(purchases, 'full', 0);
  assert.deepEqual(entries.slice(0, 3).map(({ id }) => id), ['42', '3220504', CCALM_ID]);
  assert.equal(entries.length, PIONEERS.length + 1);
  assert.equal(new Set(entries.map(({ id }) => id)).size, entries.length);
  assert.equal(entries.find(({ id }) => id === '3220504')?.isPioneer, true);
  assert.equal(entries.find(({ id }) => id === '3220504')?.isSupporter, true);
  assert.equal(entries.find(({ id }) => id === CCALM_ID)?.isManualSupporter, true);

  const ccalmPurchase = selectWallEntries([purchase(Number(CCALM_ID))], 'full', 0);
  assert.equal(ccalmPurchase.filter(({ id }) => id === CCALM_ID).length, 1);
  assert.equal(ccalmPurchase[0].isPioneer && ccalmPurchase[0].isSupporter, true);
});

test('product descriptions are specific and personal messages can override them later', () => {
  assert.deepEqual(PRODUCT_MESSAGES, {
    hfi: 'Supporter of Exotic HFI Series',
    flags: 'Supporter of Around the World — Flag Chasers',
    '120min': 'Supporter of 120min Strictly',
    general: 'Supporter of HT-120min',
  });
  const entries = selectWallEntries([{ ...purchase(42), message: 'A real personal note' }], 'full', 0);
  assert.equal(entries[0].personalMessage, 'A real personal note');
  assert.equal(entries[0].name, 'Manager42');
  assert.equal(entries[0].team, '');
  assert.equal(entries[0].flag, '');
});
