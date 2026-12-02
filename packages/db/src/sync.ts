// 2-PC 분리 동기화의 DB 쪽 (설계: docs/03-two-pc-sync.md)
//
// - 원본 분담: 설정·메뉴·사원·테이블 = 관리자 PC, 주문·결제·반품·시재·마감·회원 = 메인 계산대, 변경로그 = 양쪽 합치기.
// - 연결되면 SQLite 트리거가 "자기가 원본인 행"의 변경을 sync_changes 에 적고(코드의 쓰기 경로와 상관없이 빠짐없이),
//   "상대가 원본인 행"에 쓰려 하면 막는다. 받아 쓰는 동안(sync_state.applying = 1)에는 적지도 막지도 않는다.
// - 받는 쪽은 그 행의 "지금 내용"을 받아 덮어쓴다 — 같은 것을 두 번 받아도 결과가 같다.
import type Database from 'better-sqlite3';

export type SyncSide = 'MAIN' | 'ADMIN';
type Owner = SyncSide | 'BOTH';

interface SyncTableSpec {
  name: string;
  pk: string;
  owner: Owner;
  /** 각 PC 따로 두는 열 (보내지도 받지도 않는다) */
  local?: readonly string[];
  /** 관리자 PC 원본 테이블 안에서 메인이 원본인 운영 값 열 */
  mainCols?: readonly string[];
}

/** 동기화 대상 테이블 — 순서는 스냅샷을 넣는 순서이기도 하다 */
export const SYNC_TABLES: readonly SyncTableSpec[] = [
  // 관리자 PC 원본
  {
    name: 'store_settings',
    pk: 'id',
    owner: 'ADMIN',
    local: ['config_version', 'updated_at', 'backup_dir'],
    // 사장님앱 설정(목표 매출 등)은 사장님앱 → 메인으로 들어온다
    mainCols: ['remote_viewer_url'],
  },
  { name: 'categories', pk: 'category_id', owner: 'ADMIN' },
  // 옵션 항목의 품절 표시는 items_json 안에 있다 — 항목 ID 별로 합친다 (mergeOptionItems)
  { name: 'option_groups', pk: 'group_id', owner: 'ADMIN', mainCols: ['items_json'] },
  { name: 'products', pk: 'product_id', owner: 'ADMIN', mainCols: ['sold_out_yn', 'sold_out_info_json'] },
  { name: 'dining_tables', pk: 'table_id', owner: 'ADMIN' },
  { name: 'printers', pk: 'printer_id', owner: 'ADMIN' },
  { name: 'print_templates', pk: 'template_id', owner: 'ADMIN' },
  { name: 'kitchen_stations', pk: 'station_code', owner: 'ADMIN' },
  { name: 'roles', pk: 'role_id', owner: 'ADMIN' },
  // PIN 은 메인 PC 에서도 바꾼다(기본 PIN 변경) — pin_changed_at 이 나중인 쪽이 이긴다
  { name: 'employees', pk: 'employee_id', owner: 'ADMIN', local: ['last_login_at', 'ui_lang'], mainCols: ['pin_hash', 'pin_changed_at'] },
  // 메인 계산대 원본
  { name: 'business_days', pk: 'sale_date', owner: 'MAIN' },
  { name: 'members', pk: 'member_id', owner: 'MAIN' },
  { name: 'member_point_logs', pk: 'log_id', owner: 'MAIN' },
  { name: 'attendance_logs', pk: 'attendance_id', owner: 'MAIN' },
  { name: 'cash_io_logs', pk: 'io_id', owner: 'MAIN' },
  { name: 'order_tickets', pk: 'ticket_id', owner: 'MAIN' },
  { name: 'order_lines', pk: 'line_id', owner: 'MAIN' },
  { name: 'sale_receipts', pk: 'receipt_id', owner: 'MAIN' },
  { name: 'payments', pk: 'payment_id', owner: 'MAIN' },
  { name: 'refund_records', pk: 'refund_id', owner: 'MAIN' },
  { name: 'kds_tickets', pk: 'kds_ticket_id', owner: 'MAIN' },
  // 양쪽 (서로 없는 것만 더한다 — ID 가 겹치지 않는다)
  { name: 'audit_logs', pk: 'audit_id', owner: 'BOTH' },
];

const SPEC_BY_NAME = new Map(SYNC_TABLES.map((s) => [s.name, s]));

