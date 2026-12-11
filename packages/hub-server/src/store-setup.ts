// 매장 처음 설정 · 개점 전 정리 — 허브 쪽
//
// - GET  /api/store/setup/status            관리자 웹 [처음 설정] 마법사가 쓸 상태 (마침 여부 · 샘플 메뉴 · 거래 건수 · 2-PC 상태)
// - POST /api/store/setup/complete          마법사를 마치거나 건너뜀 (store_settings.setup_completed_at)
// - POST /api/store/setup/reset-transactions 개점 전 초기화: 시험 거래(주문·영수증·결제·반품·시재·영업일·KDS·승인·전송 대기) 지우기
// - POST /api/store/setup/clear-sample      샘플 메뉴(K-Tteok 상품·옵션·분류·광고) 지우기
//
// 지우는 두 기능은 사용자가 직접 고를 때만 돈다(자동으로 지우지 않음). 안전 규칙:
//   관리자 웹 세션 + [설정] 메뉴 권한(admin-auth PROTECTED_ROUTES) · 점주/설정 권한자 PIN 재확인 · 메인 계산대 PC 에서만 ·
//   2-PC 연결 중 거절(먼저 연결 해제) · 영업 중(개점 상태) 거절(초기화) · 거래가 남아 있으면 거절(샘플 지우기) ·
//   초기화 전에 자동 백업(파일 DB 면 반드시 — 실패하면 멈춘다).
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { canAccessAdminNav, serverText, type ServerTextKey } from '@poscraft-lite/core';
import {
  RESET_ATTENDANCE_TABLES,
  RESET_MEMBER_TABLES,
  RESET_TRANSACTION_TABLES,
  clearSampleCatalog,
  countRows,
  countSampleCatalog,
  readSyncState,
  resetTransactionData,
  runAutoBackupAndPrune,
  type OpenedLiteDb,
  type StoreDomainService,
} from '@poscraft-lite/db';
import type { AdminUser } from './admin-auth.js';
import { reqText } from './request-lang.js';
import type { InstallRole } from './two-pc-sync.js';

export interface StoreSetupContext {
  openedDb: OpenedLiteDb;
  domain: StoreDomainService;
  role: InstallRole;
  /** 사원번호 + PIN 확인 (실패 잠금 · 기본 PIN 거절 포함). 틀리면 예외 */
  authenticatePin(empNo: string, pin: string): Pick<AdminUser, 'employeeId' | 'empNo' | 'name' | 'isAdmin' | 'menuPermissions'>;
  resolveAdminUser(req: FastifyRequest): AdminUser | null;
  isMainPcRequest(req: FastifyRequest): boolean;
  /** 백업 폴더 (메모리 DB 면 null) — 허브의 resolveBackupDir 와 같은 규칙 */
  backupDir(): string | null;
  /** 사진 · 광고 폴더 (백업에 새 파일을 함께 남긴다) */
  mediaDir(): string;
  broadcast(event: { type: string; payload?: unknown }): void;
  /** 매장 설정이 바뀐 것을 기기들에 알린다 (store.settings_updated — 결제 비밀 값은 가린다) */
  notifySettingsChanged(): void;
  /** 허브 메모리에 있는 사장님 승인 요청 비우기 */
  clearApprovals(): void;
}

const AuthSchema = z.object({ empNo: z.string().min(1), pin: z.string().min(4).max(12) });

