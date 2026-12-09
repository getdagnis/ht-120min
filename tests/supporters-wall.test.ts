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

test('homepage shows five newest supporters plus one random pioneer without duplicate managers', () => {
  const entries = selectWallEntries([7, 6, 5, 4, 3, 2, 1].map(purchase), 'compact', 12);
  assert.equal(entries.length, 6);
  assert.deepEqual(entries.slice(0, 5).map(({ id }) => id), ['7', '6', '5', '4', '3']);
  assert.equal(entries[5].isPioneer, true);
  assert.equal(new Set(entries.map(({ id }) => id)).size, 6);
});

test('fewer than five supporters fill the homepage with distinct pioneers', () => {
  const none = selectWallEntries([], 'compact', 7);
  assert.equal(none.length, 6);
  assert.equal(none[0].id, CCALM_ID);
  assert.equal(none[0].isManualSupporter, true);
  assert.equal(none[0].isPioneer, true);
  assert.equal(none.slice(1).every(({ isPioneer, isSupporter }) => isPioneer && !isSupporter), true);
  assert.equal(new Set(none.map(({ id }) => id)).size, 6);

  const one = selectWallEntries([purchase(42)], 'compact', 7);
  assert.equal(one.length, 6);
  assert.deepEqual(one.slice(0, 2).map(({ id }) => id), ['42', CCALM_ID]);
  assert.equal(one.slice(2).every(({ isPioneer }) => isPioneer), true);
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
