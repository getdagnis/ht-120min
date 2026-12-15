# AGENTS.md

This is the front door for agents working on HT-120min. Keep it short, route to the right detail, and update `PROJECT_STATE.md` only for architectural, schema, security, product-direction, integration, or substantial refactor changes.

## Mandatory principle: justify complexity through product necessity

> **Implement the simplest reliable behaviour that satisfies the actual user need. Do not invent stricter requirements and then build infrastructure to satisfy them.**

Simplicity means fewer moving parts, execution paths and repeated operations, with
behaviour a person can explain and predict. Fewer lines, omitted safeguards or
complexity hidden in a helper or dependency do not establish simplicity.

Before choosing a mechanism, apply these requirements proportionally to the task;
ordinary edits do not need a separate planning document or approval ceremony.

1. **Establish the outcome and timing.** Identify the useful outcome, when it is
   needed, acceptable delay, how often the information meaningfully changes,
   consequences of waiting/duplicate execution/failure, and the simplest existing
   place to perform the work. Infer reasonable answers from product context; ask
   only when material uncertainty changes the implementation. Immediacy,
   continuous automation, global synchronization and hypothetical future scale
   are additional requirements to justify, never defaults.
2. **Choose triggers from the real workflow.** Prefer an explicit action, a
   suitable time boundary, or a check where its result is needed. State what runs,
   when and how often. Data arrival or a convenient technical event does not
   justify dependent business work. Display updates and page viewing must not
   casually trigger scheduling, membership changes or historical processing.
   For example, next-round pairings needed after the weekly playing window do
   not require round progression from every live-score poll.
3. **Evaluate proposed mechanisms, including the user's and your own.** The
   desired outcome is authoritative; implementation suggestions need evaluation.
   If a mechanism adds unnecessary complexity, explain its specific cost and
   recommend the simpler approach that meets the timing and constraints. Do not
   silently override explicit requirements; follow a knowingly confirmed tradeoff.
   Prior agent advice is not evidence of necessity.
4. **Account for complete execution cost.** Before adding automatic or repeated
   work, establish its frequency and reads/writes per visitor, tab, request,
   record or tournament; overlap across users; repeated unchanged/historical
   work; retries and accumulated requests during failure; and indirect triggers.
   A lock does not justify repeated execution. A cache does not justify
   unnecessary querying or invalidation.
5. **Make complexity earn its place.** New queues, schedulers, tables, locks,
   retries, caches, state machines, abstraction layers or background processes
   require a concrete product requirement or observed failure. Explain the
   problem, why the simpler existing path cannot solve it, and operational cost
   and failure behaviour. “More robust”, “scalable”, “future-proof” and “best
   practice” are insufficient. Preserve security, data integrity and concurrency
   safeguards; first remove unnecessary execution. “Not ready”, “nothing changed”
   and “no work required” should normally return successfully without writes,
   exceptions or immediate retries. Retry only a genuinely transient failure
   with a bounded policy appropriate to it, including retries inside dependencies.
6. **Keep changes proportional and verify the real journey.** Deliver the
   smallest coherent change. Broader redesign during features or incidents
   requires evidence that a local change is insufficient. Remove obsolete
   triggers and reads when replacing behaviour. For repeated work, verify when
   it runs, bounded database/API calls and writes, and absence of unrelated
   operations; returned-value tests alone do not prove efficiency.

**The agent must justify complexity before introducing it. The user must not have
to discover its cost in production.**

## Organizer authority over application paternalism

HT-120min is a tournament management tool, not a tournament rule-enforcement authority.

Organizers define and manage their tournaments. The application must not invent restrictions intended to protect organizers from their own decisions.

Prefer warnings, previews and reversible actions over prohibitions. If an organizer explicitly confirms an action, respect that decision.

Distinguish technical invariants from product policy. Prevent genuine data corruption, unauthorized access and unintended external actions. Do not treat incomplete results, unusual schedules or unconventional tournament management as errors requiring prohibition.

