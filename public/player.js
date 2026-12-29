import { connect, el, makeClock, RULES, mult } from './net.js';

const app = document.getElementById('app');
const banner = document.getElementById('banner');
const toastEl = document.getElementById('toast');
const params = new URLSearchParams(location.search);

let net = null;
let state = null;
let room = (params.get('room') || localStorage.getItem('ooak:lastRoom') || '').toUpperCase().slice(0, 4);
let name = localStorage.getItem('ooak:name') || '';
let pendingPick = null;
let lastAnimated = '';
let rejoinTries = 0;
let rejoinTimer = null;
const clock = makeClock();

const tokenKey = (code) => `ooak:player:${code}`;

function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove('hidden');
  clearTimeout(toast.h);
  toast.h = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function setBanner(status) {
  const text = status === 'reconnecting' ? 'Connection lost. Reconnecting…' : status === 'replaced' ? 'This game is open in another tab or phone. Close one of them.' : '';
  banner.textContent = text;
  banner.classList.toggle('hidden', !text);
}

// ---------- joining ----------
function renderJoin(error) {
  state = null;
  app.replaceChildren(
    el('div', { style: 'margin-top:6vh' },
      el('div', { class: 'logo' }, 'One of a ', el('span', {}, 'Kind')),
      el('div', { class: 'tagline' }, 'Play the card nobody else plays.')),
    el('form', { class: 'panel', style: 'display:flex;flex-direction:column;gap:14px', onsubmit: onJoin },
      el('div', { class: 'field' },
        el('label', { for: 'code' }, 'Room code (on the big screen)'),
        el('input', { id: 'code', class: 'code-input', maxlength: 4, autocomplete: 'off', autocapitalize: 'characters', inputmode: 'text', value: room, required: true })),
      el('div', { class: 'field' },
        el('label', { for: 'name' }, 'Your name'),
        el('input', { id: 'name', maxlength: 16, autocomplete: 'nickname', value: name, required: true, placeholder: 'e.g. Priya' })),
      error ? el('div', { class: 'small', style: 'color:var(--bad)' }, error) : null,
      el('button', { class: 'btn block', type: 'submit' }, 'Join game')),
    rulesPanel(),
    el('p', { class: 'muted small center' }, 'Running the game? ', el('a', { class: 'link', href: '/host' }, 'Open the host screen')),
  );
  const focus = room ? 'name' : 'code';
  setTimeout(() => document.getElementById(focus)?.focus(), 50);
}

function renderWaitingForRoom() {
  app.replaceChildren(
    el('div', { class: 'logo', style: 'margin-top:6vh' }, 'One of a ', el('span', {}, 'Kind')),
    el('div', { class: 'panel center' },
      el('h2', {}, 'Reconnecting to the room'),
      el('p', { class: 'muted' }, `The server restarted. Room ${room} comes back as soon as the host screen reconnects.`),
      el('button', { class: 'btn ghost small', onclick: () => { clearTimeout(rejoinTimer); rejoinTries = 99; localStorage.removeItem(tokenKey(room)); renderJoin(); } }, 'Use a different code')),
  );
}

function rulesPanel(open = false) {
  return el('details', { class: 'panel', open },
    el('summary', { style: 'font-weight:800;cursor:pointer' }, 'How to play (30 seconds)'),
    el('ol', { class: 'rules', style: 'margin-top:10px' }, RULES.map((r) => el('li', {}, r))));
}

function onJoin(e) {
  e.preventDefault();
  room = document.getElementById('code').value.trim().toUpperCase();
  name = document.getElementById('name').value.trim();
  if (!room || !name) return;
  localStorage.setItem('ooak:name', name);
  start();
}

function start() {
  net?.stop();
  net = connect({
    hello: () => ({ t: 'hello', role: 'player', room, name, token: localStorage.getItem(tokenKey(room)) }),
    onStatus: setBanner,
    onMessage,
  });
}

