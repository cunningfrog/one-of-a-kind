# One of a Kind

**Play the card nobody else plays.** A quick bluffing card game for office breaks. Everyone plays from their own phone in the browser, a shared screen (TV or laptop) runs the room, and the same room can run a knockout tournament for the whole office.

- **Live:** https://one-of-a-kind-87lk.onrender.com (open [`/host`](https://one-of-a-kind-87lk.onrender.com/host) on the big screen, phones scan the QR code). Free Render plan: the first visit after a quiet spell takes up to a minute to wake the server.
- **Tests:** `npm test` (32 tests) and `npm run sim` (a full tournament with 120 real WebSocket clients)

---

## How to play (30 seconds)

1. Everyone holds the same six cards: **1 to 6**.
2. Each round, everyone secretly plays one card. Each card can be used once.
3. A card scores its value **only if nobody else played it**. Clashes score nothing.
4. Two of the six rounds are worth **×2** and **×3**. Everyone can see which ones from the start.
5. After six rounds the highest score wins the table. Ties go to the player with more lone cards, then the best lone card, then a coin toss.

So the 6 is the best card and the most dangerous one. Do you play it on the ×3 round, when everyone else is thinking the same thing? Or hold it, and steal the round when the others panic? A match takes about two minutes.

## Running a game

1. Open **`/host`** on the shared screen. It creates a room and shows a 4-letter code and a QR code.
2. Players scan the QR code (or open the site and type the code) and enter a name. No app, no account.
3. On the host screen choose:
   - **Quick match**: everyone at one table, 3 to 8 players.
   - **Tournament**: any number of players. Choose seats per table (3 to 6; 5 is the default).
4. Press **Start**. Phones show the hand and a timer; the big screen shows face-down cards as people lock in, then flips them all at once.

Bots (**+1 bot**, **+5 bots**) fill seats, so you can try the whole thing alone, including a 50-player tournament.

## Tournament format

All tables in a round play **at the same time**, so a big office doesn't wait in a queue.

| Tables this round | Who goes through |
|---|---|
| 3 or more | each table's winner |
| 2 | the top two from each table (a final of 4 or more) |
| 1 | this is the final |

Tables are always 3 to 8 seats and differ in size by at most one. Winners are dealt round-robin into the next round's tables, so two people who won tables last round don't meet again straight away.

| Players | Rounds with 5 seats per table |
|---|---|
| 6 | 2 tables → final of 4 |
| 23 | 5 tables → final of 5 |
| 60 | 12 tables → 3 tables → final of 3 |
| 100 | 20 tables → 4 tables → final of 4 |
| 200 | 40 tables → 8 tables → 2 tables → final of 4 |

Each round is one match (six cards, at most about 2 minutes) plus a 9-second break, so even 200 people get a champion in under 10 minutes.

The host screen shows the plan before you start, live scores for every table during a round, who went through between rounds, and the final table full screen. Players who are knocked out keep following on their phone: their own table's result, who's leading each table, then the final.

## The choices I made

**The game.** I wanted something that:

- explains itself in one sentence, because people play on a 15-minute break, not after a rules talk;
- has everyone act at the same time, so nobody waits for their turn, and a table of 8 is as fast as a table of 3;
- needs no reading speed, typing or trivia knowledge, so it's fair across a whole office;
- still has real decisions. Picking a number is easy; guessing what everyone else will pick is the game. The visible ×2/×3 rounds make the mind games public: everyone knows the ×3 round is coming;
- ends in a clear winner within minutes, which is what a bracket needs.

A lowest-unique-number game came close, but with one pick per round there's no planning. A shared hand of six cards that each get used once means every choice changes the rest of your match. I left out a turn-based or reflex game: turns make big tables slow, and reflex games mostly reward whoever has the fastest phone and network.

**Server authoritative, picks private.** The server owns the game. Each phone receives a view built only for it: its own hand and pick, and for everyone else only "locked in" or not. The host screen never receives anyone's pick before the reveal, so there's nothing to peek at in DevTools. Cards are checked against the hand on the server.

**Simultaneous rounds keep tables moving.** A round ends as soon as everyone has locked in, or when the 15-second timer runs out, in which case the server plays a random card for whoever hasn't picked. If the only people left to pick have dropped off, the table waits 3 seconds rather than the full timer.

**Phones drop, so reconnect is built in.** Every phone gets a token stored in `localStorage`. If the screen locks, Wi-Fi switches or the page reloads, the client reconnects with backoff and the server puts it back in the same seat. A second tab with the same token takes the seat over and the old one is told why. The host screen can reload too and gets its room back. Players who join mid-game watch and are dealt into the next game.

**Plain Node + `ws`, no frameworks.** Two runtime dependencies: `ws` for WebSockets and `qrcode` for the join code. The front end is plain HTML, CSS and ES modules with no build step. For a game this size, a framework would add more code to read than it removes. The game rules (`src/game/`) are pure functions with no timers or sockets, so they're tested directly.

**Built to survive a whole-office tournament.** Each view uses absolute deadlines, so an unchanged view serialises to the same string and the server skips sending it. A pick at table 7 only goes to table 7 and the host screen. Lobby updates are batched to four a second, so 200 people scanning the QR code at once don't flood each other. `npm run sim 200` plays a full tournament with 200 real WebSocket clients in one process: 36k messages in total, about 230 KB per phone.

**Hosting.** It needs a process that keeps WebSockets open, so serverless hosts like Vercel are out. It runs on Render as a plain Node web service (`render.yaml`), and there's a `Dockerfile` for anywhere else. Rooms live in memory: an office game doesn't need a database. If the server restarts (a redeploy, or the free plan waking up), the host screen recreates its room under the same code and phones rejoin it on their own, so only the game in progress is lost. Idle rooms are removed after an hour.

**Small guards.** Names are trimmed, stripped of control characters and `<>`, capped at 16 characters, de-duplicated, and always rendered with `textContent`. Messages over 4 KB close the socket. Room codes skip I and O so nobody confuses them with 1 and 0. Players can't send host actions. Dead connections are found with WebSocket pings, and the host screen marks those players "away".

## Run it locally

```bash
npm install
npm start            # http://localhost:3000, host screen at /host
npm test             # unit + socket integration tests
npm run sim          # 120-phone tournament, add a number for more: npm run sim 300
```

To play with real phones on your network, open `http://<your-laptop-ip>:3000/host` on the laptop. The QR code uses whatever address the host screen was opened with. Set `PUBLIC_URL` to override it.

## Project layout

```
src/game/match.js        rules for one table: hands, scoring, tie-breaks (pure)
src/game/tournament.js   table sizes, who advances, seeding (pure)
src/server/room.js       one room: lobby, timers, bots, tournament rounds, per-screen views
src/server/app.js        HTTP (pages, QR, /healthz) + WebSocket protocol, reconnects, batching
public/player.js         phone screen
public/host.js           shared screen (TV)
test/                    rules, tournament maths, room flow, real-socket integration
scripts/simulate.js      load test: N WebSocket phones play a full tournament
```

## What I'd add next

- A persistent office leaderboard across sessions (would need a small database).
- Teams mode: departments play as a team, with team score as the sum.
- Sound on the host screen for the reveal.
- Spreading rooms over several server instances (a shared store for room state, sticky sessions).