When removing an existing restriction, first determine whether it protects a genuine technical invariant. If not, remove it rather than introducing an exception, override flag or additional workflow.

Default to freedom. Restrictions require justification; freedom does not.

## Product

HT-120min is a niche community tool for recurring Hattrick friendly tournaments.

Primary goal: remove spreadsheet, forum, and manual coordination work for volunteer organizers.

Current positioning: "The easiest way to organize recurring Hattrick friendlies."

Target users are small Hattrick communities, private leagues, regional groups, and friendly tournament organizers. Optimize for organizer efficiency, not participant customization.

**Auto-arrange language:** Managers opt in and then need take no booking action; the organizer presses `Book all` for the round. From the manager's perspective, invitations are arranged automatically. Do not repeatedly correct that product language by pointing out that the organizer starts the run. Mention the organizer trigger only when its timing or a failed retry is directly relevant.

Official/public soundbox tournaments are organizer training environments, not primarily private experimentation tools. They should reproduce the real tournament admin experience as closely as possible, with only deliberate training affordances such as broader available options and controlled time travel. See `docs/soundbox-tournaments.md` for the product distinction and acceptance intent.

## Current Priority

Early MVP before Beta.

Prefer:

- manual + working
- simple + understandable
- fast to ship

Avoid:

- enterprise features
- complex permissions
- premature architecture
- blocking MVP work on future CHPP automation

Decision check:

1. Does this help organizers run tournaments?
2. Does this reduce manual work?
3. Can it ship this week?
4. Can it work without CHPP today?

If any answer is no, reconsider the scope.

## Domain Modeling Rule

Do not implement a new first-class product concept merely as a projection over unrelated existing tables without
explicitly presenting that architectural choice. If the UI or domain names something as an entity or event stream,
consider whether it deserves a first-class table or model. Prefer coherent ownership and discoverability over avoiding
a migration. A derived projection can still be the right choice, but document its source-of-truth tables, ownership,
lifecycle, and query contract before treating it as the product's canonical concept.

## Collaboration Rule

Inspect the issue before choosing a solution. Explain the likely cause and recommend the smallest coherent change supported by the product need. Proceed with ordinary reversible work already authorized. Ask only when missing information or competing choices materially change product behaviour, timing, architecture, scope or UX, or when authority is missing. Challenge unnecessary complexity before implementing it; do not turn routine uncertainty into repeated approval requests.

## Hard Constraints

- Vercel Hobby allows 12 serverless functions. The project is currently at `12/12`.
- The public application is owned by the Next.js App Router under `src/app/(public)/[locale]/`.
- Forge is isolated under `src/app/(forge)/` and disabled unless `FORGE_ENABLED=true`.
- The migrated Next.js API surface is one consolidated route handler at `src/app/api/[[...path]]/route.ts`.
- Do not add a new API route handler without checking the Vercel function budget.
- Dev/debug tooling belongs in `src/server/api/testing/index.ts` as routed handlers.
- Shared server code belongs in `src/server/api/_lib/`.
- Any source file imported by `src/server/api/` or the Next API route must use explicit runtime `.js` extensions for relative TypeScript/JavaScript imports. JSON imports must include `with { type: 'json' }`.

## Peak-season slot compatibility hard stop

`teams` currently has legacy, internally inconsistent identity semantics. The
current-season slot compatibility slice is not authorization to generalize that
model into global identity work during peak season. Do not directly write
scheduled-team lifecycle state from a browser, insert a raw known Hattrick team,
rewrite a completed fixture participant, or apply the slot migration unless the
named production preflight in `docs/season-slot-compatibility.md` has passed.
- Before API endpoint work, run:

```bash
test -f 'src/app/api/[[...path]]/route.ts' && echo 1
```

Current consolidated API entrypoint:

1. `src/app/api/[[...path]]/route.ts` (dispatches all existing auth, CHPP, matchmaker, team, testing, presence, history, activity, and Forge contracts)

## Security Rules

