# HT-120min — Architectural audit and refactor charter

**Period examined:** September 2026–14 December 2026  
**Purpose:** Give a capable local coding agent a historically grounded basis for substantial simplification and redesign, without repeating the cycle of speculative restrictions and tightly coupled state.  
**Reference repository:** [`getdagnis/ht-120min`](https://github.com/getdagnis/ht-120min). GitHub `main` was inspected; its latest visible commit during this audit was `62b0d016d` (10 December 2026).  
**Evidence status:** This is a source/code and accessible-history audit, **not** a production database audit, runtime profiling exercise, or exhaustive transcript of every private conversation. User confirms migration `174_incomplete_season_closure.sql` was applied to Supabase. Other live migration/deployment status must be checked, not assumed from markers or plans.

## Executive conclusion

The project is not primarily suffering from too few abstractions, safeguards or workflow states. It suffers from **wrong ownership boundaries**: identity, tournament membership, season participation, slot occupancy, schedule progression, external match observations, publication and history have repeatedly been made to govern one another. Each local fix then adds a new exception to a growing network of assumptions.

The highest-value refactor is **subtractive and boundary-oriented**: restore independent facts and operations, use derived presentation rather than pervasive lifecycle policy, and make each administrative action touch only the data that action owns. This is compatible with the September–October canonical-team refactor brief, but requires correcting its tendency to make season registrations and slots mandatory waypoints for every competition.

**Recommendation:** Authorize a major **branch-level redesign** of known broken boundaries while the friendlies season is inactive, with the explicit mandate to delete obsolete code, triggers, flags, and compatibility machinery by the end. Do **not** grant blanket permission for destructive writes to production. Earn the production cutover through one verified end-to-end vertical slice, data reconciliation and an executable rollback plan. This is not a request for a new enterprise platform.

## 1. Historical findings: how the problems accumulated

| When | Reported issue / design discussion | Architectural lesson |
|---|---|---|
| **18 September** | Replacing FFC with known Zermatt could create a new partial “Bot team” record and lose manager/CHPP context; reviving Zermatt preserved credentials but didn't claim the vacant fixture position. The **egg-box / durable slot** model emerged. | Real team identity is not roster participation or competition position. Admin and CHPP joins must not implement different identity semantics. |
| **Late September** | An organizer needed to reset an accidentally started season and remove a team after fixture generation. Existing restrictions prevented both or required special flows. Sandbox was expected to teach the *real* admin experience. | An admin lifecycle should express reversible local operations, not a maze of prohibited transitions. Sandbox fidelity is important, but must not contaminate production identity. |
| **29–30 September** | Activity stories were reconstructed from mutable team and fixture data; subsequently validated ownership could retroactively change the meaning of an old “joined” story. | Events that genuinely need historical identity need stable provenance. Not every UI projection needs a table. |
| **2–3 October** | Collections / fantasy competition discussions stressed one overlapping catalog, not a hierarchical reorganization; public-data traffic prompted a large cache/publication design. | Product formats and discovery should remain composable. The read system should not trigger source synchronization or publication work just because a page was viewed. |
| **6 October** | Country-based estimated fixture times diverged from actual CHPP match dates, affecting status, upcoming matches and polling. | Estimated schedule time and observed Hattrick time are different facts with different authority. |
| **Early October** | `TournamentView.tsx` remained thousands of lines; strict TypeScript exposed many errors during decomposition. | A central page owning UI, domain commands, reconciliation and history is an architectural bottleneck. Splitting a large file without separating ownership does not solve it. |
| **16–21 October** | Extensive reserve, slot and membership repair work; the root canonical-manager/team data-model brief was written and updated to question universal slot assumptions. | Peak-season compatibility operations were useful containment, not the target architecture. An off-season rewrite must remove—not generalize—the hybrid model. |
| **28 October** | Round progression and shared membership locks produced hundreds of “round not ready” rejections; a custom `40001` SQL error risked PostgREST retries. | A normal “not ready” state must not be a retried transaction failure. Viewing results and progressing schedules must not share uncontrolled triggers. |
| **2 November** | W16 weekend rounds could not be prepared because earlier midweek matches had not finished. A Monday/Thursday Hattrick booking-window design was proposed. | **Fixture availability depends on the external booking window**, not on the previous match being recorded as complete. |
| **November** | After the demanding first season, the product considered four distinct competition directions, including Bone Crushers fantasy tournaments that use existing Hattrick matches and need no friendlies. | A universal friendlies-season/slot pipeline would obstruct product direction. Competition formats need optional capabilities, not inherited workflows. |
| **9–10 December** | Closing an old season led to migration 174, `results_incomplete`, recovery checks and suppression of the entire History report. Current admin buttons could then block starting Season 2. | The system began certifying organizers' decisions instead of executing them. Finishing, reporting and next-season creation must not gate one another. |
| **December design correction** | Explicit product direction: organizers should be able to finish, reopen, edit and move between seasons; teams remain in the tournament lobby without automatically committing to the next season. | Prefer independent records and actions to global lifecycle state. A warning is not a veto. |

**Evidence:** The dated September slot/replacement conversation and 2 November W16 transcript are in the accessible project archive. See also root [data-model refactor brief](https://github.com/getdagnis/ht-120min/blob/main/ht-120min-data-model-refactor-brief.md), [season slot compatibility](https://github.com/getdagnis/ht-120min/blob/main/docs/season-slot-compatibility.md), [public data plan](https://github.com/getdagnis/ht-120min/blob/main/plans/public-data-architecture-plan.md), [new schedule system plan](https://github.com/getdagnis/ht-120min/blob/main/NEW_SCHEDULE_SYSTEM_PLAN.md), [scheduling incident notes](https://github.com/getdagnis/ht-120min/blob/main/docs/scheduling.md), and [tournament lifecycle](https://github.com/getdagnis/ht-120min/blob/main/docs/tournament-lifecycle.md).

## 2. Findings by architectural boundary

### P0 — Team identity, authentication, tournament membership and season participation are conflated

**Evidence.** Legacy `teams` rows represent tournament-scoped Hattrick identities and contain `tournament_id`, `active`, `reserve_active`, `reapply_season_number`, replacement references, and sometimes ownership/OAuth material. The September FFC → Zermatt incident showed different join paths producing conflicting results. The [data-model brief](https://github.com/getdagnis/ht-120min/blob/main/ht-120min-data-model-refactor-brief.md) independently calls the overloaded `teams` table the root problem. Current [season-start RPC](https://github.com/getdagnis/ht-120min/blob/main/migrations/history/062_start_tournament_season_rpc.sql) deactivates team entries when registration is opened.

**Desired ownership.** A canonical Hattrick team belongs to an authenticated manager (or awaits ownership proof); a team can belong to a tournament lobby independent of any season; registration/participation in a season is optional; a competition slot is optional and belongs to a *specific season/format*.

**Minimum credible solution.** Introduce canonical teams and a distinct tournament membership relation, with separately modeled season participation only where needed. Manager-scoped credentials stay private and outside competition rows. Existing `teams.id` FKs must be mapped and migrated by evidence, not merged by `ht_team_id` alone. Admin and CHPP operations should resolve the same identity and call the same authorized membership/participation command. **No new season should change canonical identity or silently eject a lobby member.**

**Caution.** The October brief's graph `Team → Season Registration → Slot → Assignment → Fixture` is too rigid as a universal domain model. The extra permanent *tournament membership* concept is justified by the product's persistent lobby; slots are justified only for formats that actually inherit a competition position and statistics.

### P0 — Season closure, reporting, registration and scheduling have become a state machine

**Evidence.** `TournamentView.tsx`, `TournamentAdmin.tsx`, [migration 174](https://github.com/getdagnis/ht-120min/blob/main/migrations/174_incomplete_season_closure.sql), and [TournamentHistory.tsx](https://github.com/getdagnis/ht-120min/blob/main/src/components/TournamentHistory/TournamentHistory.tsx) show closure checks, an `incomplete` marker, History suppression and conditions controlling the visibility of next-season buttons. Historical fixture selection exists, but editable reopening does not have a normal path. Generated fixtures, registration status, phase status and tournament lifecycle often influence one another.

**Desired behavior.** `Finish Season` records closure after an informative warning, touching the season and only necessary tournament display metadata; `Generate History` builds a snapshot from actual recorded facts whenever requested; `Create Season 2` creates a new season and leaves tournament members untouched. A past season can be selected, edited and reported again; editing it does not require changing other seasons. “No fixtures” displays the empty schedule, not an invented exceptional state.

**Minimum credible solution.** Remove `results_incomplete` and its behavior entirely, not merely hide the code. Decouple report publication from season creation. Treat season closure as metadata, not a certificate of perfect results. Avoid introducing a different override flag. Keep explicit authorization, non-destructive defaults and clear notices about *external Hattrick* consequences.

### P0 — Schedule preparation is incorrectly dependent on result synchronization

**Evidence.** [New schedule plan](https://github.com/getdagnis/ht-120min/blob/main/NEW_SCHEDULE_SYSTEM_PLAN.md) intentionally introduced `pending → materialized → completed` to support dynamic pairing. But the [2 November W16 incident](https://github.com/getdagnis/ht-120min/blob/main/docs/scheduling.md) showed that upcoming rounds were blocked by an unfinished earlier match, although the next Hattrick booking window was open. [Length schedule service](https://github.com/getdagnis/ht-120min/blob/main/src/server/api/_lib/length-schedule-service.ts) handles progression; [scheduling docs](https://github.com/getdagnis/ht-120min/blob/main/docs/scheduling.md) document refresh triggers and deferred states.

**Desired ownership.** Calendar reservations and pairing preparation, external Hattrick bookings, match observations and results are separate. A match can be missing its result while the next round is already bookable. Progression requiring actual standings (e.g., playoff selection) is a real data dependency; preparing an unrelated regular-round booking is not.

**Minimum credible solution.** Preparation is initiated at the real external window (Monday/Thursday Europe/Stockholm as explicitly proposed) or by an explicit organizer action. Match/result ingestion never implicitly rewrites pairings. Forge chooses the bookable round, not simply the earliest unfinished round. If a format genuinely requires previous results for *which teams qualify*, declare that narrow dependency at the pairing/qualification operation, not as a global season state.

### P0 — Database write authority and atomicity are scattered

**Evidence.** The [tournament lifecycle migration 113](https://github.com/getdagnis/ht-120min/blob/main/migrations/113_tournament_planning_and_recruiting.sql) uses membership triggers and transaction-level advisory locking with tournament-status-derived exclusivity. The September slot audit found partially protected assignment invariants and inconsistent client versus CHPP write paths. [Scheduling docs](https://github.com/getdagnis/ht-120min/blob/main/docs/scheduling.md) record 705 not-ready errors and repeated lock pressure in the October 28 incident; replacing custom `40001` business rejections was required to prevent inappropriate retries.

**Desired ownership.** A small number of bounded commands own real multi-row invariants: create season, join/leave tournament, register for season, assign/release a competition slot, commit fixtures, save a result, create/replace report. Non-events do not write or throw retryable errors. Commands do not run as side effects of public reads.

**Minimum credible solution.** Inventory every trigger, function, client write and API path. Reduce duplicated paths and remove obsolete triggers only after representative read/write contracts have been proven. Preserve access controls, FK validity, consistency of genuine slot occupancy, protection of booked external matches, and race safety. **Atomicity is essential for actual multi-row mutations; universal locks and prohibition rules are not.**

### P1 — Read performance and publication machinery expanded beyond the original problem

**Evidence.** The [October public-data planning brief](https://github.com/getdagnis/ht-120min/blob/main/plans/public-data-architecture-plan.md) began from repeated public Supabase reconstruction, while explicitly noting that observed log volume was not causally attributed. Its resulting plan grew a publication store, fencing, leases, mutation dependency triggers, visibility withdrawal and worker recovery. A separate October navigation incident reported about 12.7 seconds for one navigation and about two seconds for one loader, and found client-side reload of server-supplied data. [Public data rollout state](https://github.com/getdagnis/ht-120min/blob/main/docs/public-data-implementation.md) distinguishes local components from cutover and explicitly says multiple later phases were not activated.

**Desired ownership.** Writes update authoritative source records. Public read models use cached projections where useful. CHPP refresh and normalization are producers, not page-view side effects. User-specific/private data is never shared in public cache.

**Minimum credible solution.** First measure representative Home → tournament → historical tabs and registration journeys: request count, repeated Supabase reads, CHPP calls, and latency. Remove duplicate hydration refetches/needless readers and reuse existing snapshots. Retain the publication infrastructure only where measured reliability, freshness or privacy needs justify it; delete dormant machinery rather than making it mandatory. Privacy withdrawal remains a real security requirement if public cached content is revocable.

### P1 — Centralized UI/API files obscure ownership

**Verified repository sizes (10 Dec `main`):** `TournamentView.tsx` ~7,661 lines; `TournamentAdmin.tsx` ~3,347; `src/server/api/app.ts` ~4,364; length-schedule service ~1,303. The problem is not just line count: the public tournament page owns result editing, CHPP refresh, season closure, snapshots, booking, team management, navigation and more. The consolidated API also hosts many unrelated application commands, partially influenced by Vercel's 12-function Hobby limit (see [AGENTS.md](https://github.com/getdagnis/ht-120min/blob/main/AGENTS.md)).

**Minimum credible solution.** Separate domain commands, read models, UI views and orchestration. Keep the externally necessary consolidated HTTP entrypoint but route to narrow domain modules. Split by data ownership, not arbitrary line counts or one-file-per-button. Fix strict TypeScript boundaries where touched; do not make a giant mechanical file split the first deliverable.

### P1 — History confuses an observation, an editable fact and a frozen report

**Evidence.** [`season-history.ts`](https://github.com/getdagnis/ht-120min/blob/main/src/utils/season-history.ts) builds standings/awards from recorded completed matches; [`season-fixtures.ts`](https://github.com/getdagnis/ht-120min/blob/main/src/utils/season-fixtures.ts) copies fixtures and public participant identity to JSON. Historical `snapshot_json` and `fixtures_snapshot_json` are distinct. The December incomplete-results implementation suppresses History instead of representing missing data faithfully.

**Desired ownership.** Original fixture, score and match identity persist as factual records. A report is an optional derived materialization: generate, clear or rebuild from those facts. The source may contain unresolved fixtures. An organizer can correct a result and regenerate the report without pretending that season data was never real.

**Minimum credible solution.** Preserve source provenance (manual score versus CHPP observation), source dates and historical participant identity. Remove the report as a prerequisite to any other operation. If published reports must retain historical revisions, record revisions *only when a proven product/audit need exists*. Do not add a universal immutable revision ledger by default.

### P1 — An all-purpose tournament data model conflicts with future competition formats

**Evidence.** October Collections discussions favored overlapping entry points, not a mandatory classification hierarchy; November's next-season interest poll explicitly described **Bone Crushers** as a fantasy layer based on existing Hattrick matches with no extra friendlies. The [CUP_AND_PLAYOFF_SYSTEM](https://github.com/getdagnis/ht-120min/blob/main/CUP_AND_PLAYOFF_SYSTEM.md) and [NEW_SCHEDULE_SYSTEM_PLAN](https://github.com/getdagnis/ht-120min/blob/main/NEW_SCHEDULE_SYSTEM_PLAN.md) have real format-specific 120-minute, APPG and playoff rules.

**Minimum credible solution.** One shared tournament/season/team identity foundation, with format-specific scheduling/scoring capabilities. Collections relate to tournaments independently. Don't require Bone Crushers to have friendly-booking slots or fake fixtures; don't discard genuine slot inheritance where a fixed-box format needs it.

### P1 — Test/sandbox rows may contaminate canonical production identity

The [October canonical model brief](https://github.com/getdagnis/ht-120min/blob/main/ht-120min-data-model-refactor-brief.md) calls for real-like behavior using separately isolated test identities. Public soundbox is a product training surface, not a toy. Validate actual table/RLS behavior before choosing a separate DB, schema or sandbox tables; do not build a generic tenancy framework in advance. The essential invariant is **no accidental mutations of real team identity or credentials during a simulated tournament**.

### P2 — Activity and ratings have separate design debt

Activity is currently a projection over mutable rows; an old event can change meaning when team metadata changes. A minimal stable activity event record is warranted only for stories requiring immutable actor/action/time context. Match ratings and APPG have sophisticated calculations and ongoing changes; they should remain independently versioned or reproducible where important, but they must not be folded into membership or season-transition logic. Neither project should block the core identity/season repair.

## 3. What to keep, what to question, what to delete

| Keep as genuine invariants | Question / make format-specific | Target for deletion after replacement |
|---|---|---|
| Verified organizer/manager authorization; private CHPP/OAuth secrets | Global tournament exclusivity policy and automatic membership withdrawals | `results_incomplete`, its recovery/review workflow, History suppression and unnecessary closure checks |
| One canonical HT team identity and verifiable manager ownership | Slot boxes and slot-derived standings **for every format** | Duplicated CHPP/admin registration semantics and fake “Bot team” identities for known teams |
| Completed fixture's actual participants and Hattrick match ID | Whether published snapshots require a general revision/audit service | Duplicate client/API writes and obsolete state reconciliation paths |
| Transaction integrity for genuine cross-row updates | Universal round `completed` gate on preparing the next calendar slot | Retryable SQL exceptions for expected “not ready” outcomes |
| Correct external booking/match timestamps and booking side effects | All-purpose immutable season states as admin restrictions | Dormant caching/publication worker layers that never cut over or provide measured value |
| Authorized privacy and data isolation | Universal event-sourcing and universal slot assignment history | Legacy fields/triggers/compatibility reads once all consumers are migrated |

**Do not turn this table into a deletion checklist without verifying referents and data.** The critical work is proving which existing consumers need each item and then removing it completely, not simply renaming it.

## 4. Minimal target ownership model (conceptual, not a mandated schema)

```text
Manager (Hattrick account, private credentials)
    └── owns → Canonical Team (one HT team identity)
                    ├── tournament membership → Tournament (persistent lobby)
                    │                                  └── owns → Season 1, Season 2, ...
                    └── optional participation → specific Season

Season ── contains → fixtures and results
       ├── optionally uses → competition slots / occupancy history
       │                     (only formats requiring position inheritance)
       └── optionally publishes → derived History report

Hattrick match observation ── informs → linked fixture/result
Collection ── groups → tournaments (many-to-many, no ownership)
```

This is deliberately **not** a chain in which every feature must pass through a registration, slot, lifecycle transition and publication state. Queries may join independent facts; commands should not mutate unrelated facts to make those joins work.

For user-facing state, prefer explanations based on data:

- No fixtures → no schedule yet; show Generate Schedule.
- No result → show missing result; still allow season closure and reporting.
- No Season 2 participation row → member is in lobby but has not opted into Season 2.
- No report snapshot → Generate Report is available; **not** a blocker to creating a season.
- A prior season is selected → read or edit that season's own data, never automatically reset all other seasons.

Avoid declaring `active`, `planned`, `materialized`, `completed`, `published`, `finished` universally unnecessary: some statuses express real time-dependent or external facts. Their use as **global preconditions** is what needs an evidence-based challenge.

## 5. Refactor strategy: autonomy without a destructive big bang

**Authorize broad code/design changes on a separate branch, not unreviewed live database mutation.** The local Astra model should be allowed to challenge and replace prior architecture, including plans and existing modules, but required to demonstrate a smaller final system.

### Phase A — Establish the baseline and a disposable replica

- Inventory live schema, applied migrations, RLS/grants, triggers, RPC callers, cron jobs, deployed revision, active Hattrick bookings and pending next-season registrations. Compare with GitHub docs, marking unknowns.
- Export production schema and encrypted backup/restore test of relevant tables before doing any irreversible data migration. Keep credentials out of exports/reports.
- Freeze a **golden dataset** from representative tournaments: one legacy, one staged length, one fixed slot-inheritance format, a replaced team (FFC/Zermatt), a lobby/waiting case, a finished season with missing scores, a sandbox, and a cross-season fixture. Include associated match/slot/result relations, not private tokens.
- Specify measurable end-state behavior and current baseline DB/API/CHPP request counts for a few journeys. Avoid a giant test suite covering imagined features.

### Phase B — Prove one vertical slice end-to-end

- Make organizer `Finish Season → Generate/Clear History → Create Season 2 → member reapply → Generate Schedule` work on the replica, preserving all old results and every participant's canonical identity.
- Show a normal edit/reopen of Season 1 without modifying Season 2 or its lobby/registrations.
- Show missing scores remain missing, not fabricated or hidden.
- **Prove the app works from the ordinary organizer UI** and the data diff contains only intended writes. Do not stop at RPC/unit tests.

### Phase C — Replace the data ownership boundaries

- Implement canonical manager/team identity and private credential ownership; map legacy rows via a *verified mapping* that preserves historical IDs/FKs.
- Separate tournament membership from optional season participation and optional slot assignment.
- Consolidate authorized join/leave/assign/replace commands; remove duplicative client mutations, triggers and compatibility code when the new path owns the operation.
- Introduce clear format-level contracts for fixed-slot, staged, manual and fantasy competitions; no universal slot requirement.

### Phase D — Decouple scheduling, CHPP and reads

- Apply explicit Hattrick calendar preparation triggers for upcoming rounds without waiting for unrelated results.
- Keep CHPP match observation and booking as separate commands/services; preserve exact match IDs, dates and booking authority.
- Measure and simplify public read paths, removing redundant hydration refreshes and nonessential publication machinery. Retain privacy/security boundaries.
- Slice giant files by real domain ownership. Remove obsolete docs, tests, flags, grants and SQL functions; avoid permanent dual-write adapters.

### Phase E — Reconcile, cut over and remove old machinery

- Verify counts, unique identities, foreign keys, old fixture identity, historical reports, eligibility, and real permission checks against the golden dataset. Include concurrent organizer/manager operations.
- Rehearse cutover and rollback on a copied database. Define explicitly how to revert the application and database without discarding **new** registrations/results created after cutover.
- Record exactly which obsolete schema objects, triggers, code paths and documents are deleted. **A feature is not retired if its underlying mechanism remains dormant forever.**
- Separate code merged, locally tested, migration applied, deployed, and live verified. Do not represent a source change as a production fix.

### Hard release boundaries

No agent should alter production identity, credentials, historical match participants, booked Hattrick fixtures, ownership/permission grants or large volumes of tournament membership as a side effect of a refactor without an explicit production preflight and operator approval. This is **data preservation, not product paternalism**. Ordinary authenticated tournament actions should be permissive; internal structural migrations require proof of safe transformations.

## 6. Acceptance criteria that reveal real simplification

1. An authorized organizer can finish a season with unresolved results from one normal button; only the intended closure fields change. A warning may inform, never veto.
2. History always uses recorded facts and remains generatable, visible, clearable and rebuildable regardless of missing scores.
3. Starting Season 2 does not deactivate/remove tournament members or fabricate a preference; teams remain in lobby unless they explicitly opt in or an authorized organizer acts.
4. A previous season can be selected, edited, reported and re-closed without modifying the next season.
5. A known returning team keeps one canonical identity and manager credentials. Replacing a slot occupant preserves the former team as the participant in completed fixtures.
6. A next regular round is bookable when the external Hattrick window opens even when an unrelated prior result is missing; qualification-dependent rounds may wait for the results they actually require.
7. Routine page views never perform CHPP writes, pairings, membership transitions or historical repair; repeated public visits do not cause proportional source reconstruction where caching is demonstrably valuable.
8. Normal no-op/not-ready paths don't issue retryable DB errors or repeated writes. Foreign keys, authorization, privacy, and concurrent slot claims still hold.
9. Soundbox can simulate real organizer actions without polluting production canonical identities.
10. A removed feature leaves no unused field, trigger, RPC, UI branch, test setup or documentation promise. Build/typecheck and targeted database tests pass, but **UI and live-data workflow checks** are also required.
11. The post-refactor system has fewer cross-domain write dependencies and fewer user-visible forbidden administrative transitions than the baseline. Count what was removed as well as added.

## 7. Agent decision contract: guard against replacing one overdesigned system with another

1. **Start from the user action, not the existing state machine.** Explain in one sentence what the action changes; everything else stays still unless the user requested it.
2. **Do not invent product policy.** Missing scores, unusual tournament formats, incomplete rounds and editable history aren't errors in themselves. An organizer decides how to run a tournament. Warn if useful; never ban an action merely to make internal reasoning simpler.
3. **Prove a dependency is necessary before adding it.** If the change appears to require a new table, flag, lock, background worker, status, compatibility layer or cross-feature rule, explain why a local field/query cannot do the job. Ask for approval for new product behavior.
4. **Prefer optional relationships to mandatory universal pipelines.** Stable team IDs, matches and season references are facts. Slot inheritance, scoring qualification, roster commitment, publication and fantasy layers are capabilities that apply only where required.
5. **Replace and delete.** A new implementation is not complete until superseded code, SQL, documentation and tests are removed after the safe cutover. Don't grow permanent backward-compatibility debt.
6. **Verify one real vertical slice before scaling.** If a simple Season 1 → 2 workflow still needs a new restriction or repair mechanism, challenge the architecture instead of expanding the exception list.
7. **Protect irreplaceable data, not admins from themselves.** Authentication, external bookings, concurrency and real historical identity justify enforcement; the presence of unfinished matches does not.
8. **Challenge this report.** These proposals are hypotheses based on a snapshot. Inspect the live system and choose a simpler architecture where supported. Don't implement diagrams as literal requirements.

## 8. Open questions Astra must investigate rather than guess

- What is the **actual production schema**, including every unapplied/applied migration from the slot, membership, scheduling, public-data and closure streams? The `PROJECT_STATE.md` ledger is dated 9 December and explicitly distinguishes “prepared” from live-applied status; the owner has separately confirmed migration 174 was applied.
- Which real formats currently rely on slot-inherited standings, and which compute standings by actual team? Verify fixed versus staged length and APPG paths before generalizing any slot model.
- Which flows still depend on the tournament-scoped `teams.id` as a public join key, credential owner or historical fixture identity?
- Does the currently deployed application match `main`, and are there uncommitted local changes? Inspect local Git and Vercel before editing.
- Which public-data publication components are actively serving traffic, and which are just prepared infrastructure? Measure rather than assume.
- Which exact CHPP actions are read-only observations versus externally irreversible challenges, acceptances or booked friendlies?
- How many tournaments/registrations are affected by global exclusivity rules, and which of these restrictions were deliberate product decisions rather than implementations that outlived their justification?
- What is the minimum data needed to preserve each historical tournament's standings and replacement lineage when legacy records are inconsistent or ambiguous?

## 9. Primary source map

**Root plans:**
- [Data-model refactor brief — October 21 update](https://github.com/getdagnis/ht-120min/blob/main/ht-120min-data-model-refactor-brief.md)
- [Phase 1 generated schedule redesign](https://github.com/getdagnis/ht-120min/blob/main/NEW_SCHEDULE_SYSTEM_PLAN.md)
- [Cup and playoff rules](https://github.com/getdagnis/ht-120min/blob/main/CUP_AND_PLAYOFF_SYSTEM.md)
- [AGENTS.md: current engineering instructions](https://github.com/getdagnis/ht-120min/blob/main/AGENTS.md)
- [PROJECT_STATE.md: historical, partly stale implementation ledger](https://github.com/getdagnis/ht-120min/blob/main/PROJECT_STATE.md)

**Domain and incidents:**
- [Season slot compatibility and off-season boundary](https://github.com/getdagnis/ht-120min/blob/main/docs/season-slot-compatibility.md)
- [Tournament lifecycle and membership](https://github.com/getdagnis/ht-120min/blob/main/docs/tournament-lifecycle.md)
- [Tournament Lobby and added rounds](https://github.com/getdagnis/ht-120min/blob/main/docs/tournament-lobby-and-rounds.md)
- [Scheduling and Oct–Nov progression incidents](https://github.com/getdagnis/ht-120min/blob/main/docs/scheduling.md)
- [Public data architecture plan](https://github.com/getdagnis/ht-120min/blob/main/plans/public-data-architecture-plan.md)
- [Public data implementation/rollout status](https://github.com/getdagnis/ht-120min/blob/main/docs/public-data-implementation.md)
- [Database/deployment and migration status](https://github.com/getdagnis/ht-120min/blob/main/docs/database-and-deployment.md)

**Representative code:**
- [Tournament view](https://github.com/getdagnis/ht-120min/blob/main/src/legacy-pages/Public/TournamentView.tsx)
- [Organizer admin](https://github.com/getdagnis/ht-120min/blob/main/src/components/TournamentTabs/Admin/TournamentAdmin.tsx)
- [Consolidated API dispatcher](https://github.com/getdagnis/ht-120min/blob/main/src/server/api/app.ts)
- [Length-schedule progression](https://github.com/getdagnis/ht-120min/blob/main/src/server/api/_lib/length-schedule-service.ts)
- [Season history calculations](https://github.com/getdagnis/ht-120min/blob/main/src/utils/season-history.ts)
- [Fixture snapshots](https://github.com/getdagnis/ht-120min/blob/main/src/utils/season-fixtures.ts)
- [Legacy new-season RPC (open mode deactivates existing teams)](https://github.com/getdagnis/ht-120min/blob/main/migrations/history/062_start_tournament_season_rpc.sql)
- [Lifecycle/membership triggers](https://github.com/getdagnis/ht-120min/blob/main/migrations/113_tournament_planning_and_recruiting.sql)
- [Incomplete-closure migration 174, confirmed applied by owner](https://github.com/getdagnis/ht-120min/blob/main/migrations/174_incomplete_season_closure.sql)

**Accessible project conversation records also examined:** September 18 FFC/Zermatt slot-replacement dialogue; September 30 reset/roster discussion; October 2 collections/fantasy design dialogue; early October public-data/navigation incident; November 2 W16 booking-window discussion; November 18 next-season competition interest brief; the December 9–14 season-closure and architecture discussion. These are historical accounts of what was discussed, not proof that every subsequent proposal reached production.

---

**Bottom line:** Permit a major simplification in the off-season, but make the model prove itself with one ordinary organizer journey and a representative historical dataset before migrating the whole application. The target is not a better-guarded state machine. It is an application where modifying one fact rarely forces unrelated facts to change.
