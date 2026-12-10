import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, like, lt, lte, or, ne, sql } from 'drizzle-orm';
import {
  ID_QRIS_MAX_AMOUNT,
  IdPaymentConfigSchema,
  KrStorePaymentOptionsSchema,
  KrVanConfigSchema,
  QRIS_REF_MAX,
  QRIS_REF_PATTERN,
  assertNoPanLeak,
  calculateBill,
  calculatePaperVoucherChange,
  canTransitionKdsState,
  getCountryProfile,
  isPickupTargetOrder,
  makePosTxnId,
  nextCallNumber,
  FREE_SALE_REASON_MAX,
  planRefundTenders,
  refundPointShare,
  quotePartialRefund,
  resolveIdEdcBanks,
  makeSaleTaxSnapshot,
  parseSaleTaxSnapshot,
  ratioRefundTaxParts,
  refundTaxParts,
  type RefundTaxParts,
  type SaleTaxSnapshot,
  type BillBreakdown,
  type ClientDeviceKind,
  type KdsRole,
  type KdsTicketState,
  type MembershipPolicy,
  type OrderDiscountInput,
  type OrderServiceType,
  type PaymentTestMode,
  type PrintTemplateKind,
  type ProductTaxCategory,
  type StoreAdsConfig,
  type TenderKind,
  LocalizedError,
  serverText,
  storeBaseLang,
  type ServerTextKey,
  type TextVars,
  type UiLang,
  DEVICE_ADMIN_DEFAULT_PIN,
  defaultDeviceAdminPinInfo,
  deviceAdminPinHash,
  isTableNumberLabel,
  isValidDeviceAdminPin,
  verifyDeviceAdminPin,
  type DeviceAdminPinInfo,
} from '@poscraft-lite/core';
import { buildFullSalesAnalytics, parseAdsConfig, parseMembershipPolicy } from './admin-analytics-service.js';
import { hashPin, verifyPinHash, type OpenedLiteDb } from './client.js';
import * as schema from './schema.js';

/** 주방 화면 응답에 싣는 수령 완료 표의 최대 장수 (되돌리기 목록용) */
export const KDS_BOARD_PICKED_LIMIT = 30;

export interface OrderDraftLineInput {
  productId: string;
  qty: number;
  optionExtraPrice?: number;
  optionsSummary?: string;
  lineDiscount?: number;
  isComplimentary?: boolean;
  memo?: string;
  /** 매장 식사(테이블) 주문 안에서 포장해 가는 품목 */
  takeout?: boolean;
}

export interface TenderPaymentInput {
  tenderKind: TenderKind;
  amount: number;
  providerCode?: string | null;
  acquirerCode?: string | null;
  cashReceived?: number | null;
  cashReceiptType?: 'INCOME' | 'EXPENSE' | 'SELF' | null;
  cashReceiptIdNo?: string | null;
  /** 현금영수증: 단말기에서 발행한 승인번호 */
  cashReceiptNo?: string | null;
  approvalNo?: string | null;
  maskedCardNo?: string | null;
  voucherFaceTotal?: number | null;
}

export interface CheckoutInput {
  ticketId?: string | null;
  tableId?: string | null;
  serviceType: OrderServiceType;
  draftLines?: OrderDraftLineInput[];
  orderDiscount?: OrderDiscountInput | null;
  tenders: TenderPaymentInput[];
  memberId?: string | null;
  cashierName?: string;
  posNo?: string;
  /** 골라서 먼저 결제: 이 품목만 결제한다 (없으면 아직 안 낸 품목 전부 = 마지막 결제) */
  lineIds?: string[] | null;
  /** 결제 요청 번호 (영수증에 남긴다 — findReceiptByRequestId) */
  requestId?: string | null;
  /**
   * 🔒 받을 돈이 0원인 주문의 무료 영수증 (2026-12-10 사용자 결정 — 원본 POS BUG-0052): 사유 1~100자와 승인자.
   * 승인 건 검사는 허브가 한다(권한이 있어도 늘 승인 건). 0원인데 이것이 없으면, 받을 돈이 있는데 이것이 있으면 거절한다.
   */
  freeSale?: { reason: string; approvedBy: string } | null;
}

export interface TicketWithBillView {
  ticket: typeof schema.orderTickets.$inferSelect;
  lines: (typeof schema.orderLines.$inferSelect)[];
  /** 주문 전체(결제한 품목 포함)를 한 번에 계산한 합계 */
  bill: BillBreakdown;
  /** 골라서 먼저 결제한 금액 합계 (영수증 원래 합계 기준) */
  paidAmount: number;
  /** 아직 받을 금액 = 전체 합계 - 먼저 결제한 금액 (마지막 결제가 단수 차액을 맞춘다) */
  remainingAmount: number;
}

/** 결제할 금액 견적 (골라서 먼저 결제 · 마지막 결제) */
export interface CheckoutQuote {
  bill: BillBreakdown;
  /** 이번에 결제하는 품목 */
  lineIds: string[];
  /** 이번 결제로 주문이 끝나는지 (아직 안 낸 품목을 모두 결제) */
  isFinal: boolean;
  /** 앞서 먼저 결제한 금액 */
  paidBefore: number;
}

export interface CloseSummaryView {
  saleDate: string;
  dayStatus: 'OPEN' | 'CLOSED' | 'UNOPENED';
  openCash: number;
  receiptCount: number;
  grossSubtotal: number;
  discountTotal: number;
  serviceChargeTotal: number;
  taxTotal: number;
  roundingTotal: number;
  grossSales: number;
  refundCount: number;
  refundTotal: number;
  cashRefundTotal: number;
  /** 반품 때 통째로 취소한 카드 결제 합 */
  cardCancelTotal: number;
  /** 취소한 카드 대신 다시 결제한 금액 합 (카드 차액 영수증 — byTender 의 카드에 들어 있다, 매출에는 없다) */
  cardReapprovalTotal: number;
  netSales: number;
  cashInTotal: number;
  cashOutTotal: number;
  cashSalesTotal: number;
  expectedDrawerCash: number;
  byTender: { tenderKind: string; count: number; amount: number }[];
  byAcquirer: { acquirerCode: string; count: number; amount: number }[];
  openTableCount: number;
  heldOrderCount: number;
}

function todayYyyymmdd(timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '01';
  return `${get('year')}${get('month')}${get('day')}`;
}

/** 연결 기기 기록을 남겨 두는 시간 — 이보다 오래 신호가 없으면 목록에서 지운다 */
export const DEVICE_RECORD_TTL_MS = 24 * 60 * 60 * 1000;

export class StoreDomainService {
  constructor(private readonly opened: OpenedLiteDb) {}

  private get db() {
    return this.opened.db;
  }

  getSettings() {
    const row = this.db.select().from(schema.storeSettings).where(eq(schema.storeSettings.id, 'MAIN')).get();
    if (!row) throw new Error('STORE_NOT_INITIALIZED');
    return row;
  }

  /** 매장 기본 언어 (국가의 첫 언어) — 감사 기록 요약 · 기본 이름처럼 DB 에 남는 글을 이 언어로 쓴다 */
  dataLang(): UiLang {
    return storeBaseLang(this.getSettings().country);
  }

  /** DB 에 남는 글(기록)을 매장 기본 언어로 */
  private dataText(key: ServerTextKey, vars?: TextVars): string {
    return serverText(key, this.dataLang(), vars);
  }

  private parseStorePayRuntime() {
    const s = this.getSettings();
    let raw: Record<string, unknown> = {};
    try {
      raw = JSON.parse(s.paymentConfigJson || '{}') as Record<string, unknown>;
    } catch {
      raw = {};
    }
    return {
      country: s.country,
      krOpts: KrStorePaymentOptionsSchema.parse(raw.krOpts ?? {}),
      krVan: KrVanConfigSchema.parse(raw.krVan ?? {}),
      idPay: IdPaymentConfigSchema.parse(raw.idPay ?? {}),
    };
  }

  /**
   * 🔒 실매장 모드: 단말기 전표를 보고 직원이 넣어야 하는 번호가 비었으면 결제를 받지 않는다 (결제 창과 같은 규칙).
   * 카드 승인번호 — 한국은 늘, 인도네시아는 은행별 "승인번호 필수" 설정대로. 한국 현금영수증 — 발행 승인번호.
   * 프로그램이 대신 번호를 만들지 않는다.
   */
  private assertSlipNumbers(tenders: TenderPaymentInput[], country: string) {
    const runtime = this.parseStorePayRuntime();
    const idPay = country === 'ID' ? runtime.idPay : null;
    const idBanks = idPay ? resolveIdEdcBanks(idPay) : [];
    for (const td of tenders) {
      if (td.tenderKind === 'CARD') {
        const approval = td.approvalNo?.trim() ?? '';
        // 한국은 결제 설정의 "카드 승인번호 필수"(기본 필수), 인도네시아는 은행별 설정
        const required =
          country === 'ID' ? (idBanks.find((b) => b.code === td.acquirerCode)?.requireApprovalNo ?? true) : runtime.krVan.requireApprovalNo;
        if (required && !approval) throw new LocalizedError('db.approvalNoRequired', undefined, { prefix: 'APPROVAL_NO_REQUIRED' });
        // 인니 EDC 승인번호는 4자리 이상 (원본 POS 수기 EDC 입력과 같은 규칙)
        if (country === 'ID' && required && approval.length < 4) {
          throw new LocalizedError('db.approvalNoShort', undefined, { prefix: 'APPROVAL_NO_SHORT' });
        }
      }
      // 수기 확인 QRIS: 관리자에서 "참조번호 필수"를 켰으면 입금 알림의 참조번호(RRN)가 있어야 한다
      if (idPay?.qrisRequireRef && td.tenderKind === 'QR' && !td.approvalNo?.trim()) {
        throw new LocalizedError('db.qrisRefRequired', undefined, { prefix: 'QRIS_REF_REQUIRED' });
      }
      // 수기 확인 QRIS 참조번호는 영문 · 숫자 12자까지 (원본 POS 와 같다, 계산대 입력 칸도 같은 규칙)
      if (idPay && td.tenderKind === 'QR' && td.approvalNo?.trim() && !QRIS_REF_PATTERN.test(td.approvalNo.trim())) {
        throw new LocalizedError('db.qrisRefInvalid', { max: QRIS_REF_MAX }, { prefix: 'QRIS_REF_INVALID' });
      }
      if (country === 'KR' && td.tenderKind === 'CASH' && td.cashReceiptType && !td.cashReceiptNo?.trim()) {
        throw new LocalizedError('db.cashReceiptNoRequired', undefined, { prefix: 'CASH_RECEIPT_NO_REQUIRED' });
      }
    }
  }

  getActiveTaxPreset() {
    const s = this.getSettings();
    const profile = getCountryProfile(s.country);
    const base = profile.taxPresets.find((p) => p.id === s.taxPresetId) ?? profile.taxPresets[0]!;
    if (s.country === 'ID') {
      const { idPay } = this.parseStorePayRuntime();
      return {
        ...base,
        rounding: {
          unit: 100,
          mode: idPay.idRoundingMode,
          showLineOnReceipt: true,
        },
      };
    }
    return base;
  }

  getCurrentSaleDate(): string {
    const openDay = this.db
      .select()
      .from(schema.businessDays)
      .where(eq(schema.businessDays.status, 'OPEN'))
      .orderBy(asc(schema.businessDays.saleDate))
      .get();
    if (openDay) return openDay.saleDate;
    return todayYyyymmdd(this.getSettings().timezone);
  }

  getCurrentBusinessDay() {
    const openDay = this.db
      .select()
      .from(schema.businessDays)
      .where(eq(schema.businessDays.status, 'OPEN'))
      .orderBy(asc(schema.businessDays.saleDate))
      .get();
    if (openDay) return openDay;
    const today = todayYyyymmdd(this.getSettings().timezone);
    return this.db.select().from(schema.businessDays).where(eq(schema.businessDays.saleDate, today)).get() ?? null;
  }

  // ==========================================================================
  // 0. 감사 변경 로그 (Audit Log) 공통 기록 및 조회
  // ==========================================================================

  recordAudit(input: {
    category: 'CATALOG' | 'SETTINGS' | 'PEOPLE' | 'PAYMENT' | 'DEVICE' | 'MEMBER' | 'POS';
    actionCode: string;
    actorName?: string;
    source?: 'WEB' | 'POS' | 'KDS' | 'SYSTEM';
    targetId?: string | null;
    summary: string;
    before?: unknown;
    after?: unknown;
  }) {
    const row = {
      auditId: `AUD-${randomUUID().slice(0, 10)}`,
      category: input.category,
      actionCode: input.actionCode,
      actorName: input.actorName ?? this.dataText('data.ownerAdmin'),
      source: input.source ?? 'WEB',
      targetId: input.targetId ?? null,
      summary: input.summary,
      beforeJson: input.before !== undefined ? JSON.stringify(input.before) : null,
      afterJson: input.after !== undefined ? JSON.stringify(input.after) : null,
      createdAt: new Date().toISOString(),
    };
    this.db.insert(schema.auditLogs).values(row).run();
    return row;
  }

  listAuditLogs(params?: { category?: string; q?: string; limit?: number }) {
    const all = this.db
      .select()
      .from(schema.auditLogs)
      .orderBy(desc(schema.auditLogs.createdAt))
      .limit(Math.min(500, params?.limit ?? 200))
      .all();

    return all.filter((row) => {
      if (params?.category && params.category !== 'ALL' && row.category !== params.category) return false;
      if (params?.q && params.q.trim()) {
        const kw = params.q.trim().toLowerCase();
        const text = `${row.summary} ${row.actorName} ${row.actionCode} ${row.targetId ?? ''}`.toLowerCase();
        if (!text.includes(kw)) return false;
      }
      return true;
    });
  }

  // ==========================================================================
  // 1. 사원 로그인 · 출퇴근 근태 · 개점 · 시재 입출금 · 영업마감
  // ==========================================================================

  authenticateEmployee(empNo: string, pin: string) {
    const emp = this.db
      .select()
      .from(schema.employees)
      .where(and(eq(schema.employees.empNo, empNo.trim()), eq(schema.employees.activeYn, true)))
      .get();
    if (!emp || emp.status === 'LEFT' || !verifyPinHash(pin, emp.pinHash)) {
      throw new LocalizedError('db.invalidCredentials', undefined, { prefix: 'INVALID_CREDENTIALS' });
    }

    const nowIso = new Date().toISOString();
    this.db.update(schema.employees).set({ lastLoginAt: nowIso }).where(eq(schema.employees.employeeId, emp.employeeId)).run();

    const role = this.db.select().from(schema.roles).where(eq(schema.roles.roleId, emp.roleId)).get();
    let posPermissions: string[] = emp.isAdmin ? ['*'] : [];
    let menuPermissions: string[] = emp.isAdmin ? ['*'] : [];
    if (role) {
      try {
        posPermissions = JSON.parse(role.posPermissionsJson) as string[];
        menuPermissions = JSON.parse(role.menuPermissionsJson) as string[];
      } catch {
        // keep default
      }
    }

    return {
      employeeId: emp.employeeId,
      empNo: emp.empNo,
      name: emp.name,
      title: emp.title,
      roleId: emp.roleId,
      roleName: role?.name ?? this.dataText(emp.isAdmin ? 'data.owner' : 'data.staff'),
      isAdmin: emp.isAdmin,
      posPermissions,
      menuPermissions,
      uiLang: emp.uiLang,
    };
  }

  clockAttendance(input: { empNo: string; pin?: string; action: 'IN' | 'OUT'; memo?: string; bypassPin?: boolean }) {
    const emp = this.db
      .select()
      .from(schema.employees)
      .where(and(eq(schema.employees.empNo, input.empNo.trim()), eq(schema.employees.activeYn, true)))
      .get();
    if (!emp || emp.status === 'LEFT') {
      throw new LocalizedError('db.noActiveEmployee');
    }
    if (!input.bypassPin && (!input.pin || !verifyPinHash(input.pin, emp.pinHash))) {
      throw new LocalizedError('db.attendancePinMismatch', undefined, { prefix: 'INVALID_CREDENTIALS' });
    }

    const saleDate = this.getCurrentSaleDate();
    const nowIso = new Date().toISOString();

    const openShift = this.db
      .select()
      .from(schema.attendanceLogs)
      .where(eq(schema.attendanceLogs.employeeId, emp.employeeId))
      .orderBy(desc(schema.attendanceLogs.clockIn))
      .all()
      .find((a) => !a.clockOut);

    if (input.action === 'IN') {
      if (openShift) {
        throw new LocalizedError('db.alreadyClockedIn', { name: emp.name, time: openShift.clockIn.slice(11, 16) });
      }
      const row = {
        attendanceId: `ATT-${randomUUID().slice(0, 8)}`,
        saleDate,
        employeeId: emp.employeeId,
        empNo: emp.empNo,
        employeeName: emp.name,
        clockIn: nowIso,
        clockOut: null,
        workedMin: null,
        memo: input.memo?.trim() || null,
      };
      this.db.insert(schema.attendanceLogs).values(row).run();
      this.recordAudit({
        category: 'PEOPLE',
        actionCode: 'CLOCK_IN',
        actorName: emp.name,
        source: 'POS',
        targetId: emp.employeeId,
        summary: this.dataText('audit.clockIn', { name: emp.name, empNo: emp.empNo }),
      });
      return row;
    }

    if (!openShift) {
      throw new LocalizedError('db.noClockIn', { name: emp.name });
    }
    const workedMin = Math.max(1, Math.round((Date.parse(nowIso) - Date.parse(openShift.clockIn)) / 60_000));
    this.db
      .update(schema.attendanceLogs)
      .set({ clockOut: nowIso, workedMin, ...(input.memo ? { memo: input.memo } : {}) })
      .where(eq(schema.attendanceLogs.attendanceId, openShift.attendanceId))
      .run();
    this.recordAudit({
      category: 'PEOPLE',
      actionCode: 'CLOCK_OUT',
      actorName: emp.name,
      source: 'POS',
      targetId: emp.employeeId,
      summary: this.dataText('audit.clockOut', { name: emp.name, empNo: emp.empNo, minutes: workedMin }),
    });
    return this.db
      .select()
      .from(schema.attendanceLogs)
      .where(eq(schema.attendanceLogs.attendanceId, openShift.attendanceId))
      .get()!;
  }

  listAttendanceLogs(params?: { fromDate?: string; toDate?: string }) {
    const today = this.getCurrentSaleDate();
    const fromD = params?.fromDate || today.slice(0, 6) + '01';
    const toD = params?.toDate || today;
    const rows = this.db
      .select()
      .from(schema.attendanceLogs)
      .where(and(gte(schema.attendanceLogs.saleDate, fromD), lte(schema.attendanceLogs.saleDate, toD)))
      .orderBy(desc(schema.attendanceLogs.clockIn))
      .all();

    const summaryMap = new Map<string, { employeeId: string; empNo: string; employeeName: string; shifts: number; totalWorkedMin: number }>();
    for (const r of rows) {
      const s = summaryMap.get(r.employeeId) ?? {
        employeeId: r.employeeId,
        empNo: r.empNo,
        employeeName: r.employeeName,
        shifts: 0,
        totalWorkedMin: 0,
      };
      s.shifts += 1;
      s.totalWorkedMin += r.workedMin ?? 0;
      summaryMap.set(r.employeeId, s);
    }

    return {
      fromDate: fromD,
      toDate: toD,
      logs: rows,
      byEmployee: [...summaryMap.values()],
    };
  }

