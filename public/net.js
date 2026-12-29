// Tiny WebSocket client with automatic reconnect. Both screens use it.
export function connect({ hello, onMessage, onStatus }) {
  let ws = null;
  let attempt = 0;
  let stopped = false;
  let replaced = false;
  let timer = null;

  function open() {
    clearTimeout(timer);
    if (stopped) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    onStatus?.(attempt === 0 ? 'connecting' : 'reconnecting');
    ws.onopen = () => {
      attempt = 0;
      onStatus?.('online');
      ws.send(JSON.stringify(hello()));
    };
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.t === 'replaced') stopped = replaced = true;
      onMessage(msg);
    };
    ws.onclose = () => {
      ws = null;
      if (stopped) return onStatus?.(replaced ? 'replaced' : 'stopped');
      onStatus?.('reconnecting');
      attempt += 1;
      timer = setTimeout(open, Math.min(5000, 400 * 2 ** Math.min(attempt, 4)));
    };
    ws.onerror = () => ws?.close();
  }

  // Phones freeze background tabs; reconnect as soon as the page is back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !stopped && (!ws || ws.readyState > 1)) {
      attempt = 0;
      open();
    }
  });
  window.addEventListener('online', () => {
    if (!ws && !stopped) open();
  });

  // A small message every 25 s keeps idle connections (and free hosts that
  // sleep without inbound traffic) awake while a room is open.
  setInterval(() => {
    if (ws && ws.readyState === 1) ws.send('{"t":"ping"}');
  }, 25000);

  open();
  return {
    send(msg) {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(msg));
        return true;
      }
      return false;
    },
    stop() {
      stopped = true;
      ws?.close();
    },
    restart() {
      stopped = false;
      attempt = 0;
      ws?.close();
      if (!ws) open();
    },
  };
}

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'style') node.setAttribute('style', v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

// A countdown that keeps ticking between server updates.
export function makeClock() {
  let deadline = 0;
  let total = 1;
  return {
    set(remainingMs, totalMs) {
      deadline = performance.now() + remainingMs;
      total = totalMs || remainingMs || 1;
    },
    left() {
      return Math.max(0, deadline - performance.now());
    },
    fraction() {
      return Math.max(0, Math.min(1, (deadline - performance.now()) / total));
    },
  };
}

export const RULES = [
  'Everyone holds the same six cards: 1 to 6.',
  'Each round, everyone secretly plays one card. Each card can be used once.',
  'A card scores its value only if nobody else played it. Clashes score nothing.',
  'Two rounds are worth double and triple. You can see which ones from the start.',
  'After six rounds, the highest score wins the table.',
];

export function mult(m) {
  return `×${m}`;
}
