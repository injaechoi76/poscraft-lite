// 매장주 Cloudflare 계정에 올리는 "중계 Worker" 스크립트 원문.
//
// 도메인이 없는 매장주도 고정 주소(https://<worker>.<계정이름>.workers.dev)를 갖게 하려는 것이다.
//   - 매장 허브가 이 Worker 의 /__hub 로 먼저(아웃바운드) WebSocket 을 건다. 매장 공유기에 포트를 열 필요가 없다.
//   - 사장님 휴대폰의 HTTP 요청은 Worker → Durable Object → (그 WebSocket) → 허브의 외부 접속 게이트웨이로 넘어간다.
//   - Worker 는 내용을 판단하지 않는 "관"일 뿐이다. 허용 경로·기기 등록 검사는 전부 허브의 게이트웨이가 한다.
//   - 허브가 아닌 누군가가 허브 행세를 하지 못하도록 /__hub 연결에는 배포 때 심은 비밀(RELAY_SECRET)이 필요하다.
//
// 이 문자열은 Cloudflare API 로 그대로 업로드되므로 TypeScript 가 아니라 순수 JavaScript(ES 모듈)여야 한다.
// env.__test 는 Node 에서 이 스크립트를 그대로 돌려 보는 테스트 하네스용 주입 지점이다(Cloudflare 에서는 없음).

/** 허브 ↔ Worker 사이 메시지 형식 버전. 형식을 바꾸면 올리고, 허브는 배포된 Worker 가 낮으면 재배포를 안내한다. */
export const RELAY_PROTOCOL_VERSION = 1;

export const RELAY_WORKER_MAIN_MODULE = 'relay.js';

