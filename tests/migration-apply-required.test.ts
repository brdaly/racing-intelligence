import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it } from 'vitest';
import { POST as dailyClose } from '@/app/api/v1/daily-close/route';
import { POST as publish } from '@/app/api/v1/publish/route';
import { createTestDatabase, type TestDatabase } from './support/d1';

/**
 * The natural-key controls live only in migration 0002, and nothing in this
 * repository applies migrations.
 *
 * `drizzle/0000` creates `lessons` with `idx_lessons_status_date` only. The
 * three unique indexes — `idx_lessons_date_title`,
 * `idx_cards_portfolio_region_meeting` and `idx_races_card_post_time_name` —
 * exist nowhere but the last three statements of
 * `drizzle/0002_glamorous_swordsman.sql`, and the daily-close upsert names the
 * first of them in an `ON CONFLICT` clause.
 *
 * So a database that stopped at 0001 does not merely lose idempotency: SQLite
 * refuses the statement outright, and the governed close becomes impossible
 * rather than sloppy. This suite pins that, so the dependency is executable
 * instead of a sentence in SECURITY.md.
 *
 * The publish route's dependency on the same migration is the dangerous one,
 * and it is not self-announcing. It names no index: it reads the existing
 * `cards` and `races` rows, mints an id for what the read did not return, and
 * relies on `idx_cards_portfolio_region_meeting` to refuse the second insert
 * when two publications interleave. Absent that index the same race answers
 * 201 and commits the duplicate, so the route cannot be left to discover the
 * prerequisite by failing — it has to check for it. The second describe below
 * pins both halves: that the unguarded route duplicated, and that the guard
 * now refuses before writing anything.
 */

const TOKEN = 'test-update-token';

