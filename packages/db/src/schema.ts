import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** 단독매장 마스터 환경설정 (단일 행 id = 'MAIN') */
export const storeSettings = sqliteTable('store_settings', {
  id: text('id').primaryKey(), // 'MAIN'
  storeCode: text('store_code').notNull(),
  storeName: text('store_name').notNull(),
  bizNo: text('biz_no').notNull().default(''),
  address: text('address').notNull().default(''),
  phone: text('phone').notNull().default(''),
  country: text('country').notNull(), // 'ID' | 'KR' | 확장 국가 코드
  currency: text('currency').notNull(), // 'IDR' | 'KRW' | ...
  timezone: text('timezone').notNull(),
  taxPresetId: text('tax_preset_id').notNull(),
  operationMode: text('operation_mode').notNull().default('POSTPAID'), // POSTPAID | PREPAID
  memberEnabled: integer('member_enabled', { mode: 'boolean' }).notNull().default(true),
  memberPointRateBp: integer('member_point_rate_bp').notNull().default(300),
  membershipPolicyJson: text('membership_policy_json').notNull().default('{}'),
  cdpEnabled: integer('cdp_enabled', { mode: 'boolean' }).notNull().default(true),
  cdpIdleMessage: text('cdp_idle_message').notNull().default('어서 오세요! 주문 내역과 적립 안내가 이곳에 표시됩니다.'), // i18n-ignore (data: column default)
  adsConfigJson: text('ads_config_json').notNull().default('{}'),
  tableOrderConfigJson: text('table_order_config_json').notNull().default('{}'),
  storeHoursJson: text('store_hours_json').notNull().default('{}'),
  discountPresetsJson: text('discount_presets_json').notNull().default('[]'),
  customLabelsJson: text('custom_labels_json').notNull().default('[]'),
  memoPresetsJson: text('memo_presets_json').notNull().default('[]'),
  paymentTestMode: text('payment_test_mode').notNull().default('OFF'),
  paymentConfigJson: text('payment_config_json').notNull().default('{}'),
  printerConfigJson: text('printer_config_json').notNull().default('{}'),
  receiptFooterText: text('receipt_footer_text').notNull().default('방문해 주셔서 감사합니다!'), // i18n-ignore (data: column default)
  backupRetentionDays: integer('backup_retention_days').notNull().default(30),
  /** 매장 식사 주문 안의 포장 품목에도 봉사료를 붙인다 (기본 끔 — 원본 규칙: 포장 요율 0%) */
  takeoutServiceCharge: integer('takeout_service_charge', { mode: 'boolean' }).notNull().default(false),
  /** 태블릿 관리자 PIN (테이블오더 · KDS 관리자 화면) — 소금과 해시만 둔다. 둘 다 비어 있으면 기본 PIN(000000) */
  deviceAdminPinSalt: text('device_admin_pin_salt'),
  deviceAdminPinHash: text('device_admin_pin_hash'),
  backupDir: text('backup_dir'),
  remoteViewerEnabled: integer('remote_viewer_enabled', { mode: 'boolean' }).notNull().default(false),
  remoteViewerUrl: text('remote_viewer_url'),
  remoteViewerApiKey: text('remote_viewer_api_key'),
  configVersion: integer('config_version').notNull().default(1),
  updatedAt: text('updated_at').notNull(),
  /** 관리자 웹 [처음 설정]을 마치거나 건너뛴 시각 (null 이면 아직) */
  setupCompletedAt: text('setup_completed_at'),
});

export const categories = sqliteTable('categories', {
  categoryId: text('category_id').primaryKey(),
  code: text('code').notNull().default('C01'),
  name: text('name').notNull(),
  nameI18nJson: text('name_i18n_json').notNull().default('{}'),
  sortOrder: integer('sort_order').notNull().default(0),
  activeYn: integer('active_yn', { mode: 'boolean' }).notNull().default(true),
});

