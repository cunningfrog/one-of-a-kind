import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createApp } from '../src/server/app.js';

const { server } = createApp({ timings: { pickMs: 300, revealMs: 30, breakMs: 50, botMinMs: 1, botMaxMs: 20, graceMs: 50 } });
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const wsUrl = base.replace('http', 'ws') + '/ws';
after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));

// A test client that remembers the latest state and lets us wait for conditions.
function client() {
  const ws = new WebSocket(wsUrl);
  const c = { ws, state: null, msgs: [], waiters: [] };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    c.msgs.push(m);
    if (m.t === 'state') c.state = m.state;
    c.waiters = c.waiters.filter((w) => !w());
  });
  c.open = new Promise((r) => ws.on('open', r));
  c.send = (m) => ws.send(JSON.stringify(m));
  c.until = (pred, ms = 4000) => new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timed out waiting')), ms);
    const check = () => { if (pred(c)) { clearTimeout(t); res(c); return true; } return false; };
    if (!check()) c.waiters.push(check);
  });
  c.close = () => new Promise((r) => { ws.on('close', r); ws.close(); });
  return c;
}

async function hostRoom() {
  const h = client(); await h.open;
  h.send({ t: 'hello', role: 'host' });
  await h.until((c) => c.state?.role === 'host');
  const welcome = h.msgs.find((m) => m.t === 'welcome');
  return { h, code: welcome.room, hostToken: welcome.hostToken };
}

async function player(code, name, token) {
  const p = client(); await p.open;
  p.send({ t: 'hello', role: 'player', room: code, name, token });
  await p.until((c) => c.state?.role === 'player' || c.msgs.some((m) => m.t === 'error'));
  return p;
}

test('serves the pages, a health check and a QR code', async () => {
  for (const [path, type] of [['/', 'text/html'], ['/host', 'text/html'], ['/player.js', 'text/javascript'], ['/styles.css', 'text/css']]) {
    const r = await fetch(base + path);
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('content-type'), new RegExp(type));
  }
  assert.equal((await (await fetch(base + '/healthz')).json()).ok, true);
  const qr = await fetch(base + '/qr/ABCD.svg');
  assert.match(await qr.text(), /<svg/);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
  assert.equal((await fetch(base + '/%2e%2e/package.json')).status, 404);
});

test('phones join with a code; a wrong code is refused', async () => {
  const { h, code } = await hostRoom();
  assert.match(code, /^[A-HJ-NP-Z]{4}$/);
  const bad = await player('ZZZZ', 'Lost');
  assert.match(bad.msgs.find((m) => m.t === 'error').error, /No room/);
  const a = await player(code.toLowerCase(), 'Asha');
  assert.equal(a.state.status, 'lobby');
  await h.until((c) => c.state.players.some((p) => p.name === 'Asha' && p.connected));
  await Promise.all([h.close(), a.close(), bad.close()]);
});

test('full quick match over sockets: picks are private, results are shared', async () => {
  const { h, code } = await hostRoom();
  const ps = [await player(code, 'A'), await player(code, 'B'), await player(code, 'C')];
  h.send({ t: 'start', mode: 'quick' });
  await Promise.all(ps.map((p) => p.until((c) => c.state.status === 'playing')));
  ps[0].send({ t: 'pick', card: 6 });
  await ps[0].until((c) => c.state.table.myPick === 6);
  await ps[1].until((c) => c.state.table.seats[0].picked === true);
  assert.equal(ps[1].state.table.myPick, null, "B can see A has picked, not what");
  ps[0].send({ t: 'pick', card: 99 });
  await ps[0].until((c) => c.msgs.some((m) => m.t === 'error' && /not in your hand/.test(m.error)));
  // Let the rest of the match play out on the timer.
  await Promise.all(ps.map((p) => p.until((c) => c.state.status === 'finished' || c.state.status === 'champion', 8000)));
  const champs = ps.filter((p) => p.state.status === 'champion');
  assert.equal(champs.length, 1);
  await h.until((c) => c.state.phase === 'finished');
  h.send({ t: 'lobby' });
  await ps[0].until((c) => c.state.status === 'lobby');
  await Promise.all([h, ...ps].map((c) => c.close()));
});

