// 2-PC 분리 동기화 — 허브 쪽 (설계: docs/03-two-pc-sync.md)
//
// 메인 계산대(MAIN_POS_ONLY, 4110): 관리자 PC 의 페어링 · 스냅샷 · 변경 받기/보내기 요청을 받는다(동기화 열쇠 필요).
// 관리자+DB(ADMIN_DB_ONLY, 4120): 메인을 찾아 연결하고, 2.5초마다 자기 변경을 보내고 메인 변경을 받는다.
//   관리자 웹이 메인 원본(회원 · 품절 · 근태)을 바꾸는 요청은 메인으로 넘겨 처리한다.
import dgram from 'node:dgram';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  DiscoveryBeaconSchema,
  LITE_NETWORK_DEFAULTS,
  canAccessAdminNav,
  serverText,
  type ServerTextKey,
  type UiLang,
} from '@poscraft-lite/core';
import {
  applyChanges,
  applySnapshot,
  buildSnapshot,
  clearPendingMedia,
  dropSyncTriggers,
  installSyncTriggers,
  latestChangeSeq,
  listPendingMedia,
  pendingChangeCount,
  pruneChanges,
  queuePendingMedia,
  readChanges,
  readSyncState,
  updateSyncState,
  type OpenedLiteDb,
  type StoreDomainService,
  type SyncApplyFailure,
  type SyncChange,
  type SyncSnapshot,
} from '@poscraft-lite/db';
import type { AdminUser } from './admin-auth.js';
import { reqText } from './request-lang.js';

export type InstallRole = 'ALL_IN_ONE' | 'MAIN_POS_ONLY' | 'ADMIN_DB_ONLY';

export const SYNC_TOKEN_HEADER = 'x-poscraft-sync-token';
export const SYNC_ACTOR_HEADER = 'x-poscraft-acting-employee';

/** 관리자 PC 의 관리자 웹이 메인 원본을 바꾸는 요청 — 메인으로 넘겨 처리한다 */
export const FORWARD_TO_MAIN_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/members',
  'POST /api/members/:id/adjust',
  'POST /api/members/:id/withdraw',
  'PATCH /api/catalog/products/:id/sold-out',
  'POST /api/catalog/sold-out/clear-all',
  'PATCH /api/catalog/option-groups/:groupId/items/:itemId/sold-out',
  'POST /api/attendance/clock',
]);

/** 관리자 PC 에서는 하지 않는 일 — 사장님앱 외부 접속은 메인 계산대에 붙는다 */
const MAIN_PC_ONLY_ON_ADMIN: ReadonlySet<string> = new Set([
  'PUT /api/external-access',
  'POST /api/external-access/relay/deploy',
  'POST /api/external-access/oauth/start',
  'POST /api/external-access/relay/account',
  'POST /api/external-access/pair-codes',
  'POST /api/external-access/devices/:deviceId/revoke',
]);

const SYNC_INTERVAL_MS = 2500;
const FETCH_TIMEOUT_MS = 8000;
/** 넘긴 요청의 고유 번호 — 메인이 같은 번호를 두 번 처리하지 않는다 */
export const FORWARD_ID_HEADER = 'x-poscraft-forward-id';
const FORWARD_ATTEMPTS = 3;
const FORWARD_RETRY_MS = 500;
const FORWARDED_KEEP_MS = 10 * 60 * 1000;
/** 처음 연결할 때 받는 전체 자료는 1년 치면 수십 MB 가 될 수 있다 */
const SNAPSHOT_TIMEOUT_MS = 5 * 60 * 1000;
const PAGE = 500;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
/** 다시 찾은 계산대가 진짜 우리 메인인지: 열쇠 자체는 보내지 않고, 열쇠 해시로 서명한 답을 받아 맞춰 본다 */
const helloProof = (tokenHash: string, nonce: string) => createHmac('sha256', tokenHash).update(nonce).digest('hex');
/** 업로드 파일 이름 (허브의 /api/media/upload 가 만드는 모양) */
const MEDIA_NAME = /^upload-[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp|gif|mp4|webm)$/i;
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** [메인 주소] 칸에 적은 값 → 주소 (포트가 없으면 메인 계산대 포트) */
const normalizeMainUrl = (input: string): string => {
  const raw = input.trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(raw) ? raw : `http://${raw}${/:\d+$/.test(raw) ? '' : `:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`}`;
};

const AuthSchema = z.object({ empNo: z.string().min(1), pin: z.string().min(4).max(12) });

export interface FoundMain {
  url: string;
  hubUid: string;
  storeName: string;
}

