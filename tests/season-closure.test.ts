import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewSeasonClosure, type SeasonClosureRound } from '../src/utils/season-closure.js';

const now = Date.parse('2026-12-09T12:00:00Z');
const old = '2026-11-08T19:00:00Z';
const future = '2026-12-10T19:00:00Z';

function round(overrides: Partial<SeasonClosureRound> = {}): SeasonClosureRound {
  return {
    id: 'round', round_number: 1, phase: 'regular', phase_status: 'materialized',
    is_unscored: false, reserved_slot_date: old,
    matches: [{
      id: 'match', home_team_id: 'home', away_team_id: 'away', ht_match_id: 123,
      completed: false, status: 'arranged', schedule_resolution: 'pending',
      scheduled_for: old, chpp_match_date: null,
    }],
    ...overrides,
  };
}

test('completed results can close normally; old missing results can close as incomplete', () => {
  const completed = round({ phase_status: 'completed', matches: [{ ...round().matches[0], completed: true, status: 'finished' }] });
  assert.equal(reviewSeasonClosure([completed], null, now).canFinishNormally, true);
  const unresolved = reviewSeasonClosure([round()], null, now);
  assert.equal(unresolved.canFinishNormally, false);
  assert.equal(unresolved.canFinishIncomplete, true);
  assert.deepEqual(unresolved.issues.map((item) => item.reason), ['round_unfinished', 'result_missing']);
});

test('rescheduled future and genuinely ongoing linked matches block incomplete closure', () => {
  assert.equal(reviewSeasonClosure([round({ matches: [{ ...round().matches[0], chpp_match_date: future }] })], null, now).canFinishIncomplete, false);
  assert.equal(reviewSeasonClosure([round({ matches: [{ ...round().matches[0], status: 'ongoing', scheduled_for: '2026-12-09T11:00:00Z' }] })], null, now).canFinishIncomplete, false);
  assert.equal(reviewSeasonClosure([round({ matches: [{ ...round().matches[0], scheduled_for: '2026-12-09T11:00:00Z' }] })], null, now).canFinishIncomplete, false);
  assert.equal(reviewSeasonClosure([round({ matches: [{ ...round().matches[0], status: 'ongoing' }] })], null, now).canFinishIncomplete, true);
});

test('postseason without a completed championship stays blocked', () => {
  const playoff = round({ phase: 'postseason' });
  assert.equal(reviewSeasonClosure([playoff], null, now).canFinishIncomplete, false);
  assert.equal(reviewSeasonClosure([playoff], 'champion', now).canFinishIncomplete, false);
});

test('overdue unlinked fixtures remain visible without inventing results', () => {
  const unlinked = round({ matches: [{ ...round().matches[0], ht_match_id: null }] });
  const result = reviewSeasonClosure([unlinked], null, now);
  assert.equal(result.canFinishIncomplete, true);
  assert.equal(result.issues[1]?.reason, 'unplayed');
});
