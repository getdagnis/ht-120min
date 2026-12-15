# Tournament Planning and Recruiting

## Product contract

Real tournaments start in **Planning**. They are shareable, can accept registrations,
and remain visible in personal lists and collection directories. Homepage promotion,
ordinary homepage displays and public activity exclude them. Explicit admin featuring
overrides the Planning exclusion on the homepage and in collections. **Publish tournament** moves to
**Recruiting**, commits the registered roster, and enables scheduling. Recruiting
leads homepage listings and featured/collection previews. Publication preserves the
existing private/public visibility setting: private cups do not become public.

A team can register in multiple Planning lists only while uncommitted elsewhere.
Publication, joining Recruiting and reserve promotion release the team's other
Planning places. The team stays in those cups' Lobbies. Leaving a committed cup
does not restore a previous application. Publication reports conflicting entries.
Paused real tournaments remain exclusive. Finished/stopped/archived tournaments and
test/sandbox tournaments do not claim exclusivity. Unrecognized nonterminal legacy
statuses remain conservatively exclusive.

Returning to Planning keeps the roster and tournament settings, clears the current
season's rounds, fixtures, assignments, ranking/pairing plans and champion metadata,
resets lifecycle dates, and reopens registration. Existing reset guards reject played,
started, scored or past-kickoff fixtures. Older seasons remain intact. Application
modals explain that Hattrick friendlies are not cancelled by resetting the app.
Opening the next season starts with an empty roster in Planning.
Tests retain their legacy Open/Waiting states and existing non-exclusive behavior.

## A new season

1. **Mark as finished** changes the current season and tournament statuses and
   records the closure time and scoring mode. Missing scores, pending rounds and
   an undecided champion are allowed. No other action runs automatically.
2. **Generate History** uses that season's identities, recorded results, slots and
   assignments. Clear or generate again from Manage Season, including after opening
   the next season. The report and the fixture archive have separate lifetimes.
3. **Open Season N registration** works with or without a report. It archives the
   previous fixtures, keeps their database rows, clears current roster and waiting
   choices, and creates a planned season without fixtures. Members see the Lobby.
4. **Join** verifies the chosen club and season. Before scheduling, eligible teams
   enter immediately while places remain. Overflow waits in the Lobby. After
   scheduling, existing admission and replacement actions control playing places.
   Join never changes a match. Leaving the season keeps membership. Leaving the
   tournament ends membership while keeping the row for earlier fixtures.

## Ownership and consistency

- A real club has one `cup_clubs.ht_team_id`. Verified managers use existing
  profiles. The server-only `cup_team_access` view resolves a complete credential
  pair for CHPP reads. Normal Join writes no credentials to a team row. Existing
  legacy credentials remain available during this initial conversion.
- `teams.id` remains the tournament membership key and all fixture foreign keys
  stay intact. The current scheduler still reads the Active and Lobby flags.
  Test clubs, sandbox copies and placeholders stay outside the real club index.
- `season_participants` records a membership's season-specific admission, waiting
  choice and public identity. Existing roster mutations and guest entries write it
  transactionally. A finished season ignores later roster changes. Backfill uses
  matches, assignments and reports for older seasons. No current roster is inferred
  for old seasons. Historical fields missing from all these sources cannot be recovered.
- The report uses the existing scoring rules. Average 120 retains slot inheritance.
  APPG remains supported for the existing tournament. No other competition needs
  APPG rules. A report never decides who can join the next season.

[Migration 113](../migrations/113_tournament_planning_and_recruiting.sql) adds no
new tables. Statement triggers and mutation RPCs share a short transaction advisory
lock `(120,113)` before taking roster/status row locks. This serializes membership
changes, including legacy browser writes, and prevents concurrent double commitment.
Migration patching requires all 12 exact RPC signatures, rejects unexpected overloads,
checks each required guard replacement, and verifies the advisory lock is the first
outer-block statement in each installed function. Any mismatch aborts the transaction.
Metadata-only updates and normal reads do not acquire the lock. Registration/publication
withdrawals run within the same transaction; there are no per-team network calls or
snapshot writes for this feature.

