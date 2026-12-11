// 백업에서 되돌리기 (관리자 웹 [복원]) — DB 쪽
//
// 흐름 (허브 backup-restore.ts 가 앞부분, 계산대 프로그램이 켜질 때 뒷부분을 맡는다):
//   1. inspectBackupFile    : 고른 백업을 읽기 전용으로 열어 integrity_check · 필수 표 · 매장 지문 · 국가를 본다
//   2. stageRestore         : 백업을 DB 옆 `<DB>.restore-pending` 으로 복사해 둔다 (지금 DB 는 건드리지 않는다)
//   3. applyPendingRestore  : 계산대 프로그램이 다시 켜질 때, openLiteDb 보다 먼저 —
//                             다시 검사하고, 지금 DB(+ -wal · -shm)를 `before-restore-<시각>` 폴더로 옮긴 뒤 바꾼다
//   4. consumeRestoreResult : 허브가 켜질 때 결과를 읽어 감사 기록(RESTORE)을 남긴다
//
// 다시 켜기가 실패해도 DB 는 반쯤 바뀌지 않는다 — pending 만 남고 다음에 켤 때 처리한다.
// 단, 준비한 뒤 지금 DB 에 거래가 더 생겼으면(다시 켜지지 않은 채 영업을 계속함) 그 거래를 잃지 않도록 바꾸지 않는다.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, copyFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

/** 관리자 웹에서 고를 수 있는 백업 파일 이름 (runAutoBackupAndPrune 이 만드는 것만) */
export const RESTORE_BACKUP_NAME = /^poscraft-lite-backup-[0-9A-Za-z-]+\.sqlite$/;

/** 매장 DB 로 볼 수 있는지 확인하는 표 */
export const RESTORE_REQUIRED_TABLES = [
  'store_settings',
  'business_days',
  'order_tickets',
  'sale_receipts',
  'refund_records',
  'products',
  'employees',
] as const;

export interface BackupCandidate {
  ok: boolean;
  /** ok 가 아니면 이유 — DAMAGED: 열리지 않거나 integrity_check 실패, NOT_STORE_DB: 매장 DB 표가 없음 */
  problem: 'DAMAGED' | 'NOT_STORE_DB' | null;
  detail: string | null;
  storeName: string | null;
  country: string | null;
  hubUid: string | null;
  /** 백업 안 판매 영수증 수 (🔒 카드 차액 영수증은 매출 · 영수증 건수에 넣지 않는다) */
  receipts: number;
  refunds: number;
  /** 백업 안 마지막 결제 시각 */
  lastPaidAt: string | null;
  /** 백업 안에 열린 영업일(개점 상태)이 있으면 그 날짜 — 되돌리면 그 영업이 다시 열린 채가 된다 */
  openSaleDate: string | null;
}

/** 지금 DB 와 비교할 때 쓰는 거래 수 — 준비한 뒤 거래가 더 생겼는지 본다 */
export interface RestoreMarker {
  receipts: number;
  refunds: number;
  tickets: number;
}

export interface RestorePendingMeta {
  sourceFile: string;
  requestedAt: string;
  requestedBy: string;
  /** 준비할 때의 지금 DB 거래 수 */
  marker: RestoreMarker | null;
  /** 되돌리면 사라지는 판매 · 반품 수 (감사 기록용) */
  lost: { receipts: number; refunds: number };
}

export interface RestoreApplyResult {
  applied: boolean;
  /** applied 가 false 면 이유 — DAMAGED: 다시 검사에서 실패, STALE: 준비한 뒤 거래가 더 생김 */
  reason: 'DAMAGED' | 'STALE' | null;
  sourceFile: string | null;
  requestedBy: string | null;
  lost: { receipts: number; refunds: number } | null;
  /** 바꾸기 전 DB 를 옮긴 폴더 (applied 일 때) · 쓰지 않은 pending 을 옮긴 파일 (아닐 때) */
  keptAt: string | null;
  at: string;
}

const pendingPath = (dbPath: string) => `${dbPath}.restore-pending`;
const pendingMetaPath = (dbPath: string) => `${dbPath}.restore-pending.json`;
const resultPath = (dbPath: string) => `${dbPath}.restore-result.json`;
const stampOf = (ms: number) => new Date(ms).toISOString().replace(/[:.]/g, '-');

