import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { fsyncFile } from './restore.js';
import path from 'node:path';
import {
  DEFAULT_ADS_CONFIG,
  DEFAULT_MEMBERSHIP_POLICY,
  DEFAULT_PRINT_TEMPLATES,
  getCountryProfile,
  legacyTableLabelToNumber,
  ratioRefundTaxParts,
  SAMPLE_STORE_INFO,
  type PrintTemplateKind,
} from '@poscraft-lite/core';
import {
  KTTEOK_CATEGORIES,
  KTTEOK_LABELS,
  KTTEOK_OPTION_GROUPS,
  KTTEOK_PRODUCTS,
  KTTEOK_SEMARANG_META,
  KTTEOK_STATIONS,
  convertKTteokPrice,
} from './ktteok-catalog-seed.js';
import * as schema from './schema.js';
import { ensureSyncSchema } from './sync.js';

export type LiteDb = BetterSQLite3Database<typeof schema>;

export interface OpenedLiteDb {
  sqlite: Database.Database;
  db: LiteDb;
  dbPath: string;
  close(): void;
}

// i18n-ignore-start (data: SQL column DEFAULT values — schema data, same as schema.ts defaults)
const BOOTSTRAP_DDL = `
CREATE TABLE IF NOT EXISTS store_settings (
  id TEXT PRIMARY KEY,
  store_code TEXT NOT NULL,
  store_name TEXT NOT NULL,
  biz_no TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL,
  currency TEXT NOT NULL,
  timezone TEXT NOT NULL,
  tax_preset_id TEXT NOT NULL,
  operation_mode TEXT NOT NULL DEFAULT 'POSTPAID',
  member_enabled INTEGER NOT NULL DEFAULT 1,
  member_point_rate_bp INTEGER NOT NULL DEFAULT 300,
  membership_policy_json TEXT NOT NULL DEFAULT '{}',
  cdp_enabled INTEGER NOT NULL DEFAULT 1,
  cdp_idle_message TEXT NOT NULL DEFAULT '어서 오세요! 주문 내역과 적립 안내가 이곳에 표시됩니다.',
  ads_config_json TEXT NOT NULL DEFAULT '{}',
  table_order_config_json TEXT NOT NULL DEFAULT '{}',
  store_hours_json TEXT NOT NULL DEFAULT '{}',
  discount_presets_json TEXT NOT NULL DEFAULT '[]',
  custom_labels_json TEXT NOT NULL DEFAULT '[]',
  memo_presets_json TEXT NOT NULL DEFAULT '[]',
  payment_test_mode TEXT NOT NULL DEFAULT 'OFF',
  payment_config_json TEXT NOT NULL DEFAULT '{}',
  printer_config_json TEXT NOT NULL DEFAULT '{}',
  receipt_footer_text TEXT NOT NULL DEFAULT '방문해 주셔서 감사합니다!',
  backup_retention_days INTEGER NOT NULL DEFAULT 30,
  takeout_service_charge INTEGER NOT NULL DEFAULT 0,
  device_admin_pin_salt TEXT,
  device_admin_pin_hash TEXT,
  backup_dir TEXT,
  remote_viewer_enabled INTEGER NOT NULL DEFAULT 0,
  remote_viewer_url TEXT,
  remote_viewer_api_key TEXT,
  config_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  setup_completed_at TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  category_id TEXT PRIMARY KEY,
  code TEXT NOT NULL DEFAULT 'C01',
  name TEXT NOT NULL,
  name_i18n_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  active_yn INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS option_groups (
  group_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_i18n_json TEXT NOT NULL DEFAULT '{}',
  required_yn INTEGER NOT NULL DEFAULT 0,
  multi_select_yn INTEGER NOT NULL DEFAULT 0,
  min_select INTEGER NOT NULL DEFAULT 0,
  max_select INTEGER NOT NULL DEFAULT 1,
  items_json TEXT NOT NULL DEFAULT '[]',
  active_yn INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS products (
  product_id TEXT PRIMARY KEY,
  code TEXT NOT NULL DEFAULT 'P001',
  category_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kitchen_name TEXT NOT NULL DEFAULT '',
  name_i18n_json TEXT NOT NULL DEFAULT '{}',
  description TEXT NOT NULL DEFAULT '',
  description_i18n_json TEXT NOT NULL DEFAULT '{}',
  price INTEGER NOT NULL,
  cost_price INTEGER NOT NULL DEFAULT 0,
  tax_category TEXT NOT NULL DEFAULT 'TAXABLE',
  station_code TEXT NOT NULL DEFAULT 'HOT',
  tile_color TEXT NOT NULL DEFAULT 'slate',
  image_url TEXT,
  images_json TEXT NOT NULL DEFAULT '[]',
  labels_json TEXT NOT NULL DEFAULT '[]',
  channel_visibility_json TEXT NOT NULL DEFAULT '["POS","TABLE_ORDER"]',
  max_qty_per_order INTEGER,
  option_group_ids_json TEXT NOT NULL DEFAULT '[]',
  sold_out_yn INTEGER NOT NULL DEFAULT 0,
  sold_out_info_json TEXT,
  active_yn INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS dining_tables (
  table_id TEXT PRIMARY KEY,
  zone_name TEXT NOT NULL DEFAULT '메인홀',
  table_no INTEGER NOT NULL,
  label TEXT NOT NULL,
  seats INTEGER NOT NULL DEFAULT 4,
  shape TEXT NOT NULL DEFAULT 'RECT',
  pos_x INTEGER NOT NULL DEFAULT 0,
  pos_y INTEGER NOT NULL DEFAULT 0,
  active_yn INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS printers (
  printer_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'RECEIPT',
  conn_type TEXT NOT NULL DEFAULT 'LAN',
  address TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 9100,
  paper_width INTEGER NOT NULL DEFAULT 80,
  copies INTEGER NOT NULL DEFAULT 1,
  flip INTEGER NOT NULL DEFAULT 0,
  command_lang TEXT NOT NULL DEFAULT 'ESCPOS',
  owner_pos_no TEXT NOT NULL DEFAULT '',
  open_drawer_yn INTEGER NOT NULL DEFAULT 1,
  active_yn INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS print_templates (
  template_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  paper_width INTEGER NOT NULL DEFAULT 80,
  code_text TEXT NOT NULL,
  active_yn INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS kitchen_stations (
  station_code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_i18n_json TEXT NOT NULL DEFAULT '{}',
  cook_yn INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  output_type TEXT NOT NULL DEFAULT 'BOTH',
  printer_id TEXT,
  fallback_printer_id TEXT,
  warn_min INTEGER NOT NULL DEFAULT 10,
  late_min INTEGER NOT NULL DEFAULT 15,
  sort_order INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS roles (
  role_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  pos_permissions_json TEXT NOT NULL DEFAULT '["*"]',
  menu_permissions_json TEXT NOT NULL DEFAULT '["*"]'
);

CREATE TABLE IF NOT EXISTS employees (
  employee_id TEXT PRIMARY KEY,
  emp_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '사원',
  role_id TEXT NOT NULL DEFAULT 'ROLE-OWNER',
  pin_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  email TEXT,
  hired_at TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  ui_lang TEXT,
  last_login_at TEXT,
  active_yn INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS attendance_logs (
  attendance_id TEXT PRIMARY KEY,
  sale_date TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  emp_no TEXT NOT NULL,
  employee_name TEXT NOT NULL,
  clock_in TEXT NOT NULL,
  clock_out TEXT,
  worked_min INTEGER,
  memo TEXT
);

CREATE TABLE IF NOT EXISTS members (
  member_id TEXT PRIMARY KEY,
  phone TEXT NOT NULL UNIQUE,
  name TEXT,
  grade_id TEXT NOT NULL DEFAULT 'GRD-NORMAL',
  birth TEXT,
  gender TEXT,
  points INTEGER NOT NULL DEFAULT 0,
  stamps INTEGER NOT NULL DEFAULT 0,
  total_spent INTEGER NOT NULL DEFAULT 0,
  credit_balance INTEGER NOT NULL DEFAULT 0,
  consent_privacy INTEGER NOT NULL DEFAULT 1,
  consent_marketing INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  last_visit_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS member_point_logs (
  log_id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'POINT',
  type TEXT NOT NULL,
  amount INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  receipt_id TEXT,
  memo TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  audit_id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  action_code TEXT NOT NULL,
  actor_name TEXT NOT NULL DEFAULT '점주(관리자)',
  source TEXT NOT NULL DEFAULT 'WEB',
  target_id TEXT,
  summary TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS business_days (
  sale_date TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  open_cash INTEGER NOT NULL DEFAULT 0,
  close_cash INTEGER,
  expected_cash INTEGER,
  over_short INTEGER,
  opened_by TEXT,
  closed_by TEXT,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  summary_json TEXT
);

CREATE TABLE IF NOT EXISTS cash_io_logs (
  io_id TEXT PRIMARY KEY,
  sale_date TEXT NOT NULL,
  io_type TEXT NOT NULL,
  account_name TEXT NOT NULL DEFAULT '시재 입출금',
  reason TEXT NOT NULL,
  amount INTEGER NOT NULL,
  employee_id TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_tickets (
  ticket_id TEXT PRIMARY KEY,
  sale_date TEXT NOT NULL,
  pos_no TEXT NOT NULL DEFAULT '01',
  table_id TEXT,
  call_no INTEGER,
  service_type TEXT NOT NULL DEFAULT 'DINE_IN',
  channel TEXT NOT NULL DEFAULT 'MAIN_POS',
  status TEXT NOT NULL DEFAULT 'OPEN',
  guest_count INTEGER NOT NULL DEFAULT 1,
  order_discount_type TEXT,
  order_discount_value INTEGER NOT NULL DEFAULT 0,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_lines (
  line_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  unit_price INTEGER NOT NULL,
  option_extra_price INTEGER NOT NULL DEFAULT 0,
  options_summary TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL,
  refunded_qty INTEGER NOT NULL DEFAULT 0,
  line_discount INTEGER NOT NULL DEFAULT 0,
  complimentary_yn INTEGER NOT NULL DEFAULT 0,
  line_net_amount INTEGER NOT NULL DEFAULT 0,
  tax_category TEXT NOT NULL DEFAULT 'TAXABLE',
  station_code TEXT NOT NULL DEFAULT 'HOT',
  round_no INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  cancel_reason TEXT,
  memo TEXT,
  takeout_yn INTEGER NOT NULL DEFAULT 0,
  paid_receipt_id TEXT
);

CREATE TABLE IF NOT EXISTS sale_receipts (
  receipt_id TEXT PRIMARY KEY,
  sale_date TEXT NOT NULL,
  pos_no TEXT NOT NULL DEFAULT '01',
  receipt_no INTEGER NOT NULL,
  ticket_id TEXT NOT NULL,
  table_label TEXT,
  call_no INTEGER,
  service_type TEXT NOT NULL DEFAULT 'DINE_IN',
  channel TEXT NOT NULL DEFAULT 'MAIN_POS',
  cashier_name TEXT NOT NULL DEFAULT 'Admin',
  member_id TEXT,
  earned_points INTEGER NOT NULL DEFAULT 0,
  used_points INTEGER NOT NULL DEFAULT 0,
  gross_subtotal INTEGER NOT NULL,
  discount_total INTEGER NOT NULL,
  service_charge INTEGER NOT NULL,
  taxable_supply INTEGER NOT NULL,
  tax_free_amount INTEGER NOT NULL,
  tax_amount INTEGER NOT NULL,
  rounding_delta INTEGER NOT NULL,
  total_amount INTEGER NOT NULL,
  refunded_amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PAID',
  is_test INTEGER NOT NULL DEFAULT 0,
  paid_at TEXT NOT NULL,
  request_id TEXT,
  origin_receipt_id TEXT,
  free_sale_reason TEXT,
  free_sale_approved_by TEXT,
  tax_snapshot_json TEXT
);

CREATE TABLE IF NOT EXISTS payments (
  payment_id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL,
  tender_kind TEXT NOT NULL,
  provider_code TEXT,
  acquirer_code TEXT,
  amount INTEGER NOT NULL,
  cash_received INTEGER,
  cash_change INTEGER,
  cash_receipt_no TEXT,
  cash_receipt_type TEXT,
  approval_no TEXT,
  masked_card_no TEXT,
  pos_txn_id TEXT NOT NULL,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  canceled_refund_id TEXT
);

CREATE TABLE IF NOT EXISTS refund_records (
  refund_id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL,
  sale_date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  cash_refund_amount INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  lines_json TEXT NOT NULL DEFAULT '[]',
  employee_name TEXT NOT NULL DEFAULT 'Admin',
  is_test INTEGER NOT NULL DEFAULT 0,
  refunded_at TEXT NOT NULL,
  card_cancel_amount INTEGER,
  card_reapproval_amount INTEGER NOT NULL DEFAULT 0,
  reapproval_receipt_id TEXT,
  request_id TEXT,
  tax_amount INTEGER,
  service_charge INTEGER,
  taxable_supply INTEGER,
  tax_free_amount INTEGER,
  rounding_delta INTEGER
);

CREATE TABLE IF NOT EXISTS kds_tickets (
  kds_ticket_id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  station_code TEXT NOT NULL,
  round_no INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'RECEIVED',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS connected_devices (
  device_id TEXT PRIMARY KEY,
  device_kind TEXT NOT NULL,
  label TEXT NOT NULL,
  kds_role TEXT,
  table_id TEXT,
  ip_address TEXT,
  app_version TEXT,
  last_seen_at TEXT NOT NULL,
  hardware_id TEXT
);

CREATE TABLE IF NOT EXISTS admin_web_accounts (
  employee_id TEXT PRIMARY KEY,
  login_id TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS external_access_config (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS external_relay_config (
  id TEXT PRIMARY KEY,
  worker_url TEXT NOT NULL,
  relay_secret TEXT NOT NULL,
  account_id TEXT NOT NULL,
  worker_name TEXT NOT NULL,
  custom_hostname TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS external_devices (
  device_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  label TEXT NOT NULL,
  paired_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);

CREATE TABLE IF NOT EXISTS sync_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  target TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  sent_at TEXT,
  created_at TEXT NOT NULL
);
`;
// i18n-ignore-end