export const optionGroups = sqliteTable('option_groups', {
  groupId: text('group_id').primaryKey(),
  name: text('name').notNull(),
  nameI18nJson: text('name_i18n_json').notNull().default('{}'),
  requiredYn: integer('required_yn', { mode: 'boolean' }).notNull().default(false),
  multiSelectYn: integer('multi_select_yn', { mode: 'boolean' }).notNull().default(false),
  minSelect: integer('min_select').notNull().default(0),
  maxSelect: integer('max_select').notNull().default(1),
  /** JSON 배열: { itemId, name, extraPrice, soldOutYn? }[] */
  itemsJson: text('items_json').notNull().default('[]'),
  activeYn: integer('active_yn', { mode: 'boolean' }).notNull().default(true),
});

export const products = sqliteTable('products', {
  productId: text('product_id').primaryKey(),
  code: text('code').notNull().default('P001'),
  categoryId: text('category_id').notNull(),
  name: text('name').notNull(),
  kitchenName: text('kitchen_name').notNull().default(''),
  nameI18nJson: text('name_i18n_json').notNull().default('{}'),
  description: text('description').notNull().default(''),
  descriptionI18nJson: text('description_i18n_json').notNull().default('{}'),
  price: integer('price').notNull(),
  costPrice: integer('cost_price').notNull().default(0),
  taxCategory: text('tax_category').notNull().default('TAXABLE'),
  stationCode: text('station_code').notNull().default('HOT'),
  tileColor: text('tile_color').notNull().default('slate'),
  imageUrl: text('image_url'),
  imagesJson: text('images_json').notNull().default('[]'),
  labelsJson: text('labels_json').notNull().default('[]'), // ['POPULAR', 'PD', ...]
  channelVisibilityJson: text('channel_visibility_json').notNull().default('["POS","TABLE_ORDER"]'),
  maxQtyPerOrder: integer('max_qty_per_order'),
  optionGroupIdsJson: text('option_group_ids_json').notNull().default('[]'),
  soldOutYn: integer('sold_out_yn', { mode: 'boolean' }).notNull().default(false),
  soldOutInfoJson: text('sold_out_info_json'),
  activeYn: integer('active_yn', { mode: 'boolean' }).notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const diningTables = sqliteTable('dining_tables', {
  tableId: text('table_id').primaryKey(),
  zoneName: text('zone_name').notNull().default('메인홀'), // i18n-ignore (data: column default)
  tableNo: integer('table_no').notNull(),
  label: text('label').notNull(),
  seats: integer('seats').notNull().default(4),
  shape: text('shape').notNull().default('RECT'), // RECT | ROUND
  posX: integer('pos_x').notNull().default(0),
  posY: integer('pos_y').notNull().default(0),
  activeYn: integer('active_yn', { mode: 'boolean' }).notNull().default(true),
});

export const printers = sqliteTable('printers', {
  printerId: text('printer_id').primaryKey(),
  name: text('name').notNull(),
  kind: text('kind').notNull().default('RECEIPT'), // RECEIPT | KITCHEN | LABEL
  connType: text('conn_type').notNull().default('LAN'), // LAN | USB | SIMULATED
  address: text('address').notNull().default(''),
  port: integer('port').notNull().default(9100),
  paperWidth: integer('paper_width').notNull().default(80), // 80 | 58
  copies: integer('copies').notNull().default(1),
  flip: integer('flip', { mode: 'boolean' }).notNull().default(false),
  commandLang: text('command_lang').notNull().default('ESCPOS'), // ESCPOS | ZPL
  ownerPosNo: text('owner_pos_no').notNull().default(''),
  openDrawerYn: integer('open_drawer_yn', { mode: 'boolean' }).notNull().default(true),
  activeYn: integer('active_yn', { mode: 'boolean' }).notNull().default(true),
});

export const printTemplates = sqliteTable('print_templates', {
  templateId: text('template_id').primaryKey(),
  kind: text('kind').notNull(), // RECEIPT | KITCHEN_SLIP | INTERIM_BILL | CLOSE_REPORT
  name: text('name').notNull(),
  paperWidth: integer('paper_width').notNull().default(80),
  codeText: text('code_text').notNull(),
  activeYn: integer('active_yn', { mode: 'boolean' }).notNull().default(false),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
});

export const kitchenStations = sqliteTable('kitchen_stations', {
  stationCode: text('station_code').primaryKey(),
  name: text('name').notNull(),
  nameI18nJson: text('name_i18n_json').notNull().default('{}'),
  cookYn: integer('cook_yn', { mode: 'boolean' }).notNull().default(true),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  outputType: text('output_type').notNull().default('BOTH'), // KDS | PRINTER | BOTH
  printerId: text('printer_id'),
  fallbackPrinterId: text('fallback_printer_id'),
  warnMin: integer('warn_min').notNull().default(10),
  lateMin: integer('late_min').notNull().default(15),
  sortOrder: integer('sort_order').notNull().default(1),
});

export const roles = sqliteTable('roles', {
  roleId: text('role_id').primaryKey(),
  name: text('name').notNull(),
  posPermissionsJson: text('pos_permissions_json').notNull().default('["*"]'),
  menuPermissionsJson: text('menu_permissions_json').notNull().default('["*"]'),
});

export const employees = sqliteTable('employees', {
  employeeId: text('employee_id').primaryKey(),
  empNo: text('emp_no').notNull().unique(),
  name: text('name').notNull(),
  title: text('title').notNull().default('사원'), // i18n-ignore (data: column default)
  roleId: text('role_id').notNull().default('ROLE-OWNER'),
  pinHash: text('pin_hash').notNull(),
  isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
  email: text('email'),
  hiredAt: text('hired_at'),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | LEFT
  uiLang: text('ui_lang'),
  lastLoginAt: text('last_login_at'),
  activeYn: integer('active_yn', { mode: 'boolean' }).notNull().default(true),
});

export const attendanceLogs = sqliteTable('attendance_logs', {
  attendanceId: text('attendance_id').primaryKey(),
  saleDate: text('sale_date').notNull(),
  employeeId: text('employee_id').notNull(),
  empNo: text('emp_no').notNull(),
  employeeName: text('employee_name').notNull(),
  clockIn: text('clock_in').notNull(),
  clockOut: text('clock_out'),
  workedMin: integer('worked_min'),
  memo: text('memo'),
});

export const members = sqliteTable('members', {
  memberId: text('member_id').primaryKey(),
  phone: text('phone').notNull().unique(),
  name: text('name'),
  gradeId: text('grade_id').notNull().default('GRD-NORMAL'),
  birth: text('birth'),
  gender: text('gender'),
  points: integer('points').notNull().default(0),
  stamps: integer('stamps').notNull().default(0),
  totalSpent: integer('total_spent').notNull().default(0),
  creditBalance: integer('credit_balance').notNull().default(0),
  consentPrivacy: integer('consent_privacy', { mode: 'boolean' }).notNull().default(true),
  consentMarketing: integer('consent_marketing', { mode: 'boolean' }).notNull().default(false),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | WITHDRAWN
  lastVisitAt: text('last_visit_at'),
  createdAt: text('created_at').notNull(),
});

export const memberPointLogs = sqliteTable('member_point_logs', {
  logId: text('log_id').primaryKey(),
  memberId: text('member_id').notNull(),
  kind: text('kind').notNull().default('POINT'), // POINT | STAMP
  type: text('type').notNull(), // EARN | USE | ADJUST
  amount: integer('amount').notNull(),
  balanceAfter: integer('balance_after').notNull(),
  receiptId: text('receipt_id'),
  memo: text('memo'),
  isTest: integer('is_test', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const auditLogs = sqliteTable('audit_logs', {
  auditId: text('audit_id').primaryKey(),
  category: text('category').notNull(), // CATALOG | SETTINGS | PEOPLE | PAYMENT | DEVICE | MEMBER | POS
  actionCode: text('action_code').notNull(),
  actorName: text('actor_name').notNull().default('점주(관리자)'), // i18n-ignore (data: column default)
  source: text('source').notNull().default('WEB'), // WEB | POS | KDS | SYSTEM
  targetId: text('target_id'),
  summary: text('summary').notNull(),
  beforeJson: text('before_json'),
  afterJson: text('after_json'),
  createdAt: text('created_at').notNull(),
});

export const businessDays = sqliteTable('business_days', {
  saleDate: text('sale_date').primaryKey(), // YYYYMMDD
  status: text('status').notNull(), // OPEN | CLOSED
  openCash: integer('open_cash').notNull().default(0),
  closeCash: integer('close_cash'),
  expectedCash: integer('expected_cash'),
  overShort: integer('over_short'),
  openedBy: text('opened_by'),
  closedBy: text('closed_by'),
  openedAt: text('opened_at').notNull(),
  closedAt: text('closed_at'),
  summaryJson: text('summary_json'),
});

export const cashIoLogs = sqliteTable('cash_io_logs', {
  ioId: text('io_id').primaryKey(),
  saleDate: text('sale_date').notNull(),
  ioType: text('io_type').notNull(), // IN | OUT
  accountName: text('account_name').notNull().default('시재 입출금'), // i18n-ignore (data: column default)
  reason: text('reason').notNull(),
  amount: integer('amount').notNull(),
  employeeId: text('employee_id'),
  isTest: integer('is_test', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const orderTickets = sqliteTable('order_tickets', {
  ticketId: text('ticket_id').primaryKey(),
  saleDate: text('sale_date').notNull(),
  posNo: text('pos_no').notNull().default('01'),
  tableId: text('table_id'),
  callNo: integer('call_no'),
  serviceType: text('service_type').notNull().default('DINE_IN'),
  channel: text('channel').notNull().default('MAIN_POS'), // MAIN_POS | SUB_POS | TABLE_ORDER
  status: text('status').notNull().default('OPEN'), // OPEN | PAID | VOID | HELD
  guestCount: integer('guest_count').notNull().default(1),
  orderDiscountType: text('order_discount_type'), // AMOUNT | PERCENT | null
  orderDiscountValue: integer('order_discount_value').notNull().default(0),
  isTest: integer('is_test', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const orderLines = sqliteTable('order_lines', {
  lineId: text('line_id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  productId: text('product_id').notNull(),
  productName: text('product_name').notNull(),
  unitPrice: integer('unit_price').notNull(),
  optionExtraPrice: integer('option_extra_price').notNull().default(0),
  optionsSummary: text('options_summary').notNull().default(''),
  qty: integer('qty').notNull(),
  refundedQty: integer('refunded_qty').notNull().default(0),
  lineDiscount: integer('line_discount').notNull().default(0),
  complimentaryYn: integer('complimentary_yn', { mode: 'boolean' }).notNull().default(false),
  lineNetAmount: integer('line_net_amount').notNull().default(0),
  taxCategory: text('tax_category').notNull().default('TAXABLE'),
  stationCode: text('station_code').notNull().default('HOT'),
  roundNo: integer('round_no').notNull().default(1),
  status: text('status').notNull().default('ACTIVE'), // ACTIVE | VOID
  cancelReason: text('cancel_reason'),
  memo: text('memo'),
  /** 매장 식사(테이블) 주문 안에서 포장해 가는 품목 — 주방 · 영수증에 "포장" 표시, 봉사료는 설정에 따라 */
  takeoutYn: integer('takeout_yn', { mode: 'boolean' }).notNull().default(false),
  /** 이 품목을 결제한 영수증 (골라서 먼저 결제 · 마지막 결제 모두). 아직 안 냈으면 null */
  paidReceiptId: text('paid_receipt_id'),
});

export const saleReceipts = sqliteTable('sale_receipts', {
  receiptId: text('receipt_id').primaryKey(),
  saleDate: text('sale_date').notNull(),
  posNo: text('pos_no').notNull().default('01'),
  receiptNo: integer('receipt_no').notNull(),
  ticketId: text('ticket_id').notNull(),
  tableLabel: text('table_label'),
  callNo: integer('call_no'),
  serviceType: text('service_type').notNull().default('DINE_IN'),
  channel: text('channel').notNull().default('MAIN_POS'),
  cashierName: text('cashier_name').notNull().default('Admin'),
  memberId: text('member_id'),
  earnedPoints: integer('earned_points').notNull().default(0),
  usedPoints: integer('used_points').notNull().default(0),
  grossSubtotal: integer('gross_subtotal').notNull(),
  discountTotal: integer('discount_total').notNull(),
  serviceCharge: integer('service_charge').notNull(),
  taxableSupply: integer('taxable_supply').notNull(),
  taxFreeAmount: integer('tax_free_amount').notNull(),
  taxAmount: integer('tax_amount').notNull(),
  roundingDelta: integer('rounding_delta').notNull(),
  totalAmount: integer('total_amount').notNull(),
  refundedAmount: integer('refunded_amount').notNull().default(0),
  status: text('status').notNull().default('PAID'), // PAID | PARTIAL_REFUNDED | REFUNDED
  isTest: integer('is_test', { mode: 'boolean' }).notNull().default(false),
  paidAt: text('paid_at').notNull(),
  /** 계산대가 결제창마다 만든 요청 번호 — 같은 번호의 결제가 다시 오면 이 영수증을 돌려준다 */
  requestId: text('request_id'),
  /** 카드 차액 영수증이면 원 영수증 (반품 때 카드를 취소하고 다시 결제한 것 — 매출로 세지 않고 결제만 센다) */
  originReceiptId: text('origin_receipt_id'),
  /** 🔒 0원 무료 영수증의 사유 (1~100자) · 승인자 — 받을 돈이 0원인 주문은 승인 + 사유로만 끝낸다 (2026-12-10 사용자 결정) */
  freeSaleReason: text('free_sale_reason'),
  freeSaleApprovedBy: text('free_sale_approved_by'),
  /** 판매 때 세금 규칙 (core SaleTaxSnapshot JSON) — 반품 세금은 이 규칙으로 다시 계산한다. 예전 영수증은 null (누적 비율로 나눈다) */
  taxSnapshotJson: text('tax_snapshot_json'),
});

export const payments = sqliteTable('payments', {
  paymentId: text('payment_id').primaryKey(),
  receiptId: text('receipt_id').notNull(),
  tenderKind: text('tender_kind').notNull(),
  providerCode: text('provider_code'),
  acquirerCode: text('acquirer_code'),
  amount: integer('amount').notNull(),
  cashReceived: integer('cash_received'),
  cashChange: integer('cash_change'),
  cashReceiptNo: text('cash_receipt_no'),
  cashReceiptType: text('cash_receipt_type'),
  approvalNo: text('approval_no'),
  maskedCardNo: text('masked_card_no'),
  posTxnId: text('pos_txn_id').notNull(),
  isTest: integer('is_test', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  /** 반품 때 통째로 취소한 카드 결제면 그 반품 기록 */
  canceledRefundId: text('canceled_refund_id'),
});

export const refundRecords = sqliteTable('refund_records', {
  refundId: text('refund_id').primaryKey(),
  receiptId: text('receipt_id').notNull(),
  saleDate: text('sale_date').notNull(),
  amount: integer('amount').notNull(),
  cashRefundAmount: integer('cash_refund_amount').notNull().default(0),
  reason: text('reason').notNull(),
  linesJson: text('lines_json').notNull().default('[]'),
  employeeName: text('employee_name').notNull().default('Admin'),
  isTest: integer('is_test', { mode: 'boolean' }).notNull().default(false),
  refundedAt: text('refunded_at').notNull(),
  /** 통째로 취소한 카드 금액 합 (예전 반품 기록은 null — 카드 정보 없이 기록됨) */
  cardCancelAmount: integer('card_cancel_amount'),
  /** 취소한 카드 대신 다시 결제한 금액 합 (카드 차액 영수증) */
  cardReapprovalAmount: integer('card_reapproval_amount').notNull().default(0),
  reapprovalReceiptId: text('reapproval_receipt_id'),
  /** 계산대 반품 창의 요청 번호 — 같은 번호가 다시 오면 새로 반품하지 않고 이 반품의 결과를 돌려준다 */
  requestId: text('request_id'),
  /**
   * 이 반품이 돌려받은 세금 · 봉사료 · 과세 공급가 · 면세 몫과 단수 몫 (A2 — 판매 때 규칙으로 다시 계산, 마지막 반품은 남은 몫).
   * 세무 리포트는 이 값을 반품한 날(sale_date)의 달에 넣는다. 예전 반품은 열을 더할 때 누적 비율로 채운다.
   */
  taxAmount: integer('tax_amount'),
  serviceCharge: integer('service_charge'),
  taxableSupply: integer('taxable_supply'),
  taxFreeAmount: integer('tax_free_amount'),
  roundingDelta: integer('rounding_delta'),
});

export const kdsTickets = sqliteTable('kds_tickets', {
  kdsTicketId: text('kds_ticket_id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  stationCode: text('station_code').notNull(),
  roundNo: integer('round_no').notNull().default(1),
  state: text('state').notNull().default('RECEIVED'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const connectedDevices = sqliteTable('connected_devices', {
  deviceId: text('device_id').primaryKey(),
  deviceKind: text('device_kind').notNull(),
  label: text('label').notNull(),
  kdsRole: text('kds_role'),
  tableId: text('table_id'),
  ipAddress: text('ip_address'),
  appVersion: text('app_version'),
  lastSeenAt: text('last_seen_at').notNull(),
  /** 안드로이드 기기 고유값(ANDROID_ID — 같은 서명 키면 앱을 다시 깔아도 같다). 같은 기기의 옛 줄을 지우는 데 쓴다 */
  hardwareId: text('hardware_id'),
});

/**
 * 관리자 웹 로그인 계정 (웹용 ID/비밀번호). 6자리 PIN 과 별개이며 점주가 사원에게 준다.
 * 비밀번호는 해시로만 저장한다.
 */
export const adminWebAccounts = sqliteTable('admin_web_accounts', {
  employeeId: text('employee_id').primaryKey(),
  loginId: text('login_id').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** 사장님앱 외부 접속 켜짐/꺼짐 (OFF | RELAY) — store_settings(전 기기에 배포됨)와 분리한다 */
export const externalAccessConfig = sqliteTable('external_access_config', {
  id: text('id').primaryKey(),
  mode: text('mode').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/** 매장주 Cloudflare 계정에 올린 중계 Worker 정보. API 토큰은 배포할 때만 쓰고 저장하지 않는다 */
export const externalRelayConfig = sqliteTable('external_relay_config', {
  id: text('id').primaryKey(),
  workerUrl: text('worker_url').notNull(),
  relaySecret: text('relay_secret').notNull(),
  accountId: text('account_id').notNull(),
  workerName: text('worker_name').notNull(),
  /** 매장주 본인 도메인 주소(예: pos.mystore.com) — 비어 있으면 workers.dev 주소를 쓴다 */
  customHostname: text('custom_hostname'),
  /** OS 보호된 설치별 난수의 해시. DB 복제본은 별도 로컬 증명 없이는 연결하지 않는다. */
  hostBinding: text('host_binding'),
  updatedAt: text('updated_at').notNull(),
});

/** 외부 접속이 허용된(점주 PIN 으로 등록한) 사장님 기기. 토큰 원문은 저장하지 않고 SHA-256 해시만 둔다 */
export const externalDevices = sqliteTable('external_devices', {
  deviceId: text('device_id').primaryKey(),
  tokenHash: text('token_hash').notNull(),
  label: text('label').notNull(),
  pairedBy: text('paired_by').notNull(),
  createdAt: text('created_at').notNull(),
  lastSeenAt: text('last_seen_at'),
});

export const syncOutbox = sqliteTable('sync_outbox', {
  seq: integer('seq').primaryKey({ autoIncrement: true }),
  eventId: text('event_id').notNull().unique(),
  target: text('target').notNull(),
  eventType: text('event_type').notNull(),
  payloadJson: text('payload_json').notNull(),
  sentAt: text('sent_at'),
  createdAt: text('created_at').notNull(),
});