/** 다 쓴 파일을 디스크에 내려 둔다 (이름을 바꾸기 전에 — 전원이 나가도 빈 파일이 정식 이름이 되지 않게) */
export function fsyncFile(file: string): void {
  const fd = openSync(file, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  fsyncFile(tmp);
  renameSync(tmp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : null;
  } catch {
    return null;
  }
}

/** 매장 고유 지문 — 허브가 store_settings.payment_config_json 에 한 번 만들어 둔다 */
function hubUidOf(paymentConfigJson: string | null | undefined): string | null {
  try {
    const v = (JSON.parse(paymentConfigJson || '{}') as { hubUid?: unknown }).hubUid;
    return typeof v === 'string' && v.startsWith('HUB-') ? v : null;
  } catch {
    return null;
  }
}

export function restoreMarker(sqlite: Database.Database): RestoreMarker {
  const n = (sql: string) => Number((sqlite.prepare(sql).get() as { n: number }).n);
  return {
    receipts: n('SELECT COUNT(*) AS n FROM sale_receipts'),
    refunds: n('SELECT COUNT(*) AS n FROM refund_records'),
    tickets: n('SELECT COUNT(*) AS n FROM order_tickets'),
  };
}

const EMPTY: Omit<BackupCandidate, 'ok' | 'problem' | 'detail'> = {
  storeName: null,
  country: null,
  hubUid: null,
  receipts: 0,
  refunds: 0,
  lastPaidAt: null,
  openSaleDate: null,
};

/**
 * 판매 영수증만 고르는 조건 — 🔒 카드 차액 영수증(origin_receipt_id 있음)은 매출 · 영수증 건수에 넣지 않는다.
 * 그 열이 생기기 전(v0.1.1 이전) 백업이면 조건 없이 센다.
 */
function saleReceiptFilter(db: Database.Database): string {
  const cols = db.prepare('PRAGMA table_info(sale_receipts)').all() as { name: string }[];
  return cols.some((c) => c.name === 'origin_receipt_id') ? 'WHERE origin_receipt_id IS NULL' : '';
}

/** 백업 파일을 읽기 전용으로 열어 본다. 파일은 바꾸지 않는다 */
export function inspectBackupFile(file: string): BackupCandidate {
  let db: Database.Database | null = null;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    const check = db.pragma('integrity_check') as { integrity_check: string }[];
    const first = check[0]?.integrity_check ?? 'no result';
    if (first !== 'ok') return { ok: false, problem: 'DAMAGED', detail: first.slice(0, 200), ...EMPTY };
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    const missing = RESTORE_REQUIRED_TABLES.filter((t) => !tables.has(t));
    if (missing.length) return { ok: false, problem: 'NOT_STORE_DB', detail: missing.join(','), ...EMPTY };
    const s = db.prepare("SELECT store_name, country, payment_config_json FROM store_settings WHERE id = 'MAIN'").get() as
      | { store_name: string; country: string; payment_config_json: string | null }
      | undefined;
    if (!s) return { ok: false, problem: 'NOT_STORE_DB', detail: 'store_settings', ...EMPTY };
    const marker = restoreMarker(db);
    const sales = Number((db.prepare(`SELECT COUNT(*) AS n FROM sale_receipts ${saleReceiptFilter(db)}`).get() as { n: number }).n);
    const last = db.prepare('SELECT MAX(paid_at) AS t FROM sale_receipts').get() as { t: string | null };
    const open = db.prepare("SELECT sale_date AS d FROM business_days WHERE status = 'OPEN' ORDER BY sale_date DESC LIMIT 1").get() as { d: string } | undefined;
    return {
      ok: true,
      problem: null,
      detail: null,
      storeName: s.store_name,
      country: s.country,
      hubUid: hubUidOf(s.payment_config_json),
      receipts: sales,
      refunds: marker.refunds,
      lastPaidAt: last.t,
      openSaleDate: open?.d ?? null,
    };
  } catch (e) {
    return { ok: false, problem: 'DAMAGED', detail: String((e as Error).message ?? e).slice(0, 200), ...EMPTY };
  } finally {
    db?.close();
  }
}

