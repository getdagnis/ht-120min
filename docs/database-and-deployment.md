# Database And Deployment

Supabase stores app-owned tournament, team, match, profile, chat/news, announcement, and matchmaker data. Vercel hosts the frontend and serverless API routes.

The owner confirms that the localhost app connects to the production Supabase database; there is no separate localhost database. Treat migration application and data writes made from localhost as production changes.

## Supabase Model

Important tables used by current code:

- `tournaments`
- `flag_quiz_questions` and `flag_quiz_answers` (142: global 12-hour quiz and manager guesses; service-only access. Owner marker is present but live schema is not independently verified. Migration 143 adds leaderboard avatar/country/profile fields; prepared only. See [flag quiz](flag-quiz.md))
- `tournament_collections` and `tournament_collection_memberships` (097 owner-marked applied; public collection identity and persistent tournament membership, live state not independently verified)
- `teams`
- `tournament_team_admin_context` (164 prepared: private admin-add origin and latest explicit membership move)
- `manager_critical_removals` (164 prepared: one private first critical-removal record per Hattrick manager ID; no cross-tournament UI or enforcement)
- `rounds`
- `tournament_team_planning_statuses` (144 prepared: manually refreshed Hattrick cup and outside-booking snapshots keyed by tournament, season, round, and team; service-only access. Separate from misarranged fixture warnings.)
- `tournament_slot_checks` (150 prepared: private latest selected-slot observations and proposal-bound final-verification receipts; browser state owns pairing drafts. See [organizer pairing assistant](organizer-pairing-assistant.md). Not applied or live-verified.)
- `matches`
- `match_120m_ratings` (139 prepared: finished-match 120mRt score per actual match participant and side; public read, service-only write)
- `fixture_predicted_rating_shares` (095 has an owner-added applied marker; 096 prepares private base-table reads and service-role writes)
- `fixture_predicted_rating_share_status` (096 prepared: public status-only view for upcoming shares)
- `fixture_warnings`
- `profiles`
- `oauth_temp_sessions`
- `tournament_chat`
- `global_chat`
- `news_posts`
- `news_reactions`
- `tournament_announcements`
- `tournament_announcement_dismissals`
- `tournament_seasons`
- `next_season_votes` and `next_season_bmc_payments` (169 owner-marked applied; historical votes remain, payment ledger extended by 170)
- `next_season_bmc_items` and `next_season_bmc_returns` (170 owner-marked applied: private Shop attribution and signed-in return matching; live state not independently verified)
- `tournament_team_auto_arrange_preferences`
- `tournament_season_auto_booking_settings` (161 prepared: private Forge setting keyed by tournament and season; absent row is OFF; real worker actions require it ON)
- `forge_booking_worker_runs` (162 prepared: private Forge worker audit and per-tournament-season overlap guard, shared by manual and cron invocations)
- `tournament_season_comments`
- `matchmaker_requests`
- `matchmaker_activity`
- `activity_events` (private raw Forge telemetry, 90-day retention)
- `activity_daily` (private legacy aggregate activity counters; historical source attribution is unavailable)
- `activity_daily_clean` (private, source-clean daily totals used for long-range Forge trends; starts at migration 105 and is not backfilled)

The app treats tournaments, rounds, matches, standings, chat, and admin decisions as app-owned state. CHPP data is synced into snapshots or used to reconcile fixtures/results.

Team planning checks are tournament-owned snapshots in `tournament_team_planning_statuses`, separate from `fixture_warnings`. The admin check saves Hattrick cup membership and outside-booking status for every non-placeholder team with a Hattrick team ID, including Active, Waiting, and Past teams. A snapshot is keyed to the first unresolved round in the tournament's current season; before fixtures exist it targets round 1, and after all existing rounds resolve it targets the next round number. Rechecking upserts that round's values. If a CHPP request fails for one field, its previous value for that team and round is retained. Only the existing password-protected admin endpoint reads/writes these rows; the table has no public or authenticated-client policy. Apply migration 144 before deploying code that accesses the table.

## Migration Conventions