export type SyncRow = Record<string, unknown>;
export interface SyncChange {
  seq: number;
  tbl: string;
  pk: string;
  op: 'U' | 'D';
  /** op 가 U 면 보내는 쪽의 지금 내용 (그새 지워졌으면 null) */
  row: SyncRow | null;
}

export interface SyncStateRow {
  side: SyncSide | null;
  linked: boolean;
  applying: boolean;
  /** 관리자 PC: 메인에 보낼 열쇠 */
  token: string | null;
  /** 메인: 열쇠의 해시 */
  tokenHash: string | null;
  /** 관리자 PC: 메인 주소 */
  peerUrl: string | null;
  peerHubUid: string | null;
  peerLabel: string | null;
  /** 관리자 PC: 메인에서 받은 마지막 순번 · 메인: 관리자 PC 가 받았다고 알려 온 순번 */
  cursor: number;
  /** 메인: 관리자 PC 변경을 반영한 마지막 순번 (같은 건을 두 번 반영하지 않게) */
  peerAppliedSeq: number;
  lastPeerAt: string | null;
  linkedAt: string | null;
}

const SYNC_DDL = `
CREATE TABLE IF NOT EXISTS sync_state (
  id TEXT PRIMARY KEY,
  side TEXT,
  linked INTEGER NOT NULL DEFAULT 0,
  applying INTEGER NOT NULL DEFAULT 0,
  token TEXT,
  token_hash TEXT,
  peer_url TEXT,
  peer_hub_uid TEXT,
  peer_label TEXT,
  cursor INTEGER NOT NULL DEFAULT 0,
  peer_applied_seq INTEGER NOT NULL DEFAULT 0,
  last_peer_at TEXT,
  linked_at TEXT
);
INSERT OR IGNORE INTO sync_state (id) VALUES ('MAIN');
CREATE TABLE IF NOT EXISTS sync_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl TEXT NOT NULL,
  pk TEXT NOT NULL,
  op TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_media_pending (
  filename TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
`;

const NOW_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const NOT_APPLYING = "(SELECT applying FROM sync_state WHERE id = 'MAIN') = 0";

/** openLiteDb 가 부른다: 동기화 표 · 사원 PIN 변경 시각 열 (예전 DB 에는 열을 더한다) */
export function ensureSyncSchema(sqlite: Database.Database): void {
  sqlite.exec(SYNC_DDL);
  const empCols = (sqlite.prepare('PRAGMA table_info(employees)').all() as { name: string }[]).map((c) => c.name);
  if (!empCols.includes('pin_changed_at')) sqlite.exec('ALTER TABLE employees ADD COLUMN pin_changed_at TEXT');
  // PIN 을 바꾼 시각 — 코드가 따로 적지 않으면 트리거가 적는다 (동기화로 받아 쓸 때는 받은 시각을 그대로 둔다)
  // 동기화로 받아 쓰는 중(applying)에는 찍지 않는다 — 받은 시각(또는 빈 값)을 그대로 둬야 "나중에 바꾼 쪽" 판정이 맞다
  sqlite.exec(`
DROP TRIGGER IF EXISTS employees_pin_changed_u;
DROP TRIGGER IF EXISTS employees_pin_changed_i;
CREATE TRIGGER employees_pin_changed_u AFTER UPDATE OF pin_hash ON employees
WHEN NEW.pin_changed_at IS OLD.pin_changed_at AND ${NOT_APPLYING}
BEGIN UPDATE employees SET pin_changed_at = ${NOW_SQL} WHERE employee_id = NEW.employee_id; END;
CREATE TRIGGER employees_pin_changed_i AFTER INSERT ON employees
WHEN NEW.pin_changed_at IS NULL AND ${NOT_APPLYING}
BEGIN UPDATE employees SET pin_changed_at = ${NOW_SQL} WHERE employee_id = NEW.employee_id; END;
`);
}

// ------------------------------------------------------------------ 상태

export function readSyncState(sqlite: Database.Database): SyncStateRow {
  const r = sqlite.prepare("SELECT * FROM sync_state WHERE id = 'MAIN'").get() as Record<string, unknown>;
  return {
    side: (r.side as SyncSide | null) ?? null,
    linked: Boolean(r.linked),
    applying: Boolean(r.applying),
    token: (r.token as string | null) ?? null,
    tokenHash: (r.token_hash as string | null) ?? null,
    peerUrl: (r.peer_url as string | null) ?? null,
    peerHubUid: (r.peer_hub_uid as string | null) ?? null,
    peerLabel: (r.peer_label as string | null) ?? null,
    cursor: Number(r.cursor ?? 0),
    peerAppliedSeq: Number(r.peer_applied_seq ?? 0),
    lastPeerAt: (r.last_peer_at as string | null) ?? null,
    linkedAt: (r.linked_at as string | null) ?? null,
  };
}