/** 지금 DB 에 있고 백업에는 없는 판매 · 반품 (되돌리면 사라진다) */
export function countLostSinceBackup(current: Database.Database, backupFile: string): { receipts: number; refunds: number } {
  const db = new Database(backupFile, { readonly: true, fileMustExist: true });
  try {
    const ids = (sql: string) => new Set((db.prepare(sql).all() as { id: string }[]).map((r) => r.id));
    const backupReceipts = ids('SELECT receipt_id AS id FROM sale_receipts');
    const backupRefunds = ids('SELECT refund_id AS id FROM refund_records');
    const lost = (sql: string, keep: Set<string>) => (current.prepare(sql).all() as { id: string }[]).filter((r) => !keep.has(r.id)).length;
    return {
      // 🔒 카드 차액 영수증은 매출 · 영수증 건수에 넣지 않는다
      receipts: lost(`SELECT receipt_id AS id FROM sale_receipts ${saleReceiptFilter(current)}`, backupReceipts),
      refunds: lost('SELECT refund_id AS id FROM refund_records', backupRefunds),
    };
  } finally {
    db.close();
  }
}

/**
 * 되돌린 뒤 다시 쓰일 수 있는 영수증 번호 (CONTROL F1).
 * 영수증 번호는 영업일마다 "그날 마지막 + 1"이다. 지금 DB 의 영업일마다 지금 최대 번호가 백업의 그날 최대 번호(없으면 0)보다 크면
 * (백업+1)~(지금 최대) 가 그날 영업을 다시 열 때 다시 쓰인다 — 가장 늦은 영업일 하나를 돌려준다. 백업에 그날 영수증이 없어도 본다.
 */
export function findReceiptReuse(current: Database.Database, backupFile: string): { saleDate: string; from: number; to: number } | null {
  const db = new Database(backupFile, { readonly: true, fileMustExist: true });
  try {
    const byDate = new Map(
      (db.prepare('SELECT sale_date AS d, MAX(receipt_no) AS no FROM sale_receipts GROUP BY sale_date').all() as { d: string; no: number }[]).map((r) => [r.d, r.no]),
    );
    const now = current.prepare('SELECT sale_date AS d, MAX(receipt_no) AS no FROM sale_receipts GROUP BY sale_date ORDER BY sale_date DESC').all() as { d: string; no: number }[];
    for (const r of now) {
      const kept = byDate.get(r.d) ?? 0;
      if (r.no > kept) return { saleDate: r.d, from: kept + 1, to: r.no };
    }
    return null;
  } finally {
    db.close();
  }
}

