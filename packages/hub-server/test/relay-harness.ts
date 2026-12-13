// 중계 Worker 스크립트(원문 그대로)를 Node 에서 돌리는 테스트 하네스.
// Cloudflare 런타임의 Durable Object 상태(ctx)와 WebSocketPair 만 흉내 내고, 스크립트 로직은 실제 것을 쓴다.
import websocket from '@fastify/websocket';
import Fastify, { type FastifyRequest } from 'fastify';

interface ShimSocket {
  readyState: number;
  real: { send(data: string): void; close(code?: number, reason?: string): void } | null;
  queue: string[];
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

type UpgradeResult = { status: number; server?: ShimSocket };

interface RelayInstance {
  fetch(request: Request): Promise<Response | UpgradeResult>;
  webSocketMessage(ws: ShimSocket, data: string): void;
  webSocketClose(ws: ShimSocket, code: number): void;
}

export interface WorkerHarness {
  url: string;
  /** 허브 쪽 연결을 강제로 끊는다 (재연결 시험용) */
  dropHub(): void;
  hubConnections(): number;
  close(): Promise<void>;
}

export async function startWorkerHarness(scriptSource: string, relaySecret: string): Promise<WorkerHarness> {
  const mod = (await import(`data:text/javascript;base64,${Buffer.from(scriptSource, 'utf8').toString('base64')}`)) as {
    HubRelay: new (ctx: unknown, env: unknown) => RelayInstance;
  };

  const accepted = new Map<ShimSocket, string[]>();
  const serverOf = new WeakMap<ShimSocket, ShimSocket>();
  const makeShim = (): ShimSocket => ({
    readyState: 1,
    real: null,
    queue: [],
    send(data) {
      if (this.readyState !== 1) throw new Error('socket is closed');
      if (this.real) this.real.send(data);
      else this.queue.push(data);
    },
    close(code, reason) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.real?.close(code, reason);
    },
  });

  const ctx = {
    acceptWebSocket(ws: ShimSocket, tags: string[]) {
      accepted.set(ws, tags);
    },
    getWebSockets(tag?: string) {
      return [...accepted].filter(([, tags]) => !tag || tags.includes(tag)).map(([ws]) => ws);
    },
    getTags(ws: ShimSocket) {
      return accepted.get(ws) ?? [];
    },
  };
  const env = {
    RELAY_SECRET: relaySecret,
    __test: {
      newPair: () => {
        const client = makeShim();
        const server = makeShim();
        serverOf.set(client, server);
        return [client, server];
      },
      upgradeResponse: (client: ShimSocket): UpgradeResult => ({ status: 101, server: serverOf.get(client) }),
    },
  };
  const relay = new mod.HubRelay(ctx, env);

  const app = Fastify({ logger: false });
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
  await app.register(websocket);

  const toRequest = (req: FastifyRequest): Request => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers.set(name, value);
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && Buffer.isBuffer(req.body) && req.body.length > 0;
    return new Request(`https://${req.headers.host}${req.raw.url}`, {
      method: req.method,
      headers,
      ...(hasBody ? { body: req.body as Buffer } : {}),
    });
  };

  const httpHandler = async (req: FastifyRequest, reply: import('fastify').FastifyReply) => {
    const res = (await relay.fetch(toRequest(req))) as Response;
    reply.code(res.status);
    res.headers.forEach((value, name) => {
      if (name !== 'set-cookie' && name !== 'content-length') reply.header(name, value);
    });
    const cookies = res.headers.getSetCookie();
    if (cookies.length > 0) reply.header('set-cookie', cookies);
    return reply.send(Buffer.from(await res.arrayBuffer()));
  };

  const pendingShim = new WeakMap<object, ShimSocket>();
  app.route({
    method: 'GET',
    url: '/*',
    preValidation: async (req, reply) => {
      if ((req.headers.upgrade ?? '').toLowerCase() !== 'websocket') return;
      const res = (await relay.fetch(toRequest(req))) as UpgradeResult;
      if (res.status !== 101 || !res.server) return reply.code(res.status).send('');
      pendingShim.set(req, res.server);
    },
    handler: httpHandler,
    wsHandler: (socket, req) => {
      const shim = pendingShim.get(req)!;
      shim.real = socket;
      for (const queued of shim.queue.splice(0)) socket.send(queued);
      if (shim.readyState === 3) socket.close();
      socket.on('message', (data: Buffer) => relay.webSocketMessage(shim, data.toString('utf8')));
      socket.on('close', (code: number) => {
        shim.readyState = 3;
        relay.webSocketClose(shim, code);
        accepted.delete(shim);
      });
    },
  });
  app.route({ method: ['POST', 'PUT', 'PATCH', 'DELETE'], url: '/*', handler: httpHandler });

  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    dropHub() {
      for (const ws of ctx.getWebSockets('hub')) (ws.real as { terminate?: () => void } | null)?.terminate?.();
    },
    hubConnections() {
      return ctx.getWebSockets('hub').filter((ws) => ws.readyState === 1).length;
    },
    async close() {
      for (const ws of accepted.keys()) (ws.real as { terminate?: () => void } | null)?.terminate?.();
      app.server.closeAllConnections();
      await app.close();
    },
  };
}