The consolidated `/api/app` handlers for publication, finish, History and opening
require operational access or the existing verified legacy password.
Creation roster writes require the verified original organizer or site administrator.
The deliberate site-administrator creation exception is preserved only through a
service-only RPC; browser requests cannot supply the membership bypass setting.
OAuth enrollment also uses that service-only RPC after the existing ownership checks.
RLS policies are unchanged. Slot RPCs retain their algorithms and guard predicates,
with only shared commitment-status checks and lock acquisition updated.

Successful writes expire affected tournament caches. The existing Home dependency
triggers dirty its publication. Planning cards remain in the Home directory payload
for collection pages, but its homepage selectors exclude them. The membership event
refreshes the current visitor's personal menu only after an explicit lifecycle change.

## Rollout and validation

The owner reports migration 174 applied. Leave applied files and markers intact.
[175](../migrations/175_cup_season_membership.sql) and
[176](../migrations/176_retire_season_rollover.sql) are forward changes.
Production migrations and deployments each need explicit owner approval.

1. Inspect the target schema and migration history. Rehearse on an isolated copy
   first. Compare real club IDs, verified owners, per-cup memberships, season counts,
   match sides, scores, bookings, assignment history and existing reports. Investigate
   duplicate real memberships, conflicting owners and missing season evidence.
   Do not merge ambiguous rows or print credentials. Confirm the installed
   membership, publication, waiting, sandbox and slot function definitions.
2. Take a recoverable backup. Apply 175 before deploying the client and API.
   It leaves the old columns and entry points available. Keep season transitions
   out of the cutover window. Refresh public tournament data and check a disposable
   cup. Compare counts and verify service-only access to the private objects.
3. Drain old servers and refresh old clients before applying 176. It retires the
   prior closure and rollover functions, converts outstanding suggestions to neutral
   Lobby members and removes obsolete columns. It aborts on unknown marker references.
   Check the installed functions, triggers, retained memberships and grants again.
4. On failure before cleanup, leave 175 installed and pause transitions while
   resolving the deployment. After cleanup use a forward fix or restore the schema
   on a separate copy and reconcile registrations made since backup before switching.
   An old client alone cannot roll back the schema. Never restore over new joins.

Run the disposable PostgreSQL tests only on a fresh isolated cluster. They recreate
the public schema. The local web app normally uses production Supabase.

Manual acceptance on disposable dataManual acceptance with real authorized managers:

- Register one team in two Planning cups; verify direct/collection/personal visibility
  and exclusion from ordinary homepage/activity listings; explicitly featured Planning
  cups remain visible in featured sections.
- Publish one; verify Recruiting precedence, exclusive participation, withdrawal from
  the other planning roster, and cache/menu refresh. Joining Planning while committed
  must fail. Leaving must not resurrect withdrawn registrations.
- Publish competing rosters concurrently or attempt simultaneous committed joins;
  at most one real commitment may survive. Publication reports stale teams it drops.
- Generate a schedule only after publishing. Return to Planning before play through
  the application modal; verify roster retained, current schedule cleared, and older
  seasons untouched. Verify resetting started/finished/past-kickoff fixtures fails.
- Finish with one recorded score and one unresolved match. Generate History,
  open the next season, and Join with a team from that unfinished match. Compare
  both old fixtures and both sides of the old standings before and after Join.
  Repeat with no report until after opening and with a fully completed season.
- Exercise reserve admission and test/sandbox flows. Check unauthorized publication,
  creation-roster and new-season requests fail without changing any data.

Automated tests were not added or run for this task. Migration application, concurrency,
real OAuth/CHPP behavior and browser interaction remain owner verification steps.

## Site-admin placeholder admission

For an unscheduled roster, the existing Add placeholder action routes site-admin
requests through `admin-add-reserve-team` with action `add-placeholder`. The
server checks its existing site-admin identity, fetches CHPP team metadata, keeps
country/category eligibility and duplicate-roster checks, and uses the existing
service-only `save_verified_tournament_registration` RPC with its membership
exception. It stores an unverified team without manager credentials, leaves the
other tournament registration intact, and does not merge tournaments. Closed
registration and publication guards remain enforced by the RPC. Generated
rosters must use reserve/slot replacement instead. This exception is not available
to ordinary tournament admins. Live CHPP/database admission remains unverified.