// i18n-ignore-start (Worker 원문 스크립트 — 매장 PC 꺼짐 안내 HTML 은 이미 다섯 언어를 함께 싣는다)
export const RELAY_WORKER_SCRIPT = `
const PROTOCOL_VERSION = ${RELAY_PROTOCOL_VERSION};
const ASK_TIMEOUT_MS = 25000;
const MAX_BODY_BYTES = 1024 * 1024;
const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
const FORWARDED_HEADERS = ['content-type', 'accept', 'accept-language', 'if-none-match', 'user-agent', 'cookie', 'authorization', 'origin'];

const OFFLINE_HTML = '<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>POSCraft</title><style>body{font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;margin:0;padding:32px 20px}div{max-width:420px;margin:0 auto;background:#1e293b;border:1px solid #334155;border-radius:16px;padding:22px}p{font-size:14px;color:#cbd5e1;line-height:1.6}</style></head><body><div><p>매장 PC 가 꺼져 있거나 인터넷에 연결되어 있지 않습니다.</p><p>The store PC is off or not connected to the internet.</p><p>PC toko mati atau tidak terhubung ke internet.</p><p>店铺电脑已关机或未连接互联网。</p><p>店舗のPCがオフ、またはインターネットに接続されていません。</p></div></body></html>';

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function sameSecret(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request, env) {
    // 매장 하나 = Durable Object 하나. 허브 연결과 휴대폰 요청이 같은 인스턴스에서 만난다.
    return env.RELAY.get(env.RELAY.idFromName('hub')).fetch(request);
  },
};

export class HubRelay {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.pending = new Map();
    this.seq = 0;
    const test = env.__test || {};
    this.newPair = test.newPair || (() => { const pair = new WebSocketPair(); return [pair[0], pair[1]]; });
    this.upgradeResponse = test.upgradeResponse || ((client) => new Response(null, { status: 101, webSocket: client }));
  }

  hubSocket() {
    // 허브가 다시 연결하는 순간에는 닫히는 중인 옛 소켓이 잠깐 같이 보일 수 있다 — 열려 있는 것 중 가장 최근 것만 쓴다
    const open = this.ctx.getWebSockets('hub').filter((ws) => ws.readyState === 1);
    return open.length > 0 ? open[open.length - 1] : null;
  }

  ask(hub, message) {
    const id = String(++this.seq) + '-' + Date.now().toString(36);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ status: 504, headers: [], body: null });
      }, ASK_TIMEOUT_MS);
      this.pending.set(id, (reply) => { clearTimeout(timer); resolve(reply); });
      try {
        hub.send(JSON.stringify({ id, ...message }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ status: 502, headers: [], body: null });
      }
    });
  }

  forwardedHeaders(request, url) {
    const headers = { host: url.host };
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    return headers;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const wantsUpgrade = (request.headers.get('upgrade') || '').toLowerCase() === 'websocket';

    // ---- 매장 허브가 거는 연결
    if (url.pathname === '/__hub') {
      if (!sameSecret(request.headers.get('authorization'), 'Bearer ' + this.env.RELAY_SECRET)) {
        return new Response('forbidden', { status: 403 });
      }
      if (!wantsUpgrade) {
        // 배포 직후 허브가 "내 Worker 가 맞게 올라갔는지" 확인하는 용도
        return new Response(JSON.stringify({ ok: true, protocol: PROTOCOL_VERSION, hubConnected: Boolean(this.hubSocket()) }), {
          headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        });
      }
      for (const old of this.ctx.getWebSockets('hub')) {
        try { old.close(1012, 'replaced by a newer hub connection'); } catch (err) { /* already closed */ }
      }
      const [client, server] = this.newPair();
      this.ctx.acceptWebSocket(server, ['hub']);
      return this.upgradeResponse(client);
    }
    if (url.pathname.startsWith('/__')) {
      return new Response('not found', { status: 404 });
    }

    const hub = this.hubSocket();
    if (!hub) {
      return new Response(OFFLINE_HTML, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '15' } });
    }
    const path = url.pathname + url.search;
    const headers = this.forwardedHeaders(request, url);

    // ---- 사장님앱 실시간 알림 연결: 허브(게이트웨이)가 기기 등록을 확인해 준 뒤에만 받는다
    if (wantsUpgrade) {
      const verdict = await this.ask(hub, { kind: 'ws-auth', path, headers });
      if (verdict.status !== 200 || typeof verdict.deviceId !== 'string') {
        return new Response(null, { status: verdict.status === 200 ? 403 : verdict.status });
      }
      const [client, server] = this.newPair();
      this.ctx.acceptWebSocket(server, ['client', 'dev:' + verdict.deviceId]);
      return this.upgradeResponse(client);
    }

    // ---- 일반 HTTP 요청
    let body = null;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const buffer = await request.arrayBuffer();
      if (buffer.byteLength > MAX_BODY_BYTES) return new Response('payload too large', { status: 413 });
      if (buffer.byteLength > 0) body = toBase64(buffer);
    }
    const reply = await this.ask(hub, { kind: 'http', method: request.method, path, headers, body });
    const out = new Headers();
    for (const pair of reply.headers || []) out.append(pair[0], pair[1]);
    const noBody = NULL_BODY_STATUS.has(reply.status) || request.method === 'HEAD' || !reply.body;
    return new Response(noBody ? null : fromBase64(reply.body), { status: reply.status, headers: out });
  }

  // ---- 허브가 보내는 메시지 (Hibernation API: 연결이 조용한 동안 인스턴스는 메모리에서 내려가 있어도 된다)
  webSocketMessage(ws, data) {
    if (!this.ctx.getTags(ws).includes('hub')) return; // 휴대폰 쪽에서 보내는 것은 받지 않는다 (알림은 단방향)
    let message;
    try { message = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data)); } catch (err) { return; }
    if (message.kind === 'res') {
      const resolve = this.pending.get(message.id);
      if (resolve) {
        this.pending.delete(message.id);
        resolve(message);
      }
    } else if (message.kind === 'broadcast') {
      for (const client of this.ctx.getWebSockets('client')) {
        try { client.send(message.data); } catch (err) { /* closing */ }
      }
    } else if (message.kind === 'kick') {
      for (const client of this.ctx.getWebSockets('dev:' + message.deviceId)) {
        try { client.close(4001, 'device unregistered'); } catch (err) { /* already closed */ }
      }
    }
  }

  webSocketClose(ws, code) {
    if (this.ctx.getTags(ws).includes('hub')) {
      // 허브가 끊기면 기다리던 요청은 바로 실패시키고, 붙어 있던 휴대폰 알림 연결도 정리한다
      for (const resolve of this.pending.values()) resolve({ status: 502, headers: [], body: null });
      this.pending.clear();
      for (const client of this.ctx.getWebSockets('client')) {
        try { client.close(1012, 'store hub disconnected'); } catch (err) { /* already closed */ }
      }
    }
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closed'); } catch (err) { /* already closed */ }
  }

  webSocketError(ws) {
    this.webSocketClose(ws, 1011);
  }
}
`;
// i18n-ignore-end