/** 백업을 `<DB>.restore-pending` 으로 준비한다. 지금 DB 는 건드리지 않는다 */
export function stageRestore(input: { dbPath: string; backupFile: string; meta: RestorePendingMeta }): string {
  const pending = pendingPath(input.dbPath);
  const tmp = `${pending}.tmp`;
  try {
    copyFileSync(input.backupFile, tmp);
    fsyncFile(tmp);
    writeJsonAtomic(pendingMetaPath(input.dbPath), input.meta);
    // 마지막에 이름을 바꾼다 — 이 파일이 있어야 켜질 때 바꾼다
    renameSync(tmp, pending);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return pending;
}

/** 준비된 복원이 있는지 (허브 상태 표시용) */
export function hasPendingRestore(dbPath: string): boolean {
  return existsSync(pendingPath(dbPath));
}

/**
 * 계산대 프로그램이 켜질 때 openLiteDb 보다 먼저 부른다. 준비된 복원이 없으면 null.
 * 바꾸지 못할 때는 지금 DB 를 그대로 두고 pending 을 옆으로 치운다(다음에 또 시도하지 않음).
 */
export function applyPendingRestore(dbPath: string, nowMs: number = Date.now()): RestoreApplyResult | null {
  const pending = pendingPath(dbPath);
  rmSync(`${pending}.tmp`, { force: true }); // 준비 도중 멈춘 조각
  if (!existsSync(pending)) return null;
  const meta = readJson<RestorePendingMeta>(pendingMetaPath(dbPath));
  const stamp = stampOf(nowMs);
  const at = new Date(nowMs).toISOString();
  const base = {
    sourceFile: meta?.sourceFile ?? null,
    requestedBy: meta?.requestedBy ?? null,
    lost: meta?.lost ?? null,
    at,
  };
  const setAside = (reason: 'DAMAGED' | 'STALE'): RestoreApplyResult => {
    const keptAt = `${dbPath}.restore-${reason === 'DAMAGED' ? 'failed' : 'stale'}-${stamp}`;
    renameSync(pending, keptAt);
    rmSync(pendingMetaPath(dbPath), { force: true });
    const result: RestoreApplyResult = { applied: false, reason, keptAt, ...base };
    writeJsonAtomic(resultPath(dbPath), result);
    return result;
  };

  // 1) 다시 검사
  if (!inspectBackupFile(pending).ok) return setAside('DAMAGED');

  // 2) 준비한 뒤 지금 DB 에 거래가 더 생겼으면 바꾸지 않는다 (다시 켜지지 않은 채 영업을 이어 간 경우)
  if (meta?.marker && existsSync(dbPath)) {
    let now: RestoreMarker | null = null;
    try {
      const cur = new Database(dbPath, { fileMustExist: true });
      try {
        now = restoreMarker(cur);
      } finally {
        cur.close(); // 마지막 연결을 닫으면 -wal 이 본 파일로 합쳐진다
      }
    } catch {
      now = null; // 지금 DB 가 열리지 않으면 되돌리는 쪽이 맞다 (지금 DB 는 아래에서 그대로 보관)
    }
    if (now && (now.receipts !== meta.marker.receipts || now.refunds !== meta.marker.refunds || now.tickets !== meta.marker.tickets)) {
      return setAside('STALE');
    }
  }

  // 3) 지금 DB 와 -wal · -shm 을 함께 옆 폴더로 옮긴다 — 옛 WAL 이 남으면 복원이 아무 경고 없이 무효가 된다
  // 중간에 멈추면(예: 바이러스 검사가 파일을 잠깐 잡음) 옮긴 것을 원래대로 되돌리고 오류를 다시 던진다 —
  // 지금 DB 가 제자리에 있어야 계산대가 새 빈 DB 를 만들지 않고, pending 도 남아 다음에 켤 때 다시 시도한다 (CONTROL N1)
  const keptDir = path.join(path.dirname(dbPath), `before-restore-${stamp}`);
  const moved: [from: string, to: string][] = [];
  let swapped = false;
  try {
    mkdirSync(keptDir, { recursive: true });
    for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      if (!existsSync(f)) continue;
      const to = path.join(keptDir, path.basename(f));
      renameSync(f, to);
      moved.push([f, to]);
    }
    renameSync(pending, dbPath);
    swapped = true;
  } catch (error) {
    try {
      if (swapped) renameSync(dbPath, pending);
      for (const [from, to] of moved.reverse()) renameSync(to, from);
      rmSync(keptDir, { recursive: true, force: true });
    } catch {
      // 되돌리기마저 실패하면 파일은 keptDir 에 남는다 — 계산대는 DB 가 없으면 새로 만들지 않고 멈춘다
    }
    throw error;
  }
  for (const f of [`${dbPath}-wal`, `${dbPath}-shm`]) rmSync(f, { force: true });
  rmSync(pendingMetaPath(dbPath), { force: true });
  const result: RestoreApplyResult = { applied: true, reason: null, keptAt: keptDir, ...base };
  writeJsonAtomic(resultPath(dbPath), result);
  return result;
}

/** 허브가 켜질 때 한 번 읽고 지운다 (감사 기록용) */
export function consumeRestoreResult(dbPath: string): RestoreApplyResult | null {
  const file = resultPath(dbPath);
  const result = readJson<RestoreApplyResult>(file);
  if (existsSync(file)) rmSync(file, { force: true });
  return result;
}

/** 크기 · 시각 — 백업 목록 표시용 */
export function backupFileStat(file: string): { size: number; modifiedAt: string } {
  const st = statSync(file);
  return { size: st.size, modifiedAt: st.mtime.toISOString() };
}