export interface TwoPcSyncContext {
  openedDb: OpenedLiteDb;
  domain: StoreDomainService;
  role: InstallRole;
  authenticatePin(empNo: string, pin: string): AdminUser;
  loadEmployee(employeeId: string): AdminUser | null;
  /** 넘겨 처리할 요청을 한 사람 (관리자 웹 · 계산대 세션) */
  resolveActor(req: FastifyRequest): { employeeId: string } | null;
  isMainPcRequest(req: FastifyRequest): boolean;
  hubUid(): string;
  /** 메인: 관리자 PC 원본 변경을 반영한 뒤 (설정 버전 올리기 · 기기 알림) */
  onAdminChangesApplied(tables: string[]): void;
  /** 관리자 PC: 메인 변경을 받은 뒤 */
  onMainChangesApplied?(tables: string[]): void;
  /** 관리자 PC 가 처음 연결할 때 기존 DB 를 남길 폴더 (메모리 DB 면 null) */
  backupDir(): string | null;
  /** 업로드한 사진 · 광고 파일 폴더 (관리자 PC 에서 올린 것을 메인으로 보낸다) */
  mediaDir(): string;
  /** 테스트용 */
  fetchImpl?: typeof fetch;
  syncIntervalMs?: number;
  forwardTimeoutMs?: number;
  discoverMains?(): Promise<FoundMain[]>;
}

export interface TwoPcSyncStatus {
  role: InstallRole;
  linked: boolean;
  side: 'MAIN' | 'ADMIN' | null;
  peerUrl: string | null;
  peerLabel: string | null;
  lastPeerAt: string | null;
  linkedAt: string | null;
  /** 관리자 PC: 지금 메인과 연결돼 있는지 */
  connected: boolean | null;
  lastError: string | null;
  /** 관리자 PC: 메인에 아직 못 보낸 변경 · 메인: 관리자 PC 가 아직 받지 않은 변경 */
  pending: number;
}

export interface TwoPcSyncController {
  /** 메인: 관리자 PC 가 넘긴 요청이면 그 요청을 한 사원 (넘길 수 있는 라우트만) */
  peerUser(req: FastifyRequest): AdminUser | null;
  status(lang: UiLang): TwoPcSyncStatus;
  start(): void;
  close(): void;
  /** 관리자 PC: 지금 한 번 주고받기 (테스트 · [지금 맞추기]) */
  syncNow(): Promise<void>;
  /** 사진 · 광고 파일을 올렸다 — 관리자 PC 면 메인으로 보낼 목록에 넣는다 */
  onMediaSaved(filename: string): void;
  /** 관리자 PC: 이 PC 에 없는 사진을 메인에서 받아 와 저장한다 (없거나 연결 안 됐으면 null) */
  fetchMissingMedia(filename: string): Promise<string | null>;
  /** 이 PC 가 연결된 관리자 PC 인지 */
  isLinkedAdmin(): boolean;
  /** 관리자 PC: 먼저 밀린 변경을 보낸 뒤 한 요청을 메인으로 넘기고, 그 결과로 답한다 (고유 번호 · 재시도 포함) */
  forwardAfterPush(req: FastifyRequest, reply: FastifyReply, method: string, url: string, body: unknown): Promise<FastifyReply>;
}

/** 같은 공유기의 메인 계산대 찾기 (태블릿과 같은 UDP 41234 비콘) */
export function probeMainHubs(timeoutMs = 1500): Promise<FoundMain[]> {
  return new Promise((resolve) => {
    const found = new Map<string, FoundMain>();
    const sock = dgram.createSocket('udp4');
    const finish = () => {
      try {
        sock.close();
      } catch {
        // 이미 닫힘
      }
      resolve([...found.values()]);
    };
    sock.on('message', (msg) => {
      try {
        const b = DiscoveryBeaconSchema.parse(JSON.parse(msg.toString('utf8')));
        found.set(b.hubUid, { url: b.mainPosUrl, hubUid: b.hubUid, storeName: b.storeName });
      } catch {
        // 다른 프로그램의 패킷
      }
    });
    sock.on('error', finish);
    sock.bind(0, () => {
      sock.setBroadcast(true);
      const probe = Buffer.from(LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC, 'utf8');
      const targets = new Set(['255.255.255.255', '127.0.0.1']);
      for (const entries of Object.values(os.networkInterfaces())) {
        for (const net of entries ?? []) {
          if (net.family !== 'IPv4' || net.internal) continue;
          const ip = net.address.split('.').map(Number);
          const mask = (net.netmask || '255.255.255.0').split('.').map(Number);
          targets.add(ip.map((o, i) => (o & mask[i]!) | (~mask[i]! & 255)).join('.'));
        }
      }
      for (const t of targets) sock.send(probe, LITE_NETWORK_DEFAULTS.DISCOVERY_UDP_PORT, t, () => {});
    });
    setTimeout(finish, timeoutMs);
  });
}

class SyncHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: { code?: string; message?: string } | null,
  ) {
    super(body?.message ?? `HTTP ${status}`);
  }
}