function post(body: unknown) {
  return new Request('https://example.com/api/v1/daily-close', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const lesson = {
  title: 'Stop backing short-priced favourites on soft ground',
  observation: 'Three of four losses came from favourites on soft.',
  evidence: 'Settled tickets for 2026-09-08 through 2026-09-14.',
  action: 'Require a going check before a Tier 1 verdict.',
  status: 'adopted' as const,
};

function close(overrides: Record<string, unknown> = {}) {
  return {
    approved: true,
    date: '2026-09-14',
    dataAsOf: '2026-09-14T22:00:00Z',
    approvedBy: 'brdaly',
    recommendations: 2,
    settled: 2,
    unresolved: 0,
    settledStakeCents: 2000,
    grossReturnCents: 2500,
    profitLossCents: 500,
    wins: 1,
    losses: 1,
    voids: 0,
    fullySettled: true,
    ...overrides,
  };
}

function entry(overrides: Record<string, unknown> = {}) {
  return {
    rank: 1,
    horse: 'Galway Star',
    region: 'IE',
    track: 'Leopardstown',
    raceTime: '14:05',
    raceName: 'Irish Champion Stakes',
    tier: 'Tier 1',
    confidence: 'High',
    observedOdds: '5/2',
    fairOdds: '2/1',
    minimumOdds: '9/4',
    verdict: 'Back at 5/2 or better.',
    whyRanked: 'Strongest closing sectionals in the field.',
    biggestRisk: 'Soft ground would blunt the turn of foot.',
    priceVerifiedAt: '2026-09-14T09:00:00Z',
    actionable: true,
    source: {
      name: 'Racing Post',
      url: 'https://www.racingpost.com/racecards/2026-09-14',
      dataType: 'racecard',
      reliabilityTier: 'primary',
      observedAt: '2026-09-14T08:30:00Z',
      verificationStatus: 'verified',
    },
    ...overrides,
  };
}

function board(overrides: Record<string, unknown> = {}) {
  return {
    approved: true,
    boardDate: '2026-09-14',
    dataAsOf: '2026-09-14T08:30:00Z',
    approvedBy: 'brdaly',
    changeSummary: 'Board published.',
    conflictCount: 0,
    entries: [entry()],
    ...overrides,
  };
}

function publishPost(body: unknown) {
  return new Request('https://example.com/api/v1/publish', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/**
 * Interleaves a competing publication between the route's read of `cards` and
 * its write, which is the only moment the natural key is what refuses.
 */
function racingAgainstAnotherPublication(db: TestDatabase): D1Database {
  const underlying = db.db;
  let raced = false;
  return {
    ...underlying,
    prepare: (sql: string) => {
      const statement = underlying.prepare(sql);
      if (!sql.includes('FROM cards WHERE portfolio_id')) return statement;
      return {
        ...statement,
        bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          return {
            ...bound,
            async all() {
              const result = await bound.all();
              if (!raced) {
                raced = true;
                db.sqlite
                  .prepare(
                    "INSERT INTO portfolios (id, decision_date, currency, notional_cap_cents, status, created_at) VALUES ('portfolio:2026-09-14', '2026-09-14', 'USD', 10000, 'active', '2026-09-14T08:00:00Z')",
                  )
                  .run();
                db.sqlite
                  .prepare(
                    "INSERT INTO cards (id, portfolio_id, card_date, region, meeting, status) VALUES ('card-elsewhere', 'portfolio:2026-09-14', '2026-09-14', 'IE', 'Leopardstown', 'verified')",
                  )
                  .run();
              }
              return result;
            },
          };
        },
      } as unknown as D1PreparedStatement;
    },
  } as unknown as D1Database;
}

let database: TestDatabase;

function openAt(through?: string) {
  database = createTestDatabase(through ? { through } : {});
  env.DB = database.db;
  env.DASHBOARD_UPDATE_TOKEN = TOKEN;
  return database;
}

afterEach(() => {
  database?.sqlite.close();
});

describe('a database that never ran migration 0002', () => {
  it('does not carry the three unique indexes at 0001', () => {
    const db = openAt('0001');
    const names = db
      .rows<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'index'")
      .map((row) => row.name);

    expect(names).not.toContain('idx_lessons_date_title');
    expect(names).not.toContain('idx_cards_portfolio_region_meeting');
    expect(names).not.toContain('idx_races_card_post_time_name');
  });

  it('refuses every daily close that names a lesson, and writes nothing', async () => {
    const db = openAt('0001');

    const response = await dailyClose(post(close({ lessons: [lesson] })));

    // SQLite raises "ON CONFLICT clause does not match any PRIMARY KEY or
    // UNIQUE constraint", the route fails closed, and the atomic batch rolls
    // the performance row back with it.
    expect(response.status).toBe(503);
    expect(db.rows('SELECT date FROM daily_performance WHERE date = ?', '2026-09-14')).toHaveLength(0);

    // It is not transient: the same payload fails the same way on every retry,
    // so an operator cannot close the day at all.
    expect((await dailyClose(post(close({ lessons: [lesson] })))).status).toBe(503);
  });

  it('accepts the same close once 0002 is applied', async () => {
    const db = openAt('0001');
    db.applyMigration('0002_glamorous_swordsman.sql');

    const response = await dailyClose(post(close({ lessons: [lesson] })));

    expect(response.status).toBe(201);
    expect(db.rows('SELECT date FROM daily_performance WHERE date = ?', '2026-09-14')).toHaveLength(1);
  });

  it('still accepts a close with no lessons at 0001, which is why this went unnoticed', async () => {
    const db = openAt('0001');

    expect((await dailyClose(post(close()))).status).toBe(201);
    expect(db.rows('SELECT date FROM daily_performance WHERE date = ?', '2026-09-14')).toHaveLength(1);
  });
});

describe('the publish route on a database that never ran migration 0002', () => {
  it('refuses the publication and writes no board', async () => {
    const db = openAt('0001');

    const response = await publish(publishPost(board()));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining('idx_cards_portfolio_region_meeting'),
    });
    expect(db.count('cards')).toBe(0);
    expect(db.count('races')).toBe(0);
    expect(db.count('board_snapshots')).toBe(0);
  });

  it('names the migration and the command that applies it', async () => {
    openAt('0001');

    const body = await (await publish(publishPost(board()))).json<{ error: string }>();

    // The operator reads this and nothing else, so it carries the remedy.
    expect(body.error).toContain('0002');
    expect(body.error).toContain('wrangler d1 migrations apply DB --remote');
  });

  it('leaves the refusal on the audit trail', async () => {
    const db = openAt('0001');

    await publish(publishPost(board()));

    // A refused run is distinguishable from a rolled-back one by its summary,
    // and from silence by existing at all.
    expect(
      db.rows<{ status: string; error_summary: string }>(
        'SELECT status, error_summary FROM update_runs WHERE run_type = ?',
        'board_publish',
      ),
    ).toEqual([
      { status: 'failed', error_summary: 'Schema prerequisite absent: migration 0002 not applied.' },
    ]);
  });

  it('refuses before it reads the rows it would have reused', async () => {
    // Where the duplication used to happen: this wrapper inserts a competing
    // meeting between the route's read of `cards` and its write. At 0001 that
    // interleaving returned 201 and committed a second card for the same
    // meeting, because the unique index is the whole of what refuses and 0001
    // has no index. The guard now stops the route before the read, so the
    // wrapper never fires at all and the window does not open.
    const db = openAt('0001');
    env.DB = racingAgainstAnotherPublication(db);

    const response = await publish(publishPost(board()));

    expect(response.status).toBe(503);
    expect(db.rows('SELECT id FROM cards')).toEqual([]);

    // And the index the refusal named is genuinely absent, which is why the
    // route could not have been left to discover this by failing.
    expect(
      db.rows<{ name: string }>(
        "SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'idx_cards_portfolio_region_meeting'",
      ),
    ).toEqual([]);
  });

  it('publishes normally once 0002 is applied', async () => {
    const db = openAt('0001');
    db.applyMigration('0002_glamorous_swordsman.sql');

    const response = await publish(publishPost(board()));

    expect(response.status).toBe(201);
    expect(db.count('cards')).toBe(1);
    expect(db.count('races')).toBe(1);
  });

  it('still fails closed on a concurrent republish once 0002 is applied', async () => {
    // The guard is a prerequisite check, not a replacement for the index: with
    // 0002 in place the natural key is still what refuses the interleaved write.
    const db = openAt('0001');
    db.applyMigration('0002_glamorous_swordsman.sql');
    env.DB = racingAgainstAnotherPublication(db);

    const response = await publish(publishPost(board()));

    expect(response.status).toBe(503);
    expect(db.rows('SELECT id FROM cards')).toEqual([{ id: 'card-elsewhere' }]);
    expect(db.count('board_snapshots')).toBe(0);
  });
});
