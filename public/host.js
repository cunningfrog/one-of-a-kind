import { connect, el, makeClock, RULES, mult } from './net.js';

const top = document.getElementById('top');
const body = document.getElementById('body');
const banner = document.getElementById('banner');
const toastEl = document.getElementById('toast');

let state = null;
let mode = null; // chosen in the lobby
let tableSize = 5;
let renderedCode = null;
let lastFlip = '';
const clock = makeClock();

function saved() {
  try {
    return JSON.parse(localStorage.getItem('ooak:host') || 'null') || {};
  } catch {
    return {};
  }
}

function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove('hidden');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => toastEl.classList.add('hidden'), 3000);
}

const net = connect({
  hello: () => ({ t: 'hello', role: 'host', room: saved().room, hostToken: saved().hostToken }),
  onStatus: (s) => {
    banner.textContent = s === 'reconnecting' ? 'Connection lost. Reconnecting…' : '';
    banner.classList.toggle('hidden', s !== 'reconnecting');
  },
  onMessage: (msg) => {
    if (msg.t === 'welcome') {
      localStorage.setItem('ooak:host', JSON.stringify({ room: msg.room, hostToken: msg.hostToken }));
    } else if (msg.t === 'state') {
      state = msg.state;
      if (state.tableSize) tableSize = state.tableSize;
      if (state.phase === 'break') clock.set(state.breakEndsAt - msg.now, state.breakMs);
      const t = state.tables?.[0];
      if (state.tables?.length === 1 && t && (t.phase === 'picking' || t.phase === 'reveal')) clock.set(t.endsAt - msg.now, t.durationMs);
      render();
    } else if (msg.t === 'error') {
      toast(msg.error);
    }
  },
});

const send = (msg) => net.send(msg);

function joinUrl() {
  return `${location.origin}/?room=${state.code}`;
}

