import assert from 'node:assert/strict';
import test from 'node:test';

import { progressLengthSchedule } from '../src/server/api/_lib/length-schedule-service.js';

type FixtureStatus = 'not_arranged' | 'arranged' | 'ongoing' | 'misarranged' | 'finished';

function fixture(status: FixtureStatus, overrides: Record<string, unknown> = {}) {
  return {
    id: `fixture-${status}`,
    home_team_id: 'team-1',
    away_team_id: 'team-2',
    home_slot_id: 'slot-1',
    away_slot_id: 'slot-2',
    status,
    completed: false,
    home_goals: null,
    away_goals: null,
    went_120: false,
    total_minutes: null,
    penalty_shootout_home_goals: null,
    penalty_shootout_away_goals: null,
    schedule_resolution: 'pending',
    ht_match_id: null,
    scheduled_for: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    finished_at: null,
    ...overrides,
  };
}

function createHarness(currentFixture: ReturnType<typeof fixture>, withPendingJoin = false, failFirstCommit = false) {
  const teams = [1, 2].map((index) => ({
    id: `team-${index}`,
    name: `Team ${index}`,
    ht_team_id: 100 + index,
    hattrick_user_id: 200 + index,
    active: true,
    replacement_for_team_id: null,
    country_name: 'Latvia',
    country_id: 1,
    league_id: 1,
    league_level: 1,
    logo_url: null,
    manager_name: null,
    team_rank: index,
    reserve_active: false,
  }));
  const currentRound = {
    id: 'round-1',
    round_number: 1,
    phase: 'regular',
    phase_status: 'materialized',
    reserved_slot_id: 'S95-W12-midweek',
    reserved_slot_kind: 'midweek_friendly',
    reserved_slot_date: '2026-09-23T00:00:00.000Z',
    matches: [currentFixture],
  };
  const nextRound = {
    id: 'round-2',
    round_number: 2,
    phase: 'regular',
    phase_status: 'pending',
    reserved_slot_id: 'S95-W13-midweek',
    reserved_slot_kind: 'midweek_friendly',
    reserved_slot_date: '2099-09-30T00:00:00.000Z',
    matches: [] as Array<Record<string, unknown>>,
  };
  const warnings = [{ id: 'warning-1', round_id: 'round-1', team_id: 'team-1', active: true }];
  const pendingTeam = {
    ...teams[0], id: 'team-3', name: 'New Team', ht_team_id: 103,
    hattrick_user_id: 203, active: false, reserve_active: true, actively_waiting: true, pending_entry_round_id: null,
  };
  const tables: Record<string, Array<Record<string, unknown>>> = {
    current_tournaments: [{ id: 'tournament-1', season: 1, schedule_mode: 'length', scoring_mode: 'standard' }],
    tournament_seasons: [{
      id: 'season-1',
      schedule_plan_json: {},
      ranking_snapshot_json: [
        { team_id: 'team-1', team_rank: 1 },
        { team_id: 'team-2', team_rank: 2 },
      ],
      champion_team_id: null,
    }],
    rounds: [currentRound, nextRound],
    tournament_season_slots: [
      { id: 'slot-1', current_team_id: 'team-1' },
      { id: 'slot-2', current_team_id: 'team-2' },
    ],
    tournament_season_slot_assignments: [],
    current_teams: withPendingJoin ? [...teams, pendingTeam] : teams,
    fixture_warnings: warnings,
  };
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

  const supabase = {
    from(table: string) {
      let updateValues: Record<string, unknown> | null = null;
      let teamFilter: ((row: Record<string, unknown>) => boolean) | null = null;
      const query = {
        select() { return this; },
        eq(column: string, value: unknown) {
          if (table === 'current_teams') teamFilter = (row) => row[column] === value;
          return this;
        },
        in(column: string, values: unknown[]) {
          if (table === 'current_teams') teamFilter = (row) => values.includes(row[column]);
          return this;
        },
        order() { return this; },
        update(values: Record<string, unknown>) {
          updateValues = values;
          return this;
        },
        maybeSingle() {
          return Promise.resolve({ data: tables[table]?.[0] ?? null, error: null });
        },
        then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
          if (updateValues) {
            for (const row of tables[table] || []) Object.assign(row, updateValues);
          }
          return Promise.resolve({ data: (tables[table] || []).filter((row) => !teamFilter || teamFilter(row)), error: null }).then(resolve, reject);
        },
      };
      return query;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === 'get_waiting_admission_plan') return { data: { activeTeamIds: ['team-1', 'team-2'], teamIds: withPendingJoin ? ['team-3'] : [], rosterVersion: 'test-version' }, error: null };
      rpcCalls.push({ name, args });
      if (failFirstCommit) { failFirstCommit = false; return { data: null, error: { code: '40001', message: 'Roster changed' } }; }
      if (!['apply_length_round_transition_with_membership', 'apply_length_round_transition'].includes(name)) throw new Error(`Unexpected RPC ${name}`);

      // Model the relevant atomic SQL transition contract for service-boundary tests.
      const completedRound = (tables.rounds as typeof currentRound[]).find((round) => round.id === args.p_completed_round_id);
      const followingRound = (tables.rounds as Array<typeof currentRound | typeof nextRound>).find(
        (round) => round.round_number === (completedRound?.round_number ?? 0) + 1,
      );
      if (!completedRound || completedRound.phase_status === 'completed') {
        return { data: { advanced: false, reason: 'already_completed' }, error: null };
      }
      for (const match of completedRound.matches as Array<ReturnType<typeof fixture>>) {
        if (
          match.completed === false &&
          match.ht_match_id === null &&
          match.status !== 'finished' &&
          match.scheduled_for !== null &&
          new Date(match.scheduled_for).getTime() <= Date.now()
        ) {
          match.schedule_resolution = 'finalized_unplayed';
          match.status = 'misarranged';
        }
        if (match.completed === true && match.status === 'ongoing') match.status = 'finished';
      }
      const unresolved = completedRound.matches.some((match) => {
        const row = match as ReturnType<typeof fixture>;
        if (!row.home_team_id || !row.away_team_id) return false;
        if (row.ht_match_id !== null) return row.completed !== true && row.status !== 'finished';
        return row.completed !== true && row.status !== 'finished' && row.schedule_resolution !== 'finalized_unplayed';
      });
      if (unresolved) return { data: { advanced: false, reason: 'round_unresolved' }, error: null };

      completedRound.phase_status = 'completed';
      if (!followingRound) return { data: { advanced: true, next_round_materialized: false }, error: null };
      followingRound.matches = args.p_matches as Array<Record<string, unknown>>;
      followingRound.phase_status = 'materialized';
      return { data: { advanced: true, next_round_materialized: true }, error: null };
    },
  };

  return { supabase, currentRound, nextRound, warnings, rpcCalls, tables };
}

