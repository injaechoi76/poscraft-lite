// 백업에서 되돌리기 (관리자 웹 [복원]) — 허브 쪽
//
// - GET  /api/backup/list             백업 폴더의 poscraft-lite-backup-*.sqlite 목록 (이름 · 크기 · 시각)
// - POST /api/backup/restore/preview  고른 백업 검사 + 되돌리면 사라지는 판매 · 반품 수 · 영수증 번호 겹침 경고 (아무것도 바꾸지 않음)
// - POST /api/backup/restore          점주 PIN 확인 → 지금 DB 자동 백업 → 사진 · 광고 채움 → `<DB>.restore-pending` 준비 → 프로그램 다시 켜기
//
// 실제 바꾸기는 계산대 프로그램이 다시 켜질 때 openLiteDb 보다 먼저 한다(@poscraft-lite/db applyPendingRestore).
// 안전 규칙: 메인 계산대 PC 에서만 · 점주(매장주)로 로그인한 관리자 웹 세션 · 점주 PIN 재확인 · 영업 중 거절 · 2-PC 연결 중 거절 ·
//   백업 폴더 안의 백업 파일만 · integrity_check · 필수 표 · 같은 매장(지문)과 같은 국가 · 바꾸기 전 지금 DB 자동 백업.
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { serverText, type ServerTextKey } from '@poscraft-lite/core';
import {
  RESTORE_BACKUP_NAME,
  backupFileStat,
  countLostSinceBackup,
  findReceiptReuse,
  inspectBackupFile,
  readSyncState,
  restoreBackupMedia,
  restoreMarker,
  runAutoBackupAndPrune,
  stageRestore,
  type BackupCandidate,
  type OpenedLiteDb,
  type StoreDomainService,
} from '@poscraft-lite/db';
import type { AdminUser } from './admin-auth.js';
import { reqText } from './request-lang.js';

export interface BackupRestoreContext {
  openedDb: OpenedLiteDb;
  domain: StoreDomainService;
  /** 사원번호 + PIN 확인 (실패 잠금 · 기본 PIN 거절 포함). 틀리면 예외 */
  authenticatePin(empNo: string, pin: string): Pick<AdminUser, 'employeeId' | 'empNo' | 'name' | 'isAdmin'>;
  resolveAdminUser(req: FastifyRequest): AdminUser | null;
  isMainPcRequest(req: FastifyRequest): boolean;
  backupDir(): string | null;
  mediaDir(): string;
  /** 이 매장 허브의 고유 지문(hubUid) */
  hubUid(): string;
  /** 준비가 끝나면 계산대 프로그램을 다시 켠다 (Electron 설치본만 준다 — 없으면 사람이 다시 켠다) */
  onRestoreStaged?: () => void;
}

const FileSchema = z.object({ file: z.string().min(1).max(200) });

/** 보통 파일인지 (폴더 · 심볼릭 링크가 아님 — lstat 은 링크를 따라가지 않는다) */
const isPlainFile = (file: string) => {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
};
const RestoreSchema = FileSchema.extend({ empNo: z.string().min(1), pin: z.string().min(4).max(12) });