function onMessage(msg) {
  if (msg.t === 'welcome') {
    rejoinTries = 0;
    localStorage.setItem(tokenKey(msg.room), msg.token);
    localStorage.setItem('ooak:lastRoom', msg.room);
    history.replaceState(null, '', `/?room=${msg.room}`);
  } else if (msg.t === 'state') {
    state = msg.state;
    const t = state.table;
    if (t && (t.phase === 'picking' || t.phase === 'reveal')) clock.set(t.endsAt - msg.now, t.durationMs);
    else if (state.phase === 'break') clock.set(state.breakEndsAt - msg.now, state.breakMs);
    render();
  } else if (msg.t === 'error') {
    if (msg.code === 'no_room' && msg.rejoin && rejoinTries < 40) {
      // The server restarted and the host screen hasn't brought the room back yet.
      rejoinTries += 1;
      net?.stop();
      renderWaitingForRoom();
      clearTimeout(rejoinTimer);
      rejoinTimer = setTimeout(start, 3000);
      return;
    }
    if (msg.fatal) {
      net?.stop();
      localStorage.removeItem(tokenKey(room));
      renderJoin(msg.error);
    } else {
      pendingPick = null;
      toast(msg.error);
      render();
    }
  } else if (msg.t === 'left') {
    renderJoin();
  }
}

// ---------- in the room ----------
function header() {
  return el('div', { class: 'row' },
    el('div', { class: 'logo', style: 'font-size:22px' }, 'One of a ', el('span', {}, 'Kind')),
    el('div', { class: 'grow' }),
    el('div', { class: 'chip' }, 'Room ', el('b', {}, state.code)),
    el('div', { class: 'chip me' }, state.you.name));
}

function render() {
  if (!state || state.role !== 'player') return;
  const s = state.status;
  const views = { lobby, waiting, playing, through, out, finished, champion: finished };
  const body = (views[s] || lobby)();
  app.replaceChildren(header(), ...[body].flat());
  tick();
}

function lobby() {
  const players = state.players || [];
  return [
    el('div', { class: 'panel center pop' },
      el('h2', {}, `You're in, ${state.you.name}!`),
      el('p', { class: 'muted' }, 'Keep this page open. The game starts from the big screen.')),
    el('div', { class: 'panel' },
      el('div', { class: 'muted small', style: 'margin-bottom:8px' }, `${state.playerCount} in the room${state.playerCount > players.length ? ' (newest shown)' : ''}`),
      el('div', { class: 'chips' }, players.map((p) => el('span', { class: `chip ${p.id === state.you.id ? 'me' : ''} ${p.connected ? '' : 'off'}` }, p.name)))),
    rulesPanel(true),
    leaveButton(),
  ];
}

function leaveButton() {
  return el('button', { class: 'btn ghost small', style: 'align-self:center', onclick: () => {
    if (!confirm('Leave this room?')) return;
    net.send({ t: 'leave' });
    net.stop();
    localStorage.removeItem(tokenKey(room));
  } }, 'Leave room');
}

function waiting() {
  return [
    el('div', { class: 'panel center' }, el('h2', {}, 'A game is in progress'), el('p', { class: 'muted' }, "You'll be dealt in when the next game starts.")),
    ...watchAndBracket(),
  ];
}

function scheduleView(t) {
  const current = t.phase === 'picking' ? t.round - 1 : t.round - 1;
  return el('div', { class: 'schedule' }, t.schedule.map((m, i) => el('div', {
    class: `pip ${m > 1 ? 'boost' : ''} ${i === current ? 'now' : ''} ${i < current ? 'past' : ''}`,
  }, mult(m))));
}

function seatsView(t, { reveal = false } = {}) {
  const plays = reveal && t.lastResult ? new Map(t.lastResult.plays.map((p) => [p.playerId, p])) : null;
  return el('div', { class: 'seats' }, t.seats.map((seat) => {
    const play = plays?.get(seat.id);
    const card = play
      ? el('span', { class: `mini v${play.card} ${play.unique ? '' : 'clash'} ${animate() ? 'flip' : ''}` }, play.card)
      : el('span', { class: `mini ${seat.picked ? 'back' : ''}`, style: seat.picked ? '' : 'border:1px dashed var(--line)' });
    return el('div', { class: `seat ${seat.id === state.you.id ? 'me' : ''}` },
      card,
      el('div', { class: 'who' },
        el('div', { class: 'name' }, seat.name, seat.connected ? '' : ' (away)'),
        el('div', { class: 'score' }, `${seat.score} pts `, play && play.points ? el('span', { class: 'gain' }, `+${play.points}`) : null)));
  }));
}

