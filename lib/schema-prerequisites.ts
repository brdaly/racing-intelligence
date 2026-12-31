/**
 * The database objects a protected write path needs before it is safe to run.
 *
 * `app/api/v1/publish/route.ts` reuses the `cards` and `races` rows an earlier
 * publication created, by reading them into a map and minting an id only for
 * what the map does not hold. That read-then-write is not atomic, so what
 * actually stops two concurrent republications of one meeting from committing
 * two rows for it is the unique index underneath: the second INSERT violates it,
 * the batch rolls back, and the route fails closed.
 *
 * Those indexes exist nowhere but the last statements of
 * `drizzle/0002_glamorous_swordsman.sql`, and nothing in this repository applies
 * migrations. On a database that stopped at 0001 the route still reads, still
 * writes and still answers 201 — having duplicated the meeting and forked the
 * history of its races, with no error anywhere to say so.
 *
 * `app/api/v1/daily-close/route.ts` needs no guard of this kind: it names
 * `(lesson_date, title)` in an `ON CONFLICT` clause, which SQLite rejects
 * outright when the matching index is absent, so that path already refuses on a
 * 0001 database. The publish route's dependency is the implicit one, and an
 * implicit dependency on a fail-closed control is the one worth asserting.
 */

/** Unique indexes created by 0002 that the publish route's row reuse rests on. */
export const PUBLISH_NATURAL_KEY_INDEXES = [
  'idx_cards_portfolio_region_meeting',
  'idx_races_card_post_time_name',
] as const;

/** The migration that creates them, named in the refusal an operator sees. */
export const NATURAL_KEY_MIGRATION = '0002';

/**
 * Indexes from {@link PUBLISH_NATURAL_KEY_INDEXES} that the database does not
 * carry, in the order declared above.
 *
 * One read of `sqlite_schema` per publication, against an in-memory catalogue,
 * next to a batch that writes four rows per board entry. A database that cannot
 * answer the question at all is reported as carrying neither index: the caller
 * then refuses, which is the safe direction when the schema is unreadable.
 */
export async function missingPublishIndexes(db: D1Database): Promise<string[]> {
  let present: Set<string>;
  try {
    const rows = await db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN (?, ?)")
      .bind(...PUBLISH_NATURAL_KEY_INDEXES)
      .all<{ name: string }>();
    present = new Set((rows.results ?? []).map((row) => row.name));
  } catch {
    present = new Set();
  }
  return PUBLISH_NATURAL_KEY_INDEXES.filter((name) => !present.has(name));
}
