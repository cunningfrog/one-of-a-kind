// One room = one lobby, one host screen, any number of phones.
// The room owns the timers and turns the pure rules into a live game.
import { randomBytes, randomInt } from 'node:crypto';
import { Match, MIN_PLAYERS, MAX_PLAYERS } from '../game/match.js';
import { firstRoundTables, dealIntoTables, advancers, plan, DEFAULT_TABLE_SIZE } from '../game/tournament.js';

export const DEFAULT_TIMINGS = Object.freeze({
  pickMs: 15000, // time to choose a card
  revealMs: 4500, // time the reveal stays on screen
  breakMs: 9000, // pause between tournament rounds
  botMinMs: 1200,
  botMaxMs: 6000,
  graceMs: 3000, // wait for a dropped player before picking for them
});

export const MAX_PLAYERS_PER_ROOM = 300;
const BOT_NAMES = ['Ada', 'Bix', 'Cleo', 'Dash', 'Echo', 'Fern', 'Gus', 'Hazel', 'Iggy', 'Juno', 'Kit', 'Lumo', 'Moss', 'Nova', 'Ozzy', 'Pip', 'Quill', 'Rue', 'Sol', 'Tux'];

export function cleanName(raw) {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
  return s;
}

const token = () => randomBytes(12).toString('base64url');

export class Room {
  constructor({ code, hostToken, timings = {}, rng = Math.random, onChange = () => {} }) {
    this.code = code;
    this.t = { ...DEFAULT_TIMINGS, ...timings };
    this.rng = rng;
    this.onChange = onChange;
    this.hostToken = hostToken || token();
    this.players = new Map(); // id -> player
    this.phase = 'lobby'; // lobby | playing | break | finished
    this.mode = null; // quick | tournament
    this.tableSize = DEFAULT_TABLE_SIZE;
    this.round = 0; // tournament round number, 1-based while playing
    this.tables = [];
    this.history = []; // finished tournament rounds
    this.champion = null;
    this.breakDeadline = 0;
    this.timers = new Set();
    this.nextId = 1;
    this.lastActive = Date.now();
    this.closed = false;
  }

  // ---------- helpers ----------
  touch() {
    this.lastActive = Date.now();
    this.onChange(this);
  }

  later(fn, ms) {
    const h = setTimeout(() => {
      this.timers.delete(h);
      if (!this.closed) fn();
    }, ms);
    this.timers.add(h);
    return h;
  }

  cancel(h) {
    if (h) {
      clearTimeout(h);
      this.timers.delete(h);
    }
  }

  close() {
    this.closed = true;
    for (const h of this.timers) clearTimeout(h);
    this.timers.clear();
  }