async function progress(harness: ReturnType<typeof createHarness>) {
  return progressLengthSchedule(
    harness.supabase as unknown as Parameters<typeof progressLengthSchedule>[0],
    'tournament-1',
    1,
  );
}

test('unlinked misarranged fixture is finalized and does not block progression', async () => {
  const harness = createHarness(fixture('misarranged'));

  const result = await progress(harness);

  assert.equal(result.advanced, true);
  assert.equal(harness.currentRound.matches[0]?.schedule_resolution, 'finalized_unplayed');
  assert.equal(harness.currentRound.matches[0]?.status, 'misarranged');
  assert.equal(harness.currentRound.phase_status, 'completed');
  assert.equal(harness.nextRound.phase_status, 'materialized');
  assert.equal(harness.rpcCalls.length, 1);
});

test('expired unlinked not-arranged fixture is finalized and does not block progression', async () => {
  const harness = createHarness(fixture('not_arranged'));

  const result = await progress(harness);

  assert.equal(result.advanced, true);
  assert.equal(harness.currentRound.matches[0]?.schedule_resolution, 'finalized_unplayed');
  assert.equal(harness.currentRound.matches[0]?.status, 'misarranged');
  assert.equal(harness.nextRound.phase_status, 'materialized');
  assert.equal(harness.rpcCalls.length, 1);
});

test('future unlinked fixture remains pending until its scheduled time', async () => {
  const harness = createHarness(fixture('not_arranged', { scheduled_for: '2099-09-23T12:00:00.000Z' }));

  const result = await progress(harness);

  assert.deepEqual(result, { advanced: false, reason: 'round_unresolved' });
  assert.equal(harness.currentRound.matches[0]?.schedule_resolution, 'pending');
  assert.equal(harness.currentRound.phase_status, 'materialized');
  assert.equal(harness.nextRound.phase_status, 'pending');
  assert.equal(harness.rpcCalls.length, 0);
});

