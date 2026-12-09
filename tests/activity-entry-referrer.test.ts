import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { normalizeEntryReferrer, recordActivity } from '../src/server/api/_lib/activity.ts';
import appHandler from '../src/server/api/app.ts';
import { buildForgeSessionCookie } from '../src/server/api/_lib/forge-session.ts';
import { trackActivity } from '../src/hooks/useActivityTracking.ts';

test('concurrent first events share browser-assigned visitor and visit IDs', async (t) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousFetch = globalThis.fetch;
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete (globalThis as { window?: Window }).window;
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete (globalThis as { document?: Document }).document;
    globalThis.fetch = previousFetch;
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { hostname: 'ht-120min.vercel.app', pathname: '/en', search: '', protocol: 'https:' } } });
  const cookies = new Map<string, string>();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    referrer: 'https://www.hattrick.org/Club/?TeamID=42',
    get cookie() { return Array.from(cookies, ([key, value]) => `${key}=${value}`).join('; '); },
    set cookie(value: string) {
      const [key, id] = value.split(';')[0].split('=');
      cookies.set(key, id);
    },
  } });
  const bodies: Array<{ entryReferrer?: string }> = [];
  const requestCookies: string[] = [];
  globalThis.fetch = async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as { entryReferrer?: string });
    requestCookies.push(document.cookie);
    return Response.json({ ok: true });
  };
  await Promise.all([
    trackActivity('page_view', { route: '/en' }),
    trackActivity('page_exit', { route: '/en' }),
  ]);
  assert.equal(bodies[0]?.entryReferrer, 'https://www.hattrick.org/Club/?TeamID=42');
  assert.equal(bodies[1]?.entryReferrer, bodies[0]?.entryReferrer);
  assert.equal(requestCookies[0], requestCookies[1]);
  assert.match(requestCookies[0], /ht_visitor=[^;]+; ht_visit=[^;]+/);
});

test('entry source retains external paths and queries but drops credentials and fragments', () => {
  const host = 'ht-120min.vercel.app';
  assert.equal(normalizeEntryReferrer('https://www.hattrick.org/Club/?TeamID=42', host), 'https://www.hattrick.org/Club/?TeamID=42');
  assert.equal(normalizeEntryReferrer('https://www.google.com/search?q=ht120', host), 'https://www.google.com/search?q=ht120');
  assert.equal(normalizeEntryReferrer('https://user:secret@stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0#post', host),
    'https://stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0');
  assert.equal(normalizeEntryReferrer('https://ht-120min.vercel.app/en/t/cup', host), null);
  assert.equal(normalizeEntryReferrer('https://120min.vercel.app/en', host), null);
  assert.equal(normalizeEntryReferrer('', host), null);
  assert.equal(normalizeEntryReferrer('javascript:alert(1)', host), null);
  assert.equal(normalizeEntryReferrer('https://www.google.com/' + 'x'.repeat(2048), host), null);
});

test('activity stores browser entry source instead of the same-origin API Referer', async (t) => {
  const previousFetch = globalThis.fetch;
  const previousUrl = process.env.SUPABASE_URL;
  const previousKey = process.env.SUPABASE_SECRET_KEY;
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = previousKey;
  });
  process.env.SUPABASE_URL = 'https://activity-test.invalid';
  process.env.SUPABASE_SECRET_KEY = 'test-service-key';
  const inserted: Array<{ referrer: string | null }> = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.hostname, 'activity-test.invalid');
    if (url.pathname === '/rest/v1/activity_events') {
      inserted.push(JSON.parse(String(init?.body)) as { referrer: string | null });
      return new Response(null, { status: 201 });
    }
    assert.match(url.pathname, /^\/rest\/v1\/rpc\/increment_activity_daily(?:_clean)?$/);
    return Response.json(null);
  };
  const response = { setHeader() { return this; } } as unknown as VercelResponse;
  const request = { headers: {
    host: 'ht-120min.vercel.app',
    referer: 'https://ht-120min.vercel.app/en',
  } } as unknown as VercelRequest;

  await recordActivity(request, response, { eventType: 'page_view', route: '/en', entryReferrer: 'https://www.hattrick.org/Club/' });
  await recordActivity(request, response, { eventType: 'page_view', route: '/en/t/cup', entryReferrer: 'https://ht-120min.vercel.app/en' });
  assert.deepEqual(inserted.map((row) => row.referrer), ['https://www.hattrick.org/Club/', null]);
});