- Treat any public exposure of privileged identifiers, login hints, bypass cookies, tokens, or auth conditions as a critical security bug.
- Do not show superadmin IDs, role names, admin-only access rules, or bypass instructions in public UI, login screens, error messages, or user-visible empty states.
- Keep authorization logic in code and server-side checks, not in visible copy.
- If a screen needs internal access guidance, put it in private docs or code comments only, never in a public route.
- Review login and admin surfaces for accidental disclosure before committing or publishing changes.
- Activity telemetry is private operational data. Store it server-side with service-role access only, keep raw user-agent/IP data out of public queries, and document retention before adding fields.

## Source Of Truth

- Current project status lives in `PROJECT_STATE.md`.
- Human setup and project introduction live in `README.md`.
- CHPP implementation standards live in `docs/chpp.md` and `docs/AGENTS_CHPP_INTEGRATION.md`.
- Scheduling rules live in `docs/scheduling.md`.
- Supabase and deployment rules live in `docs/database-and-deployment.md`.
- Existing CHPP schemas, examples, audits, and screenshots are reference appendices, not primary routing docs.

When updating status, distinguish local code, migration file, applied migration, local test, real Supabase test, and production deployment. Do not collapse those into "done" unless there is evidence.

`PROJECT_STATE.md` is a high-level project ledger, not a change history. Update it only when work changes architecture, database/schema/RPC/RLS behavior, security posture, product direction, a major integration, a substantial refactor, or a meaningful blocker/deployment state. Do not add rows for isolated UI styling, copy changes, routine bug fixes, small cleanup, editor/tooling adjustments, or ordinary validation results. Mention those in the task handoff instead. When uncertain, leave the ledger unchanged and ask the user before adding a status entry.

## Task Routing

| Task | Read first |
| --- | --- |
| Any CHPP/OAuth/match refresh work | `docs/chpp.md`, then `docs/AGENTS_CHPP_INTEGRATION.md` |
| Schedule generation, rescheduling, fixtures dates, BYEs | `docs/scheduling.md` |
| Supabase schema, migrations, RLS, Vercel functions | `docs/database-and-deployment.md` |
| Public data caching/publication rollout | `docs/public-data-implementation.md`, then `plans/public-data-architecture-plan.md` |
| Frontend structure, reusable UI, page ownership | `docs/architecture.md` |
| Current blockers, migration state, validation state | `PROJECT_STATE.md` |
| Product direction | `ROADMAP.md` |
| Soundbox/training tournament behavior | `docs/soundbox-tournaments.md` |
| Broad first-pass project familiarization | `AGENT_ONBOARDING.md` |

For CHPP tasks, also inspect the relevant endpoint schemas/examples in `docs/` before changing parser or sync logic. Check this local CHPP documentation before any web search; search the web only when the local docs do not answer the question or current external verification is needed.

## Tech Stack

- Next.js App Router (public routes and localized shell)
- React 19
- TypeScript with `no-explicit-any`
- React Router 7 (Forge-only, deferred)
- Sass modules
- Supabase
- Vercel route handlers / serverless deployment

Useful commands:

```bash
npm run dev
npm run build
npm test
npm run lint
```

## UI Rules

Reusable UI first. Before creating page-local wrappers or styles, check:

- `Button`
- `Card`
- `HeroCard`
- `SectionCard`
- `SidebarWidget`
- `Modal`
- `TournamentCard`
- `FixtureCard`
- `Avatar`
- `TeamByline`
- `TeamDisplay`
- `SupportersWall`
- `MottoWidget`
- `TinderWidget`
- `ProfileModal`
- `TeamSelectorModal`

If no existing component fits, prefer a reusable component under `src/components/`. Use page-local JSX/Sass only for genuinely one-off layouts.

Visual tone: Hattrick-friendly, nostalgic, community driven, not generic SaaS or enterprise.

## Validation Defaults