export function registerStoreSetup(app: FastifyInstance, ctx: StoreSetupContext): void {
  const sqlite = ctx.openedDb.sqlite;

  const fail = (reply: FastifyReply, req: FastifyRequest, status: number, code: string, key: ServerTextKey, vars?: Record<string, string>) =>
    reply.code(status).send({ code, message: reqText(req, key, vars) });

  const syncLinked = () => readSyncState(sqlite).linked;
  const dayOpen = () => Boolean(sqlite.prepare("SELECT 1 FROM business_days WHERE status = 'OPEN' LIMIT 1").get());
  const salesCount = () => {
    const c = countRows(ctx.openedDb, ['order_tickets', 'sale_receipts']);
    return { orders: c.order_tickets ?? 0, receipts: c.sale_receipts ?? 0 };
  };
  const actorLabel = (emp: { name: string; empNo: string }) => `${emp.name}(${emp.empNo})`;

  /** 지우는 기능의 공통 확인. 통과하면 PIN 을 확인한 사원, 아니면 null (응답은 이미 보냈다) */
  const guardDestructive = (req: FastifyRequest, reply: FastifyReply, auth: z.infer<typeof AuthSchema>) => {
    if (!ctx.isMainPcRequest(req)) {
      void fail(reply, req, 403, 'MAIN_PC_ONLY', 'setup.mainPcOnly');
      return null;
    }
    if (syncLinked()) {
      void fail(reply, req, 409, 'SYNC_LINKED', 'setup.syncLinked');
      return null;
    }
    const emp = ctx.authenticatePin(auth.empNo, auth.pin);
    if (!canAccessAdminNav(emp, 'settings')) {
      void fail(reply, req, 403, 'FORBIDDEN', 'setup.settingsAuthority');
      return null;
    }
    return emp;
  };

  app.get('/api/store/setup/status', async (req) => {
    const s = ctx.domain.getSettings();
    const st = readSyncState(sqlite);
    const sales = salesCount();
    const user = ctx.resolveAdminUser(req);
    const linkedMain = st.linked && st.side === 'MAIN';
    const completedAt = s.setupCompletedAt ?? null;
    return {
      completedAt,
      // 처음 로그인했을 때 저절로 띄울지: 아직 안 마쳤고 · 거래가 하나도 없고 · 설정을 고칠 수 있는 PC/사람일 때
      autoOpen: !completedAt && sales.orders === 0 && sales.receipts === 0 && !linkedMain && canAccessAdminNav(user, 'settings'),
      country: s.country,
      role: ctx.role,
      mainPc: ctx.isMainPcRequest(req),
      syncLinked: st.linked,
      syncSide: st.side,
      businessDayOpen: dayOpen(),
      sample: countSampleCatalog(ctx.openedDb),
      transactions: countRows(ctx.openedDb, [...RESET_TRANSACTION_TABLES, ...RESET_MEMBER_TABLES, ...RESET_ATTENDANCE_TABLES]),
      tableCount: Number((sqlite.prepare('SELECT COUNT(*) AS n FROM dining_tables WHERE active_yn = 1').get() as { n: number }).n),
    };
  });

  app.post('/api/store/setup/complete', async (req) => {
    const body = z.object({ skipped: z.boolean().default(false) }).parse(req.body ?? {});
    const user = ctx.resolveAdminUser(req);
    const now = new Date().toISOString();
    // 2-PC 로 연결된 메인 PC 에서는 DB 트리거가 막는다 (409 SYNC_READONLY_MAIN — 관리자 PC 에서 마친다)
    sqlite.prepare("UPDATE store_settings SET setup_completed_at = ? WHERE id = 'MAIN'").run(now);
    const lang = ctx.domain.dataLang();
    const actor = user ? actorLabel(user) : serverText('data.ownerAdmin', lang);
    ctx.domain.recordAudit({
      category: 'SETTINGS',
      actionCode: body.skipped ? 'SETUP_WIZARD_SKIPPED' : 'SETUP_WIZARD_DONE',
      actorName: user?.name,
      targetId: 'MAIN',
      summary: serverText(body.skipped ? 'audit.setupSkipped' : 'audit.setupDone', lang, { actor }),
    });
    return { completedAt: now };
  });

  app.post('/api/store/setup/reset-transactions', async (req, reply) => {
    const body = AuthSchema.extend({ includeMembers: z.boolean().default(false), includeAttendance: z.boolean().default(false) }).parse(req.body);
    const emp = guardDestructive(req, reply, body);
    if (!emp) return reply;
    // 영업 중에는 하지 않는다 — 계산대에서 마감한 뒤 (실수로 영업 도중 매출을 지우는 일을 막는다)
    if (dayOpen()) return fail(reply, req, 409, 'BUSINESS_DAY_OPEN', 'setup.dayOpen');

    // 지우기 전에 DB 전체를 백업한다 (백업 폴더 규칙은 /api/backup/run 과 같다). 메모리 DB(테스트·미리보기)는 파일이 없다
    let backupFile: string | null = null;
    const dir = ctx.backupDir();
    if (dir) {
      try {
        const retention = ctx.domain.getSettings().backupRetentionDays === 15 ? 15 : 30;
        backupFile = (await runAutoBackupAndPrune(ctx.openedDb, dir, retention, Date.now(), ctx.mediaDir())).backupFile;
      } catch (e) {
        return fail(reply, req, 500, 'BACKUP_FAILED', 'setup.backupFailed', { reason: (e as Error).message });
      }
    }

    const deleted = resetTransactionData(ctx.openedDb, { includeMembers: body.includeMembers, includeAttendance: body.includeAttendance });
    ctx.clearApprovals();
    ctx.domain.recordAudit({
      category: 'SETTINGS',
      actionCode: 'STORE_RESET_TRANSACTIONS',
      actorName: emp.name,
      targetId: 'MAIN',
      summary: serverText('audit.storeReset', ctx.domain.dataLang(), {
        orders: deleted.order_tickets ?? 0,
        receipts: deleted.sale_receipts ?? 0,
        members: deleted.members ?? 0,
        attendance: deleted.attendance_logs ?? 0,
        backup: backupFile ? path.basename(backupFile) : '-',
        actor: actorLabel(emp),
      }),
      after: { deleted, includeMembers: body.includeMembers, includeAttendance: body.includeAttendance, backupFile },
    });

    // 계산대 · KDS · 테이블오더 · 사장님앱이 새로 읽게 알린다
    ctx.broadcast({ type: 'orders.updated', payload: { reset: true } });
    ctx.broadcast({ type: 'kds.updated', payload: { reset: true } });
    ctx.broadcast({ type: 'day.updated', payload: ctx.domain.getCurrentBusinessDay() });
    ctx.broadcast({ type: 'tables.updated' });
    if (body.includeMembers) ctx.broadcast({ type: 'members.updated', payload: { reset: true } });
    if (body.includeAttendance) ctx.broadcast({ type: 'attendance.updated', payload: { reset: true } });
    ctx.broadcast({ type: 'store.reset', payload: { deleted } });
    return { ok: true, deleted, backupFile };
  });

  app.post('/api/store/setup/clear-sample', async (req, reply) => {
    const body = AuthSchema.parse(req.body);
    const emp = guardDestructive(req, reply, body);
    if (!emp) return reply;
    // 거래가 남아 있으면 지우지 않는다 — 영수증·주문 줄이 샘플 상품을 가리킨다 (먼저 개점 전 초기화)
    const sales = salesCount();
    if (sales.orders > 0 || sales.receipts > 0) return fail(reply, req, 409, 'HAS_TRANSACTIONS', 'setup.hasTransactions');

    const removed = clearSampleCatalog(ctx.openedDb);
    ctx.domain.recordAudit({
      category: 'CATALOG',
      actionCode: 'SAMPLE_CATALOG_CLEARED',
      actorName: emp.name,
      targetId: 'MAIN',
      summary: serverText('audit.sampleCleared', ctx.domain.dataLang(), {
        products: removed.products,
        groups: removed.optionGroups,
        categories: removed.categories,
        ads: removed.ads,
        actor: actorLabel(emp),
      }),
      after: removed,
    });

    ctx.broadcast({ type: 'catalog.updated', payload: { kind: 'sampleCleared' } });
    ctx.broadcast({ type: 'ads.updated', payload: ctx.domain.getAdsConfig() });
    ctx.notifySettingsChanged();
    return { ok: true, removed };
  });
}