- Add schema/RPC changes as migrations under `migrations/`.
- `migrations/history/` is an archived legacy area.
- Active migrations must use the root `migrations/` directory.
- Continue the numeric sequence from the latest active migration.
- The latest active migration is `174_incomplete_season_closure.sql`, prepared locally and not applied by the agent. Migrations 169–173 carry owner-added applied markers; markers are not independent live verification. Confirm live schema and migration history before deployment. Migration 174 must precede the corresponding season-close API and public season reads. Migration 164 remains required before deploying its admin UI and API; 162 remains required before using the manual booking worker endpoint. Earlier migration states and preflights remain in `PROJECT_STATE.md`; review the [lifecycle preflight](tournament-lifecycle-preflight.sql) before converting existing real Open/Waiting rosters.
- Do not create timestamp-prefixed migration names such as `20261001050614_...`.
- Keep migrations compatible with existing rows when possible.
- Record migration state in `PROJECT_STATE.md` only when a schema/RPC/RLS change has architectural, security, product-direction, or substantial behavioral impact. Do not add status entries for routine fixes or small implementation details.
- Distinguish "migration file exists", "applied locally", "applied to Supabase", and "deployed".
- Do not claim production state unless verified.

Recent important migrations:

- `045_add_penalty_shootout_to_matches.sql`
- `046_add_matchdetails_summary_to_matches.sql`
- `047_add_week15_special_schedule.sql`
- `048_add_schedule_metadata_and_generation_rpc.sql`
- `049_reschedule_tournament_rounds_rpc.sql`
- `050_tournament_announcements.sql`
- `051_correct_week15_week16_weekend_schedule.sql`
- `057_tournament_seasons_history.sql`
- `058_tournament_season_yearbook_comments.sql`
- `059_activity_ledger.sql`
- `073_add_join_story_to_teams.sql`
- `074_add_match_arrange_story.sql`
- `075_create_global_chat.sql`
- `076_add_finished_at_to_matches.sql`
- `082_reset_season_and_vacate_slot.sql`
- `086_allow_reserve_registration.sql` (prepared locally; not applied)
- `088_public_data_publications.sql` (publication foundation; owner reports applied and merged on 2026-10-03; no independent live schema inspection)
- `089_home_snapshot_dependencies.sql` (Home transaction hooks/time-boundary RPC; owner-added applied marker preserved, live application not independently verified)
- `090_home_snapshot_event_dispatch.sql` (prepared only: pg_net post-commit mutation dispatch, one bounded due wake and 15-minute database-local recovery; owner-enabled pg_net/UTC pg_cron/Vault required. Local extension-stub tests are not live integration proof. Activation/grant checks: `docs/public-data-implementation.md`)
- `091_add_match_kit_urls.sql` (prepared only: nullable fixture-side CHPP kit URLs; apply before deploying code that selects these columns)
- `092_add_global_chat_flag.sql` (prepared locally; live application unverified)
- `093_add_profile_national_team_roles.sql` (prepared locally; live application unverified)
- `094_tournament_team_auto_arrange_preferences.sql` (prepared locally: default-on preference keyed by tournament, season, team, and Hattrick manager; live application unverified)
- `097_tournament_collections.sql` (owner-marked applied: collection tables, explicit Exotic HFI backfill and Home publication dirty hooks; live state not independently verified)
- `098_publish_home_tournament_descriptions.sql` (Home description publication dirty hook and initial rebuild request; owner reported a syntax error while applying it on 2026-10-06. The missing SQL comment marker is corrected locally. Its existing owner-added `-- applied!` marker was left untouched and is not evidence of live application.)
- `099_collection_homepage_groups.sql` (prepared locally: nullable collection homepage group, Exotic backfill and Home publication dirtying; not applied)
- `100_tournament_modification_time.sql` (prepared locally: public tournament edit timestamp with creation-time backfill and Home publication dirtying; not applied)
- `106_forge_locale_catalog.sql` (prepared locally: service-only locale settings, drafts, published sections, and immutable history; not applied)
- `107_calendar_first_generated_schedules.sql` (prepared locally: all-category calendar-first generation, frozen Power Rating/HFI seeds, repeated cycles and up to three playoff rounds; disposable PostgreSQL RPC tests passed, live application unverified)

- `113_tournament_planning_and_recruiting.sql` (prepared locally: real Planning/Recruiting lifecycle, transactional exclusivity and withdrawal, guarded reset and server-authorized enrollment/season paths; not applied by the agent)
- `115_fix_publication_valid_user_refresh.sql` (prepared locally: defers per-team `valid_users` writes during publication and refreshes affected counts once; not applied by the agent)
- `145_tournament_preference_surveys.sql` (owner-marked applied: private survey history, independent current team/manager preferences, and atomic submission RPC; live schema state not independently inspected)
- `146_generalize_survey_table_names.sql` (prepared: renames the survey and preference tables to concise shared names, adds tournament/site survey scope, and retains service-only compatibility views; not applied)
- `147_allow_survey_resubmission.sql` (prepared: replaces an existing manager/survey response and refreshes current preferences on repeat submission; not applied)
- `150_organizer_pairing_assistant.sql` (prepared, not applied: private slot-check records, expanded stale-context identity fingerprint, and atomic verified creation of organizer-added rounds plus locked profile flag merges. Requires 149. Tests authored but not run; apply before deploying the updated editor/API or Forge flag-cache writes.)