For small, isolated UI changes, do not run `npm test`/`npm run test`, `npm run build`, or `npm run lint`. Inspect the affected UI code and final diff, and run `git diff --check`. Use broader checks only when the change goes beyond a small UI adjustment.

Docs-only:

```bash
test -f 'src/app/api/[[...path]]/route.ts' && echo 1
rg "docs/(architecture|scheduling|chpp|database-and-deployment)\\.md|PROJECT_STATE|AGENTS_CHPP" AGENTS.md README.md PROJECT_STATE.md docs
git diff --check
```

Other code changes:

```bash
npm run build
npm test
```

API or CHPP changes:

- Confirm function count stays at or below 12.
- Use endpoint-specific test routes inside `src/server/api/testing/index.ts`.
- Inspect raw XML when parser behavior is uncertain.

Migration marker rule:

- Migration applied markers are the project owner's bookkeeping for whether a migration was run in Supabase.
- Agents must not add, remove, normalize, capitalize, lowercase, or otherwise rewrite an applied marker without the owner's explicit instruction.
- A migration file's marker is not evidence that the SQL was executed; preserve the marker exactly as found and keep schema-file state separate from live Supabase verification.

Database changes:

- Create migrations intentionally.
- `migrations/history/` is an archived legacy area.
- Active migrations must use the root `migrations/` directory.
- Continue the numeric sequence from the latest active migration.
- The current active sequence includes `092_add_global_chat_flag.sql`, `093_add_profile_national_team_roles.sql`, `094_tournament_team_auto_arrange_preferences.sql`, owner-marked-applied `095_fixture_predicted_rating_shares.sql`, and prepared `096_limit_fixture_rating_visibility.sql`; the next migration must continue at `097_...sql`. Owner reports 088 applied; 089 and 095 carry owner-added applied markers. Neither markers nor reports are independent live inspection. Recheck files before numbering.
- Do not create timestamp-prefixed migration names such as `20261001050614_...`.
- Treat a migration ending in `-- MIGRATION APPLIED!` as immutable. Never edit it: put every follow-up schema, RPC, or function change in the next migration. If it was edited by mistake after application, restore its applied content and move the later changes into a new migration before continuing.
- Preserve RLS assumptions.
- Record migration status in `PROJECT_STATE.md` only when the change has architectural, security, product-direction, migration-state, or substantial behavioral impact.

## Closeout Format

When a task is finished, include:

1. Changes: what changed, briefly.
2. Validation: commands/checks run, and anything not run.
3. How to test: practical user-facing steps to inspect the behavior.
4. The files affected by that task.
5. A `git add` command covering those files.
6. A `git commit -m` command with a message that starts with one of:
   - `fix/` for bug fixes
   - `feature/` for new functionality
   - `major/` for refactors or larger updates
   - `update/` for UI or UX changes without new features or bug fixes

`How to test` should separate UI inspection from real integration testing. If a feature cannot be fully tested without real teams, live matches, CHPP ownership, specific Supabase rows, or production data, say that clearly and give the closest useful UI/manual check.

When real data is unavailable and UI/UX polish is the main need, a minimal dummy UI path is acceptable. Keep dummy UI under Forge/testing surfaces such as `/forge/testing`, do not add public `/dummies` routes, and do not add API functions for dummy views. Dummy UI is only for layout, copy, responsive states, modals, empty states, and flow inspection; it is not proof that CHPP, Supabase, or production behavior works.

Keep the commit message concise and descriptive. Use the task scope, not the whole worktree, in the `git add` command.

Do not bump the version for every completed code change. Keep the current version during routine bug fixes, small UI adjustments, copy changes, tests, documentation, and follow-up cleanup. Bump the patch version only for a meaningful release-sized batch of changes, after checking with the user or when the user explicitly requests a release bump. Do not change the minor or major version unilaterally: when the accumulated work plausibly warrants a milestone such as `0.3.8` to `0.4.0`, suggest that release bump in the closeout instead. Keep `package.json` and `package-lock.json` versions synchronized when a bump is approved.