export function registerTwoPcSync(app: FastifyInstance, ctx: TwoPcSyncContext): TwoPcSyncController {
  const sqlite = ctx.openedDb.sqlite;
  const doFetch = ctx.fetchImpl ?? fetch;
  const forwardTimeoutMs = ctx.forwardTimeoutMs ?? FETCH_TIMEOUT_MS;
  const isMain = ctx.role === 'MAIN_POS_ONLY';
  const isAdmin = ctx.role === 'ADMIN_DB_ONLY';

  const linkedAs = (side: 'MAIN' | 'ADMIN') => {
    const st = readSyncState(sqlite);
    return st.linked && st.side === side ? st : null;
  };

  const errorReply = (reply: FastifyReply, req: FastifyRequest, status: number, code: string, key: ServerTextKey, vars?: Record<string, string>) =>
    reply.code(status).send({ code, message: reqText(req, key, vars) });

  // ================================================================ 메인 계산대 쪽
  /** 관리자 PC 의 동기화 열쇠가 맞는지 (맞으면 마지막 연결 시각을 적는다) */
  const peerTokenOk = (req: FastifyRequest): boolean => {
    if (!isMain) return false;
    const st = linkedAs('MAIN');
    const header = req.headers[SYNC_TOKEN_HEADER];
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const token = (typeof header === 'string' ? header : bearer)?.trim();
    if (!st?.tokenHash || !token || !sameHash(sha256(token), st.tokenHash)) return false;
    updateSyncState(sqlite, { lastPeerAt: new Date().toISOString() });
    return true;
  };

  const requirePeer = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!isMain) {
      void errorReply(reply, req, 409, 'SYNC_NOT_MAIN', 'sync.notMain');
      return false;
    }
    if (!peerTokenOk(req)) {
      void errorReply(reply, req, 401, 'SYNC_BAD_TOKEN', 'sync.badToken');
      return false;
    }
    return true;
  };

  const requireSettingsPin = (req: FastifyRequest, reply: FastifyReply, auth: z.infer<typeof AuthSchema>): AdminUser | null => {
    const emp = ctx.authenticatePin(auth.empNo, auth.pin);
    if (!canAccessAdminNav(emp, 'settings')) {
      void errorReply(reply, req, 403, 'FORBIDDEN', 'sync.settingsAuthority');
      return null;
    }
    return emp;
  };

  app.post('/api/sync/pair', async (req, reply) => {
    if (!isMain) return errorReply(reply, req, 409, 'SYNC_NOT_MAIN', 'sync.notMain');
    const body = AuthSchema.extend({ label: z.string().max(80).optional() }).parse(req.body);
    const emp = requireSettingsPin(req, reply, body);
    if (!emp) return reply;
    const token = randomBytes(32).toString('base64url');
    const label = body.label?.trim() || req.ip;
    const now = new Date().toISOString();
    sqlite.transaction(() => {
      updateSyncState(sqlite, {
        side: 'MAIN',
        linked: true,
        tokenHash: sha256(token),
        token: null,
        peerUrl: null,
        peerLabel: label,
        cursor: 0,
        peerAppliedSeq: 0,
        lastPeerAt: now,
        linkedAt: now,
      });
      pruneChanges(sqlite, latestChangeSeq(sqlite));
      installSyncTriggers(sqlite, 'MAIN');
      ctx.domain.recordAudit({
        category: 'SETTINGS',
        actionCode: 'SYNC_PAIRED',
        actorName: emp.name,
        source: 'WEB',
        summary: serverText('audit.syncPaired', ctx.domain.dataLang(), { label, actor: `${emp.name}(${emp.empNo})` }),
      });
    })();
    return { token, hubUid: ctx.hubUid(), storeName: ctx.domain.getSettings().storeName };
  });

  app.get('/api/sync/snapshot', async (req, reply) => {
    if (!requirePeer(req, reply)) return reply;
    return buildSnapshot(sqlite);
  });

  app.get('/api/sync/changes', async (req, reply) => {
    if (!requirePeer(req, reply)) return reply;
    const q = z.object({ after: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(2000).default(PAGE) }).parse(req.query);
    const st = readSyncState(sqlite);
    // 순번이 맞지 않으면(어느 쪽이든 DB 를 예전 백업으로 되돌림) 그 사이 변경을 잃는다 — 관리자 PC 가 전체를 다시 받게 한다
    if (q.after < st.cursor || q.after > latestChangeSeq(sqlite)) {
      return reply.code(409).send({ code: 'SYNC_RESYNC', message: reqText(req, 'sync.resync') });
    }
    // 관리자 PC 가 after 까지 받았다고 알려 왔다 — 그 앞의 기록은 지운다
    if (q.after > st.cursor) {
      updateSyncState(sqlite, { cursor: q.after });
      pruneChanges(sqlite, q.after);
    }
    return readChanges(sqlite, q.after, q.limit);
  });

  const ChangeSchema = z.object({
    seq: z.number().int(),
    tbl: z.string(),
    pk: z.string(),
    op: z.enum(['U', 'D']),
    row: z.record(z.string(), z.unknown()).nullable(),
  });

  app.post('/api/sync/push', async (req, reply) => {
    if (!requirePeer(req, reply)) return reply;
    const body = z.object({ changes: z.array(ChangeSchema).max(5000), latest: z.number().int().min(0).optional() }).parse(req.body);
    const st = readSyncState(sqlite);
    // 관리자 PC 의 순번이 예전으로 돌아갔으면(DB 복원) 기억한 순번을 버린다 — 행의 지금 내용을 덮어쓰는 것이라 다시 받아도 안전하다
    const appliedSeq = body.latest !== undefined && body.latest < st.peerAppliedSeq ? 0 : st.peerAppliedSeq;
    const fresh = body.changes.filter((c) => c.seq > appliedSeq) as SyncChange[];
    const maxSeq = body.changes.reduce((m, c) => Math.max(m, c.seq), appliedSeq);
    const result = applyChanges(sqlite, 'ADMIN', fresh, () => updateSyncState(sqlite, { peerAppliedSeq: maxSeq }));
    if (result.applied > 0) ctx.onAdminChangesApplied(result.tables);
    return { appliedSeq: maxSeq, applied: result.applied, failed: result.failed };
  });

  // 관리자 PC 에서 올린 사진 · 광고 파일
  // 광고 동영상(최대 50MB)도 base64 로 오므로 이 경로만 본문 한도를 늘린다
  app.post('/api/sync/media', { bodyLimit: 72 * 1024 * 1024 }, async (req, reply) => {
    if (!requirePeer(req, reply)) return reply;
    const body = z.object({ filename: z.string().regex(MEDIA_NAME), dataBase64: z.string().min(8) }).parse(req.body);
    const dir = ctx.mediaDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, path.basename(body.filename)), Buffer.from(body.dataBase64, 'base64'));
    return { ok: true };
  });

  // 다시 찾은 관리자 PC 가 "진짜 우리 메인인지" 확인하는 인사 (열쇠를 아는 메인만 맞는 답을 낸다)
  app.get('/api/sync/hello', async (req, reply) => {
    const q = z.object({ nonce: z.string().min(16).max(128) }).parse(req.query);
    const st = linkedAs('MAIN');
    if (!isMain || !st?.tokenHash) return errorReply(reply, req, 409, 'SYNC_NOT_MAIN', 'sync.notMain');
    return { proof: helloProof(st.tokenHash, q.nonce) };
  });

  app.post('/api/sync/unlink', async (req, reply) => {
    if (!isMain) return errorReply(reply, req, 409, 'SYNC_NOT_MAIN', 'sync.notMain');
    if (!ctx.isMainPcRequest(req)) return errorReply(reply, req, 403, 'MAIN_PC_ONLY', 'sync.unlinkMainPcOnly');
    const emp = requireSettingsPin(req, reply, AuthSchema.parse(req.body));
    if (!emp) return reply;
    sqlite.transaction(() => {
      dropSyncTriggers(sqlite);
      updateSyncState(sqlite, { linked: false, side: null, tokenHash: null, token: null });
      pruneChanges(sqlite, latestChangeSeq(sqlite));
      ctx.domain.recordAudit({
        category: 'SETTINGS',
        actionCode: 'SYNC_UNLINKED',
        actorName: emp.name,
        source: 'WEB',
        summary: serverText('audit.syncUnlinked', ctx.domain.dataLang(), { actor: `${emp.name}(${emp.empNo})` }),
      });
    })();
    return status('ko');
  });

  const peerUser: TwoPcSyncController['peerUser'] = (req) => {
    if (!isMain) return null;
    const route = `${req.method} ${req.routeOptions.url ?? ''}`;
    if (!FORWARD_TO_MAIN_ROUTES.has(route) || req.headers[SYNC_TOKEN_HEADER] === undefined) return null;
    if (!peerTokenOk(req)) return null;
    const actor = req.headers[SYNC_ACTOR_HEADER];
    return typeof actor === 'string' && actor ? ctx.loadEmployee(actor) : null;
  };

  // ================================================================ 관리자 PC 쪽
  const live = { connected: null as boolean | null, lastError: null as string | null, failures: 0 };
  const describeFailures = (where: string, failed: SyncApplyFailure[] | undefined) =>
    failed && failed.length > 0 ? `${where}: ${failed.length} · ${failed.slice(0, 3).map((f) => `${f.tbl}/${f.pk} ${f.error}`).join(' | ')}` : null;

  const mainCall = async <T>(
    st: { peerUrl: string | null; token: string | null },
    method: 'GET' | 'POST',
    route: string,
    body?: unknown,
    timeoutMs = FETCH_TIMEOUT_MS,
  ): Promise<T> => {
    const res = await doFetch(`${st.peerUrl}${route}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(st.token ? { [SYNC_TOKEN_HEADER]: st.token } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed = (await res.json().catch(() => null)) as T & { code?: string; message?: string };
    if (!res.ok) throw new SyncHttpError(res.status, parsed);
    return parsed;
  };

  /** 메인으로 보내기: 변경 기록, 그다음 올린 사진. 반영 못 한 건이 있으면 그 설명을 돌려준다 */
  const pushLocal = async (st: ReturnType<typeof readSyncState>): Promise<string | null> => {
    let problem: string | null = null;
    for (;;) {
      const page = readChanges(sqlite, 0, PAGE);
      if (page.lastSeq === 0) break;
      const r = await mainCall<{ failed?: SyncApplyFailure[] }>(st, 'POST', '/api/sync/push', { changes: page.changes, latest: latestChangeSeq(sqlite) });
      problem = describeFailures('→ main', r.failed) ?? problem;
      pruneChanges(sqlite, page.lastSeq);
      if (!page.more) break;
    }
    for (const filename of listPendingMedia(sqlite)) {
      const file = path.join(ctx.mediaDir(), filename);
      if (existsSync(file)) {
        await mainCall(st, 'POST', '/api/sync/media', { filename, dataBase64: readFileSync(file).toString('base64') }, 60_000);
      }
      clearPendingMedia(sqlite, filename);
    }
    return problem;
  };

  /** 메인이 순번이 맞지 않는다고 하면(DB 복원) 전체를 다시 받는다 — 이 PC 의 못 보낸 변경이 없을 때만 */
  const resnapshot = async (st: ReturnType<typeof readSyncState>) => {
    if (pendingChangeCount(sqlite) > 0) throw new Error(serverText('sync.resync', 'ko'));
    const snap = await mainCall<SyncSnapshot>(st, 'GET', '/api/sync/snapshot', undefined, SNAPSHOT_TIMEOUT_MS);
    sqlite.transaction(() => {
      applySnapshot(sqlite, snap);
      updateSyncState(sqlite, { cursor: snap.seq });
      installSyncTriggers(sqlite, 'ADMIN');
    })();
    ctx.onMainChangesApplied?.(Object.keys(snap.tables));
  };

  /** 메인에서 받기. 반영 못 한 건이 있으면 그 설명을 돌려준다 */
  const pullMain = async (st: ReturnType<typeof readSyncState>): Promise<string | null> => {
    let cursor = st.cursor;
    let problem: string | null = null;
    for (;;) {
      let page: { changes: SyncChange[]; lastSeq: number; more: boolean };
      try {
        page = await mainCall(st, 'GET', `/api/sync/changes?after=${cursor}&limit=${PAGE}`);
      } catch (err) {
        if (err instanceof SyncHttpError && err.body?.code === 'SYNC_RESYNC') {
          await resnapshot(st);
          return problem;
        }
        throw err;
      }
      const next = page.lastSeq;
      const result = applyChanges(sqlite, 'MAIN', page.changes, () => updateSyncState(sqlite, { cursor: next }));
      if (result.applied > 0) ctx.onMainChangesApplied?.(result.tables);
      problem = describeFailures('← main', result.failed) ?? problem;
      // 새로 받은 게 있으면 한 번 더 묻는다 — 메인은 그 요청(after)으로 "여기까지 받았다"를 알고 기록을 지운다
      const progressed = next > cursor;
      cursor = next;
      if (!page.more && !progressed) return problem;
    }
  };

  /** 그 주소의 계산대가 열쇠를 아는 우리 메인인지 — 열쇠 자체는 보내지 않고, 열쇠 해시로 서명한 답을 받아 맞춰 본다 */
  const isOurMainAt = async (url: string, token: string): Promise<boolean> => {
    const nonce = randomBytes(24).toString('base64url');
    const r = await mainCall<{ proof?: string }>({ peerUrl: url, token: null }, 'GET', `/api/sync/hello?nonce=${nonce}`).catch(() => null);
    const want = helloProof(sha256(token), nonce);
    return Boolean(r?.proof && r.proof.length === want.length && sameHash(r.proof, want));
  };

  /** 메인 주소가 바뀌었으면(공유기 교체 등) 같은 매장 ID 의 계산대를 다시 찾는다 */
  const rediscover = async () => {
    const st = readSyncState(sqlite);
    if (!st.peerHubUid || !st.token) return;
    const found = await (ctx.discoverMains ?? probeMainHubs)();
    for (const cand of found.filter((f) => f.hubUid === st.peerHubUid && f.url !== st.peerUrl)) {
      // 같은 매장 ID 를 내세우는 아무 기기에나 열쇠를 보내지 않는다 — 열쇠를 아는지 먼저 확인한다
      if (await isOurMainAt(cand.url, st.token)) {
        updateSyncState(sqlite, { peerUrl: cand.url });
        return;
      }
    }
  };

  let syncing: Promise<void> | null = null;
  const syncOnce = async () => {
    const st = linkedAs('ADMIN');
    if (!st?.token || !st.peerUrl) return;
    // 보내기가 막혀도 받기는 한다 (한쪽 문제로 매출 자료까지 멈추지 않게)
    const problems: string[] = [];
    let rejected = false;
    let networkDown = false;
    for (const step of [() => pushLocal(st), () => pullMain(st)]) {
      try {
        const problem = await step();
        if (problem) problems.push(problem);
      } catch (err) {
        // 메인이 거절(열쇠 해제 등) = 끊김이지만 주소 문제는 아니다 · 닿지 않음 = 주소가 바뀌었을 수 있다
        if (err instanceof SyncHttpError) rejected = true;
        else networkDown = true;
        problems.push(err instanceof Error ? err.message : String(err));
      }
    }
    live.connected = !rejected && !networkDown;
    live.lastError = problems.length > 0 ? problems.join(' / ') : null;
    if (live.connected) {
      live.failures = 0;
      updateSyncState(sqlite, { lastPeerAt: new Date().toISOString() });
    } else if (networkDown) {
      // 메인에 닿지 않을 때만 주소가 바뀌었는지 다시 찾는다 (메인이 거절한 경우는 아니다)
      live.failures += 1;
      if (live.failures % 3 === 0) await rediscover().catch(() => {});
    }
  };
  const syncNow = async () => {
    if (!syncing) syncing = syncOnce().finally(() => (syncing = null));
    await syncing;
  };
  /** 지금 도는 주고받기가 있으면 끝난 뒤 한 번 더 (방금 메인에서 바뀐 것을 확실히 받게) */
  const syncAfterForward = async () => {
    if (syncing) await syncing.catch(() => {});
    await syncNow();
  };

  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  const schedule = () => {
    if (closed || !isAdmin) return;
    timer = setTimeout(() => {
      void syncNow().finally(schedule);
    }, ctx.syncIntervalMs ?? SYNC_INTERVAL_MS);
  };

  app.post('/api/sync/discover', async (req, reply) => {
    if (!isAdmin) return errorReply(reply, req, 409, 'SYNC_NOT_ADMIN', 'sync.notAdmin');
    return { found: await (ctx.discoverMains ?? probeMainHubs)() };
  });

  app.post('/api/sync/connect', async (req, reply) => {
    if (!isAdmin) return errorReply(reply, req, 409, 'SYNC_NOT_ADMIN', 'sync.notAdmin');
    const body = AuthSchema.extend({ mainUrl: z.string().min(4).max(200) }).parse(req.body);
    const mainUrl = normalizeMainUrl(body.mainUrl);
    const failed = (reason: string) =>
      errorReply(reply, req, 502, 'SYNC_CONNECT_FAILED', 'sync.connectFailed', { url: mainUrl, reason });
    let paired: { token: string; hubUid: string; storeName: string };
    let snap: SyncSnapshot;
    try {
      paired = await mainCall(
        { peerUrl: mainUrl, token: null },
        'POST',
        '/api/sync/pair',
        { empNo: body.empNo, pin: body.pin, label: os.hostname() },
      );
      snap = await mainCall({ peerUrl: mainUrl, token: paired.token }, 'GET', '/api/sync/snapshot', undefined, SNAPSHOT_TIMEOUT_MS);
    } catch (err) {
      // 상대가 통합 설치(또는 다른 관리자 PC)면 연결할 수 없다 — 어느 PC 를 어떻게 바꿔야 하는지 알려 준다
      if (err instanceof SyncHttpError && err.body?.code === 'SYNC_NOT_MAIN') {
        return errorReply(reply, req, 409, 'SYNC_TARGET_NOT_MAIN', 'sync.targetNotMain', { url: mainUrl });
      }
      if (err instanceof SyncHttpError && err.body?.code) {
        // PIN 이 틀렸거나 권한이 없으면 메인이 준 말을 그대로 보여 준다
        return reply.code(err.status === 401 || err.status === 403 || err.status === 429 ? err.status : 502).send(err.body);
      }
      return failed(err instanceof Error ? err.message : String(err));
    }
    // 처음 연결: 이 PC 의 기존 DB 를 남기고, 동기화 대상 테이블을 메인 내용으로 바꾼다
    const dir = ctx.backupDir();
    if (dir) {
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
      // 임시 이름에 끝까지 쓴 뒤에만 정식 이름을 붙인다 (반쯤 쓴 백업이 정상 백업 이름으로 남지 않게)
      const backupFile = path.join(dir, `before-2pc-link-${stamp}.sqlite`);
      const pendingFile = `${backupFile}.pending`;
      try {
        await sqlite.backup(pendingFile);
        renameSync(pendingFile, backupFile);
      } catch (error) {
        try {
          rmSync(pendingFile, { force: true });
        } catch {
          // 임시 파일을 못 지워도 원래 오류를 알린다
        }
        throw error;
      }
    }
    const now = new Date().toISOString();
    sqlite.transaction(() => {
      applySnapshot(sqlite, snap);
      updateSyncState(sqlite, {
        side: 'ADMIN',
        linked: true,
        token: paired.token,
        tokenHash: null,
        peerUrl: mainUrl,
        peerHubUid: paired.hubUid,
        peerLabel: paired.storeName,
        cursor: snap.seq,
        peerAppliedSeq: 0,
        lastPeerAt: now,
        linkedAt: now,
      });
      installSyncTriggers(sqlite, 'ADMIN');
    })();
    live.connected = true;
    live.lastError = null;
    ctx.onMainChangesApplied?.(Object.keys(snap.tables));
    if (!timer) schedule();
    return status(req.uiLang);
  });

  // 메인 주소만 바꾸기 (VPN 주소 · 메인 PC IP 가 바뀜 등) — 다시 페어링하지 않고, 새 주소의 계산대가 열쇠를 아는지 확인한 뒤에만 바꾼다.
  // 못 보낸 변경은 지우지 않고 새 주소로 이어 보낸다. 확인에 실패하면 아무것도 바꾸지 않는다.
  app.post('/api/sync/peer-url', async (req, reply) => {
    if (!isAdmin) return errorReply(reply, req, 409, 'SYNC_NOT_ADMIN', 'sync.notAdmin');
    const body = z.object({ mainUrl: z.string().min(4).max(200) }).parse(req.body);
    const st = linkedAs('ADMIN');
    if (!st?.token) return errorReply(reply, req, 409, 'SYNC_NOT_LINKED', 'sync.notLinked');
    const mainUrl = normalizeMainUrl(body.mainUrl);
    if (!(await isOurMainAt(mainUrl, st.token))) return errorReply(reply, req, 502, 'SYNC_PEER_CHECK_FAILED', 'sync.peerCheckFailed', { url: mainUrl });
    updateSyncState(sqlite, { peerUrl: mainUrl });
    live.failures = 0;
    // 지금 도는 주고받기(옛 주소)가 끝난 뒤 새 주소로 한 번 — 화면이 바로 연결됨 · 남은 변경 수를 보이게
    await syncAfterForward().catch(() => {});
    return status(req.uiLang);
  });

  app.post('/api/sync/disconnect', async (req, reply) => {
    if (!isAdmin) return errorReply(reply, req, 409, 'SYNC_NOT_ADMIN', 'sync.notAdmin');
    sqlite.transaction(() => {
      dropSyncTriggers(sqlite);
      updateSyncState(sqlite, { linked: false, side: null, token: null });
      pruneChanges(sqlite, latestChangeSeq(sqlite));
    })();
    live.connected = null;
    live.lastError = null;
    return status(req.uiLang);
  });

  app.post('/api/sync/now', async (req, reply) => {
    if (!isAdmin) return errorReply(reply, req, 409, 'SYNC_NOT_ADMIN', 'sync.notAdmin');
    await syncNow();
    return status(req.uiLang);
  });

  /**
   * 메인으로 한 요청을 넘긴다. 요청마다 고유 번호를 붙이고, 응답이 안 오면(시간 초과 · 연결 끊김) 같은 번호로 다시 보낸다.
   * 메인은 같은 번호면 처음 결과를 그대로 돌려주므로(아래 메인 쪽 훅) 회원 포인트 조정 같은 일이 두 번 들어가지 않는다.
   */
  const forwardToMain = async (
    req: FastifyRequest,
    method: string,
    url: string,
    body: unknown,
  ): Promise<{ status: number; type: string; text: string } | { error: 'OFFLINE' | 'UNCERTAIN' }> => {
    const st = linkedAs('ADMIN');
    if (!st?.token || !st.peerUrl) return { error: 'OFFLINE' };
    const actor = ctx.resolveActor(req);
    const forwardId = randomBytes(16).toString('hex');
    let timedOut = false;
    for (let attempt = 0; attempt < FORWARD_ATTEMPTS; attempt += 1) {
      try {
        const res = await doFetch(`${st.peerUrl}${url}`, {
          method,
          headers: {
            'content-type': 'application/json',
            'accept-language': req.uiLang,
            [SYNC_TOKEN_HEADER]: st.token,
            [FORWARD_ID_HEADER]: forwardId,
            ...(actor ? { [SYNC_ACTOR_HEADER]: actor.employeeId } : {}),
          },
          ...(method !== 'GET' && body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(forwardTimeoutMs),
        });
        const text = await res.text();
        // 바뀐 내용이 이 PC 에도 바로 보이게 곧장 한 번 받는다
        if (res.ok) await syncAfterForward().catch(() => {});
        return { status: res.status, type: res.headers.get('content-type') ?? 'application/json', text };
      } catch (err) {
        const name = (err as { name?: string })?.name;
        if (name === 'TimeoutError' || name === 'AbortError') timedOut = true;
        if (attempt < FORWARD_ATTEMPTS - 1) await new Promise((r) => setTimeout(r, FORWARD_RETRY_MS * (attempt + 1)));
      }
    }
    // 한 번이라도 시간 초과였으면 메인이 처리했을 수도 있다 — "꺼져 있음"과 구분해 알려 준다
    return { error: timedOut ? 'UNCERTAIN' : 'OFFLINE' };
  };

  const sendForwardResult = (reply: FastifyReply, req: FastifyRequest, r: Awaited<ReturnType<typeof forwardToMain>>) =>
    'error' in r
      ? r.error === 'UNCERTAIN'
        ? errorReply(reply, req, 504, 'SYNC_FORWARD_UNCERTAIN', 'sync.forwardUncertain')
        : errorReply(reply, req, 503, 'SYNC_MAIN_OFFLINE', 'sync.mainOffline')
      : reply.code(r.status).type(r.type).send(r.text);

  // 관리자 웹이 메인 원본을 바꾸는 요청은 메인으로 넘긴다 (이 PC 에서의 로그인 · 권한 확인은 이미 끝났다)
  app.addHook('preHandler', async (req, reply) => {
    if (!isAdmin) return;
    const route = `${req.method} ${req.routeOptions.url ?? ''}`;
    if (!FORWARD_TO_MAIN_ROUTES.has(route) && !MAIN_PC_ONLY_ON_ADMIN.has(route)) return;
    const st = linkedAs('ADMIN');
    if (!st?.token || !st.peerUrl) return;
    if (MAIN_PC_ONLY_ON_ADMIN.has(route)) return errorReply(reply, req, 409, 'SYNC_MAIN_PC_ONLY', 'sync.mainPcOnly');
    return sendForwardResult(reply, req, await forwardToMain(req, req.method, req.url, req.body));
  });

  // 메인: 관리자 PC 가 넘긴 요청의 고유 번호를 기억했다가, 같은 번호가 다시 오면(응답을 못 받아 다시 보낸 것) 처음 결과를 돌려준다
  const forwardedResults = new Map<string, { at: number; done: Promise<void>; finish: () => void; status?: number; type?: string; body?: string }>();
  const FORWARDED_KEY = Symbol('forwardedId');
  app.addHook('preHandler', async (req, reply) => {
    if (!isMain) return;
    const id = req.headers[FORWARD_ID_HEADER];
    if (typeof id !== 'string' || !id || !FORWARD_TO_MAIN_ROUTES.has(`${req.method} ${req.routeOptions.url ?? ''}`)) return;
    if (!peerTokenOk(req)) return;
    const now = Date.now();
    for (const [k, v] of forwardedResults) if (now - v.at > FORWARDED_KEEP_MS) forwardedResults.delete(k);
    const seen = forwardedResults.get(id);
    if (seen) {
      await seen.done;
      if (seen.status !== undefined) return reply.code(seen.status).type(seen.type ?? 'application/json').send(seen.body ?? '');
      return; // 처음 것이 결과 없이 끝났다(서버 오류) — 다시 처리한다
    }
    let finish = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    forwardedResults.set(id, { at: now, done, finish });
    (req as unknown as Record<symbol, string>)[FORWARDED_KEY] = id;
  });
  app.addHook('onSend', async (req, reply, payload) => {
    const id = (req as unknown as Record<symbol, string | undefined>)[FORWARDED_KEY];
    const entry = id ? forwardedResults.get(id) : undefined;
    if (!id || !entry) return payload;
    if (reply.statusCode < 500) {
      entry.status = reply.statusCode;
      entry.type = String(reply.getHeader('content-type') ?? 'application/json');
      entry.body = typeof payload === 'string' ? payload : Buffer.isBuffer(payload) ? payload.toString('utf8') : '';
    } else {
      forwardedResults.delete(id);
    }
    entry.finish();
    return payload;
  });

  // ================================================================ 공통
  const status = (lang: UiLang): TwoPcSyncStatus => {
    const st = readSyncState(sqlite);
    void lang;
    return {
      role: ctx.role,
      linked: st.linked,
      side: st.side,
      peerUrl: st.peerUrl,
      peerLabel: st.peerLabel,
      lastPeerAt: st.lastPeerAt,
      linkedAt: st.linkedAt,
      connected: st.linked && st.side === 'ADMIN' ? live.connected : null,
      lastError: st.linked && st.side === 'ADMIN' ? live.lastError : null,
      pending: !st.linked ? 0 : st.side === 'ADMIN' ? pendingChangeCount(sqlite) : pendingChangeCount(sqlite, st.cursor),
    };
  };

  app.get('/api/sync/status', async (req) => status(req.uiLang));

  return {
    peerUser,
    status,
    start() {
      // 연결된 채로 다시 켜졌으면 트리거를 다시 깔고(프로그램 업데이트로 테이블 열이 바뀌었을 수 있다) 주고받기를 이어 간다
      const st = readSyncState(sqlite);
      if (st.linked && st.side && ((st.side === 'MAIN' && isMain) || (st.side === 'ADMIN' && isAdmin))) installSyncTriggers(sqlite, st.side);
      if (isAdmin && !timer) schedule();
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    syncNow,
    isLinkedAdmin: () => isAdmin && Boolean(linkedAs('ADMIN')),
    async forwardAfterPush(req, reply, method, url, body) {
      // 새로 만든 상품처럼 메인이 아직 모르는 행이면 먼저 보내야 메인에서 처리할 수 있다
      await syncNow().catch(() => {});
      return sendForwardResult(reply, req, await forwardToMain(req, method, url, body));
    },
    onMediaSaved(filename) {
      if (linkedAs('ADMIN') && MEDIA_NAME.test(filename)) queuePendingMedia(sqlite, filename);
    },
    async fetchMissingMedia(filename) {
      const st = linkedAs('ADMIN');
      if (!st?.peerUrl || path.basename(filename) !== filename) return null;
      try {
        const res = await doFetch(`${st.peerUrl}/media/${encodeURIComponent(filename)}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (!res.ok) return null;
        const dir = ctx.mediaDir();
        mkdirSync(dir, { recursive: true });
        const file = path.join(dir, filename);
        writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        return file;
      } catch {
        return null;
      }
    },
  };
}