test('Forge keeps exact visit URLs and groups production Hattrick hosts by forum page', async (t) => {
  const envKeys = ['FORGE_ENABLED', 'APP_SESSION_SECRET', 'FORGE_SUPERADMIN_HT_ID', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY'];
  const previousEnv = envKeys.map((key) => process.env[key]);
  const previousFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previousFetch;
    envKeys.forEach((key, index) => {
      if (previousEnv[index] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[index];
    });
  });
  process.env.FORGE_ENABLED = 'true';
  process.env.APP_SESSION_SECRET = 'activity-test-session-secret';
  process.env.FORGE_SUPERADMIN_HT_ID = '999';
  process.env.SUPABASE_URL = 'https://activity-test.invalid';
  process.env.SUPABASE_SECRET_KEY = 'test-service-key';
  const event = (id: string, visitId: string, occurredAt: string, eventType: string, referrer: string | null) => ({
    id, visit_id: visitId, visitor_id: visitId, occurred_at: occurredAt,
    event_type: eventType, route: '/en', referrer, hattrick_user_id: null,
    manager_name: null, tournament_id: null, team_id: null, country_code: null,
    language: null, platform: null, browser: null, metadata: {},
  });
  const rows = [
    ...['www82', 'www86', 'www89', 'www90', 'www91'].map((host, index) =>
      event(`prod-${index}`, `prod-visit-${index}`, `2026-11-20T10:${String(6 + index).padStart(2, '0')}:00Z`,
        'page_view', `https://${host}.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0`)),
    event('6', 'google-visit', '2026-11-20T10:05:00Z', 'control_click', 'https://ht-120min.vercel.app/en'),
    event('5', 'google-visit', '2026-11-20T10:04:00Z', 'page_view', 'https://www.google.com/search'),
    event('4', 'hattrick-visit', '2026-11-20T10:03:00Z', 'page_exit', 'https://stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0'),
    event('3', 'hattrick-visit', '2026-11-20T10:02:00Z', 'page_view', 'https://stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0'),
    event('2', 'hattrick-visit', '2026-11-20T10:01:00Z', 'page_view', null),
    event('1', 'direct-visit', '2026-11-20T10:00:00Z', 'page_view', null),
    event('0', 'direct-visit', '2026-11-20T10:00:30Z', 'login', 'https://chpp.hattrick.org/oauth'),
    { ...event('modal', 'direct-visit', '2026-11-20T10:00:40Z', 'modal_closed', null),
      metadata: { modal: 'Welcome to HT-120min' } },
  ];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.hostname, 'activity-test.invalid');
    assert.equal(url.pathname, '/rest/v1/activity_events');
    return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(rows);
  };
  let result: Record<string, unknown> = {};
  const response = {
    status(code: number) { assert.equal(code, 200); return this; },
    json(value: Record<string, unknown>) { result = value; return this; },
  } as unknown as VercelResponse;
  const cookie = buildForgeSessionCookie(999, false).split(';')[0];
  const request = { method: 'GET', query: { route: 'forge-stats', all: '1' },
    headers: { cookie, host: 'ht-120min.vercel.app' } } as unknown as VercelRequest;
  await appHandler(request, response);
  const visits = result.visits as Array<{ visitId: string; referrer: string | null;
    entries: Array<{ kind: string; index?: number; label?: string }> }>;
  assert.equal(visits.find((visit) => visit.visitId === 'direct-visit')?.referrer, null);
  assert.deepEqual(visits.find((visit) => visit.visitId === 'direct-visit')?.entries.map(({ kind, index, label }) =>
    ({ kind, index, label })), [
    { kind: 'page', index: 0, label: undefined },
    { kind: 'action', index: undefined, label: 'login' },
    { kind: 'action', index: undefined, label: 'closed Welcome to HT-120min modal' },
  ]);
  assert.equal(visits.find((visit) => visit.visitId === 'hattrick-visit')?.referrer,
    'https://stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0');
  assert.equal(visits.find((visit) => visit.visitId === 'prod-visit-0')?.referrer,
    'https://www82.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0');
  assert.equal(visits.find((visit) => visit.visitId === 'google-visit')?.referrer, 'https://www.google.com/search');
  const sources = (result.breakdowns as { referrers: Array<{ value: string; count: number }> }).referrers;
  assert.equal(sources.find((row) => row.value === 'https://www*.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0')?.count, 5);
  assert.equal(sources.find((row) => row.value === 'https://stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0')?.count, 1);
  assert.deepEqual(new Set(sources.map((row) => row.value)), new Set([
    'Direct / unknown', 'https://stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0',
    'https://www*.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0', 'https://www.google.com/search',
  ]));
  const actions = result.recentActivity as Array<{ visit_id: string; referrer: string | null }>;
  assert.equal(actions.find((action) => action.visit_id === 'direct-visit')?.referrer, null);
  assert.equal(actions.find((action) => action.visit_id === 'hattrick-visit')?.referrer,
    'https://stage.hattrick.org/Forum/Read.aspx?t=17699364&n=1&v=0');
  assert.equal(actions.find((action) => action.visit_id === 'google-visit')?.referrer, 'https://www.google.com/search');
});