let animKey = '';
function animate() {
  return animKey !== lastAnimated;
}

function playing() {
  const t = state.table;
  const mine = t.hand || [];
  const m = t.schedule[t.round - 1];
  animKey = `${t.id}:${t.lastResult?.round}`;
  const out = [];
  out.push(el('div', { class: 'row' },
    el('b', {}, state.isFinal ? (state.mode === 'tournament' ? 'Final table' : 'Match') : `Table ${t.number}`),
    state.mode === 'tournament' ? el('span', { class: 'muted small' }, `Round ${state.round}`) : null,
    el('div', { class: 'grow' }),
    el('span', { class: 'muted small' }, `Card ${t.round} of ${t.totalRounds}`)));
  out.push(scheduleView(t));

  if (t.phase === 'picking') {
    if (t.myPick != null) pendingPick = null;
    const chosen = pendingPick ?? t.myPick;
    out.push(el('div', { class: 'timer', id: 'timer' }, el('div', { id: 'timerFill', style: 'width:100%' })));
    out.push(el('div', { class: 'center' },
      el('div', { style: `font-size:26px;font-weight:900;${m > 1 ? 'color:var(--accent)' : ''}` }, m > 1 ? `${mult(m)} round! Cards are worth ${m === 2 ? 'double' : 'triple'}` : 'Pick a card'),
      el('div', { class: 'muted small' }, chosen != null ? `Locked in ${chosen}. You can change it until everyone's in.` : 'It only scores if nobody else plays it.')));
    out.push(el('div', { class: 'hand' }, [1, 2, 3, 4, 5, 6].map((c) => {
      const used = !mine.includes(c);
      return el('button', {
        class: `card v${c} ${used ? 'used' : ''} ${chosen === c ? 'chosen' : ''}`,
        disabled: used,
        'aria-label': `Play ${c}`,
        onclick: () => choose(c),
      }, c, el('span', { class: 'tag' }, used ? 'used' : m > 1 ? `${c * m} pts` : ''));
    })));
    out.push(seatsView(t));
  } else if (t.phase === 'reveal' && t.lastResult) {
    const me = t.lastResult.plays.find((p) => p.playerId === state.you.id);
    const same = t.lastResult.plays.filter((p) => p.card === me.card).length - 1;
    const auto = t.lastResult.auto?.includes(state.you.id);
    if (animate() && me.points) navigator.vibrate?.(60);
    out.push(el('div', { class: `big-result ${me.points ? 'good' : 'bad'} ${animate() ? 'pop' : ''}` },
      me.points ? `+${me.points}! Nobody else played ${me.card}` : `Clash! ${same} other${same === 1 ? '' : 's'} played ${me.card}`,
      el('span', { class: 'sub' }, auto ? 'Time ran out, so a card was played for you.' : t.lastResult.multiplier > 1 ? `That was a ${mult(t.lastResult.multiplier)} round.` : '')));
    out.push(seatsView(t, { reveal: true }));
    lastAnimated = animKey;
  } else if (t.phase === 'done' && t.standings) {
    out.push(el('div', { class: 'panel' }, el('h3', { style: 'margin-bottom:6px' }, 'Table finished'), standingsTable(t.standings), el('p', { class: 'muted small' }, 'Waiting for the other tables…')));
  }
  return out;
}

function standingsTable(rows, throughIds = []) {
  return el('table', { class: 'standings' }, rows.map((r) => el('tr', { class: `${r.id === state.you.id ? 'me' : ''} ${throughIds.includes(r.id) ? 'through' : ''}` },
    el('td', {}, `${r.rank ? r.rank + '. ' : ''}${r.name}`),
    el('td', { class: 'muted small' }, r.decidedBy && r.decidedBy !== 'score' ? `ahead on ${r.decidedBy}` : ''),
    el('td', {}, r.score))));
}