  openBusinessDay(openCash: number, employeeName: string = 'Admin') {
    if (!Number.isInteger(openCash) || openCash < 0) {
      throw new LocalizedError('db.openCashInvalid');
    }
    const existingOpen = this.db
      .select()
      .from(schema.businessDays)
      .where(eq(schema.businessDays.status, 'OPEN'))
      .get();
    if (existingOpen) {
      throw new LocalizedError('db.dayAlreadyOpen', { date: existingOpen.saleDate });
    }

    const saleDate = todayYyyymmdd(this.getSettings().timezone);
    const nowIso = new Date().toISOString();

    this.opened.sqlite.transaction(() => {
      const closedToday = this.db
        .select()
        .from(schema.businessDays)
        .where(eq(schema.businessDays.saleDate, saleDate))
        .get();
      if (closedToday) {
        this.db
          .update(schema.businessDays)
          .set({ status: 'OPEN', openCash, openedBy: employeeName, closedAt: null, closeCash: null, overShort: null })
          .where(eq(schema.businessDays.saleDate, saleDate))
          .run();
      } else {
        this.db
          .insert(schema.businessDays)
          .values({
            saleDate,
            status: 'OPEN',
            openCash,
            openedBy: employeeName,
            openedAt: nowIso,
          })
          .run();
      }
      this.recordAudit({
        category: 'POS',
        actionCode: 'DAY_OPEN',
        actorName: employeeName,
        source: 'POS',
        targetId: saleDate,
        summary: this.dataText('audit.dayOpen', { date: saleDate, cash: openCash.toLocaleString() }),
      });
      this.enqueueOutbox('DAY_OPENED', { saleDate, openCash, openedBy: employeeName });
    })();

    return this.getCurrentBusinessDay()!;
  }

  recordCashIo(input: { ioType: 'IN' | 'OUT'; amount: number; reason: string; accountName?: string; employeeId?: string | null }) {
    const s = this.getSettings();
    if (s.paymentTestMode !== 'OFF') {
      throw new LocalizedError('db.cashIoTestMode');
    }
    const day = this.getCurrentBusinessDay();
    if (!day || day.status !== 'OPEN') {
      throw new LocalizedError('db.cashIoDayNotOpen');
    }
    const amt = Math.trunc(input.amount);
    if (amt <= 0) throw new LocalizedError('db.cashIoAmountInvalid');

    const row = {
      ioId: `IO-${randomUUID().slice(0, 8)}`,
      saleDate: day.saleDate,
      ioType: input.ioType,
      accountName: input.accountName?.trim() || this.dataText(input.ioType === 'IN' ? 'data.cashInAccount' : 'data.cashOutAccount'),
      reason: input.reason.trim() || this.dataText(input.ioType === 'IN' ? 'data.cashInReason' : 'data.cashOutReason'),
      amount: amt,
      employeeId: input.employeeId ?? null,
      isTest: false,
      createdAt: new Date().toISOString(),
    };
    this.db.insert(schema.cashIoLogs).values(row).run();
    this.recordAudit({
      category: 'POS',
      actionCode: `CASH_${input.ioType}`,
      source: 'POS',
      targetId: row.ioId,
      summary: this.dataText(input.ioType === 'IN' ? 'audit.cashIn' : 'audit.cashOut', { amount: amt.toLocaleString(), reason: row.reason }),
    });
    return row;
  }

  listCashIo(saleDate?: string) {
    const d = saleDate ?? this.getCurrentSaleDate();
    return this.db
      .select()
      .from(schema.cashIoLogs)
      .where(eq(schema.cashIoLogs.saleDate, d))
      .orderBy(desc(schema.cashIoLogs.createdAt))
      .all();
  }

  getCloseSummary(saleDate?: string): CloseSummaryView {
    const d = saleDate ?? this.getCurrentSaleDate();
    const day = this.db.select().from(schema.businessDays).where(eq(schema.businessDays.saleDate, d)).get();

    const dayReceipts = this.db
      .select()
      .from(schema.saleReceipts)
      .where(eq(schema.saleReceipts.saleDate, d))
      .all();
    // 카드 차액 영수증은 매출이 아니다(원 영수증 매출 − 반품으로 이미 셈). 결제(카드 승인)만 센다
    const allReceipts = dayReceipts.filter((r) => !r.originReceiptId);
    const reapprovalReceipts = dayReceipts.filter((r) => r.originReceiptId);

    const receiptIds = dayReceipts.map((r) => r.receiptId);
    const allPayments = receiptIds.length
      ? this.db.select().from(schema.payments).where(inArray(schema.payments.receiptId, receiptIds)).all()
      : [];

    const allRefunds = this.db
      .select()
      .from(schema.refundRecords)
      .where(eq(schema.refundRecords.saleDate, d))
      .all();

    const ioRows = this.db
      .select()
      .from(schema.cashIoLogs)
      .where(eq(schema.cashIoLogs.saleDate, d))
      .all();

    const tenderMap = new Map<string, { tenderKind: string; count: number; amount: number }>();
    const acquirerMap = new Map<string, { acquirerCode: string; count: number; amount: number }>();

    for (const p of allPayments) {
      const t = tenderMap.get(p.tenderKind) ?? { tenderKind: p.tenderKind, count: 0, amount: 0 };
      t.count += 1;
      t.amount += p.amount;
      tenderMap.set(p.tenderKind, t);

      if (p.acquirerCode) {
        const a = acquirerMap.get(p.acquirerCode) ?? { acquirerCode: p.acquirerCode, count: 0, amount: 0 };
        a.count += 1;
        a.amount += p.amount;
        acquirerMap.set(p.acquirerCode, a);
      }
    }

    const grossSubtotal = allReceipts.reduce((acc, r) => acc + r.grossSubtotal, 0);
    const discountTotal = allReceipts.reduce((acc, r) => acc + r.discountTotal, 0);
    const serviceChargeTotal = allReceipts.reduce((acc, r) => acc + r.serviceCharge, 0);
    const taxTotal = allReceipts.reduce((acc, r) => acc + r.taxAmount, 0);
    const roundingTotal = allReceipts.reduce((acc, r) => acc + r.roundingDelta, 0);
    const grossSales = allReceipts.reduce((acc, r) => acc + r.totalAmount, 0);
    const refundTotal = allRefunds.reduce((acc, r) => acc + r.amount, 0);
    const cashRefundTotal = allRefunds.reduce((acc, r) => acc + r.cashRefundAmount, 0);
    const cardCancelTotal = allRefunds.reduce((acc, r) => acc + (r.cardCancelAmount ?? 0), 0);
    const cardReapprovalTotal = reapprovalReceipts.reduce((acc, r) => acc + r.totalAmount, 0);
    const cashSalesTotal = tenderMap.get('CASH')?.amount ?? 0;
    const cashInTotal = ioRows.filter((x) => x.ioType === 'IN').reduce((acc, x) => acc + x.amount, 0);
    const cashOutTotal = ioRows.filter((x) => x.ioType === 'OUT').reduce((acc, x) => acc + x.amount, 0);
    const openCash = day?.openCash ?? 0;
    const expectedDrawerCash = openCash + cashSalesTotal - cashRefundTotal + cashInTotal - cashOutTotal;

    const openTickets = this.db
      .select()
      .from(schema.orderTickets)
      .where(inArray(schema.orderTickets.status, ['OPEN', 'HELD']))
      .all();

    return {
      saleDate: d,
      dayStatus: (day?.status as 'OPEN' | 'CLOSED' | undefined) ?? 'UNOPENED',
      openCash,
      receiptCount: allReceipts.length,
      grossSubtotal,
      discountTotal,
      serviceChargeTotal,
      taxTotal,
      roundingTotal,
      grossSales,
      refundCount: allRefunds.length,
      refundTotal,
      cashRefundTotal,
      cardCancelTotal,
      cardReapprovalTotal,
      netSales: grossSales - refundTotal,
      cashInTotal,
      cashOutTotal,
      cashSalesTotal,
      expectedDrawerCash,
      byTender: [...tenderMap.values()].sort((a, b) => b.amount - a.amount),
      byAcquirer: [...acquirerMap.values()].sort((a, b) => b.amount - a.amount),
      openTableCount: openTickets.filter((t) => t.status === 'OPEN').length,
      heldOrderCount: openTickets.filter((t) => t.status === 'HELD').length,
    };
  }

  closeBusinessDay(closeCash: number, employeeName: string = 'Admin') {
    const day = this.getCurrentBusinessDay();
    if (!day || day.status !== 'OPEN') {
      throw new LocalizedError('db.noOpenDay');
    }
    if (!Number.isInteger(closeCash) || closeCash < 0) {
      throw new LocalizedError('db.closeCashInvalid');
    }
    const summary = this.getCloseSummary(day.saleDate);
    if (summary.openTableCount > 0) {
      throw new LocalizedError('db.closeOpenTables', { count: summary.openTableCount });
    }
    if (summary.heldOrderCount > 0) {
      throw new LocalizedError('db.closeHeldOrders', { count: summary.heldOrderCount });
    }

    const overShort = closeCash - summary.expectedDrawerCash;
    const nowIso = new Date().toISOString();

    this.opened.sqlite.transaction(() => {
      this.db
        .update(schema.businessDays)
        .set({
          status: 'CLOSED',
          closeCash,
          expectedCash: summary.expectedDrawerCash,
          overShort,
          closedBy: employeeName,
          closedAt: nowIso,
          summaryJson: JSON.stringify({ ...summary, closeCash, overShort }),
        })
        .where(eq(schema.businessDays.saleDate, day.saleDate))
        .run();

      this.recordAudit({
        category: 'POS',
        actionCode: 'DAY_CLOSE',
        actorName: employeeName,
        source: 'POS',
        targetId: day.saleDate,
        summary: this.dataText('audit.dayClose', { date: day.saleDate, net: summary.netSales.toLocaleString(), overShort: overShort.toLocaleString() }),
      });
      this.enqueueOutbox('DAY_CLOSED', { saleDate: day.saleDate, summary, closeCash, overShort });
    })();

    return { ...summary, dayStatus: 'CLOSED' as const, closeCash, overShort };
  }

  // ==========================================================================
  // 2. 주문 · 3스테이션(HOT/GRILL/COLD) 주방 전송 · 테이블 이동/합석 · 선불 보류
  // ==========================================================================

  private computeTicketBill(
    lines: (typeof schema.orderLines.$inferSelect)[],
    serviceType: OrderServiceType,
    discountType?: string | null,
    discountValue?: number | null,
  ): BillBreakdown {
    const preset = this.getActiveTaxPreset();
    const { krOpts } = this.parseStorePayRuntime();
    const activeLines = lines.filter((l) => l.status === 'ACTIVE');
    const discounts: OrderDiscountInput[] =
      discountType === 'AMOUNT' || discountType === 'PERCENT'
        ? [{ type: discountType, value: discountValue ?? 0 }]
        : [];

    return calculateBill(
      activeLines.map((l) => ({
        lineId: l.lineId,
        unitPrice: l.unitPrice,
        optionExtraPrice: l.optionExtraPrice,
        qty: l.qty,
        isComplimentary: l.complimentaryYn,
        lineDiscount: l.lineDiscount,
        taxCategory: l.taxCategory as ProductTaxCategory,
        takeout: l.takeoutYn,
      })),
      preset,
      {
        serviceType,
        orderDiscounts: discounts,
        krVatRoundingMode: krOpts.vatRoundingMode,
        takeoutServiceCharge: this.getSettings().takeoutServiceCharge,
      },
    );
  }

  /** 먼저 결제한 영수증들의 원래 합계 (반품과 상관없이 — 주문 합계를 나눠 낸 금액) */
  private paidBeforeTotal(lines: (typeof schema.orderLines.$inferSelect)[]): number {
    const ids = [...new Set(lines.filter((l) => l.status === 'ACTIVE' && l.paidReceiptId).map((l) => l.paidReceiptId as string))];
    if (ids.length === 0) return 0;
    return this.db
      .select({ total: schema.saleReceipts.totalAmount })
      .from(schema.saleReceipts)
      .where(inArray(schema.saleReceipts.receiptId, ids))
      .all()
      .reduce((acc, r) => acc + r.total, 0);
  }

  private withPaidAmounts(ticket: typeof schema.orderTickets.$inferSelect, lines: (typeof schema.orderLines.$inferSelect)[], bill: BillBreakdown): TicketWithBillView {
    const paidAmount = this.paidBeforeTotal(lines);
    return { ticket, lines, bill, paidAmount, remainingAmount: Math.max(0, bill.total - paidAmount) };
  }

  /**
   * 이번 결제 금액 계산 (원본 분할 결제 규칙을 같은 주문 안에서):
   * - 고른 품목만 계산하되, 전체 할인은 주문 전체에서 금액 비율로 나눈 그 품목 몫을 쓴다.
   * - 마지막 결제(아직 안 낸 품목 전부)는 "주문 전체를 한 번에 계산한 합계 - 먼저 낸 금액"으로 맞춘다 — 영수증마다 단수 처리를 해도
   *   영수증 합계의 합이 한 번에 계산한 합계와 1원 · 1루피아도 다르지 않게 (차액은 단수 조정에 넣는다).
   */
  private computeCheckoutBill(
    ticket: typeof schema.orderTickets.$inferSelect,
    activeLines: (typeof schema.orderLines.$inferSelect)[],
    serviceType: OrderServiceType,
    discountType: string | null,
    discountValue: number,
    lineIds: string[] | null | undefined,
  ): CheckoutQuote {
    const unpaid = activeLines.filter((l) => !l.paidReceiptId);
    if (unpaid.length === 0) throw new LocalizedError('db.noPayableLines');
    let selected = unpaid;
    if (lineIds && lineIds.length > 0) {
      const want = new Set(lineIds);
      selected = unpaid.filter((l) => want.has(l.lineId));
      if (selected.length !== want.size) throw new LocalizedError('db.linesNotPayable');
    }
    const isFinal = selected.length === unpaid.length;
    const full = this.computeTicketBill(activeLines, serviceType, discountType, discountValue);
    const paidBefore = this.paidBeforeTotal(activeLines);
    if (isFinal && paidBefore === 0) {
      return { bill: full, lineIds: selected.map((l) => l.lineId), isFinal, paidBefore };
    }
    // 고른 품목의 전체 할인 몫 = (줄 할인 뒤 금액) - (전체 계산의 안분 뒤 금액)
    const afterLineDisc = (l: (typeof schema.orderLines.$inferSelect)) =>
      l.complimentaryYn ? 0 : Math.max(0, (l.unitPrice + l.optionExtraPrice) * l.qty - l.lineDiscount);
    const orderDiscShare = selected.reduce((acc, l) => acc + afterLineDisc(l) - (full.lineNetAmounts[l.lineId] ?? 0), 0);
    const bill = this.computeTicketBill(selected, serviceType, orderDiscShare > 0 ? 'AMOUNT' : null, orderDiscShare);
    if (isFinal) {
      const target = Math.max(0, full.total - paidBefore);
      bill.roundingDelta += target - bill.total;
      bill.total = target;
    }
    return { bill, lineIds: selected.map((l) => l.lineId), isFinal, paidBefore };
  }

