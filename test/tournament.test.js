import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tableSizes, advancersPerTable, dealIntoTables, advancers, plan, firstRoundTables } from '../src/game/tournament.js';

test('table sizes stay between 3 and the target and differ by at most one', () => {
  for (const target of [3, 4, 5, 6]) {
    for (let n = 3; n <= 400; n++) {
      const sizes = tableSizes(n, target);
      assert.equal(sizes.reduce((a, b) => a + b, 0), n, `n=${n}`);
      assert.ok(Math.min(...sizes) >= 3, `n=${n} target=${target} ${sizes}`);
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
      if (sizes.length > 1) assert.ok(Math.max(...sizes) <= Math.max(target, 5) + 1, `n=${n} target=${target} ${sizes}`);
      assert.ok(Math.max(...sizes) <= 8);
    }
  }
  assert.throws(() => tableSizes(2), /at least 3/);
  assert.deepEqual(tableSizes(7, 5), [4, 3]);
  assert.deepEqual(tableSizes(11, 5), [4, 4, 3]);
});

test('advancement: final has none, two tables send two, more send one', () => {
  assert.equal(advancersPerTable(1), 0);
  assert.equal(advancersPerTable(2), 2);
  assert.equal(advancersPerTable(3), 1);
  assert.equal(advancersPerTable(40), 1);
});

test('every crowd size converges to one final table of 3 or more', () => {
  for (const target of [3, 4, 5, 6]) {
    for (let n = 3; n <= 500; n++) {
      const rounds = plan(n, target);
      const last = rounds.at(-1);
      assert.equal(last.tables, 1);
      assert.ok(last.players >= 3 && last.players <= 8, `n=${n} target=${target}`);
      assert.ok(rounds.length <= 6, `n=${n} took ${rounds.length} rounds`);
    }
  }
  assert.deepEqual(plan(100, 5).map((r) => r.tables), [20, 4, 1]);
});

test('dealing keeps players ranked alike apart', () => {
  const ids = ['w1', 'w2', 'w3', 'w4', 'r1', 'r2', 'r3', 'r4'];
  const tables = dealIntoTables(ids, 4);
  assert.deepEqual(tables, [['w1', 'w3', 'r1', 'r3'], ['w2', 'w4', 'r2', 'r4']]);
});

test('advancers lists winners first, then runners-up', () => {
  assert.deepEqual(advancers([['a', 'b', 'c'], ['d', 'e', 'f']]), ['a', 'd', 'b', 'e']);
  assert.deepEqual(advancers([['a', 'b'], ['c', 'd'], ['e', 'f']]), ['a', 'c', 'e']);
  assert.deepEqual(advancers([['a', 'b', 'c']]), []);
});

test('first round includes everyone exactly once', () => {
  const ids = Array.from({ length: 37 }, (_, i) => `p${i}`);
  const tables = firstRoundTables(ids, 5);
  assert.deepEqual(tables.flat().sort(), [...ids].sort());
});
