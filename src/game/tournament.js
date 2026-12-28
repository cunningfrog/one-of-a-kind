// Pure tournament maths: how to split a crowd into tables and who moves on.
import { MIN_PLAYERS, shuffle } from './match.js';

export const DEFAULT_TABLE_SIZE = 5;

/**
 * Split n players into tables of about `target` seats, never fewer than 3.
 * Sizes differ by at most one, bigger tables first.
 */
export function tableSizes(n, target = DEFAULT_TABLE_SIZE) {
  if (!Number.isInteger(n) || n < MIN_PLAYERS) throw new Error(`Need at least ${MIN_PLAYERS} players`);
  const size = Math.max(MIN_PLAYERS, Math.min(8, target));
  let k = Math.ceil(n / size);
  while (k > 1 && Math.floor(n / k) < MIN_PLAYERS) k -= 1;
  const base = Math.floor(n / k);
  const extra = n % k;
  return Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0));
}

/**
 * How many players leave each table for the next round.
 * One table is the final. Two tables send their top two each (final of 4+);
 * three or more send their winner, which keeps every later table at 3+ seats.
 */
export function advancersPerTable(tableCount) {
  if (tableCount <= 1) return 0;
  return tableCount === 2 ? 2 : 1;
}

/** Deal ids round-robin into tables, so players ranked alike end up apart. */
export function dealIntoTables(ids, target = DEFAULT_TABLE_SIZE) {
  const sizes = tableSizes(ids.length, target);
  const tables = sizes.map(() => []);
  ids.forEach((id, i) => tables[i % sizes.length].push(id));
  return tables;
}

export function firstRoundTables(ids, target = DEFAULT_TABLE_SIZE, rng = Math.random) {
  return dealIntoTables(shuffle(ids, rng), target);
}

/**
 * Given each finished table's standings (arrays of ids, best first), return the
 * ids that go through, ordered for dealing: all table winners, then all
 * runners-up. Dealing that list round-robin keeps winners of the same round apart.
 */
export function advancers(standingsByTable) {
  const per = advancersPerTable(standingsByTable.length);
  const out = [];
  for (let place = 0; place < per; place++) {
    for (const ids of standingsByTable) if (ids[place] !== undefined) out.push(ids[place]);
  }
  return out;
}

/** Rough plan for the host screen: table counts per round until the final. */
export function plan(n, target = DEFAULT_TABLE_SIZE) {
  const rounds = [];
  let players = n;
  for (;;) {
    const sizes = tableSizes(players, target);
    rounds.push({ players, tables: sizes.length, sizes });
    if (sizes.length === 1) return rounds;
    players = sizes.length * advancersPerTable(sizes.length);
  }
}