- `151_organizer_saved_round_repair.sql` (prepared, not applied: separately enables atomic saved-round repair and its editor capability; requires 150. Higher-risk milestone with unrun disposable database checks.)
- `161_tournament_season_auto_booking_settings.sql` (prepared: private per-season opt-in; does not itself execute booking)
- `162_forge_booking_worker_runs.sql` (prepared: private run outcomes and one-active-run constraint shared by manual and cron worker calls; no cron was activated)
- `166_remove_empty_future_fixtures.sql` (prepared: service-only guarded cleanup, a before-update guard for stored 120m ratings, and a match-side cleanup trigger for double-empty pending fixtures in materialized regular length rounds; requires tables from 095, 118, 139 and 162, and must be applied before deploying the refresh cleanup call)
- `167_reviewed_length_round_repair.sql` (prepared: service-only atomic review confirmation for selective round repair and single or multiple Lobby admissions; requires the current season-slot, fixture warning, rating, and Forge audit tables; disposable PostgreSQL checks passed, live application unverified)

Public publication rollout state, preflight and test boundaries are in
[`public-data-implementation.md`](public-data-implementation.md). Publication artifacts are server-only; the prepared
schema does not replace the existing automatic match producer. Home cached delivery is opt-in and requires explicit publication approval, an independently scheduled protected worker and verified purge coverage; see the linked activation order.

## RLS And Access Assumptions

The current MVP uses permissive policies in several public-facing areas. When changing Supabase access:

- Enable RLS on exposed public tables.
- Prefer explicit `TO anon` / `TO authenticated` policies.
- Do not use `auth.role()` in new policies.
- Do not use user-editable metadata for authorization.
- Be careful with `SECURITY DEFINER`; it can bypass RLS and is public-callable unless privileges are revoked.
- Current-season reset and scheduled-team removal use service-role-only RPCs. The
  consolidated API checks tournament operational access before invoking them;
  browser clients do not write lifecycle, slot, or assignment state directly.
- Remember that Postgres UPDATE policies also need SELECT visibility.

## Vercel Function Limit

The Vercel Hobby plan allows 12 serverless functions. Current count is 12.

The migrated application exposes one consolidated Next.js API route at
`src/app/api/[[...path]]/route.ts`. The former handlers live under
`src/server/api/` and are not standalone root `api/` functions. Keep future
server work behind the consolidated route unless the deployment function
budget is explicitly rechecked.

The auto-booking batch endpoint is routed through this same function at
`POST /api/cron/auto-booking`; it uses server-only `AUTO_BOOKING_CRON_SECRET`
and defaults to dry-run. A single replacement-job SQL template and read-only
enabled-tournament preview are in `docs/auto-booking-cron.sql`. The owner reports
the generalized production cron runs every five minutes; it was not independently
inspected or changed in this work.

## Deployment Notes

