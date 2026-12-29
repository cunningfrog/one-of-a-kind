// HTTP + WebSocket server. Static files for the two screens, one socket per screen.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomInt } from 'node:crypto';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { Room } from './room.js';

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O, they look like 1 and 0
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

export function createApp({ timings, idleRoomMs = 60 * 60 * 1000, publicUrl = process.env.PUBLIC_URL } = {}) {
  const rooms = new Map();
  const sockets = new Map(); // ws -> { room, role, playerId }

  function newCode() {
    for (let tries = 0; tries < 1000; tries++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += CODE_LETTERS[randomInt(CODE_LETTERS.length)];
      if (!rooms.has(code)) return code;
    }
    throw new Error('No free room codes');
  }

  // Coalesce changes into one send per screen. In-game changes go out on the
  // next tick; lobby changes (a crowd joining at once) at most 4 times a second.
  const pending = new Map(); // room -> timer
  function markDirty(room) {
    if (pending.has(room)) return;
    const delay = room.phase === 'lobby' ? 250 : 0;
    pending.set(room, setTimeout(() => flush(room), delay));
  }
  function flush(room) {
    pending.delete(room);
    for (const [ws, s] of sockets) {
      if (s.room === room) sendState(ws, s);
    }
  }

  function send(ws, msg) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  // Views hold absolute deadlines, so an unchanged view serialises to the same
  // string. Skipping repeats means a pick at table 7 only reaches table 7 (and
  // the host), which keeps a 200-phone tournament cheap.
  function sendState(ws, s, force = false) {
    const state = s.role === 'host' ? s.room.hostView() : s.room.playerView(s.playerId);
    const json = JSON.stringify(state);
    if (!force && json === s.last) return;
    s.last = json;
    if (ws.readyState === ws.OPEN) ws.send(`{"t":"state","now":${Date.now()},"state":${json}}`);
  }

  function createRoom(code = newCode(), hostToken) {
    const room = new Room({ code, hostToken, timings, onChange: markDirty });
    rooms.set(room.code, room);
    return room;
  }

  function onMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return send(ws, { t: 'error', error: 'Bad message' });
    }
    if (!msg || typeof msg !== 'object') return;
    const s = sockets.get(ws);

    if (msg.t === 'hello') return hello(ws, msg);
    if (msg.t === 'ping') return send(ws, { t: 'pong' });
    if (!s) return send(ws, { t: 'error', error: 'Join a room first' });
    s.room.lastActive = Date.now();

    let r = { ok: true };
    if (s.role === 'player') {
      if (msg.t === 'pick') r = s.room.pick(s.playerId, msg.card);
      else if (msg.t === 'leave') {
        sockets.delete(ws);
        s.room.setConnected(s.playerId, false);
        return send(ws, { t: 'left' });
      } else r = { ok: false, error: 'Unknown action' };
    } else if (s.role === 'host') {
      const room = s.room;
      switch (msg.t) {
        case 'start': r = room.start({ mode: msg.mode, tableSize: msg.tableSize }); break;
        case 'addBots': r = room.addBots(msg.count); break;
        case 'remove': r = room.remove(String(msg.playerId)); break;
        case 'settings': r = room.setTableSize(msg.tableSize); break;
        case 'skip': r = room.nextRound(); break;
        case 'lobby': r = room.backToLobby(); break;
        default: r = { ok: false, error: 'Unknown action' };
      }
    }
    if (!r.ok) send(ws, { t: 'error', error: r.error });
  }

  function hello(ws, msg) {
    const prev = sockets.get(ws);
    if (prev?.role === 'player') prev.room.setConnected(prev.playerId, false);

    if (msg.role === 'host') {
      let room = typeof msg.room === 'string' ? rooms.get(msg.room.toUpperCase()) : null;
      if (room && room.hostToken !== msg.hostToken) room = null;
      if (!room) {
        // The server restarted (a redeploy, or a free host waking up) and forgot
        // the room. Bring it back under the same code so the QR codes and phones
        // already in use keep working; players drop back into the lobby.
        const code = typeof msg.room === 'string' ? msg.room.toUpperCase() : '';
        const reclaim = /^[A-HJ-NP-Z]{4}$/.test(code) && !rooms.has(code) && typeof msg.hostToken === 'string' && /^[\w-]{8,40}$/.test(msg.hostToken);
        room = reclaim ? createRoom(code, msg.hostToken) : createRoom();
      }
      sockets.set(ws, { room, role: 'host' });
      send(ws, { t: 'welcome', role: 'host', room: room.code, hostToken: room.hostToken, joinUrl: joinUrl(room.code) });
      return sendState(ws, sockets.get(ws), true);
    }

    const code = String(msg.room || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      // A phone that was already in this room (it has a token) is probably just
      // faster than the host screen after a restart: tell it to retry.
      return send(ws, { t: 'error', code: 'no_room', rejoin: !!msg.token, error: `No room called ${code || '…'}. Check the code on the big screen`, fatal: true });
    }

    let player = msg.token ? room.resume(String(msg.token)) : null;
    if (!player) {
      const r = room.join(msg.name, { token: msg.token ? String(msg.token) : undefined });
      if (!r.ok) return send(ws, { t: 'error', error: r.error, fatal: true });
      player = r.player;
    }
    // One live socket per player: the newest connection wins.
    for (const [other, os] of sockets) {
      if (other !== ws && os.room === room && os.playerId === player.id) {
        sockets.delete(other);
        send(other, { t: 'replaced' });
        other.close(4000, 'replaced');
      }
    }
    sockets.set(ws, { room, role: 'player', playerId: player.id });
    room.setConnected(player.id, true);
    send(ws, { t: 'welcome', role: 'player', room: room.code, token: player.token, playerId: player.id });
    sendState(ws, sockets.get(ws), true);
  }

  function joinUrl(code) {
    return publicUrl ? `${publicUrl.replace(/\/$/, '')}/?room=${code}` : null;
  }

  function onClose(ws) {
    const s = sockets.get(ws);
    sockets.delete(ws);
    if (s?.role === 'player') s.room.setConnected(s.playerId, false);
  }

  // ---------- HTTP ----------
  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, rooms: rooms.size, sockets: sockets.size }));
    }
    const qr = url.pathname.match(/^\/qr\/([A-Z]{4})\.svg$/);
    if (qr) {
      const base = publicUrl || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
      const svg = await QRCode.toString(`${base.replace(/\/$/, '')}/?room=${qr[1]}`, { type: 'svg', margin: 1, color: { dark: '#14102bff', light: '#ffffffff' } });
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'public, max-age=3600' });
      return res.end(svg);
    }
    let path = url.pathname === '/' ? '/index.html' : url.pathname === '/host' ? '/host.html' : url.pathname;
    path = normalize(path).replace(/^(\.\.[/\\])+/, '');
    const file = join(PUBLIC_DIR, path);
    if (!file.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end();
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
    }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (data) => onMessage(ws, data.toString()));
    ws.on('close', () => onClose(ws));
    ws.on('error', () => {});
  });

  // Drop dead phones (screen locked, left the building) so the room shows them offline.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
    const now = Date.now();
    for (const [code, room] of rooms) {
      const inUse = [...sockets.values()].some((s) => s.room === room);
      if (!inUse && now - room.lastActive > idleRoomMs) {
        room.close();
        rooms.delete(code);
      }
    }
  }, 15000);
  heartbeat.unref();

  server.on('close', () => {
    clearInterval(heartbeat);
    for (const room of rooms.values()) room.close();
  });

  return { server, wss, rooms };
}