function choose(card) {
  pendingPick = card;
  if (!net.send({ t: 'pick', card })) toast('Reconnecting… try again in a second');
  navigator.vibrate?.(15);
  render();
}

function myLastTable() {
  const h = state.bracket?.history || [];
  for (let i = h.length - 1; i >= 0; i--) {
    const t = h[i].tables.find((x) => x.standings.some((s) => s.id === state.you.id));
    if (t) return { round: h[i], table: t };
  }
  return null;
}

function through() {
  const last = myLastTable();
  return [
    el('div', { class: 'big-result good pop' }, `You're through to round ${state.round + 1}!`, el('span', { class: 'sub', id: 'breakLeft' }, '')),
    last ? el('div', { class: 'panel' }, el('h3', { style: 'margin-bottom:6px' }, `Your table in round ${last.round.round}`), standingsTable(last.table.standings.map((s, i) => ({ ...s, rank: i + 1 })), last.round.advancing)) : null,
  ];
}

function out() {
  const last = myLastTable();
  const place = last ? last.table.standings.findIndex((s) => s.id === state.you.id) + 1 : null;
  return [
    el('div', { class: 'big-result bad' }, "You're out this time", el('span', { class: 'sub' }, place ? `You finished ${ordinal(place)} at table ${last.table.number} in round ${last.round.round}.` : '')),
    ...watchAndBracket(),
  ];
}

function watchAndBracket() {
  const out = [];
  if (state.watch) {
    out.push(el('div', { class: 'panel' }, el('h3', { style: 'margin-bottom:8px' }, `Final table · card ${state.watch.round} of 6`), seatsView(state.watch, { reveal: state.watch.phase === 'reveal' })));
  } else if (state.bracket?.live?.length) {
    out.push(el('div', { class: 'panel' },
      el('h3', { style: 'margin-bottom:8px' }, state.phase === 'break' ? 'Next round starts soon' : `Round ${state.round}: ${state.bracket.live.length} tables playing`),
      el('div', { class: 'muted small' }, state.bracket.live.slice(0, 12).map((t) => `Table ${t.number}: ${t.seats[0]?.name} leads with ${t.seats[0]?.score}`).join(' · '))));
  }
  return out;
}

function finished() {
  const champ = state.champion;
  const isMe = state.status === 'champion';
  const finalTable = state.finalStandings || [];
  if (isMe && lastAnimated !== 'champ') {
    navigator.vibrate?.([80, 60, 80, 60, 200]);
    lastAnimated = 'champ';
  }
  return [
    el('div', { class: `big-result ${isMe ? 'good' : ''} pop`, style: isMe ? '' : 'background:var(--panel)' },
      isMe ? (state.mode === 'tournament' ? "You're the champion!" : 'You won!') : `${champ?.name} wins!`,
      el('span', { class: 'sub' }, 'The host can start another game from the big screen.')),
    finalTable.length ? el('div', { class: 'panel' }, el('h3', { style: 'margin-bottom:6px' }, state.mode === 'tournament' ? 'Final table' : 'Final scores'), standingsTable(finalTable.map((s, i) => ({ ...s, rank: s.rank || i + 1 })))) : null,
  ];
}

function ordinal(n) {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  return n + (teen ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
}

// ---------- countdowns ----------
function tick() {
  const fill = document.getElementById('timerFill');
  if (fill) {
    const f = clock.fraction();
    fill.style.width = `${f * 100}%`;
    document.getElementById('timer')?.classList.toggle('low', clock.left() < 4000);
  }
  const b = document.getElementById('breakLeft');
  if (b) b.textContent = `Next round in ${Math.ceil(clock.left() / 1000)}s`;
}
setInterval(tick, 100);

// ---------- boot ----------
if (room && localStorage.getItem(tokenKey(room))) start();
else renderJoin();