export function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(pin, salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPinHash(pin: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const computed = scryptSync(pin, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (computed.length !== expected.length) return false;
  return timingSafeEqual(computed, expected);
}

/**
 * 관리자 웹 [처음 설정] 마침 시각 (store_settings.setup_completed_at). 예전 DB 에는 열을 더하고,
 * 이미 쓰던 매장(행이 있는 DB)은 마친 것으로 본다 — 업데이트 뒤 운영 중인 매장에 설정 마법사가 뜨지 않게.
 * 2-PC 동기화는 열을 PRAGMA 로 읽으므로 관리자 PC 원본 열로 그대로 따라간다.
 */
function ensureSetupCompletedColumn(sqlite: Database.Database): void {
  const cols = (sqlite.prepare('PRAGMA table_info(store_settings)').all() as { name: string }[]).map((c) => c.name);
  if (cols.includes('setup_completed_at')) return;
  sqlite.exec('ALTER TABLE store_settings ADD COLUMN setup_completed_at TEXT');
  sqlite.exec('UPDATE store_settings SET setup_completed_at = updated_at WHERE setup_completed_at IS NULL');
}

/**
 * 테이블 주문 안의 포장 품목 · 골라서 먼저 결제 (order_lines.takeout_yn · paid_receipt_id, store_settings.takeout_service_charge).
 * 예전 DB 에는 열을 더한다. 2-PC 동기화는 열을 PRAGMA 로 읽으므로 그대로 따라간다.
 */
function ensureTakeoutAndPartialPayColumns(sqlite: Database.Database): void {
  const lineCols = (sqlite.prepare('PRAGMA table_info(order_lines)').all() as { name: string }[]).map((c) => c.name);
  if (!lineCols.includes('takeout_yn')) sqlite.exec('ALTER TABLE order_lines ADD COLUMN takeout_yn INTEGER NOT NULL DEFAULT 0');
  if (!lineCols.includes('paid_receipt_id')) sqlite.exec('ALTER TABLE order_lines ADD COLUMN paid_receipt_id TEXT');
  const setCols = (sqlite.prepare('PRAGMA table_info(store_settings)').all() as { name: string }[]).map((c) => c.name);
  if (!setCols.includes('takeout_service_charge')) sqlite.exec('ALTER TABLE store_settings ADD COLUMN takeout_service_charge INTEGER NOT NULL DEFAULT 0');
  // 기기 고유번호 (같은 태블릿을 다시 깔아도 한 줄로 — connected_devices.hardware_id)
  const devCols = (sqlite.prepare('PRAGMA table_info(connected_devices)').all() as { name: string }[]).map((c) => c.name);
  if (!devCols.includes('hardware_id')) sqlite.exec('ALTER TABLE connected_devices ADD COLUMN hardware_id TEXT');
}

/** 태블릿 관리자 PIN (store_settings.device_admin_pin_salt · _hash) — 예전 DB 에는 열을 더한다 */
function ensureDeviceAdminPinColumns(sqlite: Database.Database): void {
  const cols = (sqlite.prepare('PRAGMA table_info(store_settings)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('device_admin_pin_salt')) sqlite.exec('ALTER TABLE store_settings ADD COLUMN device_admin_pin_salt TEXT');
  if (!cols.includes('device_admin_pin_hash')) sqlite.exec('ALTER TABLE store_settings ADD COLUMN device_admin_pin_hash TEXT');
}

/**
 * 테이블은 번호만 갖는다 (2026-12-01). 예전에 프로그램이 만든 이름("1번" · "Meja 1" …)을 번호로 바꾼다 — DB 를 열 때마다 불러도 된다.
 * 사람이 지은 이름(번호로 읽히지 않는 것)과, 바꾸면 다른 테이블과 번호가 겹치는 이름은 그대로 둔다(관리자 웹에서 직접 고친다).
 */
export function normalizeLegacyTableLabels(opened: { sqlite: Database.Database }): number {
  // 쓰는 테이블 먼저. 겹침은 쓰는 테이블끼리만 본다 — 지운 테이블이 같은 번호를 갖고 있어도 막지 않는다
  const rows = opened.sqlite.prepare('SELECT table_id AS id, label, active_yn AS active FROM dining_tables ORDER BY active_yn DESC, table_no').all() as { id: string; label: string; active: number }[];
  const taken = new Set(rows.filter((r) => r.active).map((r) => r.label));
  const update = opened.sqlite.prepare('UPDATE dining_tables SET label = ? WHERE table_id = ?');
  let changed = 0;
  for (const r of rows) {
    const no = legacyTableLabelToNumber(r.label);
    if (!no || no === r.label || (r.active && taken.has(no))) continue;
    update.run(no, r.id);
    if (r.active) {
      taken.delete(r.label);
      taken.add(no);
    }
    changed += 1;
  }
  return changed;
}

/** 사장님앱 외부 접속의 "내 도메인" (external_relay_config.custom_hostname) — 예전 DB 에는 열을 더한다 */
function ensureRelayCustomHostnameColumn(sqlite: Database.Database): void {
  const cols = (sqlite.prepare('PRAGMA table_info(external_relay_config)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('custom_hostname')) sqlite.exec('ALTER TABLE external_relay_config ADD COLUMN custom_hostname TEXT');
  if (!cols.includes('host_binding')) sqlite.exec('ALTER TABLE external_relay_config ADD COLUMN host_binding TEXT');
}

/**
 * 결제 요청 번호 (sale_receipts.request_id) — 같은 결제 요청이 다시 오면 첫 영수증을 찾는다. 예전 DB 에는 열을 더한다.
 * 2-PC 동기화는 열을 PRAGMA 로 읽으므로 그대로 따라간다.
 */
function ensureReceiptRequestIdColumn(sqlite: Database.Database): void {
  const cols = (sqlite.prepare('PRAGMA table_info(sale_receipts)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.includes('request_id')) sqlite.exec('ALTER TABLE sale_receipts ADD COLUMN request_id TEXT');
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_sale_receipts_request_id ON sale_receipts(request_id) WHERE request_id IS NOT NULL');
}

/**
 * 🔒 카드 취소 후 재결제 반품 (2026-12-06) — 카드 차액 영수증(sale_receipts.origin_receipt_id = 원 영수증),
 * 취소한 카드 결제(payments.canceled_refund_id), 반품 기록의 카드 취소 · 재결제 금액. 예전 DB 에는 열을 더한다.
 * 예전 반품 기록은 card_cancel_amount 가 NULL 로 남아 "카드 정보 없이 기록된 반품"으로 구분된다.
 */
function ensureCardReapprovalColumns(sqlite: Database.Database): void {
  const has = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  if (!has('sale_receipts').includes('origin_receipt_id')) sqlite.exec('ALTER TABLE sale_receipts ADD COLUMN origin_receipt_id TEXT');
  if (!has('payments').includes('canceled_refund_id')) sqlite.exec('ALTER TABLE payments ADD COLUMN canceled_refund_id TEXT');
  const rf = has('refund_records');
  if (!rf.includes('card_cancel_amount')) sqlite.exec('ALTER TABLE refund_records ADD COLUMN card_cancel_amount INTEGER');
  if (!rf.includes('card_reapproval_amount')) sqlite.exec('ALTER TABLE refund_records ADD COLUMN card_reapproval_amount INTEGER NOT NULL DEFAULT 0');
  if (!rf.includes('reapproval_receipt_id')) sqlite.exec('ALTER TABLE refund_records ADD COLUMN reapproval_receipt_id TEXT');
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_sale_receipts_origin ON sale_receipts(origin_receipt_id) WHERE origin_receipt_id IS NOT NULL');
}

/**
 * 원본 POS 결제 변경 적용 (2026-12-10 사용자 결정) — 예전 DB 에는 열을 더한다. 2-PC 동기화 트리거는 열을 PRAGMA 로 읽어 허브가 켤 때 다시 만들므로 그대로 따라간다.
 * - refund_records.request_id: 계산대 반품 창이 보내는 요청 번호 — 같은 번호의 반품이 다시 오면 새로 반품하지 않는다(두 번 눌림 · 재전송).
 * - sale_receipts.free_sale_reason · free_sale_approved_by: 🔒 0원 주문을 승인 + 사유로 끝낸 무료 영수증.
 */
function ensureRefundRequestAndFreeSaleColumns(sqlite: Database.Database): void {
  const has = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  if (!has('refund_records').includes('request_id')) sqlite.exec('ALTER TABLE refund_records ADD COLUMN request_id TEXT');
  sqlite.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_records_request_id ON refund_records(request_id) WHERE request_id IS NOT NULL');
  const rc = has('sale_receipts');
  if (!rc.includes('free_sale_reason')) sqlite.exec('ALTER TABLE sale_receipts ADD COLUMN free_sale_reason TEXT');
  if (!rc.includes('free_sale_approved_by')) sqlite.exec('ALTER TABLE sale_receipts ADD COLUMN free_sale_approved_by TEXT');
}

/**
 * A2 반품 세금 다시 계산 (2026-12-10 사용자 결정 "세금 몫만 다시 계산" · "반품한 달"):
 * - sale_receipts.tax_snapshot_json: 판매 때 세금 규칙 (core makeSaleTaxSnapshot) — 반품은 이 규칙으로 다시 계산한다.
 * - refund_records.tax_amount · service_charge · taxable_supply · tax_free_amount · rounding_delta: 반품마다 돌려받은 몫
 *   (세무 리포트가 이 값을 반품한 날의 달에 넣는다).
 * 예전 DB 에는 열을 더하고, 예전 반품은 같은 영수증 반품의 누적 금액 비율로 채운다(규칙을 다시 적용할 수 없다 — backfillRefundTaxParts).
 * 2-PC 동기화 트리거는 열을 PRAGMA 로 읽어 허브가 켤 때 다시 만들므로 그대로 따라간다. 채우기는 양쪽 PC 가 같은 값을 얻는다(같은 계산).
 */
function ensureRefundTaxColumns(sqlite: Database.Database): void {
  const has = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  if (!has('sale_receipts').includes('tax_snapshot_json')) sqlite.exec('ALTER TABLE sale_receipts ADD COLUMN tax_snapshot_json TEXT');
  const rf = has('refund_records');
  for (const col of ['tax_amount', 'service_charge', 'taxable_supply', 'tax_free_amount', 'rounding_delta']) {
    if (!rf.includes(col)) sqlite.exec(`ALTER TABLE refund_records ADD COLUMN ${col} INTEGER`);
  }
  backfillRefundTaxParts(sqlite);
}

/** 세금 몫이 비어 있는 예전 반품 기록을 채운다 — 영수증마다 반품 순서대로 누적 금액 비율(마지막 반품은 남은 몫). 채운 행 수를 돌려준다 */
export function backfillRefundTaxParts(sqlite: Database.Database): number {
  const receiptIds = (sqlite.prepare('SELECT DISTINCT receipt_id AS id FROM refund_records WHERE tax_amount IS NULL').all() as { id: string }[]).map((r) => r.id);
  if (receiptIds.length === 0) return 0;
  const getReceipt = sqlite.prepare(
    'SELECT tax_amount AS taxAmount, service_charge AS serviceCharge, taxable_supply AS taxableSupply, tax_free_amount AS taxFreeAmount, rounding_delta AS roundingDelta, total_amount AS totalAmount FROM sale_receipts WHERE receipt_id = ?',
  );
  const getRefunds = sqlite.prepare(
    'SELECT refund_id AS id, amount, tax_amount AS taxAmount, service_charge AS serviceCharge, taxable_supply AS taxableSupply, tax_free_amount AS taxFreeAmount, rounding_delta AS roundingDelta FROM refund_records WHERE receipt_id = ? ORDER BY refunded_at, rowid',
  );
  const update = sqlite.prepare('UPDATE refund_records SET tax_amount = ?, service_charge = ?, taxable_supply = ?, tax_free_amount = ?, rounding_delta = ? WHERE refund_id = ?');
  type Parts = { taxAmount: number; serviceCharge: number; taxableSupply: number; taxFreeAmount: number; roundingDelta: number };
  let filled = 0;
  sqlite.transaction(() => {
    for (const id of receiptIds) {
      const receipt = getReceipt.get(id) as (Parts & { totalAmount: number }) | undefined;
      if (!receipt) continue;
      const prior: Parts = { taxAmount: 0, serviceCharge: 0, taxableSupply: 0, taxFreeAmount: 0, roundingDelta: 0 };
      let priorAmount = 0;
      for (const r of getRefunds.all(id) as ({ id: string; amount: number } & { [K in keyof Parts]: number | null })[]) {
        const parts: Parts =
          r.taxAmount === null
            ? ratioRefundTaxParts({ receipt, prior, priorAmount, refundAmount: r.amount })
            : { taxAmount: r.taxAmount, serviceCharge: r.serviceCharge ?? 0, taxableSupply: r.taxableSupply ?? 0, taxFreeAmount: r.taxFreeAmount ?? 0, roundingDelta: r.roundingDelta ?? 0 };
        if (r.taxAmount === null) {
          update.run(parts.taxAmount, parts.serviceCharge, parts.taxableSupply, parts.taxFreeAmount, parts.roundingDelta, r.id);
          filled += 1;
        }
        for (const k of Object.keys(prior) as (keyof Parts)[]) prior[k] += parts[k];
        priorAmount += r.amount;
      }
    }
  })();
  return filled;
}

export function openLiteDb(dbPath: string = ':memory:'): OpenedLiteDb {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const sqlite = new Database(dbPath);
  if (dbPath !== ':memory:') {
    sqlite.pragma('journal_mode = WAL');
  }
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  sqlite.exec(BOOTSTRAP_DDL);
  ensureSetupCompletedColumn(sqlite);
  ensureRelayCustomHostnameColumn(sqlite);
  ensureTakeoutAndPartialPayColumns(sqlite);
  ensureReceiptRequestIdColumn(sqlite);
  ensureCardReapprovalColumns(sqlite);
  ensureRefundRequestAndFreeSaleColumns(sqlite);
  ensureRefundTaxColumns(sqlite);
  ensureDeviceAdminPinColumns(sqlite);
  normalizeLegacyTableLabels({ sqlite });
  // 2-PC 동기화 표 · 사원 PIN 변경 시각 (docs/03-two-pc-sync.md)
  ensureSyncSchema(sqlite);

  const db = drizzle(sqlite, { schema });
  return {
    sqlite,
    db,
    dbPath,
    close() {
      sqlite.close();
    },
  };
}

export interface InitialStoreSetupInput {
  storeCode?: string;
  storeName: string;
  country: string;
  taxPresetId?: string;
  operationMode?: 'POSTPAID' | 'PREPAID';
  memberEnabled?: boolean;
  cdpEnabled?: boolean;
  backupRetentionDays?: 15 | 30;
  tableCount?: number;
  adminPin?: string;
  seedSampleCatalog?: boolean;
  /**
   * 설치본의 [빈 매장으로 시작] (seedSampleCatalog 가 false 일 때만 뜻이 있다).
   * 샘플 사원(1001·1002) · 가짜 사업자번호/주소/전화 · K-Tteok 광고·안내문 · 예시 주방 프린터를 넣지 않고,
   * 점주(0001) · 기본 역할 3종 · 기본 주방 스테이션(HOT) 1개 · 영수증 프린터(Windows 기본 프린터) 1대 · 출력 양식만 둔다.
   * 테이블은 tableCount 를 주지 않으면 0개 (관리자 웹 [처음 설정]에서 만든다).
   * 주지 않으면 예전과 같다 (테스트 · 도구가 쓰는 "카탈로그만 없는" 시드).
   */
  cleanStart?: boolean;
}

/**
 * 설치 직후 시드 계정의 기본 PIN (사원번호 → PIN). 누구나 아는 값이라 허브는 이 PIN 으로의 로그인을 받지 않고
 * 메인 계산대 PC 에서 새 PIN 으로 바꾸게 한다. 시드와 허브의 판정이 같은 표를 쓴다.
 */
export const SEED_DEFAULT_PINS: Readonly<Record<string, string>> = { '0001': '000000', '1001': '111111', '1002': '222222' };

// 견본 매장 정보와 영수증 표시 규칙은 core 에 있다 (계산대 화면 미리보기도 같은 규칙을 쓴다)
export { SAMPLE_STORE_INFO, receiptStoreInfo } from '@poscraft-lite/core';

export function initializeStoreIfEmpty(opened: OpenedLiteDb, input: InitialStoreSetupInput): boolean {
  const existing = opened.db.select().from(schema.storeSettings).where(eq(schema.storeSettings.id, 'MAIN')).get();
  if (existing) return false;

  const profile = getCountryProfile(input.country);
  const nowIso = new Date().toISOString();
  const isId = profile.code === 'ID';
  const clean = input.cleanStart === true && !input.seedSampleCatalog;
  const tableCount = Math.max(0, Math.min(100, input.tableCount ?? (clean ? 0 : 12)));
  const defaultTaxCat = isId ? 'LOCAL_TAX' : 'TAXABLE';

  // i18n-ignore-start (data: per-country seed rows written to the DB at install — KR rows Korean, ID rows Indonesian)
  const defaultDiscounts = [
    { id: 'DSC-EMP10', name: isId ? 'Diskon Karyawan 10%' : '직원·지인 할인 10%', type: 'PERCENT', value: 1000, requireAdminPin: false },
    { id: 'DSC-VIP20', name: isId ? 'Diskon VIP 20%' : 'VIP 특별 할인 20%', type: 'PERCENT', value: 2000, requireAdminPin: true },
    { id: 'DSC-OPEN', name: isId ? 'Potongan Rp 10.000' : '단골 감사 2,000원 할인', type: 'AMOUNT', value: isId ? 10_000 : 2_000, requireAdminPin: false },
  ];

  // 빈 매장에는 K-Tteok 의 주문 전 안내문(NON HALAL)을 넣지 않는다
  const sampleNotice = clean
    ? { beforeOrderNoticeYn: false, beforeOrderNoticeTitle: '', beforeOrderNoticeBody: '' }
    : {
        beforeOrderNoticeYn: isId,
        beforeOrderNoticeTitle: KTTEOK_SEMARANG_META.notice.title as string,
        beforeOrderNoticeBody: KTTEOK_SEMARANG_META.notice.body as string,
      };
  const defaultToConfig = {
    acceptingOrders: true,
    ...sampleNotice,
    urgentBannerText: '',
  };

  const defaultHours = {
    openTime: '10:30',
    closeTime: '22:00',
    breakStart: '15:00',
    breakEnd: '16:30',
    breakEnabled: false,
  };

  opened.sqlite.transaction(() => {
    opened.db
      .insert(schema.storeSettings)
      .values({
        id: 'MAIN',
        storeCode: input.storeCode ?? '0001-001',
        storeName: input.storeName,
        bizNo: clean ? '' : SAMPLE_STORE_INFO[isId ? 'ID' : 'KR'].bizNo,
        phone: clean ? '' : SAMPLE_STORE_INFO[isId ? 'ID' : 'KR'].phone,
        address: clean ? '' : SAMPLE_STORE_INFO[isId ? 'ID' : 'KR'].address,
        country: profile.code,
        currency: profile.currency,
        timezone: profile.defaultTimezone,
        taxPresetId: input.taxPresetId ?? (isId && !clean ? KTTEOK_SEMARANG_META.taxPresetId : profile.defaultTaxPresetId),
        operationMode: input.operationMode ?? 'POSTPAID',
        memberEnabled: input.memberEnabled ?? true,
        memberPointRateBp: 300,
        membershipPolicyJson: JSON.stringify(DEFAULT_MEMBERSHIP_POLICY),
        cdpEnabled: input.cdpEnabled ?? true,
        cdpIdleMessage: isId
          ? clean
            ? 'Selamat datang! Silakan periksa pesanan & poin member Anda.'
            : 'Selamat datang di K-Tteok! Silakan periksa pesanan & poin member Anda.'
          : '어서 오세요! 결제 시 휴대폰 번호로 포인트를 적립하세요.',
        // 빈 매장: 광고 켜짐/간격 설정은 같고, K-Tteok 예시 슬라이드·배너만 비운다
        adsConfigJson: JSON.stringify(clean ? { ...DEFAULT_ADS_CONFIG, cdpSlides: [], toIdleSlides: [], menuBanners: [] } : DEFAULT_ADS_CONFIG),
        tableOrderConfigJson: JSON.stringify(defaultToConfig),
        storeHoursJson: JSON.stringify(defaultHours),
        discountPresetsJson: JSON.stringify(defaultDiscounts),
        customLabelsJson: JSON.stringify(KTTEOK_LABELS),
        memoPresetsJson: JSON.stringify(isId ? KTTEOK_SEMARANG_META.memoPresets : KTTEOK_SEMARANG_META.memoPresetsKo),
        paymentTestMode: 'OFF',
        receiptFooterText: isId ? 'Terima kasih atas kunjungan Anda!' : '방문해 주셔서 감사합니다! 맛있게 드세요.',
        backupRetentionDays: input.backupRetentionDays ?? 30,
        updatedAt: nowIso,
      })
      .run();

    // 기본 프린터 3대 + 출력물 양식 4종 시딩 (빈 매장: 영수증 프린터 1대 — 이름을 비우면 Windows 기본 프린터로 나간다)
    const seedPrinters: (typeof schema.printers.$inferInsert)[] = [
        {
          printerId: 'PRT-RCP-01',
          name: isId ? 'Printer Kasir Utama (80mm)' : '메인 계산대 영수증 프린터',
          kind: 'RECEIPT',
          connType: 'USB',
          address: 'BIXOLON SRP-350III',
          port: 9100,
          paperWidth: 80,
          copies: 1,
          flip: false,
          commandLang: 'ESCPOS',
          ownerPosNo: '01',
          openDrawerYn: true,
          activeYn: true,
        },
        {
          printerId: 'PRT-KIT-01',
          name: isId ? 'Printer Dapur Utama (LAN)' : '메인주방 주문서 프린터(LAN)',
          kind: 'KITCHEN',
          connType: 'LAN',
          address: '192.168.0.50',
          port: 9100,
          paperWidth: 80,
          copies: 1,
          flip: false,
          commandLang: 'ESCPOS',
          ownerPosNo: '',
          openDrawerYn: false,
          activeYn: true,
        },
        {
          printerId: 'PRT-KIT-02',
          name: isId ? 'Printer Panggangan (LAN)' : '직화·그릴 코너 프린터(LAN)',
          kind: 'KITCHEN',
          connType: 'LAN',
          address: '192.168.0.51',
          port: 9100,
          paperWidth: 80,
          copies: 1,
          flip: false,
          commandLang: 'ESCPOS',
          ownerPosNo: '',
          openDrawerYn: false,
          activeYn: true,
        },
      ];
    if (clean) {
      opened.db
        .insert(schema.printers)
        .values({
          ...seedPrinters[0]!,
          name: isId ? 'Printer Kasir (80mm)' : '영수증 프린터',
          address: '',
        })
        .run();
    } else {
      opened.db.insert(schema.printers).values(seedPrinters).run();
    }

    for (const kind of ['RECEIPT', 'KITCHEN_SLIP', 'INTERIM_BILL', 'CLOSE_REPORT'] as PrintTemplateKind[]) {
      const def = DEFAULT_PRINT_TEMPLATES[kind];
      opened.db
        .insert(schema.printTemplates)
        .values({
          templateId: `TPL-DEF-${kind}`,
          kind,
          name: def.name,
          paperWidth: 80,
          codeText: def.codeText,
          activeYn: true,
          isDefault: true,
        })
        .run();
    }

    // K-Tteok Semarang 주방 스테이션 3개 (HOT / GRILL / COLD) 시딩
    // 빈 매장: 기본 스테이션(HOT · 메인주방) 하나만 — 상품의 기본 station_code 가 HOT 이라 KDS 로 바로 간다
    opened.db
      .insert(schema.kitchenStations)
      .values(
        (clean ? KTTEOK_STATIONS.filter((st) => st.isDefault) : KTTEOK_STATIONS).map((st) => ({
          stationCode: st.stationCode,
          name: isId ? st.nameId : st.nameKo,
          nameI18nJson: JSON.stringify(st.nameI18n),
          cookYn: st.cookYn,
          isDefault: st.isDefault,
          outputType: st.outputType,
          printerId: clean ? null : st.stationCode === 'HOT' ? 'PRT-KIT-01' : st.stationCode === 'GRILL' ? 'PRT-KIT-02' : null,
          fallbackPrinterId: clean ? null : 'PRT-KIT-01',
          warnMin: st.warnMin,
          lateMin: st.lateMin,
          sortOrder: st.sortOrder,
        })),
      )
      .run();

    const mainZone = isId ? 'Ruang Utama' : '메인홀';
    const roomZone = isId ? 'VIP Room' : '단체룸';
    // 초기 시드부터 중앙 복도(2번 열 비움)가 확보된 직관적인 6x5 바둑판 격자 좌표 부여
    const mainHallSlots: [number, number][] = [
      [0, 1],
      [1, 1],
      [0, 2],
      [1, 2], // 좌측 홀 1~4번 (중앙 2열은 복도 빈공간!)
      [3, 1],
      [4, 1],
      [3, 2],
      [4, 2], // 우측 홀 5~8번
    ];
    for (let i = 1; i <= tableCount; i++) {
      const inMain = i <= Math.max(8, tableCount - 4);
      const slot = inMain
        ? (mainHallSlots[i - 1] ?? [(i - 1) % 6, Math.floor((i - 1) / 6) + 3])
        : [(i - 9) * 2, 1];
      opened.db
        .insert(schema.diningTables)
        .values({
          tableId: `T${String(i).padStart(2, '0')}`,
          zoneName: inMain ? mainZone : roomZone,
          tableNo: i,
          // 테이블은 번호만 갖는다 — 화면이 보는 사람의 언어로 "[테이블] [번호]"를 붙인다 (core tableDisplayName)
          label: String(i),
          seats: i > 8 ? 6 : 4,
          shape: i > 8 ? 'WIDE' : 'RECT',
          posX: slot[0],
          posY: slot[1],
          activeYn: true,
        })
        .run();
    }

    // 기본 테이블오더 레이아웃(가로 L2 / 세로 P2) + 매장 평면도 구조물(출입구·카운터·주방패스) 초기값 기록
    const initialToConfig = {
      acceptingOrders: true,
      orientationMode: 'AUTO',
      layoutLandscape: 'L2',
      layoutPortrait: 'P2',
      allowTablePayQris: false,
      allowTablePayQr: false,
      allowTablePayCard: false,
      allowPayAtCounter: true,
      gridCols: 6,
      gridRows: 5,
      floorFixtures: [
        { id: 'FX-ENT', zoneName: mainZone, kind: 'ENTRANCE', label: isId ? 'Pintu Masuk' : '출입구', gridX: 2, gridY: 0 },
        { id: 'FX-POS', zoneName: mainZone, kind: 'COUNTER', label: isId ? 'Kasir / POS' : '카운터 · POS', gridX: 0, gridY: 0 },
        { id: 'FX-KIT', zoneName: mainZone, kind: 'KITCHEN', label: isId ? 'Dapur Pass' : '주방 배식구', gridX: 4, gridY: 0 },
      ],
      ...sampleNotice,
      urgentBannerText: '',
    };
    opened.db
      .update(schema.storeSettings)
      .set({ tableOrderConfigJson: JSON.stringify(initialToConfig) })
      .where(eq(schema.storeSettings.id, 'MAIN'))
      .run();

    // 기본 역할 3종 (점주 · 매니저 · 캐셔/스태프)
    opened.db
      .insert(schema.roles)
      .values([
        {
          roleId: 'ROLE-OWNER',
          name: isId ? 'Pemilik (Semua Akses)' : '점주 (전체 권한)',
          posPermissionsJson: JSON.stringify(['*']),
          menuPermissionsJson: JSON.stringify(['*']),
        },
        {
          roleId: 'ROLE-MANAGER',
          name: isId ? 'Manajer Toko' : '매장 매니저',
          posPermissionsJson: JSON.stringify([
            'DISCOUNT',
            'SERVICE_LINE',
            'LINE_VOID',
            'SALES_SUMMARY',
            'RCPT_REFUND',
            'CASH_IO',
            'PRINTER_SETUP',
          ]),
          menuPermissionsJson: JSON.stringify(['dashboard', 'printers', 'ads', 'catalog', 'tables', 'reports', 'members']),
        },
        {
          roleId: 'ROLE-STAFF',
          name: isId ? 'Kasir / Staf' : '일반 캐셔 · 홀스태프',
          posPermissionsJson: JSON.stringify(['CASH_IO']),
          menuPermissionsJson: JSON.stringify(['dashboard']),
        },
      ])
      .run();

    const seedEmployees: (typeof schema.employees.$inferInsert)[] = [
        {
          employeeId: 'EMP-0001',
          empNo: '0001',
          name: isId ? 'Pemilik (Admin)' : '김점주',
          title: isId ? 'Pemilik' : '대표/점주',
          roleId: 'ROLE-OWNER',
          pinHash: hashPin(input.adminPin ?? SEED_DEFAULT_PINS['0001']!),
          isAdmin: true,
          hiredAt: '2025-01-01',
          status: 'ACTIVE',
          uiLang: profile.defaultLang,
          activeYn: true,
        },
        {
          employeeId: 'EMP-1001',
          empNo: '1001',
          name: isId ? 'Manajer Sari' : '박매니저',
          title: isId ? 'Manajer' : '홀매니저',
          roleId: 'ROLE-MANAGER',
          pinHash: hashPin(SEED_DEFAULT_PINS['1001']!),
          isAdmin: false,
          hiredAt: '2025-03-15',
          status: 'ACTIVE',
          uiLang: profile.defaultLang,
          activeYn: true,
        },
        {
          employeeId: 'EMP-1002',
          empNo: '1002',
          name: isId ? 'Kasir Budi' : '이캐셔',
          title: isId ? 'Kasir' : '캐셔',
          roleId: 'ROLE-STAFF',
          pinHash: hashPin(SEED_DEFAULT_PINS['1002']!),
          isAdmin: false,
          hiredAt: '2026-02-01',
          status: 'ACTIVE',
          uiLang: profile.defaultLang,
          activeYn: true,
        },
      ];
    // 빈 매장: 점주 계정만 (샘플 매니저·캐셔는 넣지 않는다)
    opened.db
      .insert(schema.employees)
      .values(clean ? [{ ...seedEmployees[0]!, name: isId ? 'Pemilik' : '점주', title: isId ? 'Pemilik' : '대표/점주', hiredAt: null }] : seedEmployees)
      .run();

    opened.db
      .insert(schema.auditLogs)
      .values({
        auditId: 'AUD-INIT-01',
        category: 'SETTINGS',
        actionCode: 'SYSTEM_INIT',
        actorName: '시스템',
        source: 'SYSTEM',
        targetId: 'MAIN',
        summary: clean
          ? `${input.storeName} (${profile.code}) 빈 매장으로 초기 설정 완료`
          : `${input.storeName} (${profile.code}) 초기 매장 설정 및 K-Tteok Semarang 3스테이션 세팅 완료`,
        createdAt: nowIso,
      })
      .run();
    // i18n-ignore-end

    // K-Tteok Semarang (HQ0001 · 0001-001) 전체 분류 13개 · 옵션그룹 10개 · 상품 86개(사진 270장) 시딩
    if (input.seedSampleCatalog) {
      opened.db
        .insert(schema.optionGroups)
        .values(
          KTTEOK_OPTION_GROUPS.map((og) => ({
            groupId: og.groupId,
            name: isId ? og.nameId : og.nameKo,
            nameI18nJson: JSON.stringify(og.nameI18n),
            requiredYn: og.requiredYn,
            multiSelectYn: og.multiSelectYn,
            minSelect: og.minSelect,
            maxSelect: og.maxSelect,
            itemsJson: JSON.stringify(
              og.items.map((it) => ({
                itemId: it.itemId,
                name: isId ? it.nameId : it.nameKo,
                nameI18n: it.nameI18n,
                extraPrice: convertKTteokPrice(it.extraPriceIdr, profile.code),
                soldOutYn: false,
              })),
            ),
            activeYn: true,
          })),
        )
        .run();

      opened.db
        .insert(schema.categories)
        .values(
          KTTEOK_CATEGORIES.map((c) => ({
            categoryId: c.categoryId,
            code: c.code,
            name: isId ? c.nameId : c.nameKo,
            nameI18nJson: JSON.stringify(c.nameI18n),
            sortOrder: c.sortOrder,
            activeYn: true,
          })),
        )
        .run();

      opened.db
        .insert(schema.products)
        .values(
          KTTEOK_PRODUCTS.map((p) => {
            const unitPrice = convertKTteokPrice(p.priceIdr, profile.code);
            const rawDesc = p.description as string | Record<string, string>;
            const descObj =
              typeof rawDesc === 'object' && rawDesc !== null
                ? rawDesc
                : (p.descriptionI18n as Record<string, string>);
            const descText =
              typeof rawDesc === 'string'
                ? rawDesc
                : isId
                  ? (rawDesc?.id ?? '')
                  : (rawDesc?.ko ?? rawDesc?.id ?? '');
            return {
              productId: p.productId,
              code: p.code,
              categoryId: p.categoryId,
              name: isId ? p.nameId : p.nameKo,
              kitchenName: p.kitchenName,
              nameI18nJson: JSON.stringify(p.nameI18n),
              description: descText,
              descriptionI18nJson: JSON.stringify(descObj ?? {}),
              price: unitPrice,
              costPrice: Math.round(unitPrice * 0.32),
              taxCategory: defaultTaxCat,
              stationCode: p.stationCode,
              tileColor: p.tileColor,
              imageUrl: p.imageUrl,
              imagesJson: JSON.stringify(p.images),
              labelsJson: JSON.stringify(p.labels),
              channelVisibilityJson: JSON.stringify(p.channelVisibility),
              optionGroupIdsJson: JSON.stringify(p.optionGroupIds),
              soldOutYn: false,
              activeYn: true,
              sortOrder: p.sortOrder,
            };
          }),
        )
        .run();
    }
  })();

  return true;
}

/**
 * 국가 전환(KR <-> ID) 시 K-Tteok 시드 기반 상품·옵션 가격과 세금 구분을 새 국가 통화 단위로 자연스럽게 재매핑
 */
export function syncKTteokCatalogForCountry(opened: OpenedLiteDb, nextCountry: string): void {
  const isId = nextCountry.toUpperCase() === 'ID';
  const defaultTaxCat = isId ? 'LOCAL_TAX' : 'TAXABLE';
  const seedProdMap = new Map<string, (typeof KTTEOK_PRODUCTS)[number]>(
    KTTEOK_PRODUCTS.map((p) => [p.productId, p]),
  );
  const seedOptMap = new Map<string, (typeof KTTEOK_OPTION_GROUPS)[number]>(
    KTTEOK_OPTION_GROUPS.map((g) => [g.groupId, g]),
  );
  const seedCatMap = new Map<string, (typeof KTTEOK_CATEGORIES)[number]>(
    KTTEOK_CATEGORIES.map((c) => [c.categoryId, c]),
  );
  const seedStMap = new Map<string, (typeof KTTEOK_STATIONS)[number]>(
    KTTEOK_STATIONS.map((s) => [s.stationCode, s]),
  );

  opened.sqlite.transaction(() => {
    for (const c of opened.db.select().from(schema.categories).all()) {
      const sc = seedCatMap.get(c.categoryId);
      if (sc) {
        opened.db
          .update(schema.categories)
          .set({ name: isId ? sc.nameId : sc.nameKo })
          .where(eq(schema.categories.categoryId, c.categoryId))
          .run();
      }
    }

    for (const st of opened.db.select().from(schema.kitchenStations).all()) {
      const ss = seedStMap.get(st.stationCode);
      if (ss) {
        opened.db
          .update(schema.kitchenStations)
          .set({ name: isId ? ss.nameId : ss.nameKo })
          .where(eq(schema.kitchenStations.stationCode, st.stationCode))
          .run();
      }
    }

    for (const og of opened.db.select().from(schema.optionGroups).all()) {
      const sg = seedOptMap.get(og.groupId);
      if (sg) {
        opened.db
          .update(schema.optionGroups)
          .set({
            name: isId ? sg.nameId : sg.nameKo,
            itemsJson: JSON.stringify(
              sg.items.map((it) => ({
                itemId: it.itemId,
                name: isId ? it.nameId : it.nameKo,
                nameI18n: it.nameI18n,
                extraPrice: convertKTteokPrice(it.extraPriceIdr, nextCountry),
                soldOutYn: false,
              })),
            ),
          })
          .where(eq(schema.optionGroups.groupId, og.groupId))
          .run();
      }
    }

    for (const p of opened.db.select().from(schema.products).all()) {
      const sp = seedProdMap.get(p.productId);
      if (sp) {
        const nextPrice = convertKTteokPrice(sp.priceIdr, nextCountry);
        opened.db
          .update(schema.products)
          .set({
            name: isId ? sp.nameId : sp.nameKo,
            price: nextPrice,
            costPrice: Math.round(nextPrice * 0.32),
            taxCategory: p.taxCategory === 'EXEMPT' ? 'EXEMPT' : defaultTaxCat,
          })
          .where(eq(schema.products.productId, p.productId))
          .run();
      }
    }
  })();
}

// ============================================================================
// 개점 전 정리: 시험 거래 지우기 · 샘플 메뉴 지우기 (관리자 웹 [처음 설정] · 허브 store-setup.ts)
// 둘 다 사용자가 직접 고를 때만 부른다 — 자동으로 지우는 곳은 없다.
// ============================================================================

/**
 * 개점 전 초기화가 지우는 거래 테이블 — 매출 리포트 · 마감 집계 · 원격 뷰어가 읽는 것 전부.
 * 메뉴 · 설정 · 사원 · 테이블 · 기기 · 변경로그(audit_logs)는 남긴다.
 */
export const RESET_TRANSACTION_TABLES = [
  'order_lines',
  'kds_tickets',
  'order_tickets',
  'payments',
  'refund_records',
  'sale_receipts',
  'cash_io_logs',
  'business_days',
  'sync_outbox',
] as const;
/** 고르면 함께 지운다: 회원과 포인트·스탬프 내역 */
export const RESET_MEMBER_TABLES = ['member_point_logs', 'members'] as const;
/** 고르면 함께 지운다: 출퇴근 기록 */
export const RESET_ATTENDANCE_TABLES = ['attendance_logs'] as const;

export type ResetTableName =
  | (typeof RESET_TRANSACTION_TABLES)[number]
  | (typeof RESET_MEMBER_TABLES)[number]
  | (typeof RESET_ATTENDANCE_TABLES)[number];

export function countRows(opened: OpenedLiteDb, tables: readonly ResetTableName[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = Number((opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
  return out;
}

/** 시험 거래를 지운다 (한 트랜잭션). 지운 행 수를 테이블별로 돌려준다 */
export function resetTransactionData(
  opened: OpenedLiteDb,
  options: { includeMembers?: boolean; includeAttendance?: boolean } = {},
): Record<string, number> {
  const tables: ResetTableName[] = [
    ...RESET_TRANSACTION_TABLES,
    ...(options.includeMembers ? RESET_MEMBER_TABLES : []),
    ...(options.includeAttendance ? RESET_ATTENDANCE_TABLES : []),
  ];
  const deleted: Record<string, number> = {};
  opened.sqlite.transaction(() => {
    for (const t of tables) deleted[t] = opened.sqlite.prepare(`DELETE FROM ${t}`).run().changes;
  })();
  return deleted;
}

const SAMPLE_PRODUCT_IDS: ReadonlySet<string> = new Set(KTTEOK_PRODUCTS.map((p) => p.productId));
const SAMPLE_GROUP_IDS: ReadonlySet<string> = new Set(KTTEOK_OPTION_GROUPS.map((g) => g.groupId));
const SAMPLE_CATEGORY_IDS: ReadonlySet<string> = new Set(KTTEOK_CATEGORIES.map((c) => c.categoryId));
/** 샘플 상품 사진 주소(/media/…) — 광고가 이 사진을 쓰면 샘플로 본다. 디스크의 기본 사진 파일은 지우지 않는다 */
const SAMPLE_MEDIA_URLS: ReadonlySet<string> = new Set(
  KTTEOK_PRODUCTS.flatMap((p) => [p.imageUrl as string | null, ...(p.images as readonly { url: string }[]).map((i) => i.url)]).filter(
    (u): u is string => Boolean(u),
  ),
);
const SAMPLE_AD_IDS: ReadonlySet<string> = new Set([
  ...DEFAULT_ADS_CONFIG.cdpSlides.map((a) => a.id),
  ...DEFAULT_ADS_CONFIG.toIdleSlides.map((a) => a.id),
  ...DEFAULT_ADS_CONFIG.menuBanners.map((b) => b.id),
]);
const AD_LIST_KEYS = ['cdpSlides', 'toIdleSlides', 'menuBanners'] as const;

export interface SampleCatalogCounts {
  categories: number;
  optionGroups: number;
  products: number;
  /** 광고 슬라이드 + 메뉴 배너 */
  ads: number;
  /** 샘플 사원(매니저 1001 · 캐셔 1002) 중 아직 쓰지 않은 사람 */
  employees: number;
}

const SAMPLE_EMPLOYEE_IDS = ['EMP-1001', 'EMP-1002'] as const;

/**
 * 샘플 사원 중 손대지 않은 사람만 고른다: 시드 기본 PIN 그대로 · 관리자 웹 계정 없음 · 출퇴근 기록 없음.
 * PIN 을 바꿨거나 쓴 흔적이 있으면 매장에서 쓰는 사원으로 보고 남긴다 (기본 PIN 으로는 로그인도 안 된다).
 */
function untouchedSampleEmployeeIds(opened: OpenedLiteDb): string[] {
  const sqlite = opened.sqlite;
  const rows = sqlite
    .prepare(`SELECT employee_id AS id, emp_no AS empNo, pin_hash AS pinHash FROM employees WHERE employee_id IN (${SAMPLE_EMPLOYEE_IDS.map(() => '?').join(', ')})`)
    .all(...SAMPLE_EMPLOYEE_IDS) as { id: string; empNo: string; pinHash: string }[];
  const used = (table: 'admin_web_accounts' | 'attendance_logs', id: string) => Boolean(sqlite.prepare(`SELECT 1 FROM ${table} WHERE employee_id = ? LIMIT 1`).get(id));
  return rows
    .filter((r) => {
      const seedPin = SEED_DEFAULT_PINS[r.empNo];
      return Boolean(seedPin && verifyPinHash(seedPin, r.pinHash)) && !used('admin_web_accounts', r.id) && !used('attendance_logs', r.id);
    })
    .map((r) => r.id);
}

type AdItem = { id: string; imageUrl?: string; linkedProductIds?: string[] };
const isSampleAd = (a: AdItem) => SAMPLE_AD_IDS.has(a.id) || (a.imageUrl ? SAMPLE_MEDIA_URLS.has(a.imageUrl) : false);

function readSettingsJson(opened: OpenedLiteDb, column: 'ads_config_json' | 'table_order_config_json'): Record<string, unknown> {
  const row = opened.sqlite.prepare(`SELECT ${column} AS j FROM store_settings WHERE id = 'MAIN'`).get() as { j: string } | undefined;
  try {
    const parsed = JSON.parse(row?.j || '{}') as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const adList = (cfg: Record<string, unknown>, key: string): AdItem[] => (Array.isArray(cfg[key]) ? (cfg[key] as AdItem[]) : []);

/** 지금 DB 에 남아 있는 K-Tteok 샘플 (ID 가 샘플 시드와 같은 행 · 샘플 광고) */
export function countSampleCatalog(opened: OpenedLiteDb): SampleCatalogCounts {
  const ids = (sql: string) => (opened.sqlite.prepare(sql).all() as { id: string }[]).map((r) => r.id);
  const ads = readSettingsJson(opened, 'ads_config_json');
  return {
    categories: ids('SELECT category_id AS id FROM categories').filter((id) => SAMPLE_CATEGORY_IDS.has(id)).length,
    optionGroups: ids('SELECT group_id AS id FROM option_groups').filter((id) => SAMPLE_GROUP_IDS.has(id)).length,
    products: ids('SELECT product_id AS id FROM products').filter((id) => SAMPLE_PRODUCT_IDS.has(id)).length,
    // 목록이 없으면 parseAdsConfig 가 샘플 기본값을 보여 준다 — 그것도 샘플로 센다
    ads: AD_LIST_KEYS.reduce((n, k) => n + (Array.isArray(ads[k]) ? adList(ads, k).filter(isSampleAd).length : DEFAULT_ADS_CONFIG[k].length), 0),
    employees: untouchedSampleEmployeeIds(opened).length,
  };
}

/**
 * 샘플 메뉴를 지운다: 샘플 상품 · 옵션그룹 · (남은 상품이 없는) 샘플 분류 · 샘플 광고/배너 · 샘플 주문 전 안내문(NON HALAL)
 * · 손대지 않은 샘플 사원(1001 · 1002).
 * 점주가 새로 만든 상품·분류는 남기고, 그 상품이 가리키던 샘플 옵션그룹 연결만 뗀다.
 * 주방 스테이션 · 프린터 · 테이블 · 할인/라벨/메모 프리셋은 운영 설정이라 남긴다. 설정 버전을 올린다.
 */
export function clearSampleCatalog(opened: OpenedLiteDb): SampleCatalogCounts {
  const sqlite = opened.sqlite;
  const removed: SampleCatalogCounts = { categories: 0, optionGroups: 0, products: 0, ads: 0, employees: 0 };
  sqlite.transaction(() => {
    const delEmployee = sqlite.prepare('DELETE FROM employees WHERE employee_id = ?');
    for (const id of untouchedSampleEmployeeIds(opened)) removed.employees += delEmployee.run(id).changes;
    const delProduct = sqlite.prepare('DELETE FROM products WHERE product_id = ?');
    for (const id of SAMPLE_PRODUCT_IDS) removed.products += delProduct.run(id).changes;
    const delGroup = sqlite.prepare('DELETE FROM option_groups WHERE group_id = ?');
    for (const id of SAMPLE_GROUP_IDS) removed.optionGroups += delGroup.run(id).changes;

    // 남은(점주가 만든) 상품의 샘플 옵션그룹 연결 떼기
    const rest = sqlite.prepare('SELECT product_id AS id, option_group_ids_json AS j, category_id AS cat FROM products').all() as {
      id: string;
      j: string;
      cat: string;
    }[];
    const setGroups = sqlite.prepare('UPDATE products SET option_group_ids_json = ? WHERE product_id = ?');
    for (const p of rest) {
      let list: unknown;
      try {
        list = JSON.parse(p.j || '[]');
      } catch {
        continue;
      }
      if (!Array.isArray(list)) continue;
      const kept = list.filter((g) => !(typeof g === 'string' && SAMPLE_GROUP_IDS.has(g)));
      if (kept.length !== list.length) setGroups.run(JSON.stringify(kept), p.id);
    }
    const usedCats = new Set(rest.map((p) => p.cat));
    const delCat = sqlite.prepare('DELETE FROM categories WHERE category_id = ?');
    for (const id of SAMPLE_CATEGORY_IDS) if (!usedCats.has(id)) removed.categories += delCat.run(id).changes;

    // 샘플 광고 · 배너 (남는 배너가 가리키던 샘플 상품도 뗀다)
    const ads = readSettingsJson(opened, 'ads_config_json');
    const nextAds: Record<string, unknown> = { ...ads };
    for (const key of AD_LIST_KEYS) {
      // 값이 없으면 parseAdsConfig 가 샘플 기본값을 채우므로 빈 목록으로 적어 둔다
      const list = adList(ads, key);
      const kept = list
        .filter((a) => !isSampleAd(a))
        .map((a) => (Array.isArray(a.linkedProductIds) ? { ...a, linkedProductIds: a.linkedProductIds.filter((id) => !SAMPLE_PRODUCT_IDS.has(id)) } : a));
      removed.ads += Array.isArray(ads[key]) ? list.length - kept.length : DEFAULT_ADS_CONFIG[key].length;
      nextAds[key] = kept;
    }

    let toCfg = readSettingsJson(opened, 'table_order_config_json');
    if (toCfg.beforeOrderNoticeTitle === KTTEOK_SEMARANG_META.notice.title && toCfg.beforeOrderNoticeBody === KTTEOK_SEMARANG_META.notice.body) {
      toCfg = { ...toCfg, beforeOrderNoticeYn: false, beforeOrderNoticeTitle: '', beforeOrderNoticeBody: '' };
    }
    sqlite
      .prepare(
        "UPDATE store_settings SET ads_config_json = ?, table_order_config_json = ?, config_version = config_version + 1, updated_at = ? WHERE id = 'MAIN'",
      )
      .run(JSON.stringify(nextAds), JSON.stringify(toCfg), new Date().toISOString());
  })();
  return removed;
}

export interface BackupRunResult {
  backupFile: string;
  prunedFiles: string[];
  /** 이번에 백업 폴더 media 로 새로 복사한 사진 · 광고 파일 수 */
  mediaCopied: number;
}

/**
 * fromDir 의 파일 가운데 toDir 에 아직 없는 것만 복사한다 (임시 이름 → fsync → 이름 바꾸기). 복사한 수를 돌려준다.
 * 올린 사진 · 광고 이름은 upload-<시각>-<무작위> 라 같은 이름이면 같은 내용이다 — 다시 복사하지 않는다(원본 POS backup.mjs 와 같음).
 */
function copyNewFiles(fromDir: string, toDir: string): number {
  if (!existsSync(fromDir)) return 0;
  let copied = 0;
  for (const name of readdirSync(fromDir)) {
    if (name.endsWith('.pending')) continue;
    const src = path.join(fromDir, name);
    const dst = path.join(toDir, name);
    if (existsSync(dst) || !statSync(src).isFile()) continue;
    mkdirSync(toDir, { recursive: true });
    const tmp = `${dst}.pending`;
    try {
      copyFileSync(src, tmp);
      fsyncFile(tmp);
      renameSync(tmp, dst);
      copied += 1;
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return copied;
}

/** 백업 폴더의 media 에서 지금 media 에 없는 파일만 채운다 (복원 때 — 지금 있는 파일은 지우지도 덮지도 않는다) */
export function restoreBackupMedia(backupDir: string, mediaDir: string): number {
  return copyNewFiles(path.join(backupDir, 'media'), mediaDir);
}

export async function runAutoBackupAndPrune(
  opened: OpenedLiteDb,
  backupDir: string,
  retentionDays: 15 | 30,
  nowMs: number = Date.now(),
  /** 사진 · 광고 폴더(DB 옆 media). 주면 백업 폴더의 media 에 새 파일만 복사한다 */
  mediaDir?: string | null,
): Promise<BackupRunResult> {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-');
  const backupFile = path.join(backupDir, `poscraft-lite-backup-${stamp}.sqlite`);
  // 임시 이름에 끝까지 쓴 뒤에만 정식 이름을 붙인다 — 쓰는 중에 USB 를 뽑거나 전원이 나가도
  // 반쯤 쓴 파일이 정상 백업과 같은 이름으로 남지 않는다(원본 POS 79ca4d4d)
  const pendingFile = `${backupFile}.pending`;
  try {
    opened.sqlite.exec(`VACUUM INTO '${pendingFile.replace(/'/g, "''")}'`);
    // 디스크에 내린 뒤에 이름을 바꾼다 — 전원이 나가도 빈 파일이 정식 이름이 되지 않게(원본 POS backup.mjs 와 같은 순서)
    fsyncFile(pendingFile);
    renameSync(pendingFile, backupFile);
  } catch (error) {
    try {
      rmSync(pendingFile, { force: true });
    } catch {
      // 임시 파일을 못 지워도 원래 오류를 알린다 (남은 것은 다음 정리 때 지운다)
    }
    throw error;
  }

  const cutoffMs = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  const pendingCutoffMs = nowMs - 24 * 60 * 60 * 1000;
  const prunedFiles: string[] = [];
  if (existsSync(backupDir)) {
    for (const name of readdirSync(backupDir)) {
      // 지난 실행이 남긴 임시 파일(하루 넘은 것)만 지운다 — 정상 백업 정리 목록에는 넣지 않는다
      if (name.startsWith('poscraft-lite-backup-') && name.endsWith('.sqlite.pending')) {
        const pendingPath = path.join(backupDir, name);
        const pst = statSync(pendingPath);
        if (pst.isFile() && pst.mtimeMs < pendingCutoffMs) unlinkSync(pendingPath);
        continue;
      }
      if (!name.startsWith('poscraft-lite-backup-') || !name.endsWith('.sqlite')) continue;
      const fullPath = path.join(backupDir, name);
      if (path.resolve(fullPath) === path.resolve(backupFile)) continue;
      const st = statSync(fullPath);
      if (st.mtimeMs < cutoffMs) {
        unlinkSync(fullPath);
        prunedFiles.push(fullPath);
      }
    }
  }

  // 사진 · 광고는 DB 밖(media)에 있어 VACUUM INTO 에 들어가지 않는다 — 백업 폴더 media 에 새 파일만 더한다.
  // 이 폴더는 보관 기간으로 지우지 않는다: 남아 있는 어느 백업이 가리키는 파일일 수 있다(원본 POS 와 같음)
  const mediaCopied = mediaDir ? copyNewFiles(mediaDir, path.join(backupDir, 'media')) : 0;

  return { backupFile, prunedFiles, mediaCopied };
}