test('a phone that drops can come back with its token and keep its seat', async () => {
  const { h, code } = await hostRoom();
  h.send({ t: 'addBots', count: 2 });
  const a = await player(code, 'Ravi');
  const token = a.msgs.find((m) => m.t === 'welcome').token;
  const id = a.state.you.id;
  h.send({ t: 'start', mode: 'quick' });
  await a.until((c) => c.state.status === 'playing');
  await a.close();
  await h.until((c) => c.state.players.find((p) => p.id === id)?.connected === false);
  const again = await player(code, 'ignored', token);
  assert.equal(again.state.you.id, id);
  assert.equal(again.state.you.name, 'Ravi');
  assert.equal(again.state.status, 'playing');
  // Opening the game on a second tab replaces the first one.
  const third = await player(code, 'x', token);
  await again.until((c) => c.msgs.some((m) => m.t === 'replaced'));
  assert.equal(third.state.you.id, id);
  await Promise.all([h.close(), third.close()]);
});

test('host screen can reload and get its room back; others cannot take it', async () => {
  const { h, code, hostToken } = await hostRoom();
  await h.close();
  const h2 = client(); await h2.open;
  h2.send({ t: 'hello', role: 'host', room: code, hostToken });
  await h2.until((c) => c.state?.role === 'host');
  assert.equal(h2.state.code, code);
  const thief = client(); await thief.open;
  thief.send({ t: 'hello', role: 'host', room: code, hostToken: 'guess' });
  await thief.until((c) => c.state?.role === 'host');
  assert.notEqual(thief.state.code, code);
  // Players cannot send host actions.
  const p = await player(code, 'Mallory');
  p.send({ t: 'start', mode: 'quick' });
  await p.until((c) => c.msgs.some((m) => m.t === 'error' && /Unknown action/.test(m.error)));
  await Promise.all([h2.close(), thief.close(), p.close()]);
});

test('junk messages are rejected without crashing', async () => {
  const c = client(); await c.open;
  c.ws.send('not json');
  c.send({ t: 'pick', card: 1 });
  await c.until((x) => x.msgs.filter((m) => m.t === 'error').length === 2);
  c.ws.send('x'.repeat(10000)); // over maxPayload: server closes the socket
  await new Promise((r) => c.ws.on('close', r));
  assert.equal((await fetch(base + '/healthz')).status, 200);
});

test('after a server restart the host gets its room code back and phones rejoin it', async () => {
  const { h, code, hostToken } = await hostRoom();
  const a = await player(code, 'Neha');
  const token = a.msgs.find((m) => m.t === 'welcome').token;
  await Promise.all([h.close(), a.close()]);

  // A fresh server knows nothing about the room.
  const fresh = createApp({ timings: { pickMs: 300, revealMs: 30 } });
  await new Promise((r) => fresh.server.listen(0, r));
  const url = `ws://127.0.0.1:${fresh.server.address().port}/ws`;
  const connectTo = async (hello) => {
    const ws = new WebSocket(url);
    const msgs = [];
    ws.on('message', (d) => msgs.push(JSON.parse(d)));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify(hello));
    const until = async (pred) => { for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 10)); };
    return { ws, msgs, until };
  };

  // The phone is faster than the host: it is told to retry, not dumped.
  const early = await connectTo({ t: 'hello', role: 'player', room: code, name: 'Neha', token });
  await early.until(() => early.msgs.length);
  assert.equal(early.msgs[0].code, 'no_room');
  assert.equal(early.msgs[0].rejoin, true);

  const host = await connectTo({ t: 'hello', role: 'host', room: code, hostToken });
  await host.until(() => host.msgs.some((m) => m.t === 'welcome'));
  assert.equal(host.msgs.find((m) => m.t === 'welcome').room, code, 'same code as before');

  const back = await connectTo({ t: 'hello', role: 'player', room: code, name: 'Neha', token });
  await back.until(() => back.msgs.some((m) => m.t === 'state'));
  const st = back.msgs.find((m) => m.t === 'state').state;
  assert.equal(st.you.name, 'Neha');
  assert.equal(st.status, 'lobby');
  assert.equal(back.msgs.find((m) => m.t === 'welcome').token, token, 'keeps its token');

  for (const c of [early, host, back]) c.ws.close();
  fresh.server.closeAllConnections?.();
  await new Promise((r) => fresh.server.close(r));
});