  /** 결제창이 받을 금액을 미리 계산한다 (골라서 먼저 결제 · 마지막 결제 — 허브가 정한 금액을 계산대가 그대로 쓴다) */
  quoteCheckout(ticketId: string, lineIds: string[] | null, serviceType?: OrderServiceType, orderDiscount?: OrderDiscountInput | null): CheckoutQuote {
    const ticket = this.assertTicketEditable(ticketId);
    const lines = this.db
      .select()
      .from(schema.orderLines)
      .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.status, 'ACTIVE')))
      .all();
    return this.computeCheckoutBill(
      ticket,
      lines,
      serviceType ?? (ticket.serviceType as OrderServiceType),
      orderDiscount?.type ?? ticket.orderDiscountType,
      orderDiscount?.value ?? ticket.orderDiscountValue,
      lineIds,
    );
  }

  /** 아직 결제하지 않은 품목의 포장 여부를 바꾼다 (테이블 주문 안에서 포장해 가는 품목) */
  setLineTakeout(ticketId: string, lineId: string, takeout: boolean): TicketWithBillView {
    this.opened.sqlite.transaction(() => {
      this.assertTicketEditable(ticketId);
      const line = this.db
        .select()
        .from(schema.orderLines)
        .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.lineId, lineId)))
        .get();
      if (!line || line.status !== 'ACTIVE') throw new LocalizedError('db.orderNotFound');
      if (line.paidReceiptId) throw new LocalizedError('db.linePaid', undefined, { prefix: 'ORDER_CLOSED' });
      this.db.update(schema.orderLines).set({ takeoutYn: takeout }).where(eq(schema.orderLines.lineId, lineId)).run();
    })();
    return this.getTicketDetail(ticketId)!;
  }

  listOpenTableTickets(): TicketWithBillView[] {
    const openList = this.db
      .select()
      .from(schema.orderTickets)
      .where(inArray(schema.orderTickets.status, ['OPEN', 'HELD']))
      .orderBy(asc(schema.orderTickets.createdAt))
      .all();

    if (openList.length === 0) return [];
    const allLines = this.db
      .select()
      .from(schema.orderLines)
      .where(
        inArray(
          schema.orderLines.ticketId,
          openList.map((t) => t.ticketId),
        ),
      )
      .all();

    return openList.map((ticket) => {
      const tLines = allLines.filter((l) => l.ticketId === ticket.ticketId);
      const bill = this.computeTicketBill(
        tLines,
        ticket.serviceType as OrderServiceType,
        ticket.orderDiscountType,
        ticket.orderDiscountValue,
      );
      return this.withPaidAmounts(ticket, tLines, bill);
    });
  }

  getTicketDetail(ticketId: string): TicketWithBillView | null {
    const ticket = this.db.select().from(schema.orderTickets).where(eq(schema.orderTickets.ticketId, ticketId)).get();
    if (!ticket) return null;
    const lines = this.db.select().from(schema.orderLines).where(eq(schema.orderLines.ticketId, ticketId)).all();
    const bill = this.computeTicketBill(
      lines,
      ticket.serviceType as OrderServiceType,
      ticket.orderDiscountType,
      ticket.orderDiscountValue,
    );
    return this.withPaidAmounts(ticket, lines, bill);
  }

  submitOrderLines(input: {
    tableId: string | null;
    serviceType?: OrderServiceType;
    channel?: 'MAIN_POS' | 'SUB_POS' | 'TABLE_ORDER';
    posNo?: string;
    guestCount?: number;
    holdOnly?: boolean;
    lines: OrderDraftLineInput[];
  }): TicketWithBillView {
    const day = this.getCurrentBusinessDay();
    if (!day || day.status !== 'OPEN') {
      throw new LocalizedError('db.openDayFirst');
    }
    if (!input.lines.length) {
      throw new LocalizedError('db.selectItems');
    }

    const s = this.getSettings();
    if (input.channel === 'TABLE_ORDER') {
      try {
        const toCfg = JSON.parse(s.tableOrderConfigJson || '{}') as { acceptingOrders?: boolean };
        if (toCfg.acceptingOrders === false) {
          throw new LocalizedError('db.tableOrderPaused');
        }
      } catch (e) {
        if (e instanceof LocalizedError && e.key === 'db.tableOrderPaused') throw e;
      }
    }

    const isTest = s.paymentTestMode !== 'OFF';
    const serviceType: OrderServiceType = input.serviceType ?? (input.tableId ? 'DINE_IN' : 'TAKEOUT');
    const nowIso = new Date().toISOString();

    let resultTicketId = '';

    this.opened.sqlite.transaction(() => {
      const existing =
        input.tableId && !input.holdOnly
          ? this.db
              .select()
              .from(schema.orderTickets)
              .where(and(eq(schema.orderTickets.tableId, input.tableId), eq(schema.orderTickets.status, 'OPEN')))
              .get()
          : undefined;

      let roundNo = 1;
      if (existing) {
        resultTicketId = existing.ticketId;
        const prevLines = this.db
          .select()
          .from(schema.orderLines)
          .where(eq(schema.orderLines.ticketId, existing.ticketId))
          .all();
        roundNo = prevLines.reduce((max, l) => Math.max(max, l.roundNo), 0) + 1;
        if (input.guestCount) {
          this.db
            .update(schema.orderTickets)
            .set({ guestCount: input.guestCount })
            .where(eq(schema.orderTickets.ticketId, existing.ticketId))
            .run();
        }
      } else {
        resultTicketId = `TKT-${randomUUID().slice(0, 10)}`;
        this.db
          .insert(schema.orderTickets)
          .values({
            ticketId: resultTicketId,
            saleDate: day.saleDate,
            posNo: input.posNo ?? (input.channel === 'SUB_POS' ? '02' : '01'),
            tableId: input.holdOnly ? null : input.tableId,
            serviceType,
            channel: input.channel ?? 'MAIN_POS',
            status: input.holdOnly ? 'HELD' : 'OPEN',
            guestCount: input.guestCount ?? 1,
            isTest,
            createdAt: nowIso,
          })
          .run();
      }

      const stationsTouched = new Set<string>();

      for (const draft of input.lines) {
        const prod = this.db
          .select()
          .from(schema.products)
          .where(eq(schema.products.productId, draft.productId))
          .get();
        if (!prod || !prod.activeYn) {
          throw new LocalizedError('db.productNotFound', { id: draft.productId });
        }
        if (prod.soldOutYn) {
          throw new LocalizedError('db.productSoldOut', { name: prod.name });
        }
        const qty = Math.max(1, Math.trunc(draft.qty));
        if (prod.maxQtyPerOrder && qty > prod.maxQtyPerOrder) {
          throw new LocalizedError('db.maxQtyPerOrder', { name: prod.name, max: prod.maxQtyPerOrder });
        }

        const optExtra = Math.max(0, Math.trunc(draft.optionExtraPrice ?? 0));
        this.db
          .insert(schema.orderLines)
          .values({
            lineId: `LN-${randomUUID().slice(0, 10)}`,
            ticketId: resultTicketId,
            productId: prod.productId,
            productName: prod.name,
            unitPrice: prod.price,
            optionExtraPrice: optExtra,
            optionsSummary: draft.optionsSummary ?? '',
            qty,
            lineDiscount: Math.max(0, Math.trunc(draft.lineDiscount ?? 0)),
            complimentaryYn: Boolean(draft.isComplimentary),
            taxCategory: prod.taxCategory,
            stationCode: prod.stationCode,
            roundNo,
            status: 'ACTIVE',
            memo: draft.memo ?? null,
            // 포장 표시는 매장 식사 주문 안에서만 뜻이 있다 (포장 주문은 이미 전부 포장)
            takeoutYn: serviceType === 'DINE_IN' && Boolean(draft.takeout),
          })
          .run();

        stationsTouched.add(prod.stationCode);
      }

      // 보류 주문이 아니면 스테이션별(HOT / GRILL / COLD) 출력방식에 따라 KDS 티켓 발행
      if (!input.holdOnly) {
        const stationRows = this.db.select().from(schema.kitchenStations).all();
        const stMap = new Map(stationRows.map((st) => [st.stationCode, st]));
        for (const stCode of stationsTouched) {
          const stCfg = stMap.get(stCode);
          if (stCfg?.outputType === 'PRINTER') continue;
          this.db
            .insert(schema.kdsTickets)
            .values({
              kdsTicketId: `KDS-${randomUUID().slice(0, 10)}`,
              ticketId: resultTicketId,
              stationCode: stCode,
              roundNo,
              state: 'RECEIVED',
              createdAt: nowIso,
              updatedAt: nowIso,
            })
            .run();
        }
      }
    })();

    return this.getTicketDetail(resultTicketId)!;
  }

  /** 아직 결제되지 않은(열린 · 보류) 주문만 고칠 수 있다. 결제 · 취소가 끝난 주문이면 예외 (→ HTTP 409) */
  private assertTicketEditable(ticketId: string) {
    const ticket = this.db.select().from(schema.orderTickets).where(eq(schema.orderTickets.ticketId, ticketId)).get();
    if (!ticket) throw new LocalizedError('db.orderNotFound');
    if (ticket.status !== 'OPEN' && ticket.status !== 'HELD') {
      throw new LocalizedError(ticket.status === 'PAID' ? 'db.orderPaid' : 'db.orderCancelled', undefined, { prefix: 'ORDER_CLOSED' });
    }
    return ticket;
  }

  /** 주방 표 중 더 만들 품목이 없는 것(그 회차 · 코너의 살아 있는 줄이 0)을 취소 상태로 만든다 */
  private cancelEmptyKdsTickets(ticketId: string) {
    const live = this.db
      .select({ roundNo: schema.orderLines.roundNo, stationCode: schema.orderLines.stationCode })
      .from(schema.orderLines)
      .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.status, 'ACTIVE')))
      .all();
    const liveKeys = new Set(live.map((l) => `${l.roundNo}|${l.stationCode}`));
    const nowIso = new Date().toISOString();
    for (const kt of this.db.select().from(schema.kdsTickets).where(eq(schema.kdsTickets.ticketId, ticketId)).all()) {
      if (kt.state === 'CANCELLED' || kt.state === 'PICKED') continue;
      if (liveKeys.has(`${kt.roundNo}|${kt.stationCode}`)) continue;
      this.db.update(schema.kdsTickets).set({ state: 'CANCELLED', updatedAt: nowIso }).where(eq(schema.kdsTickets.kdsTicketId, kt.kdsTicketId)).run();
    }
  }

  voidOrderLine(ticketId: string, lineId: string, cancelReason: string = this.dataText('data.lineVoidReason')) {
    this.opened.sqlite.transaction(() => {
      this.assertTicketEditable(ticketId);
      const targetLine = this.db
        .select()
        .from(schema.orderLines)
        .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.lineId, lineId)))
        .get();
      // 없는 줄 · 이미 취소한 줄은 거절한다 (두 계산대가 같은 줄을 겹쳐 취소하면 감사 기록이 두 번 남았다)
      if (!targetLine || targetLine.status !== 'ACTIVE') throw new LocalizedError('db.lineAlreadyVoid', undefined, { prefix: 'ORDER_CLOSED' });
      if (targetLine.paidReceiptId) throw new LocalizedError('db.linePaid', undefined, { prefix: 'ORDER_CLOSED' });

      this.db
        .update(schema.orderLines)
        .set({ status: 'VOID', cancelReason })
        .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.lineId, lineId)))
        .run();

      this.recordAudit({
        category: 'POS',
        actionCode: 'LINE_VOID',
        source: 'POS',
        targetId: lineId,
        summary: this.dataText('audit.lineVoid', { product: targetLine.productName, qty: targetLine.qty, reason: cancelReason }),
      });

      const remaining = this.db
        .select()
        .from(schema.orderLines)
        .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.status, 'ACTIVE')))
        .all();

      if (remaining.length === 0) {
        this.db.update(schema.orderTickets).set({ status: 'VOID' }).where(eq(schema.orderTickets.ticketId, ticketId)).run();
      } else if (remaining.every((l) => l.paidReceiptId)) {
        // 남은 품목을 모두 먼저 결제했다 — 받을 돈이 없으니 주문을 닫는다
        this.db.update(schema.orderTickets).set({ status: 'PAID' }).where(eq(schema.orderTickets.ticketId, ticketId)).run();
      }
      // 이 줄로 그 코너(회차)의 품목이 모두 없어졌으면 그 주방 표도 취소한다 — 주방이 취소된 음식을 만들지 않게
      this.cancelEmptyKdsTickets(ticketId);
    })();
    return this.getTicketDetail(ticketId);
  }

  discardTicket(ticketId: string) {
    this.opened.sqlite.transaction(() => {
      const ticket = this.assertTicketEditable(ticketId);
      if (this.paidBeforeTotal(this.db.select().from(schema.orderLines).where(eq(schema.orderLines.ticketId, ticketId)).all()) > 0) {
        throw new LocalizedError('db.ticketPartlyPaid', undefined, { prefix: 'ORDER_CLOSED' });
      }
      this.db.update(schema.orderTickets).set({ status: 'VOID' }).where(eq(schema.orderTickets.ticketId, ticketId)).run();
      this.db
        .update(schema.orderLines)
        .set({ status: 'VOID', cancelReason: this.dataText('data.orderVoidReason') })
        .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.status, 'ACTIVE')))
        .run();
      this.cancelEmptyKdsTickets(ticketId);
      this.recordAudit({
        category: 'POS',
        actionCode: 'ORDER_DISCARD',
        source: 'POS',
        targetId: ticketId,
        summary: this.dataText('audit.orderVoid', {
          target: ticket.tableId ?? this.dataText(ticket.status === 'HELD' ? 'data.heldOrder' : 'data.takeout'),
        }),
      });
    })();
  }

  moveOrMergeTable(fromTableId: string, toTableId: string) {
    if (fromTableId === toTableId) throw new LocalizedError('db.sameTable');

    return this.opened.sqlite.transaction(() => {
      const src = this.db
        .select()
        .from(schema.orderTickets)
        .where(and(eq(schema.orderTickets.tableId, fromTableId), eq(schema.orderTickets.status, 'OPEN')))
        .get();
      if (!src) throw new LocalizedError('db.sourceTableNoOrder');

      const dst = this.db
        .select()
        .from(schema.orderTickets)
        .where(and(eq(schema.orderTickets.tableId, toTableId), eq(schema.orderTickets.status, 'OPEN')))
        .get();

      if (!dst) {
        this.db
          .update(schema.orderTickets)
          .set({ tableId: toTableId })
          .where(eq(schema.orderTickets.ticketId, src.ticketId))
          .run();
        return { action: 'MOVED' as const, ticketId: src.ticketId };
      }

      // 먼저 결제한 품목이 있는 주문은 합치지 않는다 (영수증과 주문의 짝이 흐트러진다) — 옮기기는 된다
      const srcLines = this.db.select().from(schema.orderLines).where(eq(schema.orderLines.ticketId, src.ticketId)).all();
      const dstLines = this.db.select().from(schema.orderLines).where(eq(schema.orderLines.ticketId, dst.ticketId)).all();
      if (srcLines.some((l) => l.paidReceiptId) || dstLines.some((l) => l.paidReceiptId)) {
        throw new LocalizedError('db.mergePartlyPaid');
      }
      // 두 주문의 회차 번호는 둘 다 1부터라 그대로 합치면 겹친다 — 주방 표는 (주문 · 회차 · 코너)로 품목을 찾으므로
      // 옮겨 오는 쪽의 회차를 받는 쪽 뒤로 민다 (안 밀면 품목이 표 두 장에 뜨고, 이미 나간 음식이 접수로 다시 뜬다)
      const roundShift = dstLines.reduce((max, l) => Math.max(max, l.roundNo), 0);
      this.db
        .update(schema.orderLines)
        .set({ ticketId: dst.ticketId, roundNo: sql`${schema.orderLines.roundNo} + ${roundShift}` })
        .where(eq(schema.orderLines.ticketId, src.ticketId))
        .run();
      this.db
        .update(schema.kdsTickets)
        .set({ ticketId: dst.ticketId, roundNo: sql`${schema.kdsTickets.roundNo} + ${roundShift}` })
        .where(eq(schema.kdsTickets.ticketId, src.ticketId))
        .run();
      this.db
        .update(schema.orderTickets)
        .set({ guestCount: dst.guestCount + src.guestCount })
        .where(eq(schema.orderTickets.ticketId, dst.ticketId))
        .run();
      this.db
        .update(schema.orderTickets)
        .set({ status: 'VOID' })
        .where(eq(schema.orderTickets.ticketId, src.ticketId))
        .run();

      return { action: 'MERGED' as const, ticketId: dst.ticketId };
    })();
  }

  // ==========================================================================
  // 3. 결제 확정 (Checkout) · 회원 등급별 포인트 · 영수증 발행 · 부분/전액 반품
  // ==========================================================================

  checkout(input: CheckoutInput) {
    const day = this.getCurrentBusinessDay();
    if (!day || day.status !== 'OPEN') {
      throw new LocalizedError('db.openDayFirst');
    }
    // 결제 수단이 없어도 되는 것은 받을 돈이 0원인 주문(전부 무상 증정)뿐이다 — 아래에서 합계와 맞춰 본다
    assertNoPanLeak(input.tenders);

    const s = this.getSettings();
    const isTest = s.paymentTestMode !== 'OFF';
    if (!isTest) this.assertSlipNumbers(input.tenders, s.country);
    const testMode = s.paymentTestMode as PaymentTestMode;
    const memberPolicy = parseMembershipPolicy(s.membershipPolicyJson);

    return this.opened.sqlite.transaction(() => {
      let ticketId = input.ticketId ?? null;
      if (input.draftLines && input.draftLines.length > 0) {
        const submitted = this.submitOrderLines({
          tableId: input.tableId ?? null,
          serviceType: input.serviceType,
          posNo: input.posNo,
          lines: input.draftLines,
        });
        ticketId = submitted.ticket.ticketId;
      }
      if (!ticketId) {
        throw new LocalizedError('db.checkoutNeedsOrder');
      }

      const ticket = this.db.select().from(schema.orderTickets).where(eq(schema.orderTickets.ticketId, ticketId)).get();
      if (!ticket || (ticket.status !== 'OPEN' && ticket.status !== 'HELD')) {
        throw new LocalizedError('db.orderAlreadyClosed');
      }

      const activeLines = this.db
        .select()
        .from(schema.orderLines)
        .where(and(eq(schema.orderLines.ticketId, ticketId), eq(schema.orderLines.status, 'ACTIVE')))
        .all();
      if (!activeLines.length) throw new LocalizedError('db.noPayableLines');
      // 골라서 먼저 결제는 테이블의 열린 주문에서만
      if (input.lineIds && input.lineIds.length > 0 && ticket.status !== 'OPEN') throw new LocalizedError('db.linesNotPayable');

      const quote = this.computeCheckoutBill(
        ticket,
        activeLines,
        input.serviceType,
        input.orderDiscount?.type ?? ticket.orderDiscountType,
        input.orderDiscount?.value ?? ticket.orderDiscountValue,
        input.lineIds,
      );
      const bill = quote.bill;
      const payIds = new Set(quote.lineIds);
      // 이번 영수증의 품목 (영수증 · 스탬프 · 반품 기준)
      const lines = activeLines.filter((l) => payIds.has(l.lineId));

      for (const l of lines) {
        const netAmt = bill.lineNetAmounts[l.lineId] ?? 0;
        this.db
          .update(schema.orderLines)
          .set({ lineNetAmount: netAmt })
          .where(eq(schema.orderLines.lineId, l.lineId))
          .run();
      }

      let paidSum = 0;
      let usedPoints = 0;
      for (const td of input.tenders) {
        const amt = Math.trunc(td.amount);
        if (amt <= 0) throw new LocalizedError('db.tenderAmountInvalid');
        if (s.country === 'ID' && td.tenderKind === 'QR' && amt > ID_QRIS_MAX_AMOUNT) {
          throw new LocalizedError('db.qrisLimit', { max: ID_QRIS_MAX_AMOUNT.toLocaleString() });
        }
        if (td.tenderKind === 'VOUCHER' && td.voucherFaceTotal) {
          const check = calculatePaperVoucherChange({ voucherFaceTotal: td.voucherFaceTotal, amountDue: amt });
          if (!check.allowed) {
            throw new LocalizedError('db.voucherMinUsage', { min: check.minRequiredAmount.toLocaleString() });
          }
        }
        if (td.tenderKind === 'POINT') {
          if (!s.memberEnabled || !input.memberId) {
            throw new LocalizedError('db.pointNeedsMember');
          }
          usedPoints += amt;
        }
        paidSum += amt;
      }

      // 🔒 0원 주문은 승인 + 사유가 있어야 무료 영수증으로 끝난다 (결제 행은 만들지 않는다 — 가짜 현금 · 카드 결제 금지)
      const freeReason = input.freeSale?.reason.trim() ?? '';
      if (bill.total === 0) {
        if (!input.freeSale || !input.freeSale.approvedBy.trim()) {
          throw new LocalizedError('db.freeSaleApprovalRequired', undefined, { code: 'FREE_SALE_APPROVAL_REQUIRED', status: 400 });
        }
        if (freeReason.length < 1 || freeReason.length > FREE_SALE_REASON_MAX) {
          throw new LocalizedError('db.freeSaleReasonLength', { max: FREE_SALE_REASON_MAX }, { code: 'FREE_SALE_REASON_INVALID', status: 400 });
        }
      } else if (input.freeSale) {
        throw new LocalizedError('db.freeSaleNotZero', undefined, { code: 'FREE_SALE_NOT_ZERO', status: 400 });
      }
      if (input.tenders.length === 0 && bill.total > 0) {
        throw new LocalizedError('db.needTender');
      }
      if (paidSum !== bill.total) {
        throw new LocalizedError('db.tenderSumMismatch', { paid: paidSum, total: bill.total });
      }

      const receiptId = `RCP-${randomUUID().slice(0, 12)}`;
      const paidAt = new Date().toISOString();

      // 회원 등급별 적립률 및 포인트·스탬프 원장 기록
      let earnedPoints = 0;
      if (s.memberEnabled && input.memberId) {
        const member = this.db.select().from(schema.members).where(eq(schema.members.memberId, input.memberId)).get();
        if (!member || member.status === 'WITHDRAWN') throw new LocalizedError('db.selectedMemberNotFound');
        if (usedPoints > member.points) {
          throw new LocalizedError('db.pointsInsufficient', { points: member.points });
        }

        const gradeRule = memberPolicy.grades.find((g) => g.gradeId === member.gradeId);
        const effectiveRateBp =
          gradeRule && gradeRule.pointRateBp > 0 ? gradeRule.pointRateBp : s.memberPointRateBp;
        const earnableBase = Math.max(0, bill.total - usedPoints);
        earnedPoints = isTest || !memberPolicy.point.use ? 0 : Math.floor((earnableBase * effectiveRateBp) / 10_000);

        if (!isTest) {
          const activeQty = lines.reduce((acc, l) => acc + l.qty, 0);
          const addedStamps = memberPolicy.stamp.use ? activeQty * memberPolicy.stamp.stampPerItem : 0;
          const nextPoints = member.points - usedPoints + earnedPoints;
          const nextStamps = member.stamps + addedStamps;
          const nextTotalSpent = member.totalSpent + bill.total;

          // 누적 결제액 기준 자동 승급 판정
          const sortedGrades = [...memberPolicy.grades].sort((a, b) => b.minTotalSpent - a.minTotalSpent);
          const nextGradeId = sortedGrades.find((g) => nextTotalSpent >= g.minTotalSpent)?.gradeId ?? member.gradeId;

          this.db
            .update(schema.members)
            .set({
              points: nextPoints,
              stamps: nextStamps,
              totalSpent: nextTotalSpent,
              gradeId: nextGradeId,
              lastVisitAt: paidAt,
            })
            .where(eq(schema.members.memberId, member.memberId))
            .run();

          if (usedPoints > 0) {
            this.db
              .insert(schema.memberPointLogs)
              .values({
                logId: `MPL-${randomUUID().slice(0, 10)}`,
                memberId: member.memberId,
                kind: 'POINT',
                type: 'USE',
                amount: -usedPoints,
                balanceAfter: member.points - usedPoints,
                receiptId,
                memo: this.dataText('data.pointUseMemo'),
                isTest,
                createdAt: paidAt,
              })
              .run();
          }
          if (earnedPoints > 0) {
            this.db
              .insert(schema.memberPointLogs)
              .values({
                logId: `MPL-${randomUUID().slice(0, 10)}`,
                memberId: member.memberId,
                kind: 'POINT',
                type: 'EARN',
                amount: earnedPoints,
                balanceAfter: nextPoints,
                receiptId,
                memo: this.dataText('data.pointEarnMemo', { rate: (effectiveRateBp / 100).toFixed(1) }),
                isTest,
                createdAt: paidAt,
              })
              .run();
          }
          if (addedStamps > 0) {
            this.db
              .insert(schema.memberPointLogs)
              .values({
                logId: `MPL-${randomUUID().slice(0, 10)}`,
                memberId: member.memberId,
                kind: 'STAMP',
                type: 'EARN',
                amount: addedStamps,
                balanceAfter: nextStamps,
                receiptId,
                memo: this.dataText('data.stampEarnMemo'),
                isTest,
                createdAt: paidAt,
              })
              .run();
          }
        }
      }

      let callNo = ticket.callNo;
      // 호출번호는 테이블 없이 바로 결제한 주문(포장 · 카운터 주문)만 — 테이블 주문은 테이블로 서빙한다(원본 POS 와 같음).
      // 테이블 주문에 번호를 붙이면 주방 화면이 픽업 주문으로 보고 손님 픽업 보드에 띄운다
      if (!callNo && !ticket.tableId) {
        const todayReceipts = this.db
          .select()
          .from(schema.saleReceipts)
          .where(eq(schema.saleReceipts.saleDate, day.saleDate))
          .orderBy(desc(schema.saleReceipts.paidAt))
          .all();
        const usedSet = new Set(todayReceipts.map((r) => r.callNo).filter((n): n is number => n !== null));
        const latestWithCall = todayReceipts.find((r) => r.callNo !== null);
        callNo = nextCallNumber({
          lastCallNo: latestWithCall?.callNo ?? null,
          lastIssuedAtMs: latestWithCall ? Date.parse(latestWithCall.paidAt) : null,
          nowMs: Date.now(),
          usedToday: usedSet,
        });
      }

      const lastReceipt = this.db
        .select()
        .from(schema.saleReceipts)
        .where(eq(schema.saleReceipts.saleDate, day.saleDate))
        .orderBy(desc(schema.saleReceipts.receiptNo))
        .get();
      const receiptNo = (lastReceipt?.receiptNo ?? 0) + 1;

      const tableRow = ticket.tableId
        ? this.db.select().from(schema.diningTables).where(eq(schema.diningTables.tableId, ticket.tableId)).get()
        : null;

      if (ticket.status === 'HELD') {
        const stSet = new Set(lines.map((l) => l.stationCode));
        // 주문 전송과 같은 규칙: 전표만 뽑는 스테이션(PRINTER)은 주방 화면 표를 만들지 않는다
        const printerOnly = new Set(
          this.db
            .select()
            .from(schema.kitchenStations)
            .all()
            .filter((st) => st.outputType === 'PRINTER')
            .map((st) => st.stationCode),
        );
        for (const stCode of stSet) {
          if (printerOnly.has(stCode)) continue;
          this.db
            .insert(schema.kdsTickets)
            .values({
              kdsTicketId: `KDS-${randomUUID().slice(0, 10)}`,
              ticketId: ticket.ticketId,
              stationCode: stCode,
              roundNo: 1,
              state: 'RECEIVED',
              createdAt: paidAt,
              updatedAt: paidAt,
            })
            .run();
        }
      }

      const resolvedPosNo = input.posNo ?? ticket.posNo ?? '01';

      this.db
        .update(schema.orderTickets)
        .set({
          // 골라서 먼저 결제면 주문은 테이블에 열린 채로 남는다 (남은 품목을 나갈 때 결제)
          status: quote.isFinal ? 'PAID' : ticket.status,
          callNo,
          serviceType: input.serviceType,
          orderDiscountType: input.orderDiscount?.type ?? ticket.orderDiscountType,
          orderDiscountValue: input.orderDiscount?.value ?? ticket.orderDiscountValue,
        })
        .where(eq(schema.orderTickets.ticketId, ticket.ticketId))
        .run();
      // 이번에 결제한 품목에 영수증을 묶는다
      this.db
        .update(schema.orderLines)
        .set({ paidReceiptId: receiptId })
        .where(inArray(schema.orderLines.lineId, [...payIds]))
        .run();

      this.db
        .insert(schema.saleReceipts)
        .values({
          receiptId,
          saleDate: day.saleDate,
          posNo: resolvedPosNo,
          receiptNo,
          ticketId: ticket.ticketId,
          tableLabel: tableRow?.label ?? ticket.tableId,
          callNo,
          serviceType: input.serviceType,
          channel: ticket.channel ?? 'MAIN_POS',
          cashierName: input.cashierName ?? 'Admin',
          memberId: s.memberEnabled ? (input.memberId ?? null) : null,
          earnedPoints,
          usedPoints,
          grossSubtotal: bill.grossSubtotal,
          discountTotal: bill.discountTotal,
          serviceCharge: bill.serviceCharge,
          taxableSupply: bill.taxableSupply,
          taxFreeAmount: bill.taxFreeAmount,
          taxAmount: bill.taxAmount,
          roundingDelta: bill.roundingDelta,
          totalAmount: bill.total,
          refundedAmount: 0,
          status: 'PAID',
          isTest,
          paidAt,
          requestId: input.requestId ?? null,
          // A2: 판매 때 세금 규칙 — 반품 세금은 이 규칙으로 다시 계산한다 (나중에 세율 · 봉사료가 바뀌어도)
          taxSnapshotJson: JSON.stringify(this.currentSaleTaxSnapshot()),
          freeSaleReason: bill.total === 0 ? freeReason : null,
          freeSaleApprovedBy: bill.total === 0 ? (input.freeSale?.approvedBy.trim() ?? null) : null,
        })
        .run();

      if (bill.total === 0) {
        this.recordAudit({
          category: 'POS',
          actionCode: 'FREE_SALE',
          actorName: input.cashierName ?? 'Admin',
          source: 'POS',
          targetId: receiptId,
          summary: this.dataText('audit.freeSale', { no: receiptNo, reason: freeReason, by: input.freeSale?.approvedBy.trim() ?? '' }),
        });
      }

      for (const td of input.tenders) {
        const posTxnId = makePosTxnId({
          storeCode: s.storeCode,
          posNo: resolvedPosNo,
          tag: td.tenderKind === 'QR' ? 'Q' : 'C',
          testMode,
        });
        const cashReceived = td.tenderKind === 'CASH' ? Math.max(td.amount, td.cashReceived ?? td.amount) : null;
        const cashChange = cashReceived !== null ? cashReceived - td.amount : null;

        // 실매장 모드에서는 값을 지어내지 않는다: 승인번호 · 카드번호 · 현금영수증 번호는 단말기에서 받은 값을 직원이 넣은 것만 저장한다.
        // (예전에는 난수 승인번호 · 고정 가짜 카드번호 · 발행된 적 없는 현금영수증 번호를 진짜처럼 저장했다)
        // 결제 테스트 모드는 T 로 시작하는 시험 값을 쓰고, 영수증 · 결제가 테스트로 표시된다.
        const cashReceiptType = s.country === 'KR' && td.tenderKind === 'CASH' ? (td.cashReceiptType ?? null) : null;
        const cashReceiptNo = cashReceiptType ? (td.cashReceiptNo?.trim() || (isTest ? 'T-CR-0001' : null)) : null;

        const needsApproval = td.tenderKind === 'CARD' || td.tenderKind === 'QR' || td.tenderKind === 'EASYPAY';
        const approvalNo = td.approvalNo?.trim() || (needsApproval && isTest ? 'T0000001' : null);

        this.db
          .insert(schema.payments)
          .values({
            paymentId: `PAY-${randomUUID().slice(0, 10)}`,
            receiptId,
            tenderKind: td.tenderKind,
            providerCode: td.providerCode ?? null,
            acquirerCode: td.acquirerCode ?? null,
            amount: td.amount,
            cashReceived,
            cashChange,
            cashReceiptNo,
            cashReceiptType,
            approvalNo,
            maskedCardNo: td.maskedCardNo?.trim() || (td.tenderKind === 'CARD' && isTest ? 'TEST ****-****-****-0000' : null),
            posTxnId,
            isTest,
            createdAt: paidAt,
          })
          .run();
      }

      this.enqueueOutbox('SALE_COMPLETED', { receiptId, receiptNo, saleDate: day.saleDate, total: bill.total, isTest });

      return this.getReceiptDetail(receiptId)!;
    })();
  }

  /** 그 영업일의 반품을 영수증 번호 · 품목 이름과 함께 (최근 것부터) — 사장님앱 알림 세부 내용 */
  listRefundDetails(saleDate: string) {
    const refunds = this.db
      .select()
      .from(schema.refundRecords)
      .where(eq(schema.refundRecords.saleDate, saleDate))
      .orderBy(desc(schema.refundRecords.refundedAt))
      .all();
    if (refunds.length === 0) return [];
    const qtyMaps = refunds.map((r) => JSON.parse(r.linesJson) as Record<string, number>);
    const receiptNos = new Map(
      this.db
        .select({ receiptId: schema.saleReceipts.receiptId, receiptNo: schema.saleReceipts.receiptNo })
        .from(schema.saleReceipts)
        .where(inArray(schema.saleReceipts.receiptId, [...new Set(refunds.map((r) => r.receiptId))]))
        .all()
        .map((r) => [r.receiptId, r.receiptNo]),
    );
    const lineIds = [...new Set(qtyMaps.flatMap((m) => Object.keys(m)))];
    const lineNames = new Map(
      (lineIds.length
        ? this.db
            .select({ lineId: schema.orderLines.lineId, productName: schema.orderLines.productName })
            .from(schema.orderLines)
            .where(inArray(schema.orderLines.lineId, lineIds))
            .all()
        : []
      ).map((l) => [l.lineId, l.productName]),
    );
    return refunds.map((r, i) => ({
      refundId: r.refundId,
      receiptNo: receiptNos.get(r.receiptId)!,
      amount: r.amount,
      reason: r.reason,
      employeeName: r.employeeName,
      refundedAt: r.refundedAt,
      items: Object.entries(qtyMaps[i]!)
        .filter(([, qty]) => qty > 0)
        .map(([lineId, qty]) => ({ name: lineNames.get(lineId) ?? lineId, qty })),
    }));
  }

  listReceipts(saleDate?: string) {
    const d = saleDate ?? this.getCurrentSaleDate();
    return this.db
      .select()
      .from(schema.saleReceipts)
      .where(eq(schema.saleReceipts.saleDate, d))
      .orderBy(desc(schema.saleReceipts.receiptNo))
      .all();
  }

  /** 이 요청 번호로 이미 끝난 결제의 영수증 (없으면 null) — 응답을 못 받은 계산대가 같은 결제를 다시 보냈을 때 */
  findReceiptByRequestId(requestId: string) {
    const row = this.db
      .select({ receiptId: schema.saleReceipts.receiptId })
      .from(schema.saleReceipts)
      .where(eq(schema.saleReceipts.requestId, requestId))
      .get();
    return row ? this.getReceiptDetail(row.receiptId) : null;
  }

  /**
   * 같은 요청 번호로 이미 저장한 반품이 있으면 그 영수증의 지금 상태를 돌려준다(새로 반품하지 않는다).
   * 다른 영수증에 쓴 번호면 409 — 계산대가 번호를 잘못 섞은 것이다.
   */
  findRefundReplay(requestId: string, receiptId: string) {
    const row = this.db
      .select({ receiptId: schema.refundRecords.receiptId })
      .from(schema.refundRecords)
      .where(eq(schema.refundRecords.requestId, requestId))
      .get();
    if (!row) return null;
    if (row.receiptId !== receiptId) {
      throw new LocalizedError('db.refundRequestIdReused', undefined, { code: 'REFUND_REQUEST_ID_REUSED', status: 409 });
    }
    return this.getReceiptDetail(row.receiptId);
  }

  /** 지금 매장 세금 규칙의 스냅샷 (영수증에 남긴다 — 반품 세금은 이 규칙으로 다시 계산한다) */
  private currentSaleTaxSnapshot(): SaleTaxSnapshot {
    const { krOpts } = this.parseStorePayRuntime();
    return makeSaleTaxSnapshot(this.getActiveTaxPreset(), {
      krVatRoundingMode: krOpts.vatRoundingMode,
      takeoutServiceCharge: this.getSettings().takeoutServiceCharge,
    });
  }

  /**
   * 반품 한 건의 세금 몫 (A2 — 원본 POS R-153 · BUG-0168/0169 규칙):
   * - 영수증 스냅샷이 있으면 그 규칙으로, 스냅샷이 이상하면 지금 매장 프리셋으로(경고 로그) 반품 줄 실금액에 판매와 같은 계산을 다시 한다.
   * - 스냅샷이 없는 예전 영수증은 지금까지처럼 누적 금액 비율.
   * - 마지막 반품은 남은 몫 전부 — 같은 영수증 반품의 칸별 합 = 원 판매.
   */
  private refundTaxPartsFor(
    receipt: typeof schema.saleReceipts.$inferSelect,
    lines: (typeof schema.orderLines.$inferSelect)[],
    qtyMap: Record<string, number>,
    priorRefunds: (typeof schema.refundRecords.$inferSelect)[],
    refundAmount: number,
  ): RefundTaxParts {
    const prior: RefundTaxParts = { taxAmount: 0, serviceCharge: 0, taxableSupply: 0, taxFreeAmount: 0, roundingDelta: 0 };
    for (const r of priorRefunds) {
      prior.taxAmount += r.taxAmount ?? 0;
      prior.serviceCharge += r.serviceCharge ?? 0;
      prior.taxableSupply += r.taxableSupply ?? 0;
      prior.taxFreeAmount += r.taxFreeAmount ?? 0;
      prior.roundingDelta += r.roundingDelta ?? 0;
    }
    const base = { receipt: { ...receipt }, prior, priorAmount: receipt.refundedAmount, refundAmount };
    if (!receipt.taxSnapshotJson) return ratioRefundTaxParts(base);
    let snapshot = parseSaleTaxSnapshot(receipt.taxSnapshotJson);
    if (!snapshot) {
      console.warn(`[refund-tax] 영수증 ${receipt.receiptId} 의 세금 스냅샷이 이상해 지금 매장 세금 프리셋으로 계산합니다`);
      snapshot = this.currentSaleTaxSnapshot();
    }
    return refundTaxParts({
      ...base,
      snapshot,
      serviceType: receipt.serviceType as OrderServiceType,
      lines: lines
        .map((l) => ({ l, add: Math.max(0, Math.min(l.qty - l.refundedQty, Math.trunc(qtyMap[l.lineId] ?? 0))) }))
        .filter((x) => x.add > 0 && x.l.qty > 0)
        .map(({ l, add }) => ({
          // quotePartialRefund 와 같은 몫: 줄 실금액(전체 할인 배분 뒤) × 반품 수량 / 원수량 (내림)
          net: Math.floor((l.lineNetAmount * add) / l.qty),
          taxCategory: l.taxCategory as ProductTaxCategory,
          takeout: l.takeoutYn,
        })),
    });
  }

  /**
   * 돌려줄 금액이 남아 있는 영수증인가 — 0원(무료) 영수증 · 전액 반품된 영수증은 409 `REFUND_NOTHING_LEFT` (원본 POS 도 0원 영수증은 반품 버튼을 끈다).
   * 허브는 승인 건을 보기 전에 이것부터 본다 — 반품할 것이 없는데 승인 요청을 만들지 않게.
   */
  assertRefundable(receiptId: string) {
    const receipt = this.db.select().from(schema.saleReceipts).where(eq(schema.saleReceipts.receiptId, receiptId)).get();
    if (!receipt) throw new LocalizedError('db.receiptNotFound');
    if (receipt.totalAmount - receipt.refundedAmount <= 0) {
      throw new LocalizedError(receipt.totalAmount <= 0 ? 'db.refundZeroReceipt' : 'db.receiptFullyRefunded', undefined, { code: 'REFUND_NOTHING_LEFT', status: 409 });
    }
  }

  /**
   * 한국 현금영수증 사후 기록 (2026-12-10 사용자 결정 — 원본 POS 수기 매장의 사후발행과 같다):
   * 손님이 결제 뒤 현금영수증을 요청하면 직원이 단말기(또는 홈택스)에서 발급하고, 그 구분 + 승인번호를 그 현금 결제 행에만 남긴다.
   * 🔒 번호를 지어내지 않는다 — 실매장 모드에서 비면 거절하고, 결제 시험 모드만 비었을 때 T 로 시작하는 시험 값을 쓴다.
   */
  recordCashReceipt(input: { receiptId: string; paymentId: string; cashReceiptType: 'INCOME' | 'EXPENSE'; cashReceiptNo: string; actorName?: string }) {
    const s = this.getSettings();
    if (s.country !== 'KR') throw new LocalizedError('db.cashReceiptKrOnly', undefined, { code: 'CASH_RECEIPT_KR_ONLY', status: 400 });
    const pay = this.db.select().from(schema.payments).where(eq(schema.payments.paymentId, input.paymentId)).get();
    if (!pay || pay.receiptId !== input.receiptId) throw new LocalizedError('db.paymentNotFound', undefined, { code: 'NOT_FOUND', status: 404 });
    if (pay.tenderKind !== 'CASH') throw new LocalizedError('db.cashReceiptCashOnly', undefined, { code: 'CASH_RECEIPT_CASH_ONLY', status: 400 });
    if (pay.cashReceiptNo) throw new LocalizedError('db.cashReceiptAlready', undefined, { code: 'CASH_RECEIPT_ALREADY', status: 409 });
    const receipt = this.db.select().from(schema.saleReceipts).where(eq(schema.saleReceipts.receiptId, input.receiptId)).get();
    if (!receipt || receipt.status === 'REFUNDED') throw new LocalizedError('db.cashReceiptRefunded', undefined, { code: 'CASH_RECEIPT_REFUNDED', status: 409 });
    const isTest = s.paymentTestMode !== 'OFF';
    const no = input.cashReceiptNo.trim() || (isTest ? 'T-CR-0001' : '');
    if (!no) throw new LocalizedError('db.cashReceiptNoRequired', undefined, { code: 'CASH_RECEIPT_NO_REQUIRED', status: 400 });
    this.opened.sqlite.transaction(() => {
      this.db
        .update(schema.payments)
        .set({ cashReceiptNo: no, cashReceiptType: input.cashReceiptType })
        .where(eq(schema.payments.paymentId, pay.paymentId))
        .run();
      this.recordAudit({
        category: 'POS',
        actionCode: 'CASH_RECEIPT_RECORD',
        actorName: input.actorName ?? 'Admin',
        source: 'POS',
        targetId: receipt.receiptId,
        summary: this.dataText('audit.cashReceiptRecord', { no: receipt.receiptNo, type: input.cashReceiptType, approval: no, amount: pay.amount.toLocaleString() }),
      });
    })();
    return this.getReceiptDetail(receipt.receiptId)!;
  }

  getReceiptDetail(receiptId: string) {
    const receipt = this.db
      .select()
      .from(schema.saleReceipts)
      .where(eq(schema.saleReceipts.receiptId, receiptId))
      .get();
    if (!receipt) return null;
    const ticketLines = receipt.originReceiptId
      ? [] // 카드 차액 영수증에는 상품이 없다
      : this.db
          .select()
          .from(schema.orderLines)
          .where(and(eq(schema.orderLines.ticketId, receipt.ticketId), eq(schema.orderLines.status, 'ACTIVE')))
          .all();
    // 품목에 결제 영수증이 묶여 있으면(골라서 결제 도입 뒤) 그 영수증의 품목만, 예전 영수증이면 주문 전체
    const lines = ticketLines.some((l) => l.paidReceiptId) ? ticketLines.filter((l) => l.paidReceiptId === receiptId) : ticketLines;
    const pays = this.db.select().from(schema.payments).where(eq(schema.payments.receiptId, receiptId)).orderBy(asc(sql`rowid`)).all();
    const refunds = this.db
      .select()
      .from(schema.refundRecords)
      .where(eq(schema.refundRecords.receiptId, receiptId))
      .orderBy(desc(schema.refundRecords.refundedAt))
      .all();
    // 이 영수증의 카드 차액 영수증들 (반품 때 카드를 취소하고 다시 결제한 것) — 다음 반품은 이 카드들까지 본다
    const reapprovalReceipts = this.db
      .select()
      .from(schema.saleReceipts)
      .where(eq(schema.saleReceipts.originReceiptId, receiptId))
      .orderBy(asc(schema.saleReceipts.paidAt))
      .all();
    const reapprovalPayments = reapprovalReceipts.length
      ? this.db
          .select()
          .from(schema.payments)
          .where(inArray(schema.payments.receiptId, reapprovalReceipts.map((r) => r.receiptId)))
          .orderBy(asc(sql`rowid`))
          .all()
      : [];
    const originReceiptNo = receipt.originReceiptId
      ? (this.db
          .select({ receiptNo: schema.saleReceipts.receiptNo })
          .from(schema.saleReceipts)
          .where(eq(schema.saleReceipts.receiptId, receipt.originReceiptId))
          .get()?.receiptNo ?? null)
      : null;

    return {
      receipt,
      lines,
      payments: pays,
      refunds,
      reapprovalReceipts: reapprovalReceipts.map((r) => ({ receiptId: r.receiptId, receiptNo: r.receiptNo, totalAmount: r.totalAmount, paidAt: r.paidAt })),
      reapprovalPayments,
      originReceiptNo,
    };
  }

  refundReceipt(input: {
    receiptId: string;
    reason: string;
    selectedQtyByLine?: Record<string, number>;
    employeeName?: string;
    /** 카드를 취소하고 다시 결제한 승인 (planRefundTenders 의 reapprovals 순서). 직원이 단말기에서 받은 값만 — 없으면 비운다 */
    reapprovals?: { approvalNo?: string | null; maskedCardNo?: string | null }[];
    /** 계산대 반품 창의 요청 번호 — 같은 번호가 다시 오면(두 번 눌림 · 재전송) 새로 반품하지 않고 첫 반품의 결과를 돌려준다 */
    requestId?: string | null;
  }) {
    const replay = input.requestId ? this.findRefundReplay(input.requestId, input.receiptId) : null;
    if (replay) return replay;
    const detail = this.getReceiptDetail(input.receiptId);
    if (!detail) throw new LocalizedError('db.receiptNotFound');
    const { receipt, lines, payments: pays } = detail;
    // 카드 차액 영수증은 따로 반품하지 않는다 — 원 영수증에서 반품하면 이 카드까지 함께 취소된다
    if (receipt.originReceiptId) throw new LocalizedError('db.refundUseOriginReceipt', { no: String(detail.originReceiptNo ?? '').padStart(4, '0') }, { code: 'REFUND_USE_ORIGIN_RECEIPT', status: 409 });
    this.assertRefundable(input.receiptId);

    const preset = this.getActiveTaxPreset();
    const qtyMap: Record<string, number> =
      input.selectedQtyByLine ??
      Object.fromEntries(lines.map((l) => [l.lineId, Math.max(0, l.qty - l.refundedQty)]));

    const refundAmount = quotePartialRefund({
      receiptTotal: receipt.totalAmount,
      alreadyRefundedTotal: receipt.refundedAmount,
      lines: lines.map((l) => ({
        lineId: l.lineId,
        totalQty: l.qty,
        refundedQty: l.refundedQty,
        lineNetAmount: l.lineNetAmount,
      })),
      selectedQtyByLine: qtyMap,
      rounding: preset.rounding,
    });

    if (refundAmount <= 0) throw new LocalizedError('db.selectRefundQty');

    // A2 (2026-12-10 사용자 결정 "세금 몫만 다시 계산"): 이 반품이 돌려받는 세금 · 봉사료 · 과세 공급가 · 면세 몫.
    // 반품 금액(위 quotePartialRefund)은 그대로 두고, 반품 줄 실금액에 판매 때 규칙(영수증 세금 스냅샷)으로 판매와 같은 계산을 다시 한다.
    const taxParts = this.refundTaxPartsFor(receipt, lines, qtyMap, detail.refunds, refundAmount);

    const currentSaleDate = this.getCurrentSaleDate();
    const nowIso = new Date().toISOString();

    return this.opened.sqlite.transaction(() => {
      for (const l of lines) {
        const addRefundQty = Math.max(0, Math.min(l.qty - l.refundedQty, Math.trunc(qtyMap[l.lineId] ?? 0)));
        if (addRefundQty > 0) {
          this.db
            .update(schema.orderLines)
            .set({ refundedQty: l.refundedQty + addRefundQty })
            .where(eq(schema.orderLines.lineId, l.lineId))
            .run();
        }
      }

      const newRefundedTotal = receipt.refundedAmount + refundAmount;
      const newStatus = newRefundedTotal >= receipt.totalAmount ? 'REFUNDED' : 'PARTIAL_REFUNDED';

      this.db
        .update(schema.saleReceipts)
        .set({ refundedAmount: newRefundedTotal, status: newStatus })
        .where(eq(schema.saleReceipts.receiptId, receipt.receiptId))
        .run();

      // 반품 비율은 누적 기준으로 계산한다 — 부분 반품을 여러 번 해도 마지막(전액)에 합계가 정확히 맞게.
      // 포인트로 결제한 몫은 반품 비율만큼 포인트로 돌려주고, 그 몫은 현금으로 돌려주지 않는다.
      // 돈으로 돌려줄 몫은 단수 단위로 반올림하고 차이는 포인트로 (core refundPointShare, 2026-12-06 사용자 결정).
      const share = (whole: number, refundedTotal: number) =>
        refundedTotal >= receipt.totalAmount || receipt.totalAmount <= 0 ? whole : Math.floor((whole * refundedTotal) / receipt.totalAmount);
      const pointShare = (refundedTotal: number) =>
        refundPointShare({ usedPoints: receipt.usedPoints, refundedTotal, receiptTotal: receipt.totalAmount, roundingUnit: preset.rounding.unit });
      const returnedUsedPoints = pointShare(newRefundedTotal) - pointShare(receipt.refundedAmount);
      const revokedEarnedPoints = share(receipt.earnedPoints, newRefundedTotal) - share(receipt.earnedPoints, receipt.refundedAmount);

      const totalCashPaid = pays.filter((p) => p.tenderKind === 'CASH').reduce((acc, p) => acc + p.amount, 0);
      const prevCashRefunded = detail.refunds.reduce((acc, r) => acc + r.cashRefundAmount, 0);
      const availCashRefund = Math.max(0, totalCashPaid - prevCashRefunded);
      const refundId = `RFD-${randomUUID().slice(0, 10)}`;

      // 🔒 카드가 있으면 늘 카드 취소 후 재결제 (2026-12-06 사용자 결정, core planRefundTenders).
      // 이 기능 전에 카드 정보 없이 기록된 반품이 있는 카드 영수증은 카드에 남은 금액을 알 수 없으므로 예전 규칙(현금 먼저 · 나머지 기록만)을 쓴다.
      const liveCards = [...pays, ...detail.reapprovalPayments].filter((p) => p.tenderKind === 'CARD' && !p.canceledRefundId);
      const legacyCardRefund = liveCards.length > 0 && detail.refunds.some((r) => r.cardCancelAmount === null);
      const plan = legacyCardRefund
        ? null
        : planRefundTenders({
            refundAmount,
            returnedPoints: returnedUsedPoints,
            cashAvailable: availCashRefund,
            cards: liveCards.map((p) => ({ paymentId: p.paymentId, amount: p.amount })),
          });
      const cashRefundAmount = plan ? plan.cashRefund : Math.min(availCashRefund, Math.max(0, refundAmount - returnedUsedPoints));

      let reapprovalReceiptId: string | null = null;
      if (plan && plan.cardCancels.length > 0) {
        const canceledIds = plan.cardCancels.map((c) => c.paymentId);
        this.db.update(schema.payments).set({ canceledRefundId: refundId }).where(inArray(schema.payments.paymentId, canceledIds)).run();
        // 앞서 만든 카드 차액 영수증의 카드가 모두 취소됐으면 그 영수증은 취소됨으로 보인다 (금액은 반품 기록의 카드 취소로 셈)
        for (const rr of detail.reapprovalReceipts) {
          const rp = detail.reapprovalPayments.filter((p) => p.receiptId === rr.receiptId);
          if (rp.length > 0 && rp.every((p) => p.canceledRefundId || canceledIds.includes(p.paymentId))) {
            this.db
              .update(schema.saleReceipts)
              .set({ status: 'REFUNDED', refundedAmount: rr.totalAmount })
              .where(eq(schema.saleReceipts.receiptId, rr.receiptId))
              .run();
          }
        }
      }
      if (plan && plan.reapprovals.length > 0) {
        const s = this.getSettings();
        const isTest = receipt.isTest;
        reapprovalReceiptId = `RCP-${randomUUID().slice(0, 12)}`;
        const lastReceipt = this.db
          .select()
          .from(schema.saleReceipts)
          .where(eq(schema.saleReceipts.saleDate, currentSaleDate))
          .orderBy(desc(schema.saleReceipts.receiptNo))
          .get();
        this.db
          .insert(schema.saleReceipts)
          .values({
            receiptId: reapprovalReceiptId,
            saleDate: currentSaleDate,
            posNo: receipt.posNo,
            receiptNo: (lastReceipt?.receiptNo ?? 0) + 1,
            ticketId: receipt.ticketId,
            tableLabel: receipt.tableLabel,
            callNo: null,
            serviceType: receipt.serviceType,
            channel: 'MAIN_POS',
            cashierName: input.employeeName ?? 'Admin',
            memberId: null,
            earnedPoints: 0,
            usedPoints: 0,
            grossSubtotal: plan.reapprovalTotal,
            discountTotal: 0,
            serviceCharge: 0,
            taxableSupply: 0,
            taxFreeAmount: 0,
            taxAmount: 0,
            roundingDelta: 0,
            totalAmount: plan.reapprovalTotal,
            refundedAmount: 0,
            status: 'PAID',
            isTest,
            paidAt: nowIso,
            requestId: null,
            originReceiptId: receipt.receiptId,
          })
          .run();
        const fromCard = new Map(liveCards.map((p) => [p.paymentId, p]));
        plan.reapprovals.forEach((ra, i) => {
          const src = fromCard.get(ra.fromPaymentId);
          const given = input.reapprovals?.[i];
          // 실매장 모드에서는 승인번호 · 카드번호를 지어내지 않는다 (직원이 넣은 값만, 시험 모드는 T 값)
          this.db
            .insert(schema.payments)
            .values({
              paymentId: `PAY-${randomUUID().slice(0, 10)}`,
              receiptId: reapprovalReceiptId!,
              tenderKind: 'CARD',
              providerCode: src?.providerCode ?? null,
              acquirerCode: src?.acquirerCode ?? null,
              amount: ra.amount,
              cashReceived: null,
              cashChange: null,
              cashReceiptNo: null,
              cashReceiptType: null,
              approvalNo: given?.approvalNo?.trim() || (isTest ? 'T0000002' : null),
              maskedCardNo: given?.maskedCardNo?.trim() || (isTest ? 'TEST ****-****-****-0000' : null),
              posTxnId: makePosTxnId({ storeCode: s.storeCode, posNo: receipt.posNo, tag: 'C', testMode: s.paymentTestMode as PaymentTestMode }),
              isTest,
              createdAt: nowIso,
            })
            .run();
        });
      }

      if (!receipt.isTest && receipt.memberId) {
        const m = this.db.select().from(schema.members).where(eq(schema.members.memberId, receipt.memberId)).get();
        if (m) {
          // 스탬프는 상품 개수 기준으로 적립됐으므로 반품한 개수 비율만큼 회수한다
          const earnedStamps = this.db
            .select({ amount: schema.memberPointLogs.amount })
            .from(schema.memberPointLogs)
            .where(
              and(
                eq(schema.memberPointLogs.receiptId, receipt.receiptId),
                eq(schema.memberPointLogs.kind, 'STAMP'),
                eq(schema.memberPointLogs.type, 'EARN'),
              ),
            )
            .all()
            .reduce((acc, r) => acc + r.amount, 0);
          const totalQty = lines.reduce((acc, l) => acc + l.qty, 0);
          const refundedQtyBefore = lines.reduce((acc, l) => acc + l.refundedQty, 0);
          const refundedQtyAfter = lines.reduce(
            (acc, l) => acc + l.refundedQty + Math.max(0, Math.min(l.qty - l.refundedQty, Math.trunc(qtyMap[l.lineId] ?? 0))),
            0,
          );
          const stampShare = (qty: number) => (totalQty <= 0 ? earnedStamps : Math.floor((earnedStamps * qty) / totalQty));
          // 전액 반품이면 남은 스탬프를 모두 회수한다 (무상 증정처럼 반품 수량에 안 잡히는 줄이 있어도)
          const revokedStamps = Math.max(0, (newStatus === 'REFUNDED' ? earnedStamps : stampShare(refundedQtyAfter)) - stampShare(refundedQtyBefore));

          const pointDelta = returnedUsedPoints - revokedEarnedPoints;
          const nextPts = Math.max(0, m.points + pointDelta);
          const nextStamps = Math.max(0, m.stamps - revokedStamps);
          this.db
            .update(schema.members)
            .set({ points: nextPts, stamps: nextStamps, totalSpent: Math.max(0, m.totalSpent - refundAmount) })
            .where(eq(schema.members.memberId, m.memberId))
            .run();
          if (pointDelta !== 0) {
            this.db
              .insert(schema.memberPointLogs)
              .values({
                logId: `MPL-${randomUUID().slice(0, 10)}`,
                memberId: m.memberId,
                kind: 'POINT',
                type: 'ADJUST',
                amount: pointDelta,
                balanceAfter: nextPts,
                receiptId: receipt.receiptId,
                memo: this.dataText('data.refundPointMemo', { returned: returnedUsedPoints, revoked: revokedEarnedPoints }),
                isTest: false,
                createdAt: nowIso,
              })
              .run();
          }
          if (revokedStamps > 0) {
            this.db
              .insert(schema.memberPointLogs)
              .values({
                logId: `MPL-${randomUUID().slice(0, 10)}`,
                memberId: m.memberId,
                kind: 'STAMP',
                type: 'ADJUST',
                amount: -revokedStamps,
                balanceAfter: nextStamps,
                receiptId: receipt.receiptId,
                memo: this.dataText('data.refundStampMemo', { count: revokedStamps }),
                isTest: false,
                createdAt: nowIso,
              })
              .run();
          }
        }
      }

      const rec = {
        refundId,
        receiptId: receipt.receiptId,
        saleDate: currentSaleDate,
        amount: refundAmount,
        cashRefundAmount,
        reason: input.reason.trim() || this.dataText('data.refundReasonDefault'),
        linesJson: JSON.stringify(qtyMap),
        employeeName: input.employeeName ?? 'Admin',
        isTest: receipt.isTest,
        refundedAt: nowIso,
        // 예전 규칙으로 처리한 카드 영수증은 이번에도 카드 정보 없이 남긴다(null)
        cardCancelAmount: plan ? plan.cardCancelTotal : null,
        cardReapprovalAmount: plan ? plan.reapprovalTotal : 0,
        reapprovalReceiptId,
        requestId: input.requestId ?? null,
        ...taxParts,
      };
      this.db.insert(schema.refundRecords).values(rec).run();
      this.recordAudit({
        category: 'POS',
        actionCode: 'RECEIPT_REFUND',
        actorName: input.employeeName ?? 'Admin',
        source: 'POS',
        targetId: receipt.receiptId,
        summary: this.dataText('audit.refund', { no: receipt.receiptNo, amount: refundAmount.toLocaleString(), reason: rec.reason }),
      });
      this.enqueueOutbox('RECEIPT_REFUNDED', { receiptId: receipt.receiptId, refundAmount, newStatus });

      return this.getReceiptDetail(receipt.receiptId)!;
    })();
  }

  // ==========================================================================
  // 4. 프린터 · 출력물 양식 4종 · 주방 스테이션 3종(HOT/GRILL/COLD) · 광고 배너
  // ==========================================================================

  listPrinters() {
    return this.db
      .select()
      .from(schema.printers)
      .where(eq(schema.printers.activeYn, true))
      .orderBy(asc(schema.printers.printerId))
      .all();
  }

  upsertPrinter(input: {
    printerId?: string;
    name: string;
    kind: 'RECEIPT' | 'KITCHEN' | 'LABEL';
    connType: 'LAN' | 'USB' | 'SIMULATED';
    address: string;
    port?: number;
    paperWidth?: 58 | 80;
    copies?: number;
    flip?: boolean;
    commandLang?: 'ESCPOS' | 'ZPL';
    ownerPosNo?: string;
    openDrawerYn?: boolean;
  }) {
    const id = input.printerId ?? `PRT-${randomUUID().slice(0, 6).toUpperCase()}`;
    const existing = this.db.select().from(schema.printers).where(eq(schema.printers.printerId, id)).get();
    const values = {
      name: input.name.trim(),
      kind: input.kind,
      connType: input.connType,
      address: input.address.trim(),
      port: input.port ?? 9100,
      paperWidth: input.paperWidth ?? 80,
      copies: Math.max(1, Math.min(5, input.copies ?? 1)),
      flip: Boolean(input.flip),
      commandLang: input.commandLang ?? 'ESCPOS',
      ownerPosNo: input.ownerPosNo ?? '',
      openDrawerYn: input.openDrawerYn ?? (input.kind === 'RECEIPT'),
      activeYn: true,
    };

    if (existing) {
      this.db.update(schema.printers).set(values).where(eq(schema.printers.printerId, id)).run();
    } else {
      this.db.insert(schema.printers).values({ printerId: id, ...values }).run();
    }
    this.recordAudit({
      category: 'DEVICE',
      actionCode: existing ? 'PRINTER_UPDATE' : 'PRINTER_CREATE',
      targetId: id,
      summary: this.dataText(existing ? 'audit.printerUpdate' : 'audit.printerCreate', {
        name: values.name,
        conn: values.connType,
        address: values.address,
      }),
    });
    this.bumpConfigVersion();
    return this.listPrinters();
  }

  deletePrinter(printerId: string) {
    this.db.update(schema.printers).set({ activeYn: false }).where(eq(schema.printers.printerId, printerId)).run();
    this.recordAudit({
      category: 'DEVICE',
      actionCode: 'PRINTER_DELETE',
      targetId: printerId,
      summary: this.dataText('audit.printerDelete', { id: printerId }),
    });
    this.bumpConfigVersion();
    return this.listPrinters();
  }

  listPrintTemplates() {
    return this.db.select().from(schema.printTemplates).orderBy(asc(schema.printTemplates.templateId)).all();
  }

  upsertPrintTemplate(input: {
    templateId?: string;
    kind: PrintTemplateKind;
    name: string;
    paperWidth?: 58 | 80;
    codeText: string;
    activeYn?: boolean;
  }) {
    const id = input.templateId ?? `TPL-${input.kind}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const existing = this.db.select().from(schema.printTemplates).where(eq(schema.printTemplates.templateId, id)).get();
    const activate = input.activeYn ?? (existing?.activeYn ?? true);

    this.opened.sqlite.transaction(() => {
      if (activate) {
        this.db
          .update(schema.printTemplates)
          .set({ activeYn: false })
          .where(eq(schema.printTemplates.kind, input.kind))
          .run();
      }
      if (existing) {
        this.db
          .update(schema.printTemplates)
          .set({
            kind: input.kind,
            name: input.name.trim(),
            paperWidth: input.paperWidth ?? 80,
            codeText: input.codeText,
            activeYn: activate,
          })
          .where(eq(schema.printTemplates.templateId, id))
          .run();
      } else {
        this.db
          .insert(schema.printTemplates)
          .values({
            templateId: id,
            kind: input.kind,
            name: input.name.trim(),
            paperWidth: input.paperWidth ?? 80,
            codeText: input.codeText,
            activeYn: activate,
            isDefault: false,
          })
          .run();
      }
    })();

    this.recordAudit({
      category: 'DEVICE',
      actionCode: 'TEMPLATE_SAVE',
      targetId: id,
      summary: this.dataText('audit.templateSave', { kind: input.kind, name: input.name }),
    });
    this.bumpConfigVersion();
    return this.listPrintTemplates();
  }

  listStations() {
    return this.db.select().from(schema.kitchenStations).orderBy(asc(schema.kitchenStations.sortOrder)).all();
  }

  upsertStation(input: {
    stationCode: string;
    name: string;
    nameI18n?: Record<string, string>;
    cookYn?: boolean;
    isDefault?: boolean;
    outputType: 'KDS' | 'PRINTER' | 'BOTH';
    printerId?: string | null;
    fallbackPrinterId?: string | null;
    warnMin?: number;
    lateMin?: number;
    sortOrder?: number;
  }) {
    const code = input.stationCode.trim().toUpperCase();
    if (!code) throw new LocalizedError('db.stationCodeRequired');
    const existing = this.db
      .select()
      .from(schema.kitchenStations)
      .where(eq(schema.kitchenStations.stationCode, code))
      .get();

    this.opened.sqlite.transaction(() => {
      if (input.isDefault) {
        this.db.update(schema.kitchenStations).set({ isDefault: false }).run();
      }
      const values = {
        name: input.name.trim(),
        ...(input.nameI18n ? { nameI18nJson: JSON.stringify(input.nameI18n) } : {}),
        cookYn: input.cookYn ?? (existing?.cookYn ?? true),
        isDefault: input.isDefault ?? (existing?.isDefault ?? false),
        outputType: input.outputType,
        printerId: input.printerId || null,
        fallbackPrinterId: input.fallbackPrinterId || null,
        warnMin: Math.max(1, Math.trunc(input.warnMin ?? existing?.warnMin ?? 8)),
        lateMin: Math.max(2, Math.trunc(input.lateMin ?? existing?.lateMin ?? 12)),
        sortOrder: input.sortOrder ?? existing?.sortOrder ?? 9,
      };
      if (existing) {
        this.db
          .update(schema.kitchenStations)
          .set(values)
          .where(eq(schema.kitchenStations.stationCode, code))
          .run();
      } else {
        this.db.insert(schema.kitchenStations).values({ stationCode: code, nameI18nJson: '{}', ...values }).run();
      }
    })();

    this.recordAudit({
      category: 'DEVICE',
      actionCode: 'STATION_UPSERT',
      targetId: code,
      summary: this.dataText('audit.stationSave', { code, name: input.name, output: input.outputType }),
    });
    this.bumpConfigVersion();
    return this.listStations();
  }

  deleteStation(stationCode: string) {
    const target = this.db
      .select()
      .from(schema.kitchenStations)
      .where(eq(schema.kitchenStations.stationCode, stationCode))
      .get();
    if (!target) return this.listStations();
    if (target.isDefault || stationCode === 'HOT') {
      throw new LocalizedError('db.cannotDeleteHot');
    }
    const defSt =
      this.db.select().from(schema.kitchenStations).where(eq(schema.kitchenStations.isDefault, true)).get() ??
      this.db.select().from(schema.kitchenStations).orderBy(asc(schema.kitchenStations.sortOrder)).get();
    const fallbackCode = defSt?.stationCode ?? 'HOT';

    this.opened.sqlite.transaction(() => {
      this.db
        .update(schema.products)
        .set({ stationCode: fallbackCode })
        .where(eq(schema.products.stationCode, stationCode))
        .run();
      this.db.delete(schema.kitchenStations).where(eq(schema.kitchenStations.stationCode, stationCode)).run();
    })();
    this.bumpConfigVersion();
    return this.listStations();
  }

  assignStationProducts(stationCode: string, productIds: string[]) {
    if (productIds.length > 0) {
      this.db
        .update(schema.products)
        .set({ stationCode })
        .where(inArray(schema.products.productId, productIds))
        .run();
      this.recordAudit({
        category: 'CATALOG',
        actionCode: 'STATION_MAP_PRODUCTS',
        targetId: stationCode,
        summary: this.dataText('audit.stationAssign', { code: stationCode, count: productIds.length }),
      });
      this.bumpConfigVersion();
    }
    return this.db.select().from(schema.products).where(eq(schema.products.activeYn, true)).orderBy(asc(schema.products.sortOrder)).all();
  }

  getAdsConfig(): StoreAdsConfig {
    return parseAdsConfig(this.getSettings().adsConfigJson);
  }

  saveAdsConfig(config: StoreAdsConfig) {
    this.db
      .update(schema.storeSettings)
      .set({ adsConfigJson: JSON.stringify(config), updatedAt: new Date().toISOString() })
      .where(eq(schema.storeSettings.id, 'MAIN'))
      .run();
    this.recordAudit({
      category: 'SETTINGS',
      actionCode: 'ADS_CONFIG_SAVE',
      targetId: 'MAIN',
      summary: this.dataText('audit.adsSave', {
        cdp: config.cdpSlides.length,
        idle: config.toIdleSlides.length,
        banners: config.menuBanners.length,
      }),
    });
    this.bumpConfigVersion();
    return this.getAdsConfig();
  }

  // ==========================================================================
  // 5. 상품 마스터 · 분류 · 옵션 · 품절 일괄관리 · 테이블 · 할인 프리셋
  // ==========================================================================

  upsertCategory(input: { categoryId?: string; code?: string; name: string; nameI18n?: Record<string, string>; sortOrder?: number }) {
    const id = input.categoryId ?? `CAT-${randomUUID().slice(0, 6).toUpperCase()}`;
    const existing = this.db.select().from(schema.categories).where(eq(schema.categories.categoryId, id)).get();
    const nameI18nJson = JSON.stringify(input.nameI18n ?? (existing ? JSON.parse(existing.nameI18nJson || '{}') : {}));
    if (existing) {
      this.db
        .update(schema.categories)
        .set({
          code: input.code ?? existing.code,
          name: input.name,
          nameI18nJson,
          sortOrder: input.sortOrder ?? existing.sortOrder,
        })
        .where(eq(schema.categories.categoryId, id))
        .run();
    } else {
      this.db
        .insert(schema.categories)
        .values({
          categoryId: id,
          code: input.code ?? `M${String(this.db.select().from(schema.categories).all().length + 1).padStart(2, '0')}`,
          name: input.name,
          nameI18nJson,
          sortOrder: input.sortOrder ?? 99,
          activeYn: true,
        })
        .run();
    }
    this.recordAudit({
      category: 'CATALOG',
      actionCode: existing ? 'CATEGORY_UPDATE' : 'CATEGORY_CREATE',
      targetId: id,
      summary: this.dataText(existing ? 'audit.categoryUpdate' : 'audit.categoryCreate', { name: input.name }),
    });
    this.bumpConfigVersion();
    return this.db.select().from(schema.categories).where(eq(schema.categories.categoryId, id)).get()!;
  }

  deleteCategory(categoryId: string) {
    this.db.update(schema.categories).set({ activeYn: false }).where(eq(schema.categories.categoryId, categoryId)).run();
    this.bumpConfigVersion();
  }

  upsertProduct(input: {
    productId?: string;
    code?: string;
    categoryId: string;
    name: string;
    kitchenName?: string;
    nameI18n?: Record<string, string>;
    description?: string;
    descriptionI18n?: Record<string, string>;
    price: number;
    costPrice?: number;
    taxCategory?: string;
    stationCode?: string;
    tileColor?: string;
    imageUrl?: string | null;
    images?: { url: string; show?: boolean; credit?: string; title?: string }[];
    labels?: string[];
    channelVisibility?: string[];
    maxQtyPerOrder?: number | null;
    optionGroupIds?: string[];
    soldOutYn?: boolean;
    sortOrder?: number;
  }) {
    const id = input.productId ?? `PRD-${randomUUID().slice(0, 6).toUpperCase()}`;
    const existing = this.db.select().from(schema.products).where(eq(schema.products.productId, id)).get();
    const s = this.getSettings();
    const defaultTax = s.country === 'ID' ? 'LOCAL_TAX' : 'TAXABLE';
    const nextPrice = Math.max(0, Math.trunc(input.price));

    const resolvedImages = input.images
      ? input.images.map((im) => ({ url: im.url, show: im.show !== false, credit: im.credit ?? '', title: im.title ?? '' }))
      : undefined;
    const resolvedPrimaryUrl =
      input.imageUrl !== undefined
        ? input.imageUrl
        : resolvedImages
          ? (resolvedImages.find((im) => im.show)?.url ?? resolvedImages[0]?.url ?? null)
          : existing?.imageUrl ?? null;

    if (existing) {
      this.db
        .update(schema.products)
        .set({
          ...(input.code ? { code: input.code } : {}),
          categoryId: input.categoryId,
          name: input.name,
          ...(input.kitchenName !== undefined ? { kitchenName: input.kitchenName } : {}),
          ...(input.nameI18n ? { nameI18nJson: JSON.stringify(input.nameI18n) } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.descriptionI18n ? { descriptionI18nJson: JSON.stringify(input.descriptionI18n) } : {}),
          price: nextPrice,
          ...(input.costPrice !== undefined ? { costPrice: Math.max(0, Math.trunc(input.costPrice)) } : {}),
          taxCategory: input.taxCategory ?? existing.taxCategory,
          stationCode: input.stationCode ?? existing.stationCode,
          tileColor: input.tileColor ?? existing.tileColor,
          imageUrl: resolvedPrimaryUrl,
          ...(resolvedImages ? { imagesJson: JSON.stringify(resolvedImages) } : {}),
          ...(input.labels ? { labelsJson: JSON.stringify(input.labels) } : {}),
          ...(input.channelVisibility ? { channelVisibilityJson: JSON.stringify(input.channelVisibility) } : {}),
          ...(input.maxQtyPerOrder !== undefined ? { maxQtyPerOrder: input.maxQtyPerOrder } : {}),
          ...(input.optionGroupIds ? { optionGroupIdsJson: JSON.stringify(input.optionGroupIds) } : {}),
          ...(input.soldOutYn !== undefined ? { soldOutYn: input.soldOutYn } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        })
        .where(eq(schema.products.productId, id))
        .run();
    } else {
      this.db
        .insert(schema.products)
        .values({
          productId: id,
          code: input.code ?? String(100000 + this.db.select().from(schema.products).all().length * 100),
          categoryId: input.categoryId,
          name: input.name,
          kitchenName: input.kitchenName?.trim() || input.name,
          nameI18nJson: JSON.stringify(input.nameI18n ?? {}),
          description: input.description ?? '',
          descriptionI18nJson: JSON.stringify(input.descriptionI18n ?? {}),
          price: nextPrice,
          costPrice: Math.max(0, Math.trunc(input.costPrice ?? Math.round(nextPrice * 0.3))),
          taxCategory: input.taxCategory ?? defaultTax,
          stationCode: input.stationCode ?? 'HOT',
          tileColor: input.tileColor ?? 'slate',
          imageUrl: resolvedPrimaryUrl,
          imagesJson: JSON.stringify(resolvedImages ?? (resolvedPrimaryUrl ? [{ url: resolvedPrimaryUrl, show: true, credit: '', title: '' }] : [])),
          labelsJson: JSON.stringify(input.labels ?? []),
          channelVisibilityJson: JSON.stringify(input.channelVisibility ?? ['POS', 'TABLE_ORDER']),
          maxQtyPerOrder: input.maxQtyPerOrder ?? null,
          optionGroupIdsJson: JSON.stringify(input.optionGroupIds ?? []),
          soldOutYn: input.soldOutYn ?? false,
          activeYn: true,
          sortOrder: input.sortOrder ?? 99,
        })
        .run();
    }

    this.recordAudit({
      category: 'CATALOG',
      actionCode: existing ? 'PRODUCT_UPDATE' : 'PRODUCT_CREATE',
      targetId: id,
      summary: this.dataText(existing ? 'audit.productUpdate' : 'audit.productCreate', {
        name: input.name,
        price: nextPrice.toLocaleString(),
        station: input.stationCode ?? existing?.stationCode ?? 'HOT',
      }),
      before: existing ? { name: existing.name, price: existing.price, stationCode: existing.stationCode } : undefined,
      after: { name: input.name, price: nextPrice, stationCode: input.stationCode ?? existing?.stationCode ?? 'HOT' },
    });
    this.bumpConfigVersion();
    return this.db.select().from(schema.products).where(eq(schema.products.productId, id)).get()!;
  }

  toggleProductSoldOut(
    productId: string,
    soldOutYn: boolean,
    actorName: string = this.dataText('data.ownerAdmin'),
    source: 'WEB' | 'POS' | 'KDS' | 'OWNER_APP' = 'WEB',
  ) {
    const prod = this.db.select().from(schema.products).where(eq(schema.products.productId, productId)).get();
    const info = soldOutYn ? JSON.stringify({ at: new Date().toISOString(), byName: actorName, source }) : null;
    this.db.update(schema.products).set({ soldOutYn, soldOutInfoJson: info }).where(eq(schema.products.productId, productId)).run();
    if (prod) {
      this.recordAudit({
        category: 'CATALOG',
        actionCode: soldOutYn ? 'SOLDOUT_ON' : 'SOLDOUT_OFF',
        actorName,
        source: source === 'OWNER_APP' ? 'WEB' : source,
        targetId: productId,
        summary: this.dataText(soldOutYn ? 'audit.soldOut' : 'audit.soldOutResume', { name: prod.name, source }),
      });
    }
    this.bumpConfigVersion();
    return this.db.select().from(schema.products).where(eq(schema.products.productId, productId)).get() ?? null;
  }

  clearAllSoldOut(actorName: string = this.dataText('data.ownerAdmin')) {
    this.opened.sqlite.transaction(() => {
      this.db.update(schema.products).set({ soldOutYn: false, soldOutInfoJson: null }).run();
      for (const og of this.db.select().from(schema.optionGroups).all()) {
        try {
          const items = JSON.parse(og.itemsJson || '[]') as Record<string, unknown>[];
          const resetItems = items.map((it) => ({ ...it, soldOutYn: false }));
          this.db
            .update(schema.optionGroups)
            .set({ itemsJson: JSON.stringify(resetItems) })
            .where(eq(schema.optionGroups.groupId, og.groupId))
            .run();
        } catch {
          // ignore
        }
      }
    })();
    this.recordAudit({
      category: 'CATALOG',
      actionCode: 'SOLDOUT_CLEAR_ALL',
      actorName,
      summary: this.dataText('audit.soldOutClearAll'),
    });
    this.bumpConfigVersion();
  }

  toggleOptionItemSoldOut(groupId: string, itemId: string, soldOutYn: boolean) {
    const og = this.db.select().from(schema.optionGroups).where(eq(schema.optionGroups.groupId, groupId)).get();
    if (!og) throw new LocalizedError('db.optionGroupNotFound');
    const items = JSON.parse(og.itemsJson || '[]') as { itemId: string; name: string; extraPrice: number; soldOutYn?: boolean }[];
    const updated = items.map((it) => (it.itemId === itemId ? { ...it, soldOutYn } : it));
    this.db
      .update(schema.optionGroups)
      .set({ itemsJson: JSON.stringify(updated) })
      .where(eq(schema.optionGroups.groupId, groupId))
      .run();
    this.bumpConfigVersion();
    return this.db.select().from(schema.optionGroups).where(eq(schema.optionGroups.groupId, groupId)).get()!;
  }

  deleteProduct(productId: string) {
    this.db.update(schema.products).set({ activeYn: false }).where(eq(schema.products.productId, productId)).run();
    this.bumpConfigVersion();
  }

  upsertOptionGroup(input: {
    groupId?: string;
    name: string;
    nameI18n?: Record<string, string>;
    requiredYn: boolean;
    multiSelectYn: boolean;
    minSelect?: number;
    maxSelect?: number;
    items: { itemId: string; name: string; nameI18n?: Record<string, string>; extraPrice: number; soldOutYn?: boolean }[];
  }) {
    const id = input.groupId ?? `OPT-${randomUUID().slice(0, 6).toUpperCase()}`;
    const existing = this.db.select().from(schema.optionGroups).where(eq(schema.optionGroups.groupId, id)).get();
    // 품절은 품절 스위치(toggleOptionItemSoldOut)로만 바꾼다 — 그룹을 다시 저장해도 기존 항목의 품절 표시는 그대로 둔다
    // (이름이 같은 항목 → 같은 itemId 항목 순으로 찾는다. 폼이 항목 번호를 새로 매겨도 이름으로 이어진다)
    let prevItems: { itemId: string; name: string; nameI18n?: Record<string, string>; soldOutYn?: boolean }[] = [];
    try {
      prevItems = existing ? (JSON.parse(existing.itemsJson || '[]') as typeof prevItems) : [];
    } catch {
      prevItems = [];
    }
    // 이름이 빈 항목은 버리고, 항목 번호가 겹치면 새 번호를 준다 (주문 · 장바구니가 항목 번호로 옵션을 찾는다)
    const usedIds = new Set<string>();
    const cleaned = input.items
      .map((it) => ({ ...it, name: it.name.trim(), extraPrice: Math.max(0, Math.trunc(it.extraPrice)) }))
      .filter((it) => it.name.length > 0)
      .map((it) => {
        let itemId = it.itemId.trim();
        if (!itemId || usedIds.has(itemId)) itemId = `IT-${randomUUID().slice(0, 8)}`;
        usedIds.add(itemId);
        return { ...it, itemId };
      });
    if (cleaned.length === 0) throw new LocalizedError('db.optionItemsRequired');
    const items = cleaned.map((it) => {
      const byName = prevItems.find((p) => p.name === it.name);
      const prev = byName ?? prevItems.find((p) => p.itemId === it.itemId);
      return {
        ...it,
        // 번역은 이름이 그대로인 항목만 이어받는다 (이름을 바꾸면 예전 번역은 맞지 않는다)
        ...(it.nameI18n ? {} : byName?.nameI18n ? { nameI18n: byName.nameI18n } : {}),
        soldOutYn: prev ? Boolean(prev.soldOutYn) : Boolean(it.soldOutYn),
      };
    });
    const itemsJson = JSON.stringify(items);
    // 선택 수는 말이 되게 맞춘다: 하나만 고르기면 최대 1, 꼭 고르기면 최소 1, 최소 ≤ 최대 ≤ 항목 수
    const maxSelect = input.multiSelectYn
      ? Math.min(items.length, Math.max(1, Math.trunc(input.maxSelect ?? Math.max(2, items.length))))
      : 1;
    const minSelect = Math.min(maxSelect, Math.max(input.requiredYn ? 1 : 0, Math.trunc(input.minSelect ?? 0)));

    if (existing) {
      this.db
        .update(schema.optionGroups)
        .set({
          name: input.name,
          ...(input.nameI18n ? { nameI18nJson: JSON.stringify(input.nameI18n) } : {}),
          requiredYn: input.requiredYn,
          multiSelectYn: input.multiSelectYn,
          minSelect,
          maxSelect,
          itemsJson,
        })
        .where(eq(schema.optionGroups.groupId, id))
        .run();
    } else {
      this.db
        .insert(schema.optionGroups)
        .values({
          groupId: id,
          name: input.name,
          nameI18nJson: JSON.stringify(input.nameI18n ?? {}),
          requiredYn: input.requiredYn,
          multiSelectYn: input.multiSelectYn,
          minSelect,
          maxSelect,
          itemsJson,
          activeYn: true,
        })
        .run();
    }
    this.bumpConfigVersion();
    return this.db.select().from(schema.optionGroups).where(eq(schema.optionGroups.groupId, id)).get()!;
  }

  deleteOptionGroup(groupId: string) {
    this.db.update(schema.optionGroups).set({ activeYn: false }).where(eq(schema.optionGroups.groupId, groupId)).run();
    this.bumpConfigVersion();
  }

  // ==========================================================================
  // 6. KDS 4종 통합 보드 · 연결 기기 하트비트 · 원격 스냅샷 · 테이블 관리
  // ==========================================================================

  listActiveKdsTickets() {
    return this.db
      .select()
      .from(schema.kdsTickets)
      .where(inArray(schema.kdsTickets.state, ['RECEIVED', 'COOKING', 'DONE', 'CALLED']))
      .orderBy(asc(schema.kdsTickets.createdAt))
      .all();
  }

  getKdsBoard(includeRecentPicked = true) {
    const activeStates = includeRecentPicked
      ? ['RECEIVED', 'COOKING', 'DONE', 'CALLED', 'PICKED']
      : ['RECEIVED', 'COOKING', 'DONE', 'CALLED'];

    const kTickets = this.db
      .select()
      .from(schema.kdsTickets)
      .where(inArray(schema.kdsTickets.state, activeStates))
      .orderBy(asc(schema.kdsTickets.createdAt))
      .all();

    if (kTickets.length === 0) return [];

    const ticketIds = [...new Set(kTickets.map((k) => k.ticketId))];
    const oTickets = this.db
      .select()
      .from(schema.orderTickets)
      .where(inArray(schema.orderTickets.ticketId, ticketIds))
      .all();
    const oLines = this.db
      .select()
      .from(schema.orderLines)
      .where(and(inArray(schema.orderLines.ticketId, ticketIds), eq(schema.orderLines.status, 'ACTIVE')))
      .all();
    const tables = this.db.select().from(schema.diningTables).all();
    const stations = this.db.select().from(schema.kitchenStations).all();
    const prods = this.db.select().from(schema.products).all();

    const tMap = new Map(oTickets.map((t) => [t.ticketId, t]));
    const tbMap = new Map(tables.map((tb) => [tb.tableId, tb]));
    const stMap = new Map(stations.map((s) => [s.stationCode, s]));
    const prMap = new Map(prods.map((p) => [p.productId, p]));

    // 수령 완료 표는 되돌리기 목록에만 쓴다 — 최근 20분 · 최근 30장까지만 싣는다
    // (바쁜 시간에 수백 장이 쌓여 응답이 200KB 를 넘었고, 태블릿이 방송마다 이것을 통째로 다시 받았다)
    const recentPicked = new Set(
      kTickets
        .filter((kt) => kt.state === 'PICKED' && Date.now() - Date.parse(kt.updatedAt) <= 20 * 60_000)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, KDS_BOARD_PICKED_LIMIT)
        .map((kt) => kt.kdsTicketId),
    );
    return kTickets
      .filter((kt) => kt.state !== 'PICKED' || recentPicked.has(kt.kdsTicketId))
      .map((kt) => {
        const ord = tMap.get(kt.ticketId);
        const tb = ord?.tableId ? tbMap.get(ord.tableId) : undefined;
        const st = stMap.get(kt.stationCode);
        const lines = oLines.filter(
          (l) => l.ticketId === kt.ticketId && l.roundNo === kt.roundNo && l.stationCode === kt.stationCode,
        );
        const serviceType = (ord?.serviceType as OrderServiceType | undefined) ?? 'DINE_IN';
        const tableId = ord?.tableId ?? null;
        const callNo = ord?.callNo ?? null;

        return {
          kdsTicketId: kt.kdsTicketId,
          ticketId: kt.ticketId,
          stationCode: kt.stationCode,
          stationName: st?.name ?? kt.stationCode,
          cookYn: st?.cookYn ?? true,
          warnMin: st?.warnMin ?? 10,
          lateMin: st?.lateMin ?? 15,
          roundNo: kt.roundNo,
          state: kt.state as KdsTicketState,
          serviceType,
          channel: ord?.channel ?? 'MAIN_POS',
          tableId,
          tableLabel: tb?.label ?? tableId,
          callNo,
          isPickupTarget: isPickupTargetOrder({ serviceType, tableId, callNo }),
          createdAt: kt.createdAt,
          updatedAt: kt.updatedAt,
          items: lines.map((l) => {
            const pr = prMap.get(l.productId);
            return {
              lineId: l.lineId,
              productId: l.productId,
              productName: l.productName,
              kitchenName: pr?.kitchenName || l.productName,
              qty: l.qty,
              optionsSummary: l.optionsSummary,
              memo: l.memo,
              // 테이블 주문 안의 포장 품목 — 주방 · 서빙 화면에 "포장" 표시 (픽업 모니터 대상은 아니다: 테이블로 가져다준다)
              takeout: l.takeoutYn,
            };
          }),
        };
      })
      .filter((card) => card.items.length > 0);
  }

  /**
   * `fromState` 는 그 화면이 보고 누른 상태다. 지금 상태와 다르면 옛 화면의 버튼이므로 거절한다
   * (주방 A 의 옛 화면이 서빙까지 끝난 표를 "조리 완료"로 되돌렸다). 안 보내는 예전 앱은 그대로 받는다.
   */
  transitionKdsTicket(input: { kdsTicketId: string; toState: KdsTicketState; actorRole: KdsRole; fromState?: KdsTicketState }) {
    const cur = this.db
      .select()
      .from(schema.kdsTickets)
      .where(eq(schema.kdsTickets.kdsTicketId, input.kdsTicketId))
      .get();
    if (!cur) throw new LocalizedError('db.kdsTicketNotFound');
    if (input.fromState && input.fromState !== cur.state) {
      throw new LocalizedError('db.kdsStateChanged', undefined, { code: 'KDS_STATE_CHANGED', status: 409 });
    }

    if (!canTransitionKdsState(cur.state as KdsTicketState, input.toState, input.actorRole)) {
      throw new LocalizedError(
        'db.kdsTransitionForbidden',
        { role: input.actorRole, from: cur.state, to: input.toState },
        { prefix: 'FORBIDDEN_KDS_TRANSITION' },
      );
    }

    const nowIso = new Date().toISOString();
    this.db
      .update(schema.kdsTickets)
      .set({ state: input.toState, updatedAt: nowIso })
      .where(eq(schema.kdsTickets.kdsTicketId, input.kdsTicketId))
      .run();

    return this.db
      .select()
      .from(schema.kdsTickets)
      .where(eq(schema.kdsTickets.kdsTicketId, input.kdsTicketId))
      .get()!;
  }

  getOpenTicketByTable(tableId: string): TicketWithBillView | null {
    const tkt = this.db
      .select()
      .from(schema.orderTickets)
      .where(and(eq(schema.orderTickets.tableId, tableId), eq(schema.orderTickets.status, 'OPEN')))
      .get();
    if (!tkt) return null;
    return this.getTicketDetail(tkt.ticketId);
  }

  registerDeviceHeartbeat(input: {
    deviceId: string;
    deviceKind: ClientDeviceKind;
    label: string;
    kdsRole?: string | null;
    tableId?: string | null;
    ipAddress?: string | null;
    appVersion?: string;
    /** 안드로이드 기기 고유값 — 같은 기기의 옛 줄(앱을 다시 깔아 이름이 바뀐 것)을 지운다 */
    hardwareId?: string | null;
  }) {
    const nowIso = new Date().toISOString();
    const hardwareId = input.hardwareId?.trim() || null;
    if (hardwareId) {
      this.db
        .delete(schema.connectedDevices)
        .where(and(eq(schema.connectedDevices.hardwareId, hardwareId), ne(schema.connectedDevices.deviceId, input.deviceId)))
        .run();
    }
    const existing = this.db
      .select()
      .from(schema.connectedDevices)
      .where(eq(schema.connectedDevices.deviceId, input.deviceId))
      .get();

    if (existing) {
      this.db
        .update(schema.connectedDevices)
        .set({
          deviceKind: input.deviceKind,
          label: input.label,
          kdsRole: input.kdsRole ?? null,
          tableId: input.tableId ?? null,
          ipAddress: input.ipAddress ?? existing.ipAddress,
          appVersion: input.appVersion ?? '0.1.0',
          lastSeenAt: nowIso,
          ...(hardwareId ? { hardwareId } : {}),
        })
        .where(eq(schema.connectedDevices.deviceId, input.deviceId))
        .run();
    } else {
      this.db
        .insert(schema.connectedDevices)
        .values({
          deviceId: input.deviceId,
          deviceKind: input.deviceKind,
          label: input.label,
          kdsRole: input.kdsRole ?? null,
          tableId: input.tableId ?? null,
          ipAddress: input.ipAddress ?? null,
          appVersion: input.appVersion ?? '0.1.0',
          lastSeenAt: nowIso,
          hardwareId,
        })
        .run();
    }
    return this.listLiveDevices();
  }

  /**
   * 화면(관리자 웹 · 사장님앱)에 보여 줄 연결 기기 — 모든 화면이 이 목록 하나만 쓴다.
   * 24시간 넘게 신호가 없는 기록은 지운다(공유기를 바꾸기 전 · 앱을 다시 깔기 전의 옛 줄이 남아 중복으로 보이지 않게).
   * 꺼 둔 기기도 다시 켜면 다음 하트비트(1분)에 다시 생긴다. 같은 태블릿은 하트비트의 hardwareId 로 한 줄만 남는다.
   */
  listLiveDevices(now = Date.now()) {
    const cutoff = new Date(now - DEVICE_RECORD_TTL_MS).toISOString();
    this.db.delete(schema.connectedDevices).where(lt(schema.connectedDevices.lastSeenAt, cutoff)).run();
    return this.db.select().from(schema.connectedDevices).orderBy(desc(schema.connectedDevices.lastSeenAt)).all();
  }

  /** 기기 기록 지우기 (그만 쓰는 기기 — 다시 연결하면 다시 생긴다) */
  deleteConnectedDevice(deviceId: string): boolean {
    return this.db.delete(schema.connectedDevices).where(eq(schema.connectedDevices.deviceId, deviceId)).run().changes > 0;
  }

  buildRemoteSnapshot() {
    const s = this.getSettings();
    const sum = this.getCloseSummary();
    const soldOutProducts = this.db
      .select()
      .from(schema.products)
      .where(and(eq(schema.products.activeYn, true), eq(schema.products.soldOutYn, true)))
      .all()
      .map((p) => p.name);

    return {
      storeCode: s.storeCode,
      storeName: s.storeName,
      country: s.country,
      currency: s.currency,
      saleDate: sum.saleDate,
      dayStatus: (sum.dayStatus === 'OPEN' ? 'OPEN' : 'CLOSED') as 'OPEN' | 'CLOSED',
      receiptCount: sum.receiptCount,
      grossSales: sum.grossSales,
      refundTotal: sum.refundTotal,
      netSales: sum.netSales,
      openTableCount: sum.openTableCount,
      soldOutProducts,
      byTender: sum.byTender.map((t) => ({ kind: t.tenderKind, count: t.count, amount: t.amount })),
      pushedAt: new Date().toISOString(),
    };
  }

  upsertTable(input: {
    tableId?: string;
    zoneName: string;
    tableNo: number;
    label: string;
    seats: number;
    shape?: 'RECT' | 'ROUND' | 'WIDE' | 'TALL';
    posX?: number;
    posY?: number;
  }) {
    const id = input.tableId ?? `T${String(input.tableNo).padStart(2, '0')}-${randomUUID().slice(0, 4)}`;
    // 테이블은 번호만 갖는다 — 숫자가 아니거나 다른 테이블이 쓰는 번호는 받지 않는다
    this.assertTableLabels([{ tableId: id, label: input.label }]);
    const existing = this.db.select().from(schema.diningTables).where(eq(schema.diningTables.tableId, id)).get();
    if (existing) {
      this.db
        .update(schema.diningTables)
        .set({
          zoneName: input.zoneName,
          tableNo: input.tableNo,
          label: input.label,
          seats: input.seats,
          shape: input.shape ?? existing.shape,
          posX: input.posX ?? existing.posX,
          posY: input.posY ?? existing.posY,
          activeYn: true,
        })
        .where(eq(schema.diningTables.tableId, id))
        .run();
    } else {
      // 매장 격자 열 수 및 구조물(출입구·카운터·배식구)을 피해 비어 있는 다음 격자 칸을 자동 배치
      const s = this.getSettings();
      let cfgCols = 6;
      let fixtureOccupied = new Set<string>();
      try {
        const parsed = JSON.parse(s.tableOrderConfigJson || '{}') as {
          gridCols?: number;
          floorFixtures?: { zoneName?: string; gridX?: number; gridY?: number }[];
        };
        if (parsed.gridCols && parsed.gridCols >= 4 && parsed.gridCols <= 12) cfgCols = parsed.gridCols;
        fixtureOccupied = new Set(
          (parsed.floorFixtures ?? [])
            .filter((f) => f.zoneName === input.zoneName)
            .map((f) => `${f.gridX ?? 0},${f.gridY ?? 0}`),
        );
      } catch {
        // ignore
      }
      const zoneTables = this.db
        .select()
        .from(schema.diningTables)
        .where(and(eq(schema.diningTables.zoneName, input.zoneName), eq(schema.diningTables.activeYn, true)))
        .all();
      const occupied = new Set([...fixtureOccupied, ...zoneTables.map((t) => `${t.posX},${t.posY}`)]);
      let autoX = input.posX ?? 0;
      let autoY = input.posY ?? 1;
      if (input.posX === undefined || input.posY === undefined) {
        outer: for (let r = 1; r < 16; r++) {
          for (let c = 0; c < cfgCols; c++) {
            if (!occupied.has(`${c},${r}`)) {
              autoX = c;
              autoY = r;
              break outer;
            }
          }
        }
      }
      this.db
        .insert(schema.diningTables)
        .values({
          tableId: id,
          zoneName: input.zoneName,
          tableNo: input.tableNo,
          label: input.label,
          seats: input.seats,
          shape: input.shape ?? 'RECT',
          posX: autoX,
          posY: autoY,
          activeYn: true,
        })
        .run();
    }
    this.bumpConfigVersion();
    return this.db.select().from(schema.diningTables).where(eq(schema.diningTables.tableId, id)).get()!;
  }

  saveTablesGridLayout(
    items: {
      tableId: string;
      posX: number;
      posY: number;
      shape?: 'RECT' | 'ROUND' | 'WIDE' | 'TALL';
      seats?: number;
      label?: string;
      zoneName?: string;
    }[],
  ) {
    // 번호를 바꾸는 항목은 저장 뒤의 모습으로 확인한다 (두 테이블의 번호를 맞바꾸는 것은 된다)
    this.assertTableLabels(items.flatMap((it) => (it.label ? [{ tableId: it.tableId, label: it.label }] : [])));
    this.opened.sqlite.transaction(() => {
      for (const it of items) {
        const cur = this.db.select().from(schema.diningTables).where(eq(schema.diningTables.tableId, it.tableId)).get();
        if (!cur) continue;
        this.db
          .update(schema.diningTables)
          .set({
            posX: Math.max(0, Math.min(15, Math.trunc(it.posX))),
            posY: Math.max(0, Math.min(15, Math.trunc(it.posY))),
            ...(it.shape ? { shape: it.shape } : {}),
            ...(it.seats ? { seats: it.seats } : {}),
            ...(it.label ? { label: it.label } : {}),
            ...(it.zoneName ? { zoneName: it.zoneName } : {}),
          })
          .where(eq(schema.diningTables.tableId, it.tableId))
          .run();
      }
      this.bumpConfigVersion();
    })();
    return this.db
      .select()
      .from(schema.diningTables)
      .where(eq(schema.diningTables.activeYn, true))
      .orderBy(asc(schema.diningTables.tableNo))
      .all();
  }

  /**
   * 테이블 이름 규칙: 번호만(1~9999), 쓰는 테이블끼리 겹치지 않는다. changes 는 이번에 바꾸려는 (테이블, 새 이름)이고
   * 나머지 테이블은 지금 이름 그대로 본다. 어기면 아무것도 저장하지 않고 거절한다.
   */
  private assertTableLabels(changes: { tableId: string; label: string }[]): void {
    if (changes.length === 0) return;
    const next = new Map(
      this.db
        .select({ tableId: schema.diningTables.tableId, label: schema.diningTables.label })
        .from(schema.diningTables)
        .where(eq(schema.diningTables.activeYn, true))
        .all()
        .map((t) => [t.tableId, t.label]),
    );
    for (const c of changes) {
      if (!isTableNumberLabel(c.label)) throw new LocalizedError('db.tableLabelNotNumber', undefined, { code: 'TABLE_LABEL_NOT_NUMBER', status: 400 });
      next.set(c.tableId, c.label);
    }
    const seen = new Set<string>();
    for (const [tableId, label] of next) {
      // 겹침은 이번에 바꾼 번호에 대해서만 본다 (예전 자료에 남은 겹침 때문에 다른 테이블 저장까지 막지 않는다)
      if (seen.has(label) && changes.some((c) => c.label === label)) {
        throw new LocalizedError('db.tableLabelDuplicate', { no: label }, { code: 'TABLE_LABEL_DUPLICATE', status: 409 });
      }
      seen.add(label);
      void tableId;
    }
  }

  /** 태블릿 관리자 PIN 의 확인용 값 (태블릿이 받아 기억한다). 정한 적이 없으면 기본 PIN(000000) */
  getDeviceAdminPinInfo(): DeviceAdminPinInfo {
    const s = this.getSettings();
    if (!s.deviceAdminPinSalt || !s.deviceAdminPinHash) return defaultDeviceAdminPinInfo();
    const info = { salt: s.deviceAdminPinSalt, hash: s.deviceAdminPinHash };
    return { ...info, isDefault: verifyDeviceAdminPin(DEVICE_ADMIN_DEFAULT_PIN, info) };
  }

  /** 태블릿 관리자 PIN 을 바꾼다 (숫자 6자리). PIN 자체는 저장하지 않는다 */
  setDeviceAdminPin(pin: string, actorName: string): DeviceAdminPinInfo {
    // 형식은 허브가 먼저 확인하고 알맞은 말로 거절한다 — 여기는 잘못 부른 코드를 막는 마지막 확인이다
    if (!isValidDeviceAdminPin(pin)) throw new Error('DEVICE_PIN_INVALID');
    const salt = randomUUID();
    this.db.update(schema.storeSettings).set({ deviceAdminPinSalt: salt, deviceAdminPinHash: deviceAdminPinHash(pin, salt) }).where(eq(schema.storeSettings.id, 'MAIN')).run();
    this.recordAudit({
      category: 'DEVICE',
      actionCode: 'DEVICE_ADMIN_PIN_CHANGED',
      actorName,
      targetId: 'MAIN',
      summary: this.dataText('audit.deviceAdminPin', { actor: actorName }),
    });
    return this.getDeviceAdminPinInfo();
  }

  bulkCreateTables(input: { zoneName: string; startNo: number; count: number; seats: number }) {
    const count = Math.max(1, Math.min(40, Math.trunc(input.count)));
    this.opened.sqlite.transaction(() => {
      for (let i = 0; i < count; i++) {
        const no = input.startNo + i;
        const id = `T${String(no).padStart(2, '0')}`;
        this.upsertTable({
          tableId: id,
          zoneName: input.zoneName.trim() || this.dataText('data.mainHall'),
          tableNo: no,
          label: String(no),
          seats: input.seats,
        });
      }
    })();
    return this.db.select().from(schema.diningTables).where(eq(schema.diningTables.activeYn, true)).orderBy(asc(schema.diningTables.tableNo)).all();
  }

  deleteTable(tableId: string) {
    const openOnTable = this.getOpenTicketByTable(tableId);
    if (openOnTable) {
      throw new LocalizedError('db.tableInUse');
    }
    this.db.update(schema.diningTables).set({ activeYn: false }).where(eq(schema.diningTables.tableId, tableId)).run();
    this.bumpConfigVersion();
  }

  // ==========================================================================
  // 7. 사원 · 역할 · POS 권한 9종 · 회원 적립정책/등급/동의문구 · 14탭 리포트
  // ==========================================================================

  listRoles() {
    return this.db.select().from(schema.roles).all();
  }

  upsertRole(input: { roleId?: string; name: string; posPermissions: string[]; menuPermissions: string[] }) {
    const id = input.roleId ?? `ROLE-${randomUUID().slice(0, 6).toUpperCase()}`;
    const existing = this.db.select().from(schema.roles).where(eq(schema.roles.roleId, id)).get();
    const values = {
      name: input.name.trim(),
      posPermissionsJson: JSON.stringify(input.posPermissions),
      menuPermissionsJson: JSON.stringify(input.menuPermissions),
    };
    if (existing) {
      this.db.update(schema.roles).set(values).where(eq(schema.roles.roleId, id)).run();
    } else {
      this.db.insert(schema.roles).values({ roleId: id, ...values }).run();
    }
    this.recordAudit({
      category: 'PEOPLE',
      actionCode: 'ROLE_SAVE',
      targetId: id,
      summary: this.dataText('audit.roleSave', { name: input.name, count: input.posPermissions.length }),
      after: values,
    });
    this.bumpConfigVersion();
    return this.listRoles();
  }

  listEmployees(includeLeft = false) {
    const rows = this.db
      .select({
        employeeId: schema.employees.employeeId,
        empNo: schema.employees.empNo,
        name: schema.employees.name,
        title: schema.employees.title,
        roleId: schema.employees.roleId,
        isAdmin: schema.employees.isAdmin,
        email: schema.employees.email,
        hiredAt: schema.employees.hiredAt,
        status: schema.employees.status,
        uiLang: schema.employees.uiLang,
        lastLoginAt: schema.employees.lastLoginAt,
        activeYn: schema.employees.activeYn,
      })
      .from(schema.employees)
      .where(eq(schema.employees.activeYn, true))
      .orderBy(asc(schema.employees.empNo))
      .all();

    return includeLeft ? rows : rows.filter((r) => r.status !== 'LEFT');
  }

  upsertEmployee(input: {
    employeeId?: string;
    empNo: string;
    name: string;
    title?: string;
    roleId?: string;
    pin?: string;
    isAdmin?: boolean;
    email?: string | null;
    hiredAt?: string | null;
    status?: 'ACTIVE' | 'LEFT';
  }) {
    const id = input.employeeId ?? `EMP-${randomUUID().slice(0, 6).toUpperCase()}`;
    const existing = this.db.select().from(schema.employees).where(eq(schema.employees.employeeId, id)).get();
    const resolvedRole = input.roleId ?? existing?.roleId ?? (input.isAdmin ? 'ROLE-OWNER' : 'ROLE-STAFF');
    const resolvedIsAdmin = input.isAdmin ?? (resolvedRole === 'ROLE-OWNER');

    if (existing) {
      this.db
        .update(schema.employees)
        .set({
          empNo: input.empNo.trim(),
          name: input.name.trim(),
          title: input.title?.trim() || existing.title,
          roleId: resolvedRole,
          isAdmin: resolvedIsAdmin,
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.hiredAt !== undefined ? { hiredAt: input.hiredAt } : {}),
          ...(input.status ? { status: input.status } : {}),
          ...(input.pin ? { pinHash: hashPin(input.pin) } : {}),
        })
        .where(eq(schema.employees.employeeId, id))
        .run();
    } else {
      this.db
        .insert(schema.employees)
        .values({
          employeeId: id,
          empNo: input.empNo.trim(),
          name: input.name.trim(),
          title: input.title?.trim() || this.dataText(resolvedIsAdmin ? 'data.owner' : 'data.staff'),
          roleId: resolvedRole,
          pinHash: hashPin(input.pin ?? '000000'),
          isAdmin: resolvedIsAdmin,
          email: input.email ?? null,
          hiredAt: input.hiredAt ?? new Date().toISOString().slice(0, 10),
          status: input.status ?? 'ACTIVE',
          activeYn: true,
        })
        .run();
    }

    this.recordAudit({
      category: 'PEOPLE',
      actionCode: existing ? 'EMPLOYEE_UPDATE' : 'EMPLOYEE_CREATE',
      targetId: id,
      summary: this.dataText(existing ? 'audit.employeeUpdate' : 'audit.employeeCreate', {
        name: input.name,
        empNo: input.empNo,
        role: resolvedRole,
      }),
    });
    this.bumpConfigVersion();
    return this.listEmployees(true);
  }

  deleteEmployee(employeeId: string) {
    const admins = this.db
      .select()
      .from(schema.employees)
      .where(and(eq(schema.employees.activeYn, true), eq(schema.employees.isAdmin, true), eq(schema.employees.status, 'ACTIVE')))
      .all();
    if (admins.length <= 1 && admins[0]?.employeeId === employeeId) {
      throw new LocalizedError('db.keepOneAdmin');
    }
    this.db
      .update(schema.employees)
      .set({ activeYn: false, status: 'LEFT' })
      .where(eq(schema.employees.employeeId, employeeId))
      .run();
    this.recordAudit({
      category: 'PEOPLE',
      actionCode: 'EMPLOYEE_REMOVE',
      targetId: employeeId,
      summary: this.dataText('audit.employeeDeactivate', { id: employeeId }),
    });
    this.bumpConfigVersion();
  }

  getMembershipPolicy(): MembershipPolicy {
    return parseMembershipPolicy(this.getSettings().membershipPolicyJson);
  }

  saveMembershipPolicy(policy: MembershipPolicy) {
    this.db
      .update(schema.storeSettings)
      .set({
        memberPointRateBp: policy.point.rateBp,
        membershipPolicyJson: JSON.stringify(policy),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.storeSettings.id, 'MAIN'))
      .run();
    this.recordAudit({
      category: 'MEMBER',
      actionCode: 'MEMBER_POLICY_SAVE',
      targetId: 'MAIN',
      summary: this.dataText('audit.memberPolicySave', { rate: (policy.point.rateBp / 100).toFixed(1), grades: policy.grades.length }),
    });
    this.bumpConfigVersion();
    return this.getMembershipPolicy();
  }

  searchMembers(query?: string, opts?: { gradeId?: string; includeWithdrawn?: boolean }) {
    const s = this.getSettings();
    if (!s.memberEnabled) {
      throw new Error('MEMBER_FEATURE_DISABLED');
    }
    const q = (query ?? '').trim();
    // 전화번호는 숫자만 저장한다 — 하이픈 · 공백을 넣어 검색해도 숫자로 비교한다
    const phoneDigits = /^[\d\s()+-]+$/.test(q) ? q.replace(/\D/g, '') : '';
    const rows = !q
      ? this.db.select().from(schema.members).orderBy(desc(schema.members.createdAt)).limit(200).all()
      : this.db
          .select()
          .from(schema.members)
          .where(
            or(
              like(schema.members.phone, `%${phoneDigits || q}%`),
              like(schema.members.name, `%${q}%`),
            ),
          )
          .limit(100)
          .all();

    return rows.filter((m) => {
      if (!opts?.includeWithdrawn && m.status === 'WITHDRAWN') return false;
      if (opts?.gradeId && opts.gradeId !== 'ALL' && m.gradeId !== opts.gradeId) return false;
      return true;
    });
  }

  registerOrUpdateMember(input: {
    memberId?: string;
    phone: string;
    name?: string | null;
    gradeId?: string;
    birth?: string | null;
    gender?: string | null;
    consentPrivacy?: boolean;
    consentMarketing?: boolean;
    adjustPoints?: number;
    memo?: string;
    source?: 'WEB' | 'POS';
  }) {
    const s = this.getSettings();
    if (!s.memberEnabled) {
      throw new Error('MEMBER_FEATURE_DISABLED');
    }
    const cleanPhone = input.phone.replace(/[^0-9]/g, '');
    if (cleanPhone.length < 4) throw new LocalizedError('db.phoneTooShort');
    const nowIso = new Date().toISOString();

    if (input.memberId) {
      const cur = this.db.select().from(schema.members).where(eq(schema.members.memberId, input.memberId)).get();
      if (!cur) throw new LocalizedError('db.memberNotFound');
      const delta = Math.trunc(input.adjustPoints ?? 0);
      const nextPoints = Math.max(0, cur.points + delta);
      this.db
        .update(schema.members)
        .set({
          phone: cleanPhone,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.gradeId ? { gradeId: input.gradeId } : {}),
          ...(input.birth !== undefined ? { birth: input.birth } : {}),
          ...(input.gender !== undefined ? { gender: input.gender } : {}),
          ...(input.consentMarketing !== undefined ? { consentMarketing: input.consentMarketing } : {}),
          points: nextPoints,
        })
        .where(eq(schema.members.memberId, input.memberId))
        .run();

      if (delta !== 0) {
        this.db
          .insert(schema.memberPointLogs)
          .values({
            logId: `MPL-${randomUUID().slice(0, 10)}`,
            memberId: cur.memberId,
            kind: 'POINT',
            type: 'ADJUST',
            amount: delta,
            balanceAfter: nextPoints,
            memo: input.memo?.trim() || this.dataText('data.manualPointAdjust'),
            isTest: false,
            createdAt: nowIso,
          })
          .run();
      }
      return this.db.select().from(schema.members).where(eq(schema.members.memberId, input.memberId)).get()!;
    }

    if (input.consentPrivacy === false) {
      throw new LocalizedError('db.privacyConsentRequired');
    }

    const dup = this.db.select().from(schema.members).where(eq(schema.members.phone, cleanPhone)).get();
    if (dup && dup.status !== 'WITHDRAWN') return dup;

    const id = `MEM-${randomUUID().slice(0, 8).toUpperCase()}`;
    const initPts = Math.max(0, Math.trunc(input.adjustPoints ?? 0));
    this.db
      .insert(schema.members)
      .values({
        memberId: id,
        phone: cleanPhone,
        name: input.name?.trim() || null,
        gradeId: input.gradeId ?? 'GRD-NORMAL',
        birth: input.birth ?? null,
        gender: input.gender ?? null,
        points: initPts,
        stamps: 0,
        totalSpent: 0,
        creditBalance: 0,
        consentPrivacy: input.consentPrivacy ?? true,
        consentMarketing: input.consentMarketing ?? false,
        status: 'ACTIVE',
        createdAt: nowIso,
      })
      .run();

    if (initPts > 0) {
      this.db
        .insert(schema.memberPointLogs)
        .values({
          logId: `MPL-${randomUUID().slice(0, 10)}`,
          memberId: id,
          kind: 'POINT',
          type: 'ADJUST',
          amount: initPts,
          balanceAfter: initPts,
          memo: input.memo?.trim() || this.dataText('data.signupBonus'),
          isTest: false,
          createdAt: nowIso,
        })
        .run();
    }

    this.recordAudit({
      category: 'MEMBER',
      actionCode: 'MEMBER_REGISTER',
      source: input.source ?? 'WEB',
      targetId: id,
      summary: this.dataText('audit.memberCreate', { name: input.name ?? this.dataText('data.customer'), phone: cleanPhone }),
    });
    return this.db.select().from(schema.members).where(eq(schema.members.memberId, id)).get()!;
  }

  adjustMemberBalance(input: { memberId: string; kind: 'POINT' | 'STAMP'; delta: number; memo: string }) {
    const s = this.getSettings();
    if (!s.memberEnabled) throw new Error('MEMBER_FEATURE_DISABLED');
    const cur = this.db.select().from(schema.members).where(eq(schema.members.memberId, input.memberId)).get();
    if (!cur) throw new LocalizedError('db.memberNotFound');
    if (!input.memo.trim()) throw new LocalizedError('db.adjustReasonRequired');
    const delta = Math.trunc(input.delta);
    if (delta === 0) return cur;

    const nowIso = new Date().toISOString();
    const balanceAfter =
      input.kind === 'POINT' ? Math.max(0, cur.points + delta) : Math.max(0, cur.stamps + delta);

    this.db
      .update(schema.members)
      .set(input.kind === 'POINT' ? { points: balanceAfter } : { stamps: balanceAfter })
      .where(eq(schema.members.memberId, cur.memberId))
      .run();

    this.db
      .insert(schema.memberPointLogs)
      .values({
        logId: `MPL-${randomUUID().slice(0, 10)}`,
        memberId: cur.memberId,
        kind: input.kind,
        type: 'ADJUST',
        amount: delta,
        balanceAfter,
        memo: input.memo.trim(),
        isTest: false,
        createdAt: nowIso,
      })
      .run();

    this.recordAudit({
      category: 'MEMBER',
      actionCode: `MEMBER_${input.kind}_ADJUST`,
      targetId: cur.memberId,
      summary: this.dataText(input.kind === 'POINT' ? 'audit.memberAdjustPoint' : 'audit.memberAdjustStamp', {
        member: cur.name ?? cur.phone,
        delta: delta > 0 ? `+${delta}` : delta,
        memo: input.memo.trim(),
      }),
    });
    return this.db.select().from(schema.members).where(eq(schema.members.memberId, cur.memberId)).get()!;
  }

  withdrawMember(memberId: string) {
    const cur = this.db.select().from(schema.members).where(eq(schema.members.memberId, memberId)).get();
    if (!cur) throw new LocalizedError('db.memberNotFound');
    this.db
      .update(schema.members)
      .set({
        phone: `WITHDRAWN-${memberId}`,
        name: this.dataText('data.withdrawnMember'),
        birth: null,
        gender: null,
        points: 0,
        stamps: 0,
        status: 'WITHDRAWN',
      })
      .where(eq(schema.members.memberId, memberId))
      .run();
    this.recordAudit({
      category: 'MEMBER',
      actionCode: 'MEMBER_WITHDRAW',
      targetId: memberId,
      summary: this.dataText('audit.memberWithdraw', { id: memberId }),
    });
  }

  getMemberLedger(memberId: string) {
    const s = this.getSettings();
    if (!s.memberEnabled) throw new Error('MEMBER_FEATURE_DISABLED');
    const member = this.db.select().from(schema.members).where(eq(schema.members.memberId, memberId)).get();
    if (!member) throw new LocalizedError('db.memberNotFound');
    const logs = this.db
      .select()
      .from(schema.memberPointLogs)
      .where(eq(schema.memberPointLogs.memberId, memberId))
      .orderBy(desc(schema.memberPointLogs.createdAt))
      .limit(100)
      .all();
    const recentReceipts = this.db
      .select()
      .from(schema.saleReceipts)
      .where(eq(schema.saleReceipts.memberId, memberId))
      .orderBy(desc(schema.saleReceipts.paidAt))
      .limit(30)
      .all();
    return { member, logs, recentReceipts };
  }

  /** 매출 분석 (분류 없음 · 요일 · 할인 종류 같은 라벨은 `lang` 언어로, 기본은 매장 기본 언어) */
  getSalesReport(params: { fromDate: string; toDate: string; lang?: UiLang }) {
    const s = this.getSettings();
    return buildFullSalesAnalytics(this.db, {
      fromDate: params.fromDate,
      toDate: params.toDate,
      country: s.country,
      timezone: s.timezone,
      lang: params.lang,
    });
  }

  private bumpConfigVersion() {
    const s = this.getSettings();
    this.db
      .update(schema.storeSettings)
      .set({ configVersion: s.configVersion + 1, updatedAt: new Date().toISOString() })
      .where(eq(schema.storeSettings.id, 'MAIN'))
      .run();
  }

  private enqueueOutbox(eventType: string, payload: unknown) {
    const s = this.getSettings();
    const nowIso = new Date().toISOString();
    this.db
      .insert(schema.syncOutbox)
      .values({
        eventId: `EVT-${randomUUID().slice(0, 12)}`,
        target: s.remoteViewerEnabled ? 'CLOUD_VIEWER' : 'ADMIN_NODE',
        eventType,
        payloadJson: JSON.stringify(payload),
        createdAt: nowIso,
      })
      .run();
  }
}