test('expired unlinked ongoing fixture is finalized as misarranged', async () => {
  const harness = createHarness(fixture('ongoing'));

  const result = await progress(harness);

  assert.equal(result.advanced, true);
  assert.equal(harness.currentRound.matches[0]?.schedule_resolution, 'finalized_unplayed');
  assert.equal(harness.currentRound.matches[0]?.status, 'misarranged');
});

test('linked arranged, unfinished, and ongoing fixtures continue to block progression', async (t) => {
  for (const [status, overrides] of [
    ['arranged', { ht_match_id: 12345 }],
    ['not_arranged', { ht_match_id: 12345 }],
    ['misarranged', { ht_match_id: 12345, schedule_resolution: 'finalized_unplayed' }],
    ['ongoing', { ht_match_id: 12345 }],
  ] as Array<[FixtureStatus, Record<string, unknown>]>) {
    await t.test(`${status}${overrides.ht_match_id ? ' linked' : ''}`, async () => {
      const harness = createHarness(fixture(status, overrides));
      const originalMatch = structuredClone(harness.currentRound.matches[0]);

      await progress(harness);

      assert.deepEqual(harness.currentRound.matches[0], originalMatch);
      assert.equal(harness.currentRound.phase_status, 'materialized');
      assert.equal(harness.nextRound.phase_status, 'pending');
      assert.equal(harness.rpcCalls.length, 0);
    });
  }
});

test('linked finished status advances and completed linked match overrides stale ongoing status', async (t) => {
  for (const [status, overrides] of [
    ['finished', { ht_match_id: 12345 }],
    ['ongoing', { ht_match_id: 12345, completed: true }],
  ] as Array<[FixtureStatus, Record<string, unknown>]>) {
    await t.test(status, async () => {
      const harness = createHarness(fixture(status, overrides));
      const result = await progress(harness);

      assert.equal(result.advanced, true);
      assert.equal(harness.currentRound.phase_status, 'completed');
      assert.equal(harness.nextRound.phase_status, 'materialized');
    });
  }
});

test('repeated progression does not materialize duplicate next-round fixtures', async () => {
  const harness = createHarness(fixture('finished', {
    completed: true, home_goals: 1, away_goals: 0, schedule_resolution: 'played',
  }));

  const firstResult = await progress(harness);
  const firstFixtures = [...harness.nextRound.matches];
  const retryResult = await progress(harness);

  assert.equal(firstResult.advanced, true);
  assert.equal(retryResult.advanced, false);
  assert.equal(harness.nextRound.matches.length, firstFixtures.length);
  assert.deepEqual(harness.nextRound.matches, firstFixtures);
  assert.equal(harness.rpcCalls.length, 1);
});

test('next regular round pairs the pending entrant and sends its exact ID for atomic admission', async () => {
  const harness = createHarness(fixture('finished', {
    completed: true, home_goals: 1, away_goals: 0, schedule_resolution: 'played',
  }), true);
  const originalFixture = { ...harness.currentRound.matches[0] };

  const result = await progress(harness);

  assert.equal(result.advanced, true);
  assert.deepEqual(harness.currentRound.matches[0], originalFixture);
  assert.deepEqual(harness.rpcCalls[0]?.args.p_pending_team_ids, ['team-3']);
  assert.equal(harness.nextRound.matches.length, 2);
  assert.equal(harness.nextRound.matches.some((match) =>
    match.home_team_id === 'team-3' || match.away_team_id === 'team-3'), true);
});

test('a membership race replans and commits one complete round without duplicate fixtures', async () => {
  const harness = createHarness(fixture('finished', { completed: true, home_goals: 1, away_goals: 0, schedule_resolution: 'played' }), true, true);
  assert.equal((await progress(harness)).advanced, true);
  assert.equal(harness.rpcCalls.length, 2);
  assert.equal(harness.nextRound.matches.length, 2);
  assert.deepEqual(harness.rpcCalls[1]!.args.p_active_team_ids, ['team-1', 'team-2']);
  assert.deepEqual(harness.rpcCalls[1]!.args.p_pending_team_ids, ['team-3']);
  assert.equal(harness.rpcCalls[1]!.args.p_roster_version, 'test-version');
});


