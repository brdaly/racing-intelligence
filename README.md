# Racing Intelligence

**Status: Labs/Prototype** — This repository is in active development as a hardened prototype. It demonstrates evidence-governed decision systems with audit trails but is not production-ready for deployment. Authentication, database connectivity, and live data integration must be completed before production use.

An evidence-governed racing dashboard that separates current publication status from historical performance. It is designed to publish a small, verified board of UK and Irish win-single candidates, reconcile official results, and update performance trends and lessons without treating AI output as the source of truth.

The production site is currently owner-only at [daly-racing-intelligence.brendandaly.chatgpt.site](https://daly-racing-intelligence.brendandaly.chatgpt.site). The custom domain `racing.dalyventures.com` is reserved but remains dependent on DNS validation.

## What it includes

- Current-board publication with evidence, price, confidence, risk, and verification metadata.
- A fail-closed state when fresh racecards, runners, prices, or approval are unavailable.
- Historical P&L, ROI, daily trends, confidence and odds-band breakdowns, and outlier sensitivity.
- A governed learning register with `adopted`, `watchlist`, and `quarantined` states.
- Protected board-publish and daily-close workflows with validation and audit events.
- A Cloudflare D1 schema and migrations for boards, races, opinions, sources, results, tickets, performance, and lessons.

## Decision and data flow

```text
approved sources
      ↓
normalized observations
      ↓
deterministic validation
      ↓
provisional board
      ↓
human approval
      ↓
published snapshot
      ↓
official-result reconciliation → daily performance → governed lessons
```

AI may explain verified records; it does not create factual race data or bypass approval. Notional recommendations remain separate from actual user betting activity.

## Current data state

The repository contains a reconciled historical seed covering 27 recorded days, 179 stake-positive recommendations, 129 settled records, and 50 unresolved records. Unresolved items are excluded from performance totals. No licensed live racecard, odds, or results feed is connected, so the current board correctly remains paused rather than presenting archived prices as live.

## Technology

- Next.js-compatible Vinext application
- React 19 and TypeScript
- Cloudflare Workers and D1
- Drizzle ORM and versioned SQLite migrations
- OpenAI Sites deployment metadata

## Local setup

Requirements: Node.js 22.13 or newer and pnpm 11.19.

```bash
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

Set `DASHBOARD_UPDATE_TOKEN` in `.env` only when testing the protected update routes. Use a long random value and never commit `.env`.

## Validation

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

GitHub Actions checks the application and runs `pnpm run audit:prod` on pull requests and pushes to `main`. The [weekly audit](.github/workflows/weekly-audit.yml) includes build tools. Run `pnpm audit` locally to see all findings.

## API surface

Public read routes:

- `GET /api/v1/health`
- `GET /api/v1/current-board`
- `GET /api/v1/dashboard/summary`
- `GET /api/v1/dashboard/timeseries`
- `GET /api/v1/lessons`

Protected write routes:

- `POST /api/v1/publish`
- `POST /api/v1/daily-close`

Write requests require `Authorization: Bearer <DASHBOARD_UPDATE_TOKEN>`, explicit approval in the validated payload, and a configured D1 binding. Invalid or unauthorized requests fail without publishing changes.

Both write routes are safe to repeat:

- Republishing a board raises the board version and supersedes the previous one, while reusing the `cards` and `races` rows for the same meeting and race. A race therefore keeps one row across every version of the board that names it, and `last_observed_at` moves forward to the newest observation in the payload, never backwards. Reuse is a read followed by a write, so what stops two concurrent republications of one meeting from each inserting a row for it is the unique index underneath. That index comes from migration `0002`; on a database that has not taken it the route refuses the publication outright, naming the migration, rather than publishing a duplicate.
- Re-closing a day overwrites that day's `daily_performance` row and revises any lesson it names in place. A lesson is identified by its date and title, and keeps the id of its first approval. This requires migration `0002`; on a database that has not taken it, a close naming a lesson is refused outright rather than duplicated. Lessons approved on that date by an earlier close and left out of a later one are not deleted.
- A payload that names the same lesson twice, or publishes the same horse in the same race twice, is rejected with 422.

## Database and deployment

- Schema: `db/schema.ts`
- Migrations: `drizzle/`
- Logical Sites bindings: `.openai/hosting.json`
- Local migration generation: `pnpm db:generate`

**Migrations are generated here but not applied here.** No workflow, script or
build step in this repository runs them, so applying them is a deliberate
operator step against the hosted D1 database:

```
wrangler d1 migrations apply DB --remote
```

`migrations_dir` is set to `drizzle` in `vite.config.ts`, so the generated
`dist/server/wrangler.json` points at the files above; the `database_id` in
that generated config is the Sites placeholder, so the command must run where
the real `DB` binding resolves. `0002` is the one that matters most: it creates
the unique indexes the natural-key controls depend on. Without it
`app/api/v1/daily-close/route.ts` names `(lesson_date, title)` in an
`ON CONFLICT` clause that SQLite rejects, and `app/api/v1/publish/route.ts`
refuses every publication rather than risk a duplicate meeting, because its own
reuse of `cards` and `races` has no index to make it atomic. Confirm with:

```
wrangler d1 execute DB --remote --command \
  "SELECT name FROM sqlite_schema WHERE type='index' AND name='idx_lessons_date_title'"
```

Production secrets are configured in the hosting environment, never in source control. A live-data integration must use a licensed source with explicit website-publication rights and retain source, observation time, verification status, and change history.

## Responsible-use boundary

This project provides racing analysis and decision support. It is not wagering execution software, does not guarantee outcomes, and must not publish unverified runners, prices, results, or market claims. Singles remain the core decision unit; multiples should only be derived from independently qualified selections.

## Security

Report vulnerabilities privately through the process in [SECURITY.md](SECURITY.md).
Do not open a public issue for a suspected vulnerability.

## License

Source-visible for viewing and evaluation only. See [LICENSE](LICENSE). No
permission is granted to reuse, redistribute, or commercialize the contents.