- Frontend deploys through Vercel.
- Supabase migrations must be applied separately from frontend deployment unless a deployment process explicitly handles them.
- CHPP server routes require server-side CHPP consumer credentials.
- Frontend Supabase access uses `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- Service-role and CHPP secrets must stay server-side.
- `SUPABASE_SECRET_KEY` is required for server-authorized writes such as immutable season yearbook comments. Never expose it to browser code.
- `BMC_WEBHOOK_SECRET` is required server-side for signed Buy Me a Coffee Shop purchase events. `NEXT_PUBLIC_FUNDRAISER_STATUS` can close or hide the fundraiser at deployment time. See [fundraiser operation](fundraiser.md).
- `APP_SESSION_SECRET` must be present in production. Do not fall back to `CHPP_CONSUMER_SECRET` for session signing.
- `FORGE_SUPERADMIN_HT_ID` is server-only configuration for the Forge superadmin.
- `ANALYTICS_EXCLUDED_HT_USER_ID` is optional server-only configuration. When its Hattrick ID matches a verified app session, Vercel Web Analytics, Counter.dev, and internal Forge activity tracking are excluded for that visitor. The verified Forge superadmin identity, localhost/loopback hosts, and the project's generated Vercel preview hosts are also excluded from internal Forge tracking. Existing raw preview events are filtered when Forge reads them; older aggregate-only trend data cannot be corrected from raw events after retention expires.
- Activity events contain operational metadata, including raw user-agent and IP fields. They are service-role-only tables with no anon/authenticated grants; the Forge stats route is the only application read path and raw events are intended to be removed after 90 days. Shared modal closures are stored as `modal_closed` events with a shortened modal label in metadata under the same retention. The browser assigns the existing `ht_visitor` and `ht_visit` cookies before its first activity request so concurrent first events share IDs; the server still assigns them when browser cookies are unavailable. Authenticated events store the Hattrick manager nickname from `profiles`, and the stats service may associate earlier events from the same visitor cookie with that nickname. Keep raw IP/user-agent values out of Forge UI responses. Do not merge historical anonymous IDs solely by country, browser, or time.
- The browser sends the document entry referrer with activity events, including path and query when the referring site's browser policy permits them. OAuth callback and support-return pages omit it because they are return trips, not entry sources. The server stores only external HTTP(S) URLs of at most 2048 characters in the private `activity_events.referrer` field, stripping credentials and fragments; the raw events retain their 90-day limit. Internal navigation remains in page-view routes. Forge keeps the first available external page-view source for the visit, so a later genuine external arrival can fill an earlier direct/unknown source. The Sources breakdown groups `www` and numbered `www` Hattrick production hosts by path and query while keeping `stage.hattrick.org` separate; visit details retain the actual available URL. Historical origin-only records and browser-restricted referrers cannot reveal the original forum page. A tagged destination link is needed when exact post attribution must be guaranteed.
- The superadmin bypass cookie is dev-only. Keep its token out of production and do not surface it in the UI.

## Consolidated API Routes

The Vercel function limit is kept at 12 by routing related server operations through counted dispatchers:

- `src/server/api/app.ts`: presence, history, activity ingestion, Forge session, and Forge statistics.
- `src/server/api/testing/index.ts`: the protected CHPP testing toolkit and its historical sub-tools.

Frontend calls should use the existing public `/api/...` contracts. The consolidated App Router adapter dispatches
those paths to `src/server/api/` handlers; `/api/app?route=...` remains the shared dispatcher contract for app-owned
operations that use it.

## Validation

Docs-only checks should confirm the consolidated route handler and run `git diff --check`.

Code changes:

```bash
npm run build
npm test
```

Database changes should also include a clear manual or automated verification path. Update `PROJECT_STATE.md` only when the database change has architectural, security, product-direction, migration-state, or substantial behavioral impact.

## Detailed References

- `PROJECT_STATE.md`
- `AGENTS.md`
- `migrations/`
- `src/server/api/_lib/supabase.ts`
- `src/lib/supabase.ts`
- `docs/schedule-rpc-smoke-test.sql`

## Team membership (Phase 1)

Migration 164 adds private context for explicit admin actions without changing membership state or scheduling. The existing membership RPC still owns all transition checks; a service-only wrapper saves the latest actual admin move and optional note in the same transaction. The normal Admin add form now uses the authorized server registration path so its actor and origin are saved in that transaction; manager joins and sandbox seeding are separate flows. Old entries without a recorded origin remain unknown. The current private manager departure request is shown while it explains an Active or Past entry and is cleared on return or rejoining. An explicit site-admin Critical removal requires a known manager ID and note, and atomically stores the first private manager-level critical-removal record; ordinary warning removal stays tournament-local. The manager record is keyed to `hattrick_user_id`, independent of tournament-owned `teams` rows, to avoid binding the future manager model to legacy team identities. Migration 164 is prepared locally, not applied or deployed; verify its prerequisite RPCs and apply it before deploying the matching API/UI.

The existing tournament-owned `teams` row is the source of truth. No extra
membership table, reserve-origin status, or newcomer state is introduced.

| List | Stored membership | Controls |
| --- | --- | --- |
| Active | `active=true`, `reserve_active=false`, `actively_waiting=false` | To waiting (unchecked), Remove (Past) |
| Waiting | `active=false`, `reserve_active=true` | Promote (ordinary Active), Actively waiting checkbox, Remove (Past) |
| Past | `active=false`, `reserve_active=false`, `actively_waiting=false` | To waiting (checked) |

The legacy `reserve_active` name now means **Waiting membership**, while the new
`actively_waiting` flag records permission for automatic admission. Unchecking
never removes a Waiting row. Normal Remove/Leave is a soft membership change,
never migration 135's separately guarded hard delete. Historical assignments,
fixtures and team identity remain available. Protected/booked fixtures can block
an immediate departure: resolve the booking or use Leave after this round.

### Revised, unapplied 137 over applied 134–136

- Before applying, run [the read-only membership preflight](team-membership-preflight.sql).
  Compare its IDs/counts to the current admin lists and review any contradictory
  active/reserve/pending rows; migration 137 refuses those contradictions. Review
  the slot-occupancy mismatch query too: existing malformed occupancy must be
  repaired before round progression. A slotless Active team without a fixture
  commitment can use To waiting then Promote to obtain normal season integration.
- The actual old Reserve list uses `reserve_active=true`. Its former “Active
  reserve” checkbox was local pairing selection, not that database flag.
  137 normalizes **every existing reserve and old pending join** to Waiting,
  **unchecked**, for explicit review. Origin metadata is never used to infer intent.
- `pending_entry_round_id` is cleared and retired from membership decisions.
  Accepted Waiting rows do not depend on a particular round ID. Applied 136's
  origin trigger is removed; its column remains for compatibility.
- Registration has one switch: `registration_closed_at`. The old reserve setting
  is no longer an independent admission path. New verified manager joins enter
  checked Waiting, including another owned team. Closing registration does not
  cancel accepted Waiting or prevent its later admission. Site-admin overrides
  remain explicit, service-authorized operations.
- `team-membership` uses the consolidated API and a service-only
  `change_tournament_team_membership` RPC. The API derives any override from its
  verified role session, never request-supplied identity or flags. Immediate
  generated-roster promotion/demotion stays restricted as before; ordinary
  organizers use checked Waiting or the existing paired scheduling operation. Existing manager
  registration still verifies ownership and metadata through CHPP on the server.
- Admission planning rechecks stored verified credentials, category/country and
  country-size allowance, cross-tournament team membership, capacity and live
  commitments. Released history is allowed. Invalid/full entries stay Waiting
  with a visible admin reason and do not block valid entrants or the round.
- The scheduler obtains the eligible set **before pairing**, then the commit RPC
  rechecks that set, Active IDs and a roster version under the membership lock.
  A race requests fresh planning (up to two retries); it cannot commit stale
  pairings or a partial admission. Registration closure is deliberately not an
  admission blocker for already accepted Waiting.
- Accepted Leave-after-round requests free capacity before next regular-round
  pairings when they have no protected later commitment. Completed results stay
  intact. Fixed-format replacement, reset and season-start operations retain
  their original rules inside the new authorized write context.
- Length-tournament standings use each Active team's own match results, retaining
  results against departed opponents. Waiting is listed below standings; Past is
  absent. Fixed full-season slot inheritance stays unchanged. Two slot rows per
  admission (occupied plus spare) remain scheduler compatibility plumbing in
  Phase 1; no slot-system rewrite is included.

### Rollout and checks

137 is prepared locally, **not applied to Supabase by the agent**. The owner
reports 134–136 applied; files and markers remain unchanged. Live definitions
are not independently verified. The preflight includes the deployed transition
signature/body: compare it with migration 107, especially its six parameters,
slot/assignment validation and `next_round_materialized` return contract.

Apply revised **137 first**, then immediately deploy the matching app/API and
invalidate the affected tournament publication/cache. Coordinate that short
rollout window: old clients cannot progress rounds through the retired 134
wrapper, and the new app requires the new column/RPCs. Do not deploy app-first.
A rejected preflight or migration must be resolved before deploying.

Local verification uses a disposable UNIX-socket PostgreSQL cluster with
synthetic fixtures and actual migration/RPC definitions plus mocked API/CHPP
responses. It does not verify live ownership, live Supabase schema, deployment,
production data normalization, browser presentation or real match booking.


## Tournament Lobby and added regular rounds

Prepared `148_tournament_lobby.sql` adds exclusive Lobby intent and a service-only
status-change RPC while synchronizing existing automatic-admission consumers.
Prepared `149_organizer_regular_rounds.sql` adds an explicit round roster, atomic
organizer-round creation, and progression gates. Neither was applied to Supabase.
Verify the installed staged membership/slot prerequisites (including 137), preserve
all owner markers, and apply 148 then 149 before deploying the matching public
projections/API. Do not use an application rollback that ignores existing added
rounds. See [ownership, access, rollout and acceptance](tournament-lobby-and-rounds.md).
