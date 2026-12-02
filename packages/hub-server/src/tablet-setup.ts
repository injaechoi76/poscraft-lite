// 관리자 웹 "태블릿 설치 · 잠금": 메인 계산대 허브가 같은 공유기의 태블릿에 ADB(TCP 5555)로 붙어
// 앱 설치 → 홈 앱 지정 → (선택) 기기 소유자 지정 → 역할 · 테이블을 넘겨 앱 실행까지 한 번에 한다.
// 매장 기기를 바꾸는 일이라 외부 접속 설정과 같이 "메인 계산대 PC 에서 + [설정] 권한 사원 PIN" 을 요구한다.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { KDS_ROLES, extractSubnetPrefix3 } from '@poscraft-lite/core';
import type { OpenedLiteDb, StoreDomainService } from '@poscraft-lite/db';
import { AdbConnection, AdbError, loadOrCreateAdbKey, scanAdbPort } from './adb-client.js';
import { reqText } from './request-lang.js';


/** 설치할 수 있는 태블릿 앱 */
export const TABLET_APPS = {
  kds: { packageName: 'biz.poscraft.lite.kds', apkFile: 'POSCraft-Lite-KDS.apk' },
  'table-order': { packageName: 'biz.poscraft.lite.tableorder', apkFile: 'POSCraft-Lite-TableOrder.apk' },
} as const;
export type TabletAppId = keyof typeof TABLET_APPS;

export interface TabletSetupContext {
  openedDb: OpenedLiteDb;
  domain: StoreDomainService;
  authenticatePin: (empNo: string, pin: string) => { employeeId: string; name: string; empNo: string };
  /** 요청한 사람이 매장주(점주)로 로그인한 세션인지 (관리자 웹 · 사장님앱) */
  isOwner: (req: FastifyRequest) => boolean;
  loadEmployee: (employeeId: string) => { isAdmin: boolean; menuPermissions: string[] } | null;
  isMainPcRequest: (req: FastifyRequest) => boolean;
  /** 외부 접속 중계로 들어온 요청인지 — 사장님앱의 태블릿 설치는 매장 공유기 안에서만 */
  isGatewayRequest: (req: FastifyRequest) => boolean;
  /** APK 가 있는 폴더 (/downloads 와 같은 곳) */
  downloadsDir: string;
  /** 매장 공유기 대역의 이 PC 주소들 */
  storeLanIps: () => { ipAddress: string; subnetMask: string }[];
  /** 태블릿과 같은 대역에서 닿는 이 계산대 주소 (없으면 null) */
  hubUrlForPeer: (peerIp: string) => string | null;
  /** 테스트용: ADB 포트 · 열쇠 경로 */
  adbPort?: number;
  adbKeyPath?: string | null;
}

const AuthSchema = z.object({ empNo: z.string().trim().min(1).max(20), pin: z.string().min(4).max(32) });
const IpSchema = z.string().regex(/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/);

export interface TabletProbeResult {
  ip: string;
  model: string | null;
  android: string | null;
  sdk: number | null;
  /** 기기에 로그인된 계정 수 — 0 이어야 기기 소유자를 지정할 수 있다 */
  accounts: number | null;
  /** 지금 기기 소유자인 앱 패키지 (없으면 null) */
  deviceOwner: string | null;
  /** 설치된 POSCraft Lite 앱 패키지 */
  installed: string[];
  /** 다른 POS 앱(원본 POS 등) — 홈 앱 · 기기 소유자를 차지하고 있을 수 있다 */
  otherPosApps: string[];
}

export interface TabletSetupStep {
  key: 'connect' | 'install' | 'home' | 'deviceOwner' | 'launch';
  ok: boolean;
  detail: string;
}

