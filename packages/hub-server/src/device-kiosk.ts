// 기기별 키오스크 잠금 원격 제어 (키오스크 3단계): 관리자 웹 · 사장님앱에서 태블릿 하나를 골라 잠그기 · 풀기 · 기기 소유자 해제.
// ADB 없이 앱끼리 한다 — 태블릿은 하트비트로 지금 잠금 상태를 알리고, 허브는 명령을 쌓아 두고 WebSocket 으로 그 기기만 깨운다.
// 깨어난 기기가 하트비트 응답으로 명령을 받아 실행하고, 다음 하트비트로 결과(kioskAck)를 돌려준다.
// 실시간 방송에는 "어느 기기를 깨울지"만 싣는다 — 명령 내용은 하트비트(HTTP) 응답으로만 간다.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { canAccessAdminNav } from '@poscraft-lite/core';
import { reqText } from './request-lang.js';

/** update = 계산대의 새 APK 로 지금 업데이트 (앱 업데이트 — 잠금 상태와 상관없이 된다) */
export const KIOSK_ACTIONS = ['lock', 'unlock', 'releaseDeviceOwner', 'update'] as const;
export type KioskAction = (typeof KIOSK_ACTIONS)[number];

export const DeviceKioskStatusSchema = z.object({
  available: z.boolean(),
  isDeviceOwner: z.boolean(),
  locked: z.boolean(),
  wantsLock: z.boolean(),
});
export type DeviceKioskStatus = z.infer<typeof DeviceKioskStatusSchema>;

export const KioskAckSchema = z.object({
  commandId: z.string().min(1).max(64),
  ok: z.boolean(),
  error: z.string().max(200).optional(),
});

/** 쌓아 둔 명령을 기기가 이 시간 안에 받아 가지 않으면 버린다 (꺼진 기기에 몇 시간 뒤 갑자기 풀리는 일이 없게) */
export const KIOSK_COMMAND_TTL_MS = 3 * 60 * 1000;

export interface KioskDeviceRow {
  deviceId: string;
  label: string;
  deviceKind: string;
  ipAddress: string | null;
  kdsRole: string | null;
  tableId: string | null;
  lastSeenAt: string;
  /** 기기가 알린 앱 버전 */
  appVersion?: string | null;
}

export interface DeviceKioskContext {
  broadcast(ev: { type: string; payload?: unknown }): void;
  listDevices(): KioskDeviceRow[];
  /** 기기 기록 지우기 (오래된 · 바뀐 기기) */
  deleteDevice(deviceId: string): boolean;
  authenticatePin: (empNo: string, pin: string) => { employeeId: string; name: string; empNo: string };
  loadEmployee: (employeeId: string) => { isAdmin: boolean; menuPermissions: string[] } | null;
  /** 요청한 사원 (관리자 웹 세션 · 사장님앱 세션) — 보호 훅을 통과한 라우트라 늘 있다 */
  actorOf: (req: FastifyRequest) => { name: string; isAdmin: boolean; menuPermissions: string[] } | null;
  now?: () => number;
}

interface PendingCommand {
  commandId: string;
  action: KioskAction;
  issuedAt: number;
  by: string;
}

export interface KioskResult {
  commandId: string;
  action: KioskAction;
  ok: boolean;
  error: string | null;
  at: string;
}

export interface DeviceKioskRowDto extends KioskDeviceRow {
  /** 앱이 알려 온 잠금 상태 (예전 앱 · 브라우저면 null 또는 available=false) */
  kiosk: DeviceKioskStatus | null;
  kioskReportedAt: string | null;
  pending: { commandId: string; action: KioskAction; issuedAt: string; by: string } | null;
  lastResult: KioskResult | null;
}

const AuthSchema = z.object({ empNo: z.string().trim().min(1).max(20), pin: z.string().min(4).max(32) });
const CommandBodySchema = z.object({ action: z.enum(KIOSK_ACTIONS), auth: AuthSchema.optional() });

export interface DeviceKioskController {
  /** 하트비트를 받을 때: 상태 · 결과를 기록하고, 이 기기에 쌓인 명령이 있으면 돌려준다 */
  onHeartbeat(
    deviceId: string,
    kiosk: DeviceKioskStatus | undefined,
    ack: z.infer<typeof KioskAckSchema> | undefined,
  ): { commandId: string; action: KioskAction } | null;
}

