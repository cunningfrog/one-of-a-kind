import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, cleanName } from '../src/server/room.js';

const fast = { pickMs: 120, revealMs: 20, breakMs: 30, botMinMs: 1, botMaxMs: 10, graceMs: 40 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(5);
  }
  throw new Error('timed out');
}

test('names are cleaned and made unique', () => {
  assert.equal(cleanName('  <b>Ann</b>  '), 'bAnn/b');
  assert.equal(cleanName('a'.repeat(40)).length, 16);
  const room = new Room({ code: 'ABCD', timings: fast });
  assert.equal(room.join('Sam').player.name, 'Sam');
  assert.equal(room.join('sam').player.name, 'sam 2');
  assert.equal(room.join('   ').ok, false);
  room.close();
});

test('cannot start with fewer than 3, or a quick match with more than 8', () => {
  const room = new Room({ code: 'ABCD', timings: fast });
  room.addBots(2);
  assert.match(room.start({ mode: 'quick' }).error, /at least 3/);
  room.addBots(7);
  assert.match(room.start({ mode: 'quick' }).error, /tournament/);
  assert.match(room.start({ mode: 'nope' }).error, /mode/);
  room.close();
});

test('disconnected humans in the lobby are left out of the game', () => {
  const room = new Room({ code: 'ABCD', timings: fast });
  room.addBots(3);
  const ghost = room.join('Ghost').player; // never connected
  assert.equal(room.start({ mode: 'quick' }).ok, true);
  assert.equal(room.tables[0].ids.includes(ghost.id), false);
  assert.equal(room.playerView(ghost.id).status, 'waiting');
  room.close();
});

test('a quick match with bots plays to the end and crowns a winner', async () => {
  const room = new Room({ code: 'ABCD', timings: fast });
  room.addBots(5);
  assert.equal(room.start({ mode: 'quick' }).ok, true);
  await until(() => room.phase === 'finished');
  const m = room.tables[0].match;
  assert.equal(m.isOver, true);
  assert.equal(room.champion, m.standings()[0].id);
  assert.equal(room.hostView().champion.id, room.champion);
  room.close();
});

test('humans who do not pick get a card picked for them when time runs out', async () => {
  const room = new Room({ code: 'ABCD', timings: fast });
  const a = room.join('A').player; room.setConnected(a.id, true);
  room.addBots(2);
  room.start({ mode: 'quick' });
  await until(() => room.tables[0].match.results.length === 1);
  const r = room.tables[0].match.results[0];
  assert.ok(r.auto.includes(a.id));
  room.close();
});

test('the round resolves as soon as everyone has picked', async () => {
  const room = new Room({ code: 'ABCD', timings: { ...fast, pickMs: 60000 } });
  const ids = ['A', 'B', 'C'].map((n) => { const p = room.join(n).player; room.setConnected(p.id, true); return p.id; });
  room.start({ mode: 'quick' });
  room.pick(ids[0], 6); room.pick(ids[1], 5);
  assert.equal(room.tables[0].phase, 'picking');
  assert.equal(room.playerView(ids[0]).table.myPick, 6);
  assert.equal(room.playerView(ids[1]).table.myPick, 5, 'each phone only sees its own pick');
  assert.equal(room.hostView().tables[0].seats[0].picked, true);
  assert.equal(JSON.stringify(room.hostView()).includes('"myPick"'), false, 'host screen never sees picks');
  room.pick(ids[2], 5);
  assert.equal(room.tables[0].phase, 'reveal');
  assert.deepEqual(room.tables[0].lastResult.plays.map((p) => p.points), [6 * room.tables[0].match.schedule[0], 0, 0]);
  assert.equal(room.pick(ids[0], 1).ok, false);
  room.close();
});

test('a table does not wait the full timer for players who dropped off', async () => {
  const room = new Room({ code: 'ABCD', timings: { ...fast, pickMs: 60000 } });
  const ids = ['A', 'B', 'C'].map((n) => { const p = room.join(n).player; room.setConnected(p.id, true); return p.id; });
  room.start({ mode: 'quick' });
  room.pick(ids[0], 1); room.pick(ids[1], 2);
  room.setConnected(ids[2], false);
  await until(() => room.tables[0].phase === 'reveal', 1000);
  assert.ok(room.tables[0].lastResult.auto.includes(ids[2]));
  room.close();
});

test('a 23-player tournament (5 tables, then a final of 5) runs round by round down to one champion', async () => {
  const room = new Room({ code: 'ABCD', timings: fast });
  room.addBots(23);
  assert.equal(room.start({ mode: 'tournament', tableSize: 5 }).ok, true);
  assert.deepEqual(room.tables.map((t) => t.ids.length), [5, 5, 5, 4, 4]);
  await until(() => room.phase === 'finished', 15000);
  assert.deepEqual(room.history.map((h) => h.tables.length), [5, 1]);
  assert.deepEqual(room.history.map((h) => h.advancing.length), [5, 0]);
  // The champion won the final and played every round.
  const final = room.history.at(-1).tables[0];
  assert.equal(room.champion, final.standings[0].id);
  for (const h of room.history.slice(0, -1)) assert.ok(h.advancing.includes(room.champion));
  // Everyone else is either out or was at the final.
  const finalists = new Set(final.standings.map((s) => s.id));
  for (const p of room.players.values()) {
    if (!finalists.has(p.id)) assert.equal(p.out, true);
  }
  room.close();
});

test('host can skip the break and go back to the lobby', async () => {
  const room = new Room({ code: 'ABCD', timings: { ...fast, breakMs: 60000 } });
  room.addBots(9);
  room.start({ mode: 'tournament', tableSize: 3 });
  await until(() => room.phase === 'break', 10000);
  assert.equal(room.round, 1);
  assert.equal(room.nextRound().ok, true);
  assert.equal(room.phase, 'playing');
  assert.equal(room.round, 2);
  assert.equal(room.tables.length, 1, '3 winners make the final');
  room.backToLobby();
  assert.equal(room.phase, 'lobby');
  assert.equal(room.tables.length, 0);
  assert.equal(room.start({ mode: 'quick' }).ok, false, '9 is too many for a quick match');
  room.close();
});

test('players cannot be removed mid-game; table size only changes between games', () => {
  const room = new Room({ code: 'ABCD', timings: { ...fast, pickMs: 60000 } });
  room.addBots(4);
  assert.equal(room.setTableSize(4).ok, true);
  room.start({ mode: 'tournament' });
  const id = room.tables[0].ids[0];
  assert.equal(room.remove(id).ok, false);
  assert.equal(room.setTableSize(3).ok, false);
  room.close();
});

test('a 60-player tournament takes three rounds: 12 tables, 3 tables, final', async () => {
  const room = new Room({ code: 'ABCD', timings: fast });
  room.addBots(50);
  room.addBots(10);
  room.start({ mode: 'tournament', tableSize: 5 });
  await until(() => room.phase === 'finished', 20000);
  assert.deepEqual(room.history.map((h) => h.tables.length), [12, 3, 1]);
  room.close();
});
