// Load test: N real WebSocket "phones" join one room and play a full tournament.
// Usage: node scripts/simulate.js [players=120] [url]
//   With no url it starts a server in this process with short timers.
import WebSocket from 'ws';
import { createApp } from '../src/server/app.js';

const N = Number(process.argv[2]) || 120;
let base = process.argv[3];
let server;
if (!base) {
  ({ server } = createApp({ timings: { pickMs: 4000, revealMs: 800, breakMs: 1500 } }));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
}
const wsUrl = base.replace(/^http/, 'ws').replace(/\/$/, '') + '/ws';

function open() {
  const ws = new WebSocket(wsUrl);
  return new Promise((r) => ws.on('open', () => r(ws)));
}

const started = Date.now();
let received = 0;
let bytes = 0;
const host = await open();
const code = await new Promise((r) => {
  host.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'welcome') r(m.room);
  });
  host.send(JSON.stringify({ t: 'hello', role: 'host' }));
});

const phones = [];
for (let i = 0; i < N; i++) {
  const ws = await open();
  const phone = { ws, state: null, picked: '' };
  ws.on('message', (d) => {
    received += 1;
    bytes += d.length;
    const m = JSON.parse(d);
    if (m.t !== 'state') return;
    phone.state = m.state;
    const t = m.state.table;
    // Pick a random card from the hand after a human-ish pause.
    const key = t && t.phase === 'picking' ? `${t.id}:${t.round}` : '';
    if (key && t.myPick == null && phone.picked !== key) {
      phone.picked = key;
      setTimeout(() => ws.send(JSON.stringify({ t: 'pick', card: t.hand[Math.floor(Math.random() * t.hand.length)] })), 200 + Math.random() * 2500);
    }
  });
  ws.send(JSON.stringify({ t: 'hello', role: 'player', room: code, name: `Player ${i + 1}` }));
  phones.push(phone);
}
await new Promise((r) => setTimeout(r, 500));

const done = new Promise((resolve) => {
  host.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'state' && m.state.phase === 'break') process.stdout.write(`  round ${m.state.round} done\n`);
    if (m.t === 'state' && m.state.phase === 'finished') resolve(m.state);
    if (m.t === 'error') console.log('host error:', m.error);
  });
});
const t0 = Date.now();
console.log(`${N} phones joined room ${code} in ${t0 - started} ms; starting tournament`);
host.send(JSON.stringify({ t: 'start', mode: 'tournament', tableSize: 5 }));
const final = await done;
await new Promise((r) => setTimeout(r, 500));
const champs = phones.filter((p) => p.state?.status === 'champion').length;
console.log(`Champion: ${final.champion.name} after ${final.round} rounds in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`Phones that see themselves as champion: ${champs} (should be 1)`);
console.log(`Messages to phones: ${received} (${(bytes / 1024 / 1024).toFixed(1)} MB), ${Math.round(received / N)} per phone`);
for (const p of phones) p.ws.close();
host.close();
server?.close();
setTimeout(() => process.exit(champs === 1 ? 0 : 1), 200);
