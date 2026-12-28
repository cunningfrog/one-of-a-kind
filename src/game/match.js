// Pure game rules for one table of "One of a Kind". No timers, no sockets:
// everything here is deterministic given the rng, so it is easy to test.

export const HAND = Object.freeze([1, 2, 3, 4, 5, 6]);
// One round per card. Two rounds are worth more, and everyone can see which.
export const MULTIPLIERS = Object.freeze([1, 1, 1, 1, 2, 3]);
export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 8;

export function shuffle(items, rng = Math.random) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class Match {
  /**
   * @param {{players: {id: string, name: string}[], rng?: () => number, schedule?: number[]}} opts
   */
  constructor({ players, rng = Math.random, schedule }) {
    if (!Array.isArray(players) || players.length < MIN_PLAYERS) {
      throw new Error(`A match needs at least ${MIN_PLAYERS} players`);
    }
    if (players.length > MAX_PLAYERS) {
      throw new Error(`A match takes at most ${MAX_PLAYERS} players`);
    }
    if (new Set(players.map((p) => p.id)).size !== players.length) {
      throw new Error('Player ids must be unique');
    }
    this.rng = rng;
    this.schedule = schedule ? [...schedule] : shuffle(MULTIPLIERS, rng);
    if (this.schedule.length !== HAND.length) throw new Error('Schedule must have one entry per card');
    this.players = players.map((p) => ({
      id: p.id,
      name: p.name,
      hand: [...HAND],
      played: [],
      score: 0,
      uniques: 0,
      bestUnique: 0,
      // Last resort tie-break, drawn up front so the result is reproducible.
      coin: rng(),
    }));
    this.round = 0; // index of the round being picked, 0-based
    this.picks = new Map();
    this.results = [];
  }

  get totalRounds() {
    return HAND.length;
  }

  get isOver() {
    return this.round >= this.totalRounds;
  }

  get multiplier() {
    return this.isOver ? null : this.schedule[this.round];
  }

  player(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  hasPicked(id) {
    return this.picks.has(id);
  }

  allPicked() {
    return this.players.every((p) => this.picks.has(p.id));
  }

  /** Lock in a card for the current round. A player may change it until the round resolves. */
  pick(playerId, card) {
    if (this.isOver) return { ok: false, error: 'The match is over' };
    const p = this.player(playerId);
    if (!p) return { ok: false, error: 'Not at this table' };
    if (!Number.isInteger(card) || !p.hand.includes(card)) {
      return { ok: false, error: 'That card is not in your hand' };
    }
    this.picks.set(playerId, card);
    return { ok: true };
  }

  /** Pick a random card for anyone who has not picked (time ran out, or a bot). */
  autoPick(playerId) {
    const p = this.player(playerId);
    if (!p || this.isOver) return null;
    const card = p.hand[Math.floor(this.rng() * p.hand.length)];
    this.picks.set(playerId, card);
    return card;
  }

  autoPickMissing() {
    const auto = [];
    for (const p of this.players) {
      if (!this.picks.has(p.id)) auto.push({ playerId: p.id, card: this.autoPick(p.id) });
    }
    return auto;
  }

  /**
   * Reveal the round. A card scores (value x multiplier) only for the one
   * player who played it; any card played by two or more people scores 0.
   */
  resolve() {
    if (this.isOver) throw new Error('The match is over');
    if (!this.allPicked()) throw new Error('Not everyone has picked');
    const multiplier = this.schedule[this.round];
    const counts = new Map();
    for (const card of this.picks.values()) counts.set(card, (counts.get(card) || 0) + 1);

    const plays = this.players.map((p) => {
      const card = this.picks.get(p.id);
      const unique = counts.get(card) === 1;
      const points = unique ? card * multiplier : 0;
      p.hand = p.hand.filter((c) => c !== card);
      p.played.push(card);
      p.score += points;
      if (unique) {
        p.uniques += 1;
        p.bestUnique = Math.max(p.bestUnique, card);
      }
      return { playerId: p.id, card, unique, points };
    });

    const result = { round: this.round + 1, multiplier, plays };
    this.results.push(result);
    this.picks = new Map();
    this.round += 1;
    return result;
  }

  /**
   * Ranking: score, then number of lone cards, then best lone card, then a coin
   * toss drawn at the start. `decidedBy` says which rule separated a player from
   * the one ranked just below, so the screen can explain close finishes.
   */
  standings() {
    const order = [...this.players].sort(compareStanding);
    return order.map((p, i) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      uniques: p.uniques,
      bestUnique: p.bestUnique,
      rank: i + 1,
      decidedBy: i + 1 < order.length ? tieBreakReason(p, order[i + 1]) : null,
    }));
  }

  winner() {
    return this.isOver ? this.standings()[0] : null;
  }
}

function compareStanding(a, b) {
  return b.score - a.score || b.uniques - a.uniques || b.bestUnique - a.bestUnique || b.coin - a.coin;
}

function tieBreakReason(a, b) {
  if (a.score !== b.score) return 'score';
  if (a.uniques !== b.uniques) return 'lone cards';
  if (a.bestUnique !== b.bestUnique) return 'best lone card';
  return 'coin toss';
}
