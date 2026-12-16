import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';

import { getActiveTournamentConflicts, registerOAuthTeam, registerReserveTeam } from '../src/server/api/_lib/chpp-register.js';

async function withServiceRpcMock<T>(result: unknown, run: (getPayload: () => unknown) => Promise<T>) {
  const originalUrl = process.env.SUPABASE_URL;
  const originalSecret = process.env.SUPABASE_SECRET_KEY;
  const originalServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const originalFetch = globalThis.fetch;
  let payload: unknown;

  process.env.SUPABASE_URL = 'http://127.0.0.1:54321';
  process.env.SUPABASE_SECRET_KEY = 'test-secret';
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  globalThis.fetch = async (_input, init) => {
    payload = JSON.parse(String(init?.body ?? 'null'));
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    return await run(() => payload);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalUrl;
    if (originalSecret === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = originalSecret;
    if (originalServiceRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRole;
  }
}

const registrationInput = {
  tournamentId: 'tournament-2',
  team: {
    teamId: 3220518,
    teamName: 'Guåhan Goddesses',
    leagueId: 9,
    genderId: 2,
  },
  managerName: 'Dagnis',
  hattrickUserId: 8777402,
  seasonNumber: 2,
  teamRank: 1278,
  skipMembershipCheck: true,
};

test('Join submits only verified identity and the selected season, never a fixture write', async () => {
  for (const waiting of [false, true]) {
    const calls: string[] = [];
    const client = {
      async rpc(name: string, args: { p_values: Record<string, unknown>; p_season_number: number }) {
        calls.push(name);
        assert.equal(args.p_season_number, 2);
        assert.equal(args.p_values.ht_team_id, registrationInput.team.teamId);
        for (const key of ['oauth_token', 'oauth_token_secret', 'active', 'replacement_for_team_id']) {
          assert.equal(key in args.p_values, false);
        }
        return { data: { id: 'membership', waiting }, error: null };
      },
    } as unknown as SupabaseClient;
    assert.deepEqual(await registerOAuthTeam(client, registrationInput), { id: 'membership', waiting });
    assert.deepEqual(calls, ['join_cup_season']);
  }
});

test('Join propagates failed and missing writes', async () => {
  for (const error of [null, { message: 'Season changed' }]) {
    const client = { rpc: async () => ({ data: null, error }) } as unknown as SupabaseClient;
    await assert.rejects(registerOAuthTeam(client, registrationInput), /Season changed|Registration was not saved/);
  }
});

test('site-admin reserve registration uses the guarded membership-bypass RPC', async () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: null, error: null }),
  };
  const client = {
    from(table: string) {
      assert.equal(table, 'current_teams');
      return query;
    },
  } as unknown as SupabaseClient;

  await withServiceRpcMock('reserve-team', async (getPayload) => {
    const id = await registerReserveTeam(client, {
      ...registrationInput,
      adminActorId: 321,
      skipMembershipCheck: true,
    });
    assert.equal(id, 'reserve-team');
    const payload = getPayload() as { p_values: Record<string, unknown>; p_existing_id: unknown; p_skip_membership: unknown };
    assert.equal(typeof payload.p_values.reserve_joined_at, 'string');
    assert.deepEqual({ ...payload, p_values: { ...payload.p_values, reserve_joined_at: null } }, {
      p_values: {
        tournament_id: 'tournament-2',
        ht_team_id: 3220518,
        name: 'Guåhan Goddesses',
        ht_team_name: 'Guåhan Goddesses',
        manager_name: 'Dagnis',
        hattrick_user_id: 8777402,
        country_id: null,
        country_name: null,
        league_id: 9,
        gender_id: 2,
        league_level: null,
        team_rank: 1278,
        power_rating: null,
        power_global_rank: null,
        power_league_rank: null,
        power_region_rank: null,
        logo_url: null,
        joined_via_oauth: true,
        active: false,
        reserve_active: true,
        reserve_joined_at: null,
        actively_waiting: false,
      },
      p_actor_id: 321,
      p_placeholder: false,
      p_existing_id: null,
      p_skip_membership: true,
    });
  });
});

test('picker conflict lookup exposes only another real active tournament with its public slug', async () => {
  const rows = [
    {
      ht_team_id: 3220518,
      tournament_id: 'gibraltar',
      tournaments: {
        name: 'Exotic HFI — Gibraltar 🇬🇮',
        slug: 'exotic-hfi-gibraltar',
        status: 'open',
        is_test: false,
        registration_type: 'chpp',
      },
    },
    {
      ht_team_id: 681813,
      tournament_id: 'finished',
      tournaments: {
        name: 'Old cup',
        slug: 'old-cup',
        status: 'finished',
        is_test: false,
        registration_type: 'chpp',
      },
    },
    {
      ht_team_id: 123456,
      tournament_id: 'sandbox',
      tournaments: {
        name: 'Sandbox cup',
        slug: 'sandbox-cup',
        status: 'open',
        is_test: true,
        registration_type: 'sandbox',
      },
    },
  ];
  const query = {
    select: () => query,
    in: () => query,
    eq: () => query,
    neq: async () => ({ data: rows, error: null }),
  };
  const client = { from: () => query } as unknown as SupabaseClient;

  const conflicts = await getActiveTournamentConflicts(client, [3220518, 681813, 123456], 'target');

  assert.deepEqual(conflicts.get(3220518), {
    tournamentId: 'gibraltar',
    name: 'Exotic HFI — Gibraltar 🇬🇮',
    slug: 'exotic-hfi-gibraltar',
  });
  assert.equal(conflicts.has(681813), false);
  assert.equal(conflicts.has(123456), false);
});