  uniqueName(name) {
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const candidate = `${name.slice(0, 13)} ${i}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  // ---------- lobby ----------
  join(rawName, { bot = false, token: wanted } = {}) {
    const name = cleanName(rawName);
    if (!name) return { ok: false, error: 'Please enter a name' };
    if (this.players.size >= MAX_PLAYERS_PER_ROOM) return { ok: false, error: 'This room is full' };
    const p = {
      id: `p${this.nextId++}`,
      name: this.uniqueName(name),
      // After a server restart a phone comes back with its old token; keep it.
      token: typeof wanted === 'string' && /^[\w-]{8,40}$/.test(wanted) ? wanted : token(),
      bot,
      connected: bot,
      // Anyone joining mid-game watches until the next game.
      waiting: this.phase !== 'lobby' && this.phase !== 'finished',
      joinedAt: Date.now(),
    };
    this.players.set(p.id, p);
    this.touch();
    return { ok: true, player: p };
  }

  resume(tokenValue) {
    for (const p of this.players.values()) if (!p.bot && p.token === tokenValue) return p;
    return null;
  }

  setConnected(id, connected) {
    const p = this.players.get(id);
    if (p && !p.bot && p.connected !== connected) {
      p.connected = connected;
      if (!connected && this.phase === 'playing') {
        const table = this.tableOf(id);
        if (table) this.hurryIfOnlyOfflineLeft(table);
      }
      this.touch();
    }
  }

  addBots(n) {
    const count = Math.max(0, Math.min(50, Number(n) || 0));
    for (let i = 0; i < count; i++) {
      const base = BOT_NAMES[randomInt(BOT_NAMES.length)];
      const r = this.join(`${base} (bot)`, { bot: true });
      if (!r.ok) break;
    }
    return { ok: true };
  }

  remove(id) {
    const p = this.players.get(id);
    if (!p) return { ok: false, error: 'No such player' };
    if (this.phase === 'playing' || this.phase === 'break') {
      return { ok: false, error: 'Players can be removed between games' };
    }
    this.players.delete(id);
    this.touch();
    return { ok: true };
  }

  activePlayers() {
    return [...this.players.values()].filter((p) => p.bot || p.connected);
  }

  setTableSize(n) {
    if (this.phase !== 'lobby' && this.phase !== 'finished') return { ok: false, error: 'Change this between games' };
    this.tableSize = Math.max(3, Math.min(8, Number(n) || DEFAULT_TABLE_SIZE));
    this.touch();
    return { ok: true };
  }

  // ---------- starting ----------
  start({ mode, tableSize } = {}) {
    if (this.phase === 'playing' || this.phase === 'break') return { ok: false, error: 'A game is already running' };
    if (mode !== 'quick' && mode !== 'tournament') return { ok: false, error: 'Pick a mode' };
    // Disconnected humans in the lobby are left out rather than auto-played.
    const ids = this.activePlayers().map((p) => p.id);
    if (ids.length < MIN_PLAYERS) return { ok: false, error: `Need at least ${MIN_PLAYERS} players` };
    if (mode === 'quick' && ids.length > MAX_PLAYERS) {
      return { ok: false, error: `Quick match fits ${MAX_PLAYERS}. Use a tournament for ${ids.length} players` };
    }
    this.mode = mode;
    this.tableSize = Math.max(3, Math.min(8, Number(tableSize) || DEFAULT_TABLE_SIZE));
    this.history = [];
    this.champion = null;
    this.round = 0;
    for (const p of this.players.values()) {
      p.waiting = !ids.includes(p.id);
      p.out = false;
    }
    const groups = mode === 'quick' ? [ids] : firstRoundTables(ids, this.tableSize, this.rng);
    this.startRound(groups);
    return { ok: true };
  }

  startRound(groups) {
    this.round += 1;
    this.phase = 'playing';
    this.tables = groups.map((ids, i) => this.makeTable(i + 1, ids));
    for (const table of this.tables) this.startPicking(table);
    this.touch();
  }

  makeTable(number, ids) {
    const match = new Match({
      players: ids.map((id) => ({ id, name: this.players.get(id).name })),
      rng: this.rng,
    });
    return { id: `r${this.round}t${number}`, number, ids, match, phase: 'picking', deadline: 0, timer: null, hurry: null, botTimers: [], lastResult: null, standings: null };
  }

  // ---------- one table's loop ----------
  startPicking(table) {
    table.phase = 'picking';
    table.deadline = Date.now() + this.t.pickMs;
    table.timer = this.later(() => this.resolveTable(table), this.t.pickMs);
    for (const id of table.ids) {
      if (this.players.get(id)?.bot) {
        const delay = this.t.botMinMs + this.rng() * Math.max(0, this.t.botMaxMs - this.t.botMinMs);
        table.botTimers.push(this.later(() => this.botPick(table, id), Math.min(delay, this.t.pickMs - 50)));
      }
    }
  }

  botPick(table, id) {
    if (table.phase !== 'picking') return;
    table.match.autoPick(id);
    this.afterPick(table);
  }

  pick(playerId, card) {
    const table = this.tables.find((t) => t.ids.includes(playerId));
    if (!table || this.phase !== 'playing') return { ok: false, error: 'You are not in a match right now' };
    if (table.phase !== 'picking') return { ok: false, error: 'Wait for the next round' };
    const r = table.match.pick(playerId, card);
    if (r.ok) this.afterPick(table);
    return r;
  }

  afterPick(table) {
    if (table.match.allPicked()) {
      this.resolveTable(table);
    } else {
      this.hurryIfOnlyOfflineLeft(table);
      this.touch();
    }
  }

  // If the only people still to pick have dropped off, don't make the table wait
  // the full timer: give them a short grace period, then pick for them.
  hurryIfOnlyOfflineLeft(table) {
    if (table.phase !== 'picking' || table.hurry) return;
    const missing = table.ids.filter((id) => !table.match.hasPicked(id));
    if (missing.length === 0) return;
    const allOffline = missing.every((id) => {
      const p = this.players.get(id);
      return p && !p.bot && !p.connected;
    });
    if (!allOffline) return;
    const left = table.deadline - Date.now();
    if (left <= this.t.graceMs) return;
    table.hurry = this.later(() => {
      table.hurry = null;
      const stillOffline = table.ids.filter((id) => !table.match.hasPicked(id)).every((id) => !this.players.get(id)?.connected);
      if (stillOffline) this.resolveTable(table);
    }, this.t.graceMs);
  }

  resolveTable(table) {
    if (table.phase !== 'picking') return;
    this.cancel(table.timer);
    table.botTimers.forEach((h) => this.cancel(h));
    table.botTimers = [];
    this.cancel(table.hurry);
    table.hurry = null;
    const auto = table.match.autoPickMissing();
    const result = table.match.resolve();
    result.auto = auto.map((a) => a.playerId);
    table.lastResult = result;
    table.phase = 'reveal';
    table.deadline = Date.now() + this.t.revealMs;
    table.timer = this.later(() => {
      if (table.match.isOver) this.finishTable(table);
      else this.startPicking(table);
      this.touch();
    }, this.t.revealMs);
    this.touch();
  }

  finishTable(table) {
    table.phase = 'done';
    table.deadline = 0;
    table.standings = table.match.standings();
    if (this.tables.every((t) => t.phase === 'done')) this.finishRound();
  }

  finishRound() {
    const byTable = this.tables.map((t) => t.standings.map((s) => s.id));
    const through = advancers(byTable);
    const throughSet = new Set(through);
    const record = {
      round: this.round,
      tables: this.tables.map((t) => ({ id: t.id, number: t.number, standings: t.standings })),
      advancing: through,
    };
    this.history.push(record);

    if (this.tables.length === 1) {
      this.champion = byTable[0][0];
      this.phase = 'finished';
      return;
    }
    for (const t of this.tables) for (const id of t.ids) if (!throughSet.has(id)) this.players.get(id).out = true;
    this.phase = 'break';
    this.breakDeadline = Date.now() + this.t.breakMs;
    this.breakTimer = this.later(() => this.nextRound(), this.t.breakMs);
  }

  nextRound() {
    if (this.phase !== 'break') return { ok: false, error: 'Nothing to skip' };
    this.cancel(this.breakTimer);
    const last = this.history[this.history.length - 1];
    this.startRound(dealIntoTables(last.advancing, this.tableSize));
    return { ok: true };
  }

  backToLobby() {
    for (const t of this.tables) {
      this.cancel(t.timer);
      this.cancel(t.hurry);
      t.botTimers.forEach((h) => this.cancel(h));
    }
    this.cancel(this.breakTimer);
    this.tables = [];
    this.phase = 'lobby';
    this.round = 0;
    this.history = [];
    this.champion = null;
    for (const p of this.players.values()) {
      p.waiting = false;
      p.out = false;
    }
    this.touch();
    return { ok: true };
  }

  // ---------- views (what each screen is allowed to see) ----------
  tableOf(id) {
    return this.tables.find((t) => t.ids.includes(id)) || null;
  }

  tableView(table, viewerId = null) {
    const m = table.match;
    const view = {
      id: table.id,
      number: table.number,
      phase: table.phase,
      round: Math.min(m.round + (table.phase === 'picking' ? 1 : 0), m.totalRounds),
      totalRounds: m.totalRounds,
      schedule: m.schedule,
      endsAt: table.deadline || 0, // server clock; the message carries `now` to convert
      durationMs: table.phase === 'picking' ? this.t.pickMs : table.phase === 'reveal' ? this.t.revealMs : 0,
      seats: m.players.map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        picked: table.phase === 'picking' && m.hasPicked(p.id),
        played: p.played,
        bot: !!this.players.get(p.id)?.bot,
        connected: !!(this.players.get(p.id)?.bot || this.players.get(p.id)?.connected),
      })),
      lastResult: table.lastResult,
      standings: table.standings,
    };
    if (viewerId && m.player(viewerId)) {
      const me = m.player(viewerId);
      view.hand = me.hand;
      view.myPick = table.phase === 'picking' ? m.picks.get(viewerId) ?? null : null;
    }
    return view;
  }

  lobbyView() {
    return [...this.players.values()]
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map((p) => ({ id: p.id, name: p.name, bot: p.bot, connected: p.bot || p.connected, waiting: !!p.waiting, out: !!p.out }));
  }

  base() {
    return {
      code: this.code,
      phase: this.phase,
      mode: this.mode,
      round: this.round,
      tableCount: this.tables.length,
      isFinal: this.tables.length === 1,
      breakEndsAt: this.phase === 'break' ? this.breakDeadline : 0,
      breakMs: this.t.breakMs,
      champion: this.champion ? { id: this.champion, name: this.players.get(this.champion)?.name ?? '?' } : null,
      playerCount: this.players.size,
      finalStandings: this.phase === 'finished' ? this.history.at(-1)?.tables[0]?.standings ?? null : null,
    };
  }

  bracketView() {
    return {
      history: this.history.map((h) => ({
        round: h.round,
        advancing: h.advancing,
        tables: h.tables.map((t) => ({ number: t.number, standings: t.standings.map((s) => ({ id: s.id, name: s.name, score: s.score })) })),
      })),
      live: this.tables.map((t) => ({
        number: t.number,
        phase: t.phase,
        round: Math.min(t.match.round + (t.phase === 'picking' ? 1 : 0), t.match.totalRounds),
        seats: [...t.match.players].sort((a, b) => b.score - a.score).map((p) => ({ id: p.id, name: p.name, score: p.score })),
      })),
    };
  }

  // A phone only needs its own path through the tournament plus who leads each
  // live table, not every table's full standings.
  phoneBracketView(id) {
    return {
      history: this.history
        .map((h) => {
          const t = h.tables.find((x) => x.standings.some((s) => s.id === id));
          return t ? { round: h.round, advancing: h.advancing.filter((a) => t.standings.some((s) => s.id === a)), tables: [{ number: t.number, standings: t.standings.map((s) => ({ id: s.id, name: s.name, score: s.score })) }] } : null;
        })
        .filter(Boolean),
      live: this.tables.map((t) => {
        const lead = [...t.match.players].sort((a, b) => b.score - a.score)[0];
        return { number: t.number, phase: t.phase, seats: [{ id: lead.id, name: lead.name, score: lead.score }] };
      }),
    };
  }

  hostView() {
    const active = this.activePlayers().length;
    return {
      ...this.base(),
      role: 'host',
      players: this.lobbyView(),
      tableSize: this.tableSize,
      plan: active >= MIN_PLAYERS ? plan(active, this.tableSize) : [],
      tables: this.tables.map((t) => this.tableView(t)),
      bracket: this.mode === 'tournament' ? this.bracketView() : null,
    };
  }

  playerView(id) {
    const p = this.players.get(id);
    if (!p) return { role: 'gone' };
    const table = this.tableOf(id);
    let status = 'lobby';
    if (p.waiting) status = 'waiting';
    else if (this.phase === 'finished') status = this.champion === id ? 'champion' : 'finished';
    else if (p.out) status = 'out';
    else if (this.phase === 'break') status = 'through';
    else if (this.phase === 'playing' && table) status = 'playing';
    const view = {
      ...this.base(),
      role: 'player',
      you: { id: p.id, name: p.name },
      status,
      // Phones show who's in; past 40 names a count reads better and keeps a big lobby cheap.
      players: this.phase === 'lobby' ? this.lobbyView().slice(-40) : undefined,
      table: table ? this.tableView(table, id) : null,
    };
    // People who are out (or watching) follow the tournament on their phone.
    if (this.mode === 'tournament' && (status === 'out' || status === 'waiting' || status === 'finished' || status === 'champion' || status === 'through')) {
      view.bracket = this.phoneBracketView(id);
    }
    // Everyone sees the final table.
    if (this.phase === 'playing' && this.tables.length === 1 && !table) view.watch = this.tableView(this.tables[0]);
    return view;
  }
}