export function registerTabletSetup(app: FastifyInstance, ctx: TabletSetupContext) {
  const keyPath = ctx.adbKeyPath !== undefined ? ctx.adbKeyPath : ctx.openedDb.dbPath !== ':memory:' ? path.join(path.dirname(path.resolve(ctx.openedDb.dbPath)), 'adb-key.pem') : null;
  let privatePem: string | null = null;
  const adbKey = () => (privatePem ??= loadOrCreateAdbKey(keyPath));

  /**
   * [설정] 권한 사원의 PIN (실패 잠금은 authenticatePin 이 맡는다) +
   *  - 관리자 웹(/api/tablets/*): 메인 계산대 PC 에서
   *  - 사장님앱(/api/owner/tablets/*, 사장님앱 세션은 STAFF_ROUTES 가 확인): 매장 공유기 안에서 (외부 접속 중계 X)
   */
  const requireAuthority = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const fromOwnerApp = (req.routeOptions.url ?? '').startsWith('/api/owner/');
    if (fromOwnerApp ? ctx.isGatewayRequest(req) : !ctx.isMainPcRequest(req)) {
      void reply
        .code(403)
        .send(fromOwnerApp ? { code: 'LAN_ONLY', message: reqText(req, 'kiosk.lanOnly') } : { code: 'MAIN_PC_ONLY', message: reqText(req, 'tablet.mainPcOnly') });
      return false;
    }
    // 매장주(점주)로 로그인한 세션만 (2026-11-30 사용자 결정: 사번 · PIN 을 다시 받지 않는다)
    if (!ctx.isOwner(req)) {
      void reply.code(403).send({ code: 'OWNER_ONLY', message: reqText(req, 'auth.deviceOwnerOnly') });
      return false;
    }
    return true;
  };

  const adbFailure = (req: FastifyRequest, reply: FastifyReply, err: unknown) => {
    if (err instanceof AdbError) {
      const key =
        err.code === 'AUTH_NEEDS_APPROVAL'
          ? 'tablet.approveOnTablet'
          : err.code === 'AUTH_REJECTED'
            ? 'tablet.approvalRejected'
            : err.code === 'CONNECT_FAILED'
              ? 'tablet.connectFailed'
              : 'tablet.adbFailed';
      return reply.code(409).send({ code: `ADB_${err.code}`, message: reqText(req, key) });
    }
    return reply.code(502).send({ code: 'ADB_FAILED', message: reqText(req, 'tablet.adbFailed') });
  };

  const connect = (ip: string) => AdbConnection.connect(ip, { privatePem: adbKey(), port: ctx.adbPort, approvalWaitMs: 25_000 });

  const probe = async (conn: AdbConnection, ip: string): Promise<TabletProbeResult> => {
    const out = (cmd: string) => conn.exec(cmd, 15_000).then((s) => s.trim(), () => '');
    const android = (await out('getprop ro.build.version.release')) || null;
    const sdkRaw = Number(await out('getprop ro.build.version.sdk'));
    const accountsRaw = await out("dumpsys account | grep -c 'Account {'");
    const ownerRaw = await out("dumpsys device_policy | grep -A1 'Device Owner'");
    const owner = /admin=ComponentInfo\{([^/}]+)\//.exec(ownerRaw)?.[1] ?? null;
    const pkgs = (await out('pm list packages')).split('\n').map((l) => l.replace(/^package:/, '').trim()).filter(Boolean);
    return {
      ip,
      model: conn.info.props['ro.product.model'] ?? ((await out('getprop ro.product.model')) || null),
      android,
      sdk: Number.isFinite(sdkRaw) && sdkRaw > 0 ? sdkRaw : null,
      accounts: /^\d+$/.test(accountsRaw) ? Number(accountsRaw) : null,
      deviceOwner: owner,
      installed: pkgs.filter((p) => p.startsWith('biz.poscraft.lite.')).sort(),
      otherPosApps: pkgs.filter((p) => /^(kr\.pos\.|biz\.poscraft\.(?!lite\.))/.test(p)).sort(),
    };
  };

  // 같은 공유기 대역에서 ADB(5555)가 열린 태블릿 찾기 — 연결만 해 보고 닫는다(인증 · 명령 없음). 계산대에 붙은 기기 기록과 맞춰 이름을 붙인다
  const scanHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = z.object({ auth: AuthSchema.optional() }).parse(req.body);
    if (!requireAuthority(req, reply)) return reply;
    const own = new Set(ctx.storeLanIps().map((a) => a.ipAddress));
    const prefixes = [...new Set(ctx.storeLanIps().map((a) => extractSubnetPrefix3(a.ipAddress)).filter((v): v is string => Boolean(v)))];
    const hosts = prefixes.flatMap((p) => Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`)).filter((h) => !own.has(h));
    const open = await scanAdbPort(hosts, ctx.adbPort ?? 5555);
    const known = ctx.openedDb.sqlite
      .prepare('SELECT ip_address AS ip, label, kds_role AS kdsRole, table_id AS tableId, last_seen_at AS lastSeenAt FROM connected_devices ORDER BY last_seen_at DESC')
      .all() as { ip: string; label: string; kdsRole: string | null; tableId: string | null; lastSeenAt: string }[];
    return {
      devices: open.map((ip) => {
        const k = known.find((d) => d.ip === ip);
        return { ip, label: k?.label ?? null, kdsRole: k?.kdsRole ?? null, tableId: k?.tableId ?? null, lastSeenAt: k?.lastSeenAt ?? null };
      }),
    };
  };

  // 기기 정보 (처음이면 태블릿 화면에 "USB 디버깅 허용" 창이 뜬다 — 누를 때까지 25초 기다린다)
  const probeHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = z.object({ auth: AuthSchema.optional(), ip: IpSchema }).parse(req.body);
    if (!requireAuthority(req, reply)) return reply;
    let conn: AdbConnection | null = null;
    try {
      conn = await connect(body.ip);
      return await probe(conn, body.ip);
    } catch (err) {
      return adbFailure(req, reply, err);
    } finally {
      conn?.close();
    }
  };

  // 설치 · 설정: 앱 설치 → 홈 앱 → (선택) 기기 소유자 → 역할 · 테이블을 넘겨 실행. 단계마다 결과를 돌려주고, 실패하면 거기서 멈춘다
  const setupHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = z
      .object({
        auth: AuthSchema.optional(),
        ip: IpSchema,
        app: z.enum(['kds', 'table-order']),
        kdsRole: z.enum(KDS_ROLES).optional(),
        tableId: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),
        setHome: z.boolean().default(true),
        deviceOwner: z.boolean().default(false),
      })
      .parse(req.body);
    if (!requireAuthority(req, reply)) return reply;
    const def = TABLET_APPS[body.app];
    const apkPath = path.join(ctx.downloadsDir, def.apkFile);
    if (!existsSync(apkPath)) return reply.code(404).send({ code: 'APK_NOT_FOUND', message: reqText(req, 'tablet.apkMissing', { file: def.apkFile }) });
    const lang = req.uiLang;
    const t = (key: Parameters<typeof reqText>[1], vars?: Record<string, string | number>) => reqText(req, key, vars);
    const steps: TabletSetupStep[] = [];
    let conn: AdbConnection | null = null;
    try {
      try {
        conn = await connect(body.ip);
        steps.push({ key: 'connect', ok: true, detail: conn.info.props['ro.product.model'] ?? body.ip });
      } catch (err) {
        return adbFailure(req, reply, err);
      }
      const info = await probe(conn, body.ip);

      const installOut = await conn.installApk(readFileSync(apkPath)).catch((e: Error) => `Failure ${e.message}`);
      const installed = /Success/.test(installOut);
      steps.push({ key: 'install', ok: installed, detail: installed ? def.apkFile : installOut.slice(0, 200) });
      if (!installed) return { steps, lang };

      if (body.setHome) {
        const out = (await conn.exec(`cmd package set-home-activity ${def.packageName}/.HomeAlias`, 15_000)).trim();
        const ok = /success/i.test(out);
        steps.push({ key: 'home', ok, detail: ok ? t('tablet.homeSet') : out.slice(0, 200) });
        if (!ok) return { steps, lang };
      }

      if (body.deviceOwner) {
        if (info.deviceOwner === def.packageName) {
          steps.push({ key: 'deviceOwner', ok: true, detail: t('tablet.ownerAlready') });
        } else if (info.deviceOwner) {
          steps.push({ key: 'deviceOwner', ok: false, detail: t('tablet.ownerOther', { pkg: info.deviceOwner }) });
          return { steps, lang };
        } else if ((info.accounts ?? 0) > 0) {
          steps.push({ key: 'deviceOwner', ok: false, detail: t('tablet.ownerAccounts', { n: info.accounts ?? 0 }) });
          return { steps, lang };
        } else {
          const out = (await conn.exec(`dpm set-device-owner ${def.packageName}/.KioskAdminReceiver`, 20_000)).trim();
          const ok = /^Success/m.test(out);
          steps.push({ key: 'deviceOwner', ok, detail: ok ? t('tablet.ownerSet') : out.slice(0, 200) });
          if (!ok) return { steps, lang };
        }
      }

      // 세워 두는 태블릿은 화면을 돌리지 않는다(앱은 가로 고정): 자동 회전과 회전 제안을 끈다.
      // 켜 두면 안드로이드가 가속도 센서를 계속 돌리고, rk3566 기종은 그 때문에 시스템 프로세스가 CPU 코어 하나를 늘 다 쓴다.
      // 둘 다 꺼야 센서가 멎는다 (2026-12-01 실기기 확인). 되돌리기: 안드로이드 설정 > 디스플레이 > 자동 회전.
      await conn.exec('settings put system accelerometer_rotation 0', 10_000);
      await conn.exec('settings put secure show_rotation_suggestions 0', 10_000);

      // 새로 켜서(-S) 설치 때 정한 역할 · 테이블 · 계산대 주소를 앱이 처음 켜질 때 받게 한다 (기기 소유자면 앱이 스스로 잠근다)
      const hubUrl = ctx.hubUrlForPeer(body.ip);
      const extras = [
        body.app === 'kds' && body.kdsRole ? `--es poscraft_kds_role ${body.kdsRole}` : '',
        body.app === 'table-order' && body.tableId ? `--es poscraft_table_id ${body.tableId}` : '',
        hubUrl ? `--es poscraft_hub ${hubUrl}` : '',
      ].filter(Boolean);
      const out = (await conn.exec(`am start -S -n ${def.packageName}/.MainActivity ${extras.join(' ')}`, 20_000)).trim();
      const ok = !/Error/i.test(out);
      steps.push({ key: 'launch', ok, detail: ok ? t('tablet.launched') : out.slice(0, 200) });
      return { steps, lang };
    } catch (err) {
      if (err instanceof AdbError) steps.push({ key: steps.length === 0 ? 'connect' : 'launch', ok: false, detail: t('tablet.adbFailed') });
      return { steps, lang };
    } finally {
      conn?.close();
    }
  };

  // 관리자 웹 (PROTECTED_ROUTES 'settings' + 메인 계산대 PC) · 사장님앱 (STAFF_ROUTES 'OWNER_APP' + 매장 공유기 안) — 처리는 같다
  for (const prefix of ['/api/tablets', '/api/owner/tablets']) {
    app.post(`${prefix}/scan`, scanHandler);
    app.post(`${prefix}/probe`, probeHandler);
    app.post(`${prefix}/setup`, setupHandler);
  }
}