const STATE_COLUMNS: Record<keyof Omit<SyncStateRow, 'applying'>, string> = {
  side: 'side',
  linked: 'linked',
  token: 'token',
  tokenHash: 'token_hash',
  peerUrl: 'peer_url',
  peerHubUid: 'peer_hub_uid',
  peerLabel: 'peer_label',
  cursor: 'cursor',
  peerAppliedSeq: 'peer_applied_seq',
  lastPeerAt: 'last_peer_at',
  linkedAt: 'linked_at',
};

export function updateSyncState(sqlite: Database.Database, patch: Partial<Omit<SyncStateRow, 'applying'>>): void {
  const entries = Object.entries(patch).filter(([k]) => k in STATE_COLUMNS) as [keyof typeof STATE_COLUMNS, unknown][];
  if (entries.length === 0) return;
  const sets = entries.map(([k]) => `${STATE_COLUMNS[k]} = ?`).join(', ');
  const values = entries.map(([, v]) => (typeof v === 'boolean' ? (v ? 1 : 0) : v));
  sqlite.prepare(`UPDATE sync_state SET ${sets} WHERE id = 'MAIN'`).run(...values);
}

// ------------------------------------------------------------------ 트리거 (변경 기록 · 쓰기 막기)

const columnCache = new WeakMap<Database.Database, Map<string, string[]>>();
function columnsOf(sqlite: Database.Database, table: string): string[] {
  let byTable = columnCache.get(sqlite);
  if (!byTable) {
    byTable = new Map();
    columnCache.set(sqlite, byTable);
  }
  let cols = byTable.get(table);
  if (!cols) {
    cols = (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    byTable.set(table, cols);
  }
  return cols;
}

/** 이 PC 가 보내야 하는 열 (UPDATE OF 목록) */
function trackedColumns(sqlite: Database.Database, spec: SyncTableSpec, side: SyncSide): string[] {
  const all = columnsOf(sqlite, spec.name).filter((c) => !spec.local?.includes(c));
  if (spec.owner === side) return all;
  if (spec.owner === 'ADMIN' && side === 'MAIN') return [...(spec.mainCols ?? [])];
  return [];
}

/** 이 PC 에서 막아야 하는 열 (상대가 원본인 열) */
function guardedColumns(sqlite: Database.Database, spec: SyncTableSpec, side: SyncSide): string[] {
  if (spec.owner === side || spec.owner === 'BOTH') return [];
  const all = columnsOf(sqlite, spec.name).filter((c) => !spec.local?.includes(c));
  return side === 'MAIN' ? all.filter((c) => !spec.mainCols?.includes(c)) : all;
}

export function dropSyncTriggers(sqlite: Database.Database): void {
  const names = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND (name LIKE 'sync\\_t\\_%' ESCAPE '\\' OR name LIKE 'sync\\_g\\_%' ESCAPE '\\')")
    .all() as { name: string }[];
  for (const { name } of names) sqlite.exec(`DROP TRIGGER IF EXISTS "${name}"`);
}

export function installSyncTriggers(sqlite: Database.Database, side: SyncSide): void {
  dropSyncTriggers(sqlite);
  const sql: string[] = [];
  const log = (tbl: string, pkExpr: string, op: 'U' | 'D') => `INSERT INTO sync_changes (tbl, pk, op) VALUES ('${tbl}', ${pkExpr}, '${op}');`;
  const raise = `SELECT RAISE(ABORT, 'SYNC_READONLY_${side}');`;
  for (const spec of SYNC_TABLES) {
    const t = spec.name;
    const pk = spec.pk;
    // 변경 기록
    if (spec.owner === side || spec.owner === 'BOTH') {
      sql.push(`CREATE TRIGGER sync_t_${t}_i AFTER INSERT ON ${t} WHEN ${NOT_APPLYING} BEGIN ${log(t, `NEW.${pk}`, 'U')} END;`);
    }
    if (spec.owner === side) {
      sql.push(`CREATE TRIGGER sync_t_${t}_d AFTER DELETE ON ${t} WHEN ${NOT_APPLYING} BEGIN ${log(t, `OLD.${pk}`, 'D')} END;`);
    }
    const tracked = trackedColumns(sqlite, spec, side);
    if (tracked.length > 0 && spec.owner !== 'BOTH') {
      sql.push(`CREATE TRIGGER sync_t_${t}_u AFTER UPDATE OF ${tracked.join(', ')} ON ${t} WHEN ${NOT_APPLYING} BEGIN ${log(t, `NEW.${pk}`, 'U')} END;`);
    }
    // 쓰기 막기 (상대가 원본인 행)
    if (spec.owner !== side && spec.owner !== 'BOTH') {
      sql.push(`CREATE TRIGGER sync_g_${t}_i BEFORE INSERT ON ${t} WHEN ${NOT_APPLYING} BEGIN ${raise} END;`);
      sql.push(`CREATE TRIGGER sync_g_${t}_d BEFORE DELETE ON ${t} WHEN ${NOT_APPLYING} BEGIN ${raise} END;`);
      const guarded = guardedColumns(sqlite, spec, side);
      if (guarded.length > 0) {
        sql.push(`CREATE TRIGGER sync_g_${t}_u BEFORE UPDATE OF ${guarded.join(', ')} ON ${t} WHEN ${NOT_APPLYING} BEGIN ${raise} END;`);
      }
    }
  }
  sqlite.exec(sql.join('\n'));
}

// ------------------------------------------------------------------ 보내는 쪽: 변경 읽기 · 스냅샷

export function latestChangeSeq(sqlite: Database.Database): number {
  const r = sqlite.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'sync_changes'").get() as { seq: number } | undefined;
  return Number(r?.seq ?? 0);
}

export function pendingChangeCount(sqlite: Database.Database, after = 0): number {
  return Number((sqlite.prepare('SELECT COUNT(*) AS n FROM sync_changes WHERE seq > ?').get(after) as { n: number }).n);
}

/**
 * after 다음 변경을 limit 건까지, 각 행의 지금 내용과 함께. 같은 행이 여러 번 바뀌었으면 마지막 것만 남긴다
 * (그 행의 지금 내용을 보내므로 앞의 것은 의미가 없다).
 */
export function readChanges(sqlite: Database.Database, after: number, limit = 500): { changes: SyncChange[]; lastSeq: number; more: boolean } {
  const rows = sqlite.prepare('SELECT seq, tbl, pk, op FROM sync_changes WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit + 1) as {
    seq: number;
    tbl: string;
    pk: string;
    op: 'U' | 'D';
  }[];
  const more = rows.length > limit;
  const page = more ? rows.slice(0, limit) : rows;
  const lastSeq = page.length > 0 ? page[page.length - 1]!.seq : after;
  // 같은 행은 처음 나온 자리에 한 번만 (그 행의 지금 내용을 보낸다). 마지막 자리로 옮기면 "A 의 번호를 바꾼 뒤 B 가 A 의 옛 번호를 씀"
  // 같은 순서가 뒤집혀 UNIQUE 충돌이 난다
  const seen = new Set<string>();
  const changes: SyncChange[] = [];
  page.forEach((r) => {
    const key = `${r.tbl}\u0000${r.pk}`;
    if (seen.has(key)) return;
    seen.add(key);
    const spec = SPEC_BY_NAME.get(r.tbl);
    if (!spec) return;
    const row = r.op === 'U' ? ((sqlite.prepare(`SELECT * FROM ${spec.name} WHERE ${spec.pk} = ?`).get(r.pk) as SyncRow | undefined) ?? null) : null;
    changes.push({ seq: r.seq, tbl: r.tbl, pk: r.pk, op: row ? 'U' : 'D', row });
  });
  return { changes, lastSeq, more };
}

export function pruneChanges(sqlite: Database.Database, upToSeq: number): void {
  sqlite.prepare('DELETE FROM sync_changes WHERE seq <= ?').run(upToSeq);
}

export interface SyncSnapshot {
  seq: number;
  tables: Record<string, SyncRow[]>;
}

/** 동기화 대상 전체 (메인 → 처음 연결하는 관리자 PC). 한 번의 읽기 트랜잭션이라 시점이 일관된다 */
export function buildSnapshot(sqlite: Database.Database): SyncSnapshot {
  return sqlite.transaction(() => {
    const tables: Record<string, SyncRow[]> = {};
    for (const spec of SYNC_TABLES) tables[spec.name] = sqlite.prepare(`SELECT * FROM ${spec.name}`).all() as SyncRow[];
    return { seq: latestChangeSeq(sqlite), tables };
  })();
}

// ------------------------------------------------------------------ 받는 쪽: 반영

type OptionItem = { itemId?: string; soldOutYn?: boolean } & Record<string, unknown>;
const parseItems = (json: unknown): OptionItem[] => {
  try {
    const v = JSON.parse(typeof json === 'string' ? json : '[]') as unknown;
    return Array.isArray(v) ? (v as OptionItem[]) : [];
  } catch {
    return [];
  }
};

/** 옵션 항목 합치기: 항목 내용은 base, 품절 표시는 soldOutFrom (같은 itemId 가 있을 때) */
function mergeOptionItems(base: unknown, soldOutFrom: unknown): string {
  const flags = new Map(parseItems(soldOutFrom).map((it) => [it.itemId, Boolean(it.soldOutYn)]));
  return JSON.stringify(parseItems(base).map((it) => (flags.has(it.itemId) ? { ...it, soldOutYn: flags.get(it.itemId) } : it)));
}

const newer = (a: unknown, b: unknown) => String(a ?? '') > String(b ?? '');

/**
 * store_settings.payment_config_json 안의 PC 별 값: 이 허브의 식별값(hubUid — 기기들이 매장 계산대를 알아보는 지문)과
 * 이 PC 의 네트워크 구성(customNet). 결제 설정은 관리자 PC 원본이지만 이 두 값은 각 PC 의 것을 남긴다.
 */
const PER_PC_PAYMENT_KEYS = ['hubUid', 'customNet'] as const;
function keepPerPcPaymentKeys(incoming: unknown, local: unknown): string {
  const parse = (v: unknown): Record<string, unknown> => {
    try {
      const o = JSON.parse(typeof v === 'string' && v ? v : '{}') as unknown;
      return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const out = parse(incoming);
  const mine = parse(local);
  for (const k of PER_PC_PAYMENT_KEYS) {
    if (k in mine) out[k] = mine[k];
    else delete out[k];
  }
  return JSON.stringify(out);
}

function setApplying(sqlite: Database.Database, on: boolean) {
  sqlite.prepare("UPDATE sync_state SET applying = ? WHERE id = 'MAIN'").run(on ? 1 : 0);
}

/**
 * 이 PC 만의 결제 설정 값(PER_PC_PAYMENT_KEYS — 지금은 네트워크 구성 customNet)을 쓴다.
 * 상대 PC 로 가지 않는 값이라 변경 기록을 남기지 않고, 연결된 메인의 읽기 전용 검사도 받지 않는다.
 * (예전에는 매장 설정 전체 저장에 섞여 있어, 연결된 메인 PC 에서는 자기 네트워크 값도 바꿀 수 없었다)
 */
export function writePerPcPaymentKey(sqlite: Database.Database, key: 'customNet', value: unknown): void {
  sqlite.transaction(() => {
    const row = sqlite.prepare("SELECT payment_config_json AS j FROM store_settings WHERE id = 'MAIN'").get() as { j: string | null } | undefined;
    if (!row) return;
    let cfg: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.j || '{}') as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cfg = parsed as Record<string, unknown>;
    } catch {
      // 깨진 값이면 새로 만든다
    }
    cfg[key] = value;
    setApplying(sqlite, true);
    try {
      sqlite
        .prepare("UPDATE store_settings SET payment_config_json = ?, config_version = config_version + 1, updated_at = ? WHERE id = 'MAIN'")
        .run(JSON.stringify(cfg), new Date().toISOString());
    } finally {
      setApplying(sqlite, false);
    }
  })();
}

/** 한 행 반영. 반영했으면 true */
function applyOne(sqlite: Database.Database, from: SyncSide, change: SyncChange): boolean {
  const spec = SPEC_BY_NAME.get(change.tbl);
  if (!spec) return false;
  const fromOwner = spec.owner === from;
  const t = spec.name;
  const current = sqlite.prepare(`SELECT * FROM ${t} WHERE ${spec.pk} = ?`).get(change.pk) as SyncRow | undefined;

  if (change.op === 'D' || !change.row) {
    if (!fromOwner || !current) return false;
    sqlite.prepare(`DELETE FROM ${t} WHERE ${spec.pk} = ?`).run(change.pk);
    return true;
  }

  const row = change.row;
  const cols = columnsOf(sqlite, t).filter((c) => c in row && !spec.local?.includes(c));

  if (spec.owner === 'BOTH') {
    if (current) return false;
    sqlite.prepare(`INSERT OR IGNORE INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]));
    return true;
  }

  const values: SyncRow = {};
  if (fromOwner) {
    for (const c of cols) values[c] = row[c];
    if (current && spec.owner === 'ADMIN') {
      // 관리자 PC 원본 행을 메인에 반영: 메인이 원본인 운영 값은 메인 것을 그대로 둔다
      for (const c of spec.mainCols ?? []) delete values[c];
      if (t === 'option_groups') values.items_json = mergeOptionItems(row.items_json, current.items_json);
      if (t === 'store_settings' && 'payment_config_json' in values) {
        values.payment_config_json = keepPerPcPaymentKeys(values.payment_config_json, current.payment_config_json);
      }
    }
  } else {
    // 메인 → 관리자 PC: 관리자 PC 원본 행의 운영 값 열만
    if (!current || from !== 'MAIN') return false;
    for (const c of spec.mainCols ?? []) if (c in row) values[c] = row[c];
    if (t === 'option_groups') values.items_json = mergeOptionItems(current.items_json, row.items_json);
  }
  // PIN 은 나중에 바꾼 쪽이 이긴다 (양쪽 모두)
  if (t === 'employees' && current) {
    if (newer(row.pin_changed_at, current.pin_changed_at)) {
      values.pin_hash = row.pin_hash;
      values.pin_changed_at = row.pin_changed_at;
    } else {
      delete values.pin_hash;
      delete values.pin_changed_at;
    }
  }

  const keys = Object.keys(values);
  if (current) {
    if (keys.length === 0) return false;
    sqlite.prepare(`UPDATE ${t} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${spec.pk} = ?`).run(...keys.map((k) => values[k]), change.pk);
  } else {
    sqlite.prepare(`INSERT INTO ${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => values[k]));
  }
  return true;
}

/**
 * 상대가 보낸 변경을 한 트랜잭션으로 반영한다 (변경 기록 · 쓰기 막기 트리거는 잠시 쉰다).
 * `after` 는 같은 트랜잭션 안에서 부를 일 (커서 저장 등). 반영한 행 수와, 바뀐 테이블 이름을 돌려준다.
 */
export interface SyncApplyFailure {
  tbl: string;
  pk: string;
  error: string;
}

export function applyChanges(
  sqlite: Database.Database,
  from: SyncSide,
  changes: readonly SyncChange[],
  after?: () => void,
): { applied: number; tables: string[]; failed: SyncApplyFailure[] } {
  return sqlite.transaction(() => {
    setApplying(sqlite, true);
    let applied = 0;
    const tables = new Set<string>();
    // 한 건이 UNIQUE 등으로 실패해도 나머지는 반영한다 — 실패한 건은 순서 탓일 수 있어 끝에서 한 번 더 시도하고,
    // 그래도 안 되면 목록으로 돌려준다 (그 한 건 때문에 주고받기 전체가 영영 멈추지 않게)
    const tryOne = (ch: SyncChange): string | null => {
      sqlite.exec('SAVEPOINT sync_one');
      try {
        if (applyOne(sqlite, from, ch)) {
          applied += 1;
          tables.add(ch.tbl);
        }
        sqlite.exec('RELEASE sync_one');
        return null;
      } catch (err) {
        sqlite.exec('ROLLBACK TO sync_one');
        sqlite.exec('RELEASE sync_one');
        return err instanceof Error ? err.message : String(err);
      }
    };
    try {
      let deferred: SyncChange[] = [];
      for (const ch of changes) if (tryOne(ch) !== null) deferred.push(ch);
      const failed: SyncApplyFailure[] = [];
      if (deferred.length > 0) {
        const again = deferred;
        deferred = [];
        for (const ch of again) {
          const error = tryOne(ch);
          if (error !== null) failed.push({ tbl: ch.tbl, pk: ch.pk, error });
        }
      }
      after?.();
      return { applied, tables: [...tables], failed };
    } finally {
      setApplying(sqlite, false);
    }
  })();
}

/**
 * 처음 연결하는 관리자 PC: 동기화 대상 테이블을 메인 내용으로 바꾼다. 각 PC 따로 두는 열(백업 폴더 · 설정 버전 등)은
 * 이 PC 의 값을 남기고, 설정 버전은 올려서 이 PC 화면들이 새로 읽게 한다.
 */
export function applySnapshot(sqlite: Database.Database, snap: SyncSnapshot): void {
  sqlite.transaction(() => {
    setApplying(sqlite, true);
    try {
      for (const spec of SYNC_TABLES) {
        // 버전이 다른 메인이 보낸 스냅샷에 없는 테이블은 비우지 않는다
        if (!(spec.name in snap.tables)) continue;
        const rows = snap.tables[spec.name] ?? [];
        if (spec.owner === 'BOTH') {
          // 변경로그: 이 PC 의 기록은 남기고 메인 것을 더한다
          const cols = columnsOf(sqlite, spec.name);
          for (const row of rows) {
            const use = cols.filter((c) => c in row);
            sqlite.prepare(`INSERT OR IGNORE INTO ${spec.name} (${use.join(', ')}) VALUES (${use.map(() => '?').join(', ')})`).run(...use.map((c) => row[c]));
          }
          continue;
        }
        const keepLocal = new Map<unknown, SyncRow>();
        const localCols = spec.name === 'store_settings' ? [...(spec.local ?? []), 'payment_config_json'] : (spec.local ?? []);
        if (localCols.length) {
          for (const old of sqlite.prepare(`SELECT ${[spec.pk, ...localCols].join(', ')} FROM ${spec.name}`).all() as SyncRow[]) {
            keepLocal.set(old[spec.pk], old);
          }
        }
        sqlite.prepare(`DELETE FROM ${spec.name}`).run();
        const tableCols = columnsOf(sqlite, spec.name);
        for (const row of rows) {
          const old = keepLocal.get(row[spec.pk]);
          const merged: SyncRow = { ...row, ...(old ?? {}) };
          // 결제 설정은 메인 것을 받되, 그 안의 PC 별 값(이 허브의 식별값 · 네트워크 구성)은 이 PC 것을 남긴다
          if (spec.name === 'store_settings') merged.payment_config_json = keepPerPcPaymentKeys(row.payment_config_json, old?.payment_config_json);
          const cols = tableCols.filter((c) => c in merged);
          sqlite.prepare(`INSERT INTO ${spec.name} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => merged[c]));
        }
      }
      sqlite.prepare("UPDATE store_settings SET config_version = config_version + 1 WHERE id = 'MAIN'").run();
      sqlite.prepare('DELETE FROM sync_changes').run();
      sqlite.prepare('DELETE FROM sync_media_pending').run();
      // 관리자 웹 계정은 각 PC 따로지만, 메인 자료에 없는(또는 퇴사한) 사원에 묶인 계정은 로그인할 수 없다.
      // 남겨 두면 "이미 설정됨"으로 최초 계정도 못 만들어 관리자 웹에 아무도 못 들어간다 — 지운다 (이 PC 에서 다시 만든다)
      sqlite
        .prepare(
          "DELETE FROM admin_web_accounts WHERE employee_id NOT IN (SELECT employee_id FROM employees WHERE active_yn = 1 AND status != 'LEFT')",
        )
        .run();
    } finally {
      setApplying(sqlite, false);
    }
  })();
}

/** 동기화 테이블인지 (허브가 테이블 이름을 받을 때 확인용) */
export function isSyncTable(name: string): boolean {
  return SPEC_BY_NAME.has(name);
}

// ------------------------------------------------------------------ 사진 · 광고 파일 (관리자 PC 에서 올린 것 → 메인)

export function queuePendingMedia(sqlite: Database.Database, filename: string): void {
  sqlite.prepare('INSERT OR IGNORE INTO sync_media_pending (filename, created_at) VALUES (?, ?)').run(filename, new Date().toISOString());
}

export function listPendingMedia(sqlite: Database.Database, limit = 20): string[] {
  return (sqlite.prepare('SELECT filename FROM sync_media_pending ORDER BY created_at LIMIT ?').all(limit) as { filename: string }[]).map((r) => r.filename);
}

export function clearPendingMedia(sqlite: Database.Database, filename: string): void {
  sqlite.prepare('DELETE FROM sync_media_pending WHERE filename = ?').run(filename);
}