test('an overlapping weekend round completes independently without repeating membership admission', async () => {
  const harness = createHarness(fixture('ongoing', { ht_match_id: 123 }));
  harness.tables.rounds.push({ ...harness.currentRound, id: 'weekend-round', round_number: 3, round_source: 'organizer',
    matches: [fixture('finished', { completed: true, schedule_resolution: 'played' })] });
  assert.equal((await progress(harness)).reason, 'round_unresolved');
  assert.equal(harness.rpcCalls.length, 1);
  assert.equal(harness.rpcCalls[0].name, 'apply_length_round_transition');
  assert.equal(harness.rpcCalls[0].args.p_next_round_id, null);
  assert.equal(harness.currentRound.phase_status, 'materialized');
  assert.equal(harness.nextRound.phase_status, 'pending');
});

test('qualification waits for every counted additional round', async () => {
  const harness = createHarness(fixture('finished', { completed: true, schedule_resolution: 'played' }));
  harness.nextRound.phase = 'postseason';
  harness.tables.rounds.push({ ...harness.currentRound, id: 'weekend-round', round_number: 3, round_source: 'organizer',
    matches: [fixture('not_arranged', { scheduled_for: '2099-03-23T12:00:00Z' })] });
  assert.equal((await progress(harness)).reason, 'additional_regular_round_unresolved');
  assert.equal(harness.rpcCalls.length, 0);
  assert.equal(harness.currentRound.phase_status, 'materialized');
  assert.equal(harness.nextRound.phase_status, 'pending');
});

test('unscored organizer rounds neither progress nor block season completion', async () => {
  const harness = createHarness(fixture('finished', { completed: true, schedule_resolution: 'played' }));
  harness.nextRound.phase = 'postseason';
  harness.tables.rounds.push({
    ...harness.currentRound,
    id: 'unscored-extra',
    round_number: 3,
    round_source: 'organizer',
    is_unscored: true,
    matches: [fixture('misarranged')],
  });

  const result = await progress(harness);

  assert.equal(result.advanced, true);
  assert.equal(harness.rpcCalls.length, 1);
  assert.equal(harness.rpcCalls[0]?.args.p_completed_round_id, harness.currentRound.id);
  assert.equal(harness.tables.rounds.find((round) => round.id === 'unscored-extra')?.phase_status, 'materialized');
});


test('unlinked misarranged fixture is auto-resolved but a linked ongoing match still blocks', async () => {
  const harness = createHarness(fixture('misarranged'), true);
  harness.currentRound.matches.push(fixture('ongoing', { id: 'live-fixture', ht_match_id: 12345 }));
  const before = structuredClone(harness.tables);
  assert.deepEqual(await progress(harness), { advanced: false, reason: 'round_unresolved' });
  assert.equal(harness.rpcCalls.length, 0);
  assert.deepEqual(harness.tables, before);
});

test('not-ready rollback is deferred without retrying the membership transaction', async () => {
  const harness = createHarness(fixture('finished', { completed: true, schedule_resolution: 'played' }), true);
  const originalRpc = harness.supabase.rpc;
  let attempts = 0;
  harness.supabase.rpc = async (name, args) => {
    if (name === 'apply_length_round_transition_with_membership') {
      attempts += 1;
      return { data: null, error: { code: '40001', message: 'Round is not ready; membership remains unchanged' } };
    }
    return originalRpc(name, args);
  };
  const before = structuredClone(harness.tables);
  assert.deepEqual(await progress(harness), { advanced: false, reason: 'round_not_ready' });
  assert.equal(attempts, 1);
  assert.deepEqual(harness.tables, before);
});


test('non-retryable SQL not-ready error is also returned as a deferred outcome', async () => {
  const harness = createHarness(fixture('finished', { completed: true, schedule_resolution: 'played' }), true);
  const originalRpc = harness.supabase.rpc;
  let attempts = 0;
  harness.supabase.rpc = async (name, args) => {
    if (name === 'apply_length_round_transition_with_membership') {
      attempts += 1;
      return { data: null, error: { code: 'P0001', message: 'Round is not ready; membership remains unchanged' } };
    }
    return originalRpc(name, args);
  };
  const before = structuredClone(harness.tables);
  assert.deepEqual(await progress(harness), { advanced: false, reason: 'round_not_ready' });
  assert.equal(attempts, 1);
  assert.deepEqual(harness.tables, before);
});