export function registerDeviceKiosk(app: FastifyInstance, ctx: DeviceKioskContext): DeviceKioskController {
  const now = ctx.now ?? Date.now;
  const states = new Map<string, { status: DeviceKioskStatus; reportedAt: number }>();
  const pending = new Map<string, PendingCommand>();
  const results = new Map<string, KioskResult>();

  const expire = () => {
    for (const [deviceId, cmd] of pending) {
      if (now() - cmd.issuedAt > KIOSK_COMMAND_TTL_MS) {
        pending.delete(deviceId);
        results.set(deviceId, { commandId: cmd.commandId, action: cmd.action, ok: false, error: 'EXPIRED', at: new Date(now()).toISOString() });
      }
    }
  };

  const list = (): DeviceKioskRowDto[] => {
    expire();
    return ctx.listDevices().map((d) => {
      const st = states.get(d.deviceId);
      const p = pending.get(d.deviceId);
      return {
        ...d,
        kiosk: st?.status ?? null,
        kioskReportedAt: st ? new Date(st.reportedAt).toISOString() : null,
        pending: p ? { commandId: p.commandId, action: p.action, issuedAt: new Date(p.issuedAt).toISOString(), by: p.by } : null,
        lastResult: results.get(d.deviceId) ?? null,
      };
    });
  };

  /** 기기 명령(잠그기 · 풀기 · 기기 소유자 해제 · 업데이트)은 매장주(점주)로 로그인한 세션만 (2026-11-30 사용자 결정: PIN 을 다시 받지 않는다) */
  const checkOwner = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (ctx.actorOf(req)?.isAdmin) return true;
    void reply.code(403).send({ code: 'OWNER_ONLY', message: reqText(req, 'auth.deviceOwnerOnly') });
    return false;
  };

  const issue = (req: FastifyRequest, reply: FastifyReply, by: string) => {
    const { deviceId } = req.params as { deviceId: string };
    const body = CommandBodySchema.parse(req.body ?? {});
    const device = ctx.listDevices().find((d) => d.deviceId === deviceId);
    if (!device) return reply.code(404).send({ code: 'DEVICE_NOT_FOUND', message: reqText(req, 'kiosk.deviceNotFound') });
    const st = states.get(deviceId)?.status;
    // 잠금 명령은 키오스크 기능이 있는 앱만, 업데이트는 새 앱이 켜져 있으면(상태를 알렸으면) 된다
    if (body.action === 'update' ? !st : !st?.available) {
      return reply.code(409).send({ code: 'KIOSK_NOT_AVAILABLE', message: reqText(req, 'kiosk.notAvailable') });
    }
    if (!checkOwner(req, reply)) return reply;
    const cmd: PendingCommand = { commandId: randomUUID(), action: body.action, issuedAt: now(), by };
    // 새 명령이 앞 명령을 대신한다 (잠그기 → 곧바로 풀기 처럼 마음을 바꾼 경우 마지막 것만)
    pending.set(deviceId, cmd);
    ctx.broadcast({ type: 'device.kiosk_command', payload: { deviceId } });
    ctx.broadcast({ type: 'devices.updated', payload: { kiosk: deviceId } });
    return { ok: true, commandId: cmd.commandId, action: cmd.action };
  };

  // 기기 기록 지우기 — 매장주 세션만 (다시 연결하면 다시 생긴다)
  const removeDevice = (req: FastifyRequest, reply: FastifyReply) => {
    if (!checkOwner(req, reply)) return reply;
    const { deviceId } = req.params as { deviceId: string };
    states.delete(deviceId);
    pending.delete(deviceId);
    results.delete(deviceId);
    const removed = ctx.deleteDevice(deviceId);
    ctx.broadcast({ type: 'devices.updated', payload: { removed: deviceId } });
    return { ok: removed };
  };

  // ---------------------------------------------------------------- 관리자 웹 (PROTECTED_ROUTES 'settings')
  app.get('/api/devices/kiosk', async () => ({ devices: list() }));
  app.delete('/api/devices/:deviceId', async (req, reply) => removeDevice(req, reply));
  app.post('/api/devices/:deviceId/kiosk', async (req, reply) => issue(req, reply, ctx.actorOf(req)?.name ?? ''));

  // ---------------------------------------------------------------- 사장님앱 (STAFF_ROUTES 'OWNER_APP' + [설정] 권한)
  // 매장 밖(외부 접속 중계 · 등록한 휴대폰만)에서도 된다. 명령은 위 checkOwner 가 매장주 세션인지 본다
  const ownerGuard = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const actor = ctx.actorOf(req);
    if (!actor || !canAccessAdminNav(actor, 'settings')) {
      void reply.code(403).send({ code: 'FORBIDDEN', message: reqText(req, 'auth.deviceAdminForbidden') });
      return false;
    }
    return true;
  };
  app.get('/api/owner/devices/kiosk', async (req, reply) => (ownerGuard(req, reply) ? { devices: list() } : reply));
  app.delete('/api/owner/devices/:deviceId', async (req, reply) => (ownerGuard(req, reply) ? removeDevice(req, reply) : reply));
  app.post('/api/owner/devices/:deviceId/kiosk', async (req, reply) =>
    ownerGuard(req, reply) ? issue(req, reply, ctx.actorOf(req)?.name ?? '') : reply,
  );

  return {
    onHeartbeat(deviceId, kiosk, ack) {
      expire();
      let changed = false;
      if (kiosk) {
        const prev = states.get(deviceId)?.status;
        changed = !prev || JSON.stringify(prev) !== JSON.stringify(kiosk);
        states.set(deviceId, { status: kiosk, reportedAt: now() });
      }
      const cmd = pending.get(deviceId);
      if (ack && cmd && ack.commandId === cmd.commandId) {
        pending.delete(deviceId);
        results.set(deviceId, { commandId: cmd.commandId, action: cmd.action, ok: ack.ok, error: ack.error ?? null, at: new Date(now()).toISOString() });
        changed = true;
      }
      if (changed) ctx.broadcast({ type: 'devices.updated', payload: { kiosk: deviceId } });
      const next = pending.get(deviceId);
      return next ? { commandId: next.commandId, action: next.action } : null;
    },
  };
}
