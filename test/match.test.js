import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Match, HAND, MULTIPLIERS } from '../src/game/match.js';

const seq = (...vals) => { let i = 0; return () => vals[i++ % vals.length]; };
const players = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}` }));
const flat = [1, 1, 1, 1, 1, 1];

test('needs 3 to 8 unique players', () => {
  assert.throws(() => new Match({ players: players(2) }), /at least 3/);
  assert.throws(() => new Match({ players: players(9) }), /at most 8/);
  assert.throws(() => new Match({ players: [{ id: 'a' }, { id: 'a' }, { id: 'b' }] }), /unique/);
});

test('schedule is a shuffle of the multipliers', () => {
  const m = new Match({ players: players(3) });
  assert.deepEqual([...m.schedule].sort(), [...MULTIPLIERS].sort());
});

test('a lone card scores value x multiplier, a clash scores nothing', () => {
  const m = new Match({ players: players(4), schedule: [3, 1, 1, 1, 1, 2] });
  m.pick('p1', 6); m.pick('p2', 6); m.pick('p3', 5); m.pick('p4', 2);
  const r = m.resolve();
  assert.equal(r.multiplier, 3);
  const by = Object.fromEntries(r.plays.map((p) => [p.playerId, p]));
  assert.equal(by.p1.points, 0); assert.equal(by.p1.unique, false);
  assert.equal(by.p2.points, 0);
  assert.equal(by.p3.points, 15);
  assert.equal(by.p4.points, 6);
  assert.deepEqual(m.player('p1').hand, [1, 2, 3, 4, 5]);
  assert.equal(m.round, 1);
});

test('cards can only be played once and only from your hand', () => {
  const m = new Match({ players: players(3), schedule: flat });
  m.pick('p1', 1); m.pick('p2', 2); m.pick('p3', 3); m.resolve();
  assert.equal(m.pick('p1', 1).ok, false);
  assert.equal(m.pick('p1', 7).ok, false);
  assert.equal(m.pick('p1', '2').ok, false);
  assert.equal(m.pick('zz', 2).ok, false);
  assert.equal(m.pick('p1', 2).ok, true);
});

test('a pick can be changed before the reveal', () => {
  const m = new Match({ players: players(3), schedule: flat });
  m.pick('p1', 1); m.pick('p1', 4); m.pick('p2', 2); m.pick('p3', 3);
  assert.equal(m.resolve().plays[0].card, 4);
});

test('cannot resolve until everyone picked; autoPick fills the gaps from the hand', () => {
  const m = new Match({ players: players(3), schedule: flat, rng: seq(0.99, 0.5, 0.1, 0.99) });
  m.pick('p1', 3);
  assert.throws(() => m.resolve(), /Not everyone/);
  const auto = m.autoPickMissing();
  assert.equal(auto.length, 2);
  for (const a of auto) assert.ok(HAND.includes(a.card));
  m.resolve();
});

test('a full match: six rounds, then over, with ranking', () => {
  const m = new Match({ players: players(3), schedule: [1, 1, 1, 1, 2, 3] });
  // p1 always plays the same as p2 except the last two rounds; p3 plays alone.
  const plan = { p1: [1, 2, 3, 4, 5, 6], p2: [1, 2, 3, 4, 6, 5], p3: [6, 5, 4, 3, 2, 1] };
  for (let r = 0; r < 6; r++) {
    for (const id of Object.keys(plan)) assert.equal(m.pick(id, plan[id][r]).ok, true);
    m.resolve();
  }
  assert.equal(m.isOver, true);
  assert.equal(m.pick('p1', 1).ok, false);
  assert.throws(() => m.resolve(), /over/);
  const s = m.standings();
  // round 4: p1 4, p2 4, p3 3 -> p3 +3. round 3: p1 3,p2 3,p3 4 -> p3 +4. round5 x2: p1 5,p2 6,p3 2 -> p1 10,p2 12,p3 4.
  // round 6 x3: p1 6,p2 5,p3 1 -> p1 18,p2 15,p3 3. round1: p3 6, round2: p3 5.
  const score = Object.fromEntries(s.map((x) => [x.id, x.score]));
  assert.deepEqual(score, { p1: 28, p2: 27, p3: 25 });
  assert.equal(m.winner().id, 'p1');
  assert.equal(s[0].decidedBy, 'score');
});

test('ties are broken by lone cards, then best lone card, then coin', () => {
  const m = new Match({ players: players(3), schedule: flat, rng: seq(0.1, 0.2, 0.9) });
  const a = m.player('p1'); const b = m.player('p2'); const c = m.player('p3');
  a.score = b.score = c.score = 10;
  a.uniques = 2; b.uniques = 3; c.uniques = 3;
  b.bestUnique = 5; c.bestUnique = 5;
  const s = m.standings();
  // b and c level on everything but the coin: c has 0.9, b 0.2.
  assert.deepEqual(s.map((x) => x.id), ['p3', 'p2', 'p1']);
  assert.equal(s[0].decidedBy, 'coin toss');
  assert.equal(s[1].decidedBy, 'lone cards');
});