function renderTop() {
  if (renderedCode === state.code) return;
  renderedCode = state.code;
  top.replaceChildren(
    el('div', {},
      el('div', { class: 'logo' }, 'One of a ', el('span', {}, 'Kind')),
      el('div', { class: 'tagline' }, 'Play the card nobody else plays.')),
    el('div', { class: 'grow' }),
    el('div', { class: 'join-box' },
      el('img', { src: `/qr/${state.code}.svg`, alt: 'QR code to join' }),
      el('div', {},
        el('div', { class: 'muted small' }, 'Scan, or open this on your phone'),
        el('div', { style: 'font-weight:700;font-size:18px;margin:2px 0 6px' }, joinUrl().replace(/^https?:\/\//, '').replace(/\?room=.*/, '')),
        el('div', { class: 'muted small' }, 'and enter the room code'),
        el('div', { class: 'room-code' }, state.code))),
  );
}

function render() {
  if (!state) return;
  renderTop();
  const views = { lobby, playing, break: breakView, finished };
  body.replaceChildren(...[views[state.phase]()].flat().filter(Boolean));
  tick();
}

// ---------- lobby ----------
function lobby() {
  const active = state.players.filter((p) => p.connected);
  const n = active.length;
  if (!mode) mode = n > 8 ? 'tournament' : 'quick';
  const canStart = n >= 3 && !(mode === 'quick' && n > 8);
  const planText = state.plan.length
    ? state.plan.map((r, i) => (r.tables === 1 ? `final table of ${r.players}` : `${i === 0 ? '' : 'then '}${r.tables} tables`)).join(' → ')
    : '';
  return el('div', { class: 'lobby-cols' },
    el('div', { class: 'panel' },
      el('div', { class: 'row', style: 'margin-bottom:12px' },
        el('h2', {}, `${n} player${n === 1 ? '' : 's'} in`),
        el('div', { class: 'grow' }),
        el('button', { class: 'btn secondary small', onclick: () => send({ t: 'addBots', count: 1 }) }, '+1 bot'),
        el('button', { class: 'btn secondary small', onclick: () => send({ t: 'addBots', count: 5 }) }, '+5 bots')),
      state.players.length
        ? el('div', { class: 'chips' }, state.players.map((p) => el('span', { class: `chip ${p.connected ? '' : 'off'}` },
          p.name,
          el('button', { title: `Remove ${p.name}`, 'aria-label': `Remove ${p.name}`, onclick: () => send({ t: 'remove', playerId: p.id }) }, '×'))))
        : el('p', { class: 'muted' }, 'Waiting for phones to join. Bots are handy for trying it out alone.')),
    el('div', { class: 'panel', style: 'display:flex;flex-direction:column;gap:14px' },
      el('div', { class: 'mode-pick' },
        el('button', { class: mode === 'quick' ? 'on' : '', onclick: () => { mode = 'quick'; render(); } },
          el('b', {}, 'Quick match'), el('span', { class: 'muted small' }, 'Everyone at one table. 3 to 8 players, about 2 minutes.')),
        el('button', { class: mode === 'tournament' ? 'on' : '', onclick: () => { mode = 'tournament'; render(); } },
          el('b', {}, 'Tournament'), el('span', { class: 'muted small' }, 'Tables play at the same time, winners move on, down to one final table.'))),
      mode === 'tournament'
        ? el('div', { class: 'row' },
          el('label', { for: 'size', class: 'muted' }, 'Seats per table'),
          el('select', { id: 'size', onchange: (e) => { tableSize = Number(e.target.value); send({ t: 'settings', tableSize }); } },
            [3, 4, 5, 6].map((v) => el('option', { value: v, selected: v === tableSize }, v))),
          el('span', { class: 'muted small' }, planText))
        : null,
      mode === 'quick' && n > 8 ? el('div', { class: 'small', style: 'color:var(--bad)' }, 'More than 8 players: run a tournament instead.') : null,
      el('button', { class: 'btn block', disabled: !canStart, onclick: () => send({ t: 'start', mode, tableSize }) }, n < 3 ? 'Need at least 3 players' : 'Start'),
      el('ol', { class: 'rules small' }, RULES.map((r) => el('li', {}, r)))));
}

// ---------- playing ----------
function playing() {
  if (state.tables.length === 1) return stage(state.tables[0]);
  return [
    el('div', { class: 'row' },
      el('h2', {}, `Round ${state.round}`),
      el('span', { class: 'muted' }, `${state.tables.length} tables playing · winners move on`),
      el('div', { class: 'grow' }),
      el('span', { class: 'muted small' }, `${state.tables.filter((t) => t.phase === 'done').length} of ${state.tables.length} finished`)),
    el('div', { class: 'host-grid' }, state.tables.map(tableCard)),
    roadmap(),
  ];
}

function tableCard(t) {
  const seats = [...t.seats].sort((a, b) => b.score - a.score);
  const status = t.phase === 'done' ? 'done' : `card ${t.round}/6${t.phase === 'picking' ? ` · ${t.seats.filter((s) => s.picked).length}/${t.seats.length} in` : ''}`;
  return el('div', { class: 'table-card' },
    el('h3', {}, el('span', {}, `Table ${t.number}`), el('span', { class: 'muted small' }, status)),
    el('ol', {}, seats.map((s) => el('li', {}, el('span', {}, s.name, s.connected ? '' : ' (away)'), el('span', {}, s.score)))));
}

function roadmap() {
  const b = state.bracket;
  if (!b?.history?.length) return null;
  return el('div', { class: 'panel' },
    el('h3', { style: 'margin-bottom:6px' }, 'Through so far'),
    b.history.map((h) => el('p', { class: 'muted small', style: 'margin:4px 0' }, `Round ${h.round}: `, h.advancing.map((id) => nameOf(id)).join(', '))));
}

function nameOf(id) {
  return state.players.find((p) => p.id === id)?.name || '?';
}

function stage(t) {
  const reveal = t.phase === 'reveal' && t.lastResult;
  const plays = reveal ? new Map(t.lastResult.plays.map((p) => [p.playerId, p])) : null;
  const key = `${t.id}:${t.lastResult?.round}`;
  const flip = reveal && key !== lastFlip;
  if (reveal) lastFlip = key;
  const m = t.schedule[t.round - 1];
  const title = state.mode === 'tournament' ? (state.round > 1 ? 'Final table' : 'Tournament · one table') : 'Quick match';
  return [
    el('div', { class: 'row' },
      el('h2', {}, title),
      el('div', { class: 'grow' }),
      el('div', { class: 'schedule', style: 'min-width:340px' }, t.schedule.map((x, i) => el('div', { class: `pip ${x > 1 ? 'boost' : ''} ${i === t.round - 1 ? 'now' : ''} ${i < t.round - 1 ? 'past' : ''}` }, mult(x))))),
    t.phase === 'done'
      ? null
      : el('div', { class: 'center' },
        el('div', { style: `font-size:34px;font-weight:900;${m > 1 ? 'color:var(--accent)' : ''}` },
          reveal ? revealHeadline(t.lastResult) : `Card ${t.round} of 6${m > 1 ? ` · ${mult(m)} round` : ''}`),
        t.phase === 'picking' ? el('div', { class: 'timer', id: 'timer', style: 'max-width:520px;margin:10px auto 0' }, el('div', { id: 'timerFill', style: 'width:100%' })) : null),
    el('div', { class: 'stage' }, t.seats.map((s) => {
      const p = plays?.get(s.id);
      const card = p
        ? el('span', { class: `mini v${p.card} ${p.unique ? '' : 'clash'} ${flip ? 'flip' : ''}` }, p.card)
        : el('span', { class: `mini ${s.picked ? 'back' : ''}`, style: s.picked ? '' : 'border:2px dashed var(--line)' });
      return el('div', { class: `seat ${p?.points ? 'win' : ''}` },
        card,
        el('div', { class: 'name' }, s.name),
        el('div', { class: 'total' }, s.score),
        el('div', { class: 'score' }, p ? (p.points ? el('span', { class: 'gain' }, `+${p.points}`) : 'clash') : s.picked ? 'locked in' : s.connected ? 'thinking…' : 'away'));
    })),
  ];
}

function revealHeadline(r) {
  const lone = r.plays.filter((p) => p.unique);
  if (!lone.length) return 'Total clash! Nobody scores';
  const best = lone.reduce((a, b) => (b.points > a.points ? b : a));
  return `${seatName(best.playerId)} scores ${best.points}${lone.length > 1 ? ` · ${lone.length} lone cards` : ''}`;
}

function seatName(id) {
  for (const t of state.tables) {
    const s = t.seats.find((x) => x.id === id);
    if (s) return s.name;
  }
  return nameOf(id);
}

// ---------- between rounds ----------
function breakView() {
  const h = state.bracket.history.at(-1);
  const advancing = new Set(h.advancing);
  return [
    el('div', { class: 'row' },
      el('h2', {}, `Round ${h.round} done: ${h.advancing.length} players move on`),
      el('div', { class: 'grow' }),
      el('span', { class: 'muted', id: 'breakLeft' }),
      el('button', { class: 'btn small', onclick: () => send({ t: 'skip' }) }, 'Start next round now')),
    el('div', { class: 'host-grid' }, h.tables.map((t) => el('div', { class: 'table-card' },
      el('h3', {}, `Table ${t.number}`),
      el('ol', {}, t.standings.map((s) => el('li', { style: advancing.has(s.id) ? 'color:var(--good)' : 'opacity:.6' }, el('span', {}, s.name, advancing.has(s.id) ? ' ✓' : ''), el('span', {}, s.score))))))),
  ];
}

// ---------- the end ----------
function finished() {
  const last = state.finalStandings || [];
  return [
    el('div', { class: 'panel center pop', style: 'padding:32px' },
      el('div', { class: 'muted' }, state.mode === 'tournament' ? 'Office champion' : 'Winner'),
      el('div', { class: 'champion' }, state.champion?.name || '?'),
      last[0]?.decidedBy && last[0].decidedBy !== 'score' ? el('div', { class: 'muted' }, `Level on points, ahead on ${last[0].decidedBy}`) : null),
    el('div', { class: 'panel' },
      el('h3', { style: 'margin-bottom:8px' }, state.mode === 'tournament' ? 'Final table' : 'Final scores'),
      el('table', { class: 'standings' }, last.map((s, i) => el('tr', {}, el('td', {}, `${i + 1}. ${s.name}`), el('td', {}, s.score))))),
    el('div', { class: 'row', style: 'justify-content:center' },
      el('button', { class: 'btn', onclick: () => send({ t: 'lobby' }) }, 'Back to lobby for another game')),
  ];
}

function tick() {
  const fill = document.getElementById('timerFill');
  if (fill) {
    fill.style.width = `${clock.fraction() * 100}%`;
    document.getElementById('timer')?.classList.toggle('low', clock.left() < 4000);
  }
  const b = document.getElementById('breakLeft');
  if (b) b.textContent = `next round in ${Math.ceil(clock.left() / 1000)}s`;
}
setInterval(tick, 100);