export function registerBackupRestore(app: FastifyInstance, ctx: BackupRestoreContext): void {
  const sqlite = ctx.openedDb.sqlite;
  const dbPath = ctx.openedDb.dbPath;

  const fail = (reply: FastifyReply, req: FastifyRequest, status: number, code: string, key: ServerTextKey, vars?: Record<string, string>) =>
    reply.code(status).send({ code, message: reqText(req, key, vars) });
  const dayOpen = () => Boolean(sqlite.prepare("SELECT 1 FROM business_days WHERE status = 'OPEN' LIMIT 1").get());
  const currentReceipts = () => Number((sqlite.prepare('SELECT COUNT(*) AS n FROM sale_receipts').get() as { n: number }).n);

  /** 메인 PC · 점주 세션 · 파일 DB 확인. 통과하면 백업 폴더, 아니면 null (응답은 이미 보냈다) */
  const guardBase = (req: FastifyRequest, reply: FastifyReply): string | null => {
    if (!ctx.isMainPcRequest(req)) {
      void fail(reply, req, 403, 'MAIN_PC_ONLY', 'restore.mainPcOnly');
      return null;
    }
    if (!ctx.resolveAdminUser(req)?.isAdmin) {
      void fail(reply, req, 403, 'OWNER_ONLY', 'restore.ownerOnly');
      return null;
    }
    const dir = ctx.backupDir();
    if (!dir || dbPath === ':memory:') {
      void fail(reply, req, 409, 'BACKUP_NEEDS_FILE_DB', 'hub.backupNeedsFileDb');
      return null;
    }
    return dir;
  };

  /** 백업 폴더 안의 백업 파일 이름만 받는다 (경로 · 다른 파일 금지) */
  const resolveBackupFile = (req: FastifyRequest, reply: FastifyReply, dir: string, file: string): string | null => {
    if (path.basename(file) !== file || !RESTORE_BACKUP_NAME.test(file)) {
      void fail(reply, req, 400, 'RESTORE_FILE_INVALID', 'restore.fileInvalid');
      return null;
    }
    const full = path.join(dir, file);
    if (!existsSync(full)) {
      void fail(reply, req, 404, 'RESTORE_FILE_NOT_FOUND', 'restore.fileNotFound');
      return null;
    }
    // 같은 이름의 폴더 · 심볼릭 링크는 받지 않는다 (링크를 따라 백업 폴더 밖 파일을 고르지 않게)
    if (!isPlainFile(full)) {
      void fail(reply, req, 400, 'RESTORE_FILE_INVALID', 'restore.fileInvalid');
      return null;
    }
    return full;
  };

  /** 후보가 이 매장으로 되돌릴 수 있는 것인지. 문제가 있으면 [상태, 코드, 문구 키] */
  const candidateProblem = (c: BackupCandidate): [number, string, ServerTextKey] | null => {
    if (!c.ok) return [409, 'RESTORE_BACKUP_DAMAGED', 'restore.damaged'];
    if (c.country !== ctx.domain.getSettings().country) return [409, 'RESTORE_COUNTRY_MISMATCH', 'restore.countryMismatch'];
    // 다른 매장의 백업: 거래가 하나도 없는 새 설치(새 PC 로 옮기는 경우)일 때만 받는다 — 그러면 매장 지문도 백업 것으로 돌아가 태블릿이 그대로 알아본다
    if (c.hubUid && c.hubUid !== ctx.hubUid() && currentReceipts() > 0) return [409, 'RESTORE_OTHER_STORE', 'restore.otherStore'];
    return null;
  };

  /** 되돌리면 사라지는 것과 영수증 번호 겹침 (지금 DB 의 영업일 기준 — 백업에 그날 영수증이 없어도 본다) */
  const impact = (file: string) => ({ lost: countLostSinceBackup(sqlite, file), receiptReuse: findReceiptReuse(sqlite, file) });

  app.get('/api/backup/list', async (req, reply) => {
    const dir = guardBase(req, reply);
    if (!dir) return reply;
    const files = existsSync(dir) ? readdirSync(dir).filter((n) => RESTORE_BACKUP_NAME.test(n) && isPlainFile(path.join(dir, n))) : [];
    return {
      backupDir: dir,
      dayOpen: dayOpen(),
      syncLinked: readSyncState(sqlite).linked,
      files: files
        .map((name) => ({ name, ...backupFileStat(path.join(dir, name)) }))
        .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)),
    };
  });

  app.post('/api/backup/restore/preview', async (req, reply) => {
    const body = FileSchema.parse(req.body);
    const dir = guardBase(req, reply);
    if (!dir) return reply;
    const file = resolveBackupFile(req, reply, dir, body.file);
    if (!file) return reply;
    const c = inspectBackupFile(file);
    const problem = candidateProblem(c);
    if (problem) return fail(reply, req, problem[0], problem[1], problem[2]);
    return {
      file: body.file,
      storeName: c.storeName,
      country: c.country,
      otherStoreFreshInstall: Boolean(c.hubUid && c.hubUid !== ctx.hubUid()),
      receipts: c.receipts,
      refunds: c.refunds,
      lastPaidAt: c.lastPaidAt,
      openSaleDate: c.openSaleDate,
      ...impact(file),
      dayOpen: dayOpen(),
      syncLinked: readSyncState(sqlite).linked,
    };
  });

  app.post('/api/backup/restore', async (req, reply) => {
    const body = RestoreSchema.parse(req.body);
    const dir = guardBase(req, reply);
    if (!dir) return reply;
    // 점주 PIN 재확인 (틀리면 예외 — 실패 잠금 포함). 점주(매장주)의 PIN 만 받는다
    const emp = ctx.authenticatePin(body.empNo, body.pin);
    if (!emp.isAdmin) return fail(reply, req, 403, 'OWNER_ONLY', 'restore.ownerPinOnly');
    if (readSyncState(sqlite).linked) return fail(reply, req, 409, 'SYNC_LINKED', 'setup.syncLinked');
    if (dayOpen()) return fail(reply, req, 409, 'BUSINESS_DAY_OPEN', 'setup.dayOpen');
    const file = resolveBackupFile(req, reply, dir, body.file);
    if (!file) return reply;
    const c = inspectBackupFile(file);
    const problem = candidateProblem(c);
    if (problem) return fail(reply, req, problem[0], problem[1], problem[2]);
    const { lost } = impact(file);

    // 바꾸기 전에 지금 DB 를 백업한다 (잘못 골랐어도 다시 되돌릴 수 있게) — 실패하면 멈춘다
    const s = ctx.domain.getSettings();
    let beforeBackup: string;
    try {
      beforeBackup = (await runAutoBackupAndPrune(ctx.openedDb, dir, s.backupRetentionDays === 15 ? 15 : 30, Date.now(), ctx.mediaDir())).backupFile;
    } catch (e) {
      return fail(reply, req, 500, 'BACKUP_FAILED', 'restore.backupFailed', { reason: (e as Error).message });
    }
    // 사진 · 광고: 그 백업이 가리키는 파일이 모두 있게 채운다 (지금 있는 파일은 지우지 않는다 — 가리키지 않으면 쓰이지 않을 뿐)
    const mediaRestored = restoreBackupMedia(dir, ctx.mediaDir());
    const actor = `${emp.name}(${emp.empNo})`;
    stageRestore({
      dbPath,
      backupFile: file,
      meta: { sourceFile: body.file, requestedAt: new Date().toISOString(), requestedBy: actor, marker: restoreMarker(sqlite), lost },
    });
    const lang = ctx.domain.dataLang();
    ctx.domain.recordAudit({
      category: 'SETTINGS',
      actionCode: 'RESTORE_REQUESTED',
      actorName: emp.name,
      targetId: body.file,
      summary: serverText('audit.restoreRequested', lang, { file: body.file, actor, receipts: String(lost.receipts), refunds: String(lost.refunds) }),
      after: { file: body.file, beforeBackup: path.basename(beforeBackup), lost, mediaRestored },
    });
    const restarting = Boolean(ctx.onRestoreStaged);
    // 응답을 보낸 뒤 다시 켠다
    if (ctx.onRestoreStaged) setTimeout(() => ctx.onRestoreStaged?.(), 1500);
    return { ok: true, file: body.file, beforeBackup: path.basename(beforeBackup), lost, mediaRestored, restarting };
  });
}
