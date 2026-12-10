import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import {
  DEFAULT_ADS_CONFIG,
  DEFAULT_MEMBERSHIP_POLICY,
  getCountryProfile,
  serverText,
  storeBaseLang,
  type MembershipPolicy,
  type StoreAdsConfig,
  type UiLang,
} from '@poscraft-lite/core';
import type { LiteDb } from './client.js';
import * as schema from './schema.js';

export function parseMembershipPolicy(rawJson: string | null | undefined): MembershipPolicy {
  if (!rawJson) return structuredClone(DEFAULT_MEMBERSHIP_POLICY);
  try {
    const parsed = JSON.parse(rawJson) as Partial<MembershipPolicy>;
    return {
      point: { ...DEFAULT_MEMBERSHIP_POLICY.point, ...(parsed.point ?? {}) },
      stamp: { ...DEFAULT_MEMBERSHIP_POLICY.stamp, ...(parsed.stamp ?? {}) },
      grades: Array.isArray(parsed.grades) && parsed.grades.length > 0 ? parsed.grades : DEFAULT_MEMBERSHIP_POLICY.grades,
      consentDefaultText: parsed.consentDefaultText ?? DEFAULT_MEMBERSHIP_POLICY.consentDefaultText,
      consentI18n: { ...DEFAULT_MEMBERSHIP_POLICY.consentI18n, ...(parsed.consentI18n ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_MEMBERSHIP_POLICY);
  }
}

export function parseAdsConfig(rawJson: string | null | undefined): StoreAdsConfig {
  if (!rawJson) return structuredClone(DEFAULT_ADS_CONFIG);
  try {
    const parsed = JSON.parse(rawJson) as Partial<StoreAdsConfig>;
    return {
      ...DEFAULT_ADS_CONFIG,
      ...parsed,
      cdpSlides: Array.isArray(parsed.cdpSlides) ? parsed.cdpSlides : DEFAULT_ADS_CONFIG.cdpSlides,
      toIdleSlides: Array.isArray(parsed.toIdleSlides) ? parsed.toIdleSlides : DEFAULT_ADS_CONFIG.toIdleSlides,
      menuBanners: Array.isArray(parsed.menuBanners) ? parsed.menuBanners : DEFAULT_ADS_CONFIG.menuBanners,
    };
  } catch {
    return structuredClone(DEFAULT_ADS_CONFIG);
  }
}

/**
 * 원본 POS ADM-08(매출분석 13탭) + ADM-19(세무자료 14번째 탭) 완전 동일 구조 집계 엔진:
 * - 기간별 / 결제수단(매입사포함) / 메뉴·ABC(미판매포함) / 분류 / 시간·요일 / 주문유형 / 채널 / 할인 / 사원 / POS / 영수증조회 / 취소·반품 / 정산·시재 / 세무자료
 */
export function buildFullSalesAnalytics(
  db: LiteDb,
  params: { fromDate: string; toDate: string; country: string; timezone: string; lang?: UiLang },
) {
  const profile = getCountryProfile(params.country);
  // 분류 없음 · 요일 · 할인 종류 같은 화면 라벨의 언어 (기본: 매장 기본 언어)
  const lang = params.lang ?? storeBaseLang(params.country);
  const otherLabel = serverText('report.other', lang);

  const rangeReceipts = db
    .select()
    .from(schema.saleReceipts)
    .where(and(gte(schema.saleReceipts.saleDate, params.fromDate), lte(schema.saleReceipts.saleDate, params.toDate)))
    .orderBy(desc(schema.saleReceipts.paidAt))
    .all();
  // 카드 차액 영수증(반품 때 카드를 취소하고 다시 결제한 것)은 매출이 아니다 — 결제수단 탭의 카드 승인에만 넣는다
  const receipts = rangeReceipts.filter((r) => !r.originReceiptId);

  const receiptIds = receipts.map((r) => r.receiptId);
  const paymentReceiptIds = rangeReceipts.map((r) => r.receiptId);
  const ticketIds = receipts.map((r) => r.ticketId);

  const allTicketsInRange = db
    .select()
    .from(schema.orderTickets)
    .where(and(gte(schema.orderTickets.saleDate, params.fromDate), lte(schema.orderTickets.saleDate, params.toDate)))
    .all();

  const allTicketIdsInRange = allTicketsInRange.map((t) => t.ticketId);
  const allOrderLinesInRange = allTicketIdsInRange.length
    ? db.select().from(schema.orderLines).where(inArray(schema.orderLines.ticketId, allTicketIdsInRange)).all()
    : [];

  const receiptIdSet = new Set(receiptIds);
  const paidLines = ticketIds.length
    ? db
        .select()
        .from(schema.orderLines)
        .where(and(inArray(schema.orderLines.ticketId, ticketIds), eq(schema.orderLines.status, 'ACTIVE')))
        .all()
        // 결제 영수증이 묶인 품목은 이 기간 영수증의 것만, 예전 데이터(묶음 없음)는 그대로
        .filter((l) => !l.paidReceiptId || receiptIdSet.has(l.paidReceiptId))
    : [];

  const voidLines = allOrderLinesInRange.filter((l) => l.status === 'VOID');

  const pays = paymentReceiptIds.length
    ? db.select().from(schema.payments).where(inArray(schema.payments.receiptId, paymentReceiptIds)).all()
    : [];

  const refunds = db
    .select()
    .from(schema.refundRecords)
    .where(and(gte(schema.refundRecords.saleDate, params.fromDate), lte(schema.refundRecords.saleDate, params.toDate)))
    .orderBy(desc(schema.refundRecords.refundedAt))
    .all();

  const closingHistory = db
    .select()
    .from(schema.businessDays)
    .where(and(gte(schema.businessDays.saleDate, params.fromDate), lte(schema.businessDays.saleDate, params.toDate)))
    .orderBy(desc(schema.businessDays.saleDate))
    .all();

  const cashIoRows = db
    .select()
    .from(schema.cashIoLogs)
    .where(and(gte(schema.cashIoLogs.saleDate, params.fromDate), lte(schema.cashIoLogs.saleDate, params.toDate)))
    .orderBy(desc(schema.cashIoLogs.createdAt))
    .all();

  const allProducts = db.select().from(schema.products).where(eq(schema.products.activeYn, true)).all();
  const allCategories = db.select().from(schema.categories).orderBy(asc(schema.categories.sortOrder)).all();
  const prodById = new Map(allProducts.map((p) => [p.productId, p]));
  const catById = new Map(allCategories.map((c) => [c.categoryId, c]));
  const ticketById = new Map(allTicketsInRange.map((t) => [t.ticketId, t]));
  const receiptById = new Map(receipts.map((r) => [r.receiptId, r]));

  // 1) 상단 요약 카드 7종
  const grossSales = receipts.reduce((acc, r) => acc + r.totalAmount, 0);
  const refundTotal = refunds.reduce((acc, r) => acc + r.amount, 0);
  const netSales = grossSales - refundTotal;
  const discountTotal = receipts.reduce((acc, r) => acc + r.discountTotal, 0);
  const serviceChargeGross = receipts.reduce((acc, r) => acc + r.serviceCharge, 0);
  const taxGross = receipts.reduce((acc, r) => acc + r.taxAmount, 0);
  // A2 (2026-12-10 사용자 결정 "세금 몫만 다시 계산" · "반품한 달"): 합계 비율로 깎지 않고, 반품마다 저장한 세금 · 봉사료 몫을
  // 반품한 날(refund_records.sale_date — 이 기간의 반품)에서 뺀다. 판매가 없는 기간에 앞 기간 판매의 반품만 있으면 음수일 수 있다
  const taxNet = taxGross - refunds.reduce((acc, r) => acc + (r.taxAmount ?? 0), 0);
  const serviceChargeNet = serviceChargeGross - refunds.reduce((acc, r) => acc + (r.serviceCharge ?? 0), 0);
  const complimentaryAmount = paidLines
    .filter((l) => l.complimentaryYn)
    .reduce((acc, l) => acc + (l.unitPrice + l.optionExtraPrice) * l.qty, 0);
  const voidAmount = voidLines.reduce((acc, l) => acc + (l.unitPrice + l.optionExtraPrice) * l.qty, 0);
  const averageTicket = receipts.length > 0 ? Math.round(netSales / receipts.length) : 0;

  // 2) 일별 추이 (기간별 탭)
  const dailyMap = new Map<
    string,
    {
      saleDate: string;
      receiptCount: number;
      grossSales: number;
      discountTotal: number;
      refundTotal: number;
      netSales: number;
      taxAmount: number;
      serviceCharge: number;
    }
  >();
  for (const r of receipts) {
    const d = dailyMap.get(r.saleDate) ?? {
      saleDate: r.saleDate,
      receiptCount: 0,
      grossSales: 0,
      discountTotal: 0,
      refundTotal: 0,
      netSales: 0,
      taxAmount: 0,
      serviceCharge: 0,
    };
    d.receiptCount += 1;
    d.grossSales += r.totalAmount;
    d.discountTotal += r.discountTotal;
    d.netSales += r.totalAmount;
    d.taxAmount += r.taxAmount;
    d.serviceCharge += r.serviceCharge;
    dailyMap.set(r.saleDate, d);
  }
  for (const rf of refunds) {
    const d = dailyMap.get(rf.saleDate) ?? {
      saleDate: rf.saleDate,
      receiptCount: 0,
      grossSales: 0,
      discountTotal: 0,
      refundTotal: 0,
      netSales: 0,
      taxAmount: 0,
      serviceCharge: 0,
    };
    d.refundTotal += rf.amount;
    d.netSales -= rf.amount;
    dailyMap.set(rf.saleDate, d);
  }

  // 3) 결제수단별 & 매입사/은행별 (결제수단 탭)
  const tenderMap = new Map<string, { tenderKind: string; count: number; amount: number; refundAmount: number; netAmount: number }>();
  const acquirerMap = new Map<string, { acquirerCode: string; tenderKind: string; count: number; amount: number }>();
  for (const p of pays) {
    const t = tenderMap.get(p.tenderKind) ?? { tenderKind: p.tenderKind, count: 0, amount: 0, refundAmount: 0, netAmount: 0 };
    t.count += 1;
    t.amount += p.amount;
    t.netAmount += p.amount;
    tenderMap.set(p.tenderKind, t);

    const acqKey = p.acquirerCode || p.providerCode || p.tenderKind;
    const aq = acquirerMap.get(`${p.tenderKind}:${acqKey}`) ?? {
      acquirerCode: acqKey,
      tenderKind: p.tenderKind,
      count: 0,
      amount: 0,
    };
    aq.count += 1;
    aq.amount += p.amount;
    acquirerMap.set(`${p.tenderKind}:${acqKey}`, aq);
  }
  for (const rf of refunds) {
    if (rf.cashRefundAmount > 0) {
      const cashRow = tenderMap.get('CASH');
      if (cashRow) {
        cashRow.refundAmount += rf.cashRefundAmount;
        cashRow.netAmount -= rf.cashRefundAmount;
      }
    }
    // 카드 취소 후 재결제: 취소한 카드 전액은 카드 반품, 다시 결제한 금액은 위 결제(카드 승인)에 이미 들어 있다
    const cardCancel = rf.cardCancelAmount ?? 0;
    if (cardCancel > 0) {
      const cardRow = tenderMap.get('CARD');
      if (cardRow) {
        cardRow.refundAmount += cardCancel;
        cardRow.netAmount -= cardCancel;
      }
    }
    const nonCash = rf.amount - rf.cashRefundAmount - (cardCancel - rf.cardReapprovalAmount);
    if (nonCash > 0) {
      // 카드 정보가 있는 반품이면 카드 몫은 위에서 셌으니 남은 몫은 카드 아닌 수단에 붙인다
      const rPays = pays.filter(
        (p) => p.receiptId === rf.receiptId && p.tenderKind !== 'CASH' && (rf.cardCancelAmount === null || p.tenderKind !== 'CARD'),
      );
      const primaryKind = rPays[0]?.tenderKind ?? 'CARD';
      const row = tenderMap.get(primaryKind);
      if (row) {
        row.refundAmount += nonCash;
        row.netAmount -= nonCash;
      }
    }
  }

  // 4) 메뉴 · ABC 분석 & 분류별 (메뉴·ABC 탭 / 분류 탭)
  const prodStats = new Map<
    string,
    { productId: string; code: string; categoryId: string; categoryName: string; productName: string; qty: number; refundedQty: number; netAmount: number }
  >();
  for (const l of paidLines) {
    const effQty = Math.max(0, l.qty - l.refundedQty);
    const pMeta = prodById.get(l.productId);
    const cMeta = pMeta ? catById.get(pMeta.categoryId) : undefined;
    const cur = prodStats.get(l.productId) ?? {
      productId: l.productId,
      code: pMeta?.code ?? '-',
      categoryId: pMeta?.categoryId ?? 'ETC',
      categoryName: cMeta?.name ?? otherLabel,
      productName: l.productName,
      qty: 0,
      refundedQty: 0,
      netAmount: 0,
    };
    cur.qty += effQty;
    cur.refundedQty += l.refundedQty;
    cur.netAmount += l.qty > 0 ? Math.round((l.lineNetAmount * effQty) / l.qty) : 0;
    prodStats.set(l.productId, cur);
  }

  const sortedProds = [...prodStats.values()].filter((p) => p.qty > 0).sort((a, b) => b.netAmount - a.netAmount);
  const totalProdNet = sortedProds.reduce((a, p) => a + p.netAmount, 0);
  let cumShare = 0;
  const byProductAbc = sortedProds.map((p) => {
    const sharePct = totalProdNet > 0 ? Math.round((p.netAmount / totalProdNet) * 1000) / 10 : 0;
    cumShare += sharePct;
    const abcGrade: 'A' | 'B' | 'C' = cumShare <= 70 ? 'A' : cumShare <= 90 ? 'B' : 'C';
    return { ...p, sharePct, cumSharePct: Math.min(100, Math.round(cumShare * 10) / 10), abcGrade };
  });

  const soldProdIds = new Set(byProductAbc.map((p) => p.productId));
  const unsoldProducts = allProducts
    .filter((p) => !soldProdIds.has(p.productId))
    .map((p) => ({
      productId: p.productId,
      code: p.code,
      productName: p.name,
      categoryName: catById.get(p.categoryId)?.name ?? otherLabel,
      price: p.price,
    }));

  const catAgg = new Map<string, { categoryId: string; categoryName: string; qty: number; netAmount: number }>();
  for (const p of byProductAbc) {
    const c = catAgg.get(p.categoryId) ?? { categoryId: p.categoryId, categoryName: p.categoryName, qty: 0, netAmount: 0 };
    c.qty += p.qty;
    c.netAmount += p.netAmount;
    catAgg.set(p.categoryId, c);
  }
  const byCategory = [...catAgg.values()]
    .sort((a, b) => b.netAmount - a.netAmount)
    .map((c) => ({
      ...c,
      sharePct: totalProdNet > 0 ? Math.round((c.netAmount / totalProdNet) * 1000) / 10 : 0,
    }));

  // 5) 시간대(0~23시) & 요일(일0~토6) 분석
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, receiptCount: 0, netSales: 0 }));
  const weekdayKeys = ['report.weekday.0', 'report.weekday.1', 'report.weekday.2', 'report.weekday.3', 'report.weekday.4', 'report.weekday.5', 'report.weekday.6'] as const;
  const byWeekday = Array.from({ length: 7 }, (_, dow) => ({ dow, label: serverText(weekdayKeys[dow]!, lang), receiptCount: 0, netSales: 0 }));

  for (const r of receipts) {
    const dt = new Date(r.paidAt);
    const localHour = Number(
      new Intl.DateTimeFormat('en-GB', { timeZone: params.timezone, hour: '2-digit', hour12: false }).format(dt),
    ) % 24;
    const wdShort = new Intl.DateTimeFormat('en-US', { timeZone: params.timezone, weekday: 'short' }).format(dt);
    const dowIdx = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wdShort);
    const netR = r.totalAmount - r.refundedAmount;
    if (byHour[localHour]) {
      byHour[localHour]!.receiptCount += 1;
      byHour[localHour]!.netSales += netR;
    }
    if (dowIdx >= 0 && byWeekday[dowIdx]) {
      byWeekday[dowIdx]!.receiptCount += 1;
      byWeekday[dowIdx]!.netSales += netR;
    }
  }

  // 6) 주문 유형(DINE_IN / TAKEOUT) · 채널(MAIN_POS / SUB_POS / TABLE_ORDER) · 사원 · POS번호
  const groupSimple = (keyFn: (r: (typeof receipts)[number]) => string) => {
    const m = new Map<string, { key: string; receiptCount: number; grossSales: number; refundTotal: number; netSales: number }>();
    for (const r of receipts) {
      const k = keyFn(r);
      const row = m.get(k) ?? { key: k, receiptCount: 0, grossSales: 0, refundTotal: 0, netSales: 0 };
      row.receiptCount += 1;
      row.grossSales += r.totalAmount;
      row.refundTotal += r.refundedAmount;
      row.netSales += r.totalAmount - r.refundedAmount;
      m.set(k, row);
    }
    return [...m.values()].sort((a, b) => b.netSales - a.netSales);
  };

  const byServiceType = groupSimple((r) => r.serviceType || 'DINE_IN');
  const byChannel = groupSimple((r) => {
    const tkt = ticketById.get(r.ticketId);
    return r.channel || tkt?.channel || 'MAIN_POS';
  });
  const byEmployee = groupSimple((r) => r.cashierName || 'Admin');
  const byPos = groupSimple((r) => r.posNo || '01');

  // 7) 할인 분석 탭 (주문 전체 할인 / 품목 할인 / 무상 서비스 증정)
  const orderDiscountReceipts = receipts.filter((r) => r.discountTotal > 0);
  const lineDiscountLines = paidLines.filter((l) => l.lineDiscount > 0);
  const compLines = paidLines.filter((l) => l.complimentaryYn);
  const byDiscount = [
    {
      kind: 'ORDER_DISCOUNT',
      label: serverText('report.discount.order', lang),
      count: orderDiscountReceipts.length,
      amount: orderDiscountReceipts.reduce((a, r) => a + r.discountTotal, 0),
    },
    {
      kind: 'LINE_DISCOUNT',
      label: serverText('report.discount.line', lang),
      count: lineDiscountLines.length,
      amount: lineDiscountLines.reduce((a, l) => a + l.lineDiscount * l.qty, 0),
    },
    {
      kind: 'COMPLIMENTARY',
      label: serverText('report.discount.complimentary', lang),
      count: compLines.length,
      amount: complimentaryAmount,
    },
  ];

  // 8) 취소 · 반품 탭 (전송 라인 취소 VOID + 영수증 환불 내역)
  const cancelAndRefunds = {
    refunds: refunds.map((rf) => {
      const rc = receiptById.get(rf.receiptId);
      return {
        refundId: rf.refundId,
        receiptId: rf.receiptId,
        receiptNo: rc?.receiptNo ?? 0,
        saleDate: rf.saleDate,
        amount: rf.amount,
        cashRefundAmount: rf.cashRefundAmount,
        cardCancelAmount: rf.cardCancelAmount ?? 0,
        cardReapprovalAmount: rf.cardReapprovalAmount,
        reason: rf.reason,
        employeeName: rf.employeeName,
        refundedAt: rf.refundedAt,
      };
    }),
    voidLines: voidLines.map((vl) => {
      const tkt = ticketById.get(vl.ticketId);
      return {
        lineId: vl.lineId,
        ticketId: vl.ticketId,
        saleDate: tkt?.saleDate ?? params.toDate,
        productName: vl.productName,
        qty: vl.qty,
        amount: (vl.unitPrice + vl.optionExtraPrice) * vl.qty,
        cancelReason: vl.cancelReason ?? serverText('data.lineVoidReason', lang),
      };
    }),
  };

  // 9) 세무 자료 탭 (한국 VAT 과세/면세/현금영수증 vs 인도네시아 PBJT 10% + SC 5% + Pembulatan 월별·일자별)
  const monthlyTaxMap = new Map<
    string,
    {
      yearMonth: string;
      receiptCount: number;
      taxableSupply: number;
      taxFreeAmount: number;
      serviceCharge: number;
      taxAmount: number;
      roundingDelta: number;
      totalAmount: number;
      refundedAmount: number;
      netAmount: number;
      cashReceiptCount: number;
      cashReceiptAmount: number;
      cardEasyPayAmount: number;
    }
  >();

  const monthRow = (ym: string) =>
    monthlyTaxMap.get(ym) ?? {
      yearMonth: ym,
      receiptCount: 0,
      taxableSupply: 0,
      taxFreeAmount: 0,
      serviceCharge: 0,
      taxAmount: 0,
      roundingDelta: 0,
      totalAmount: 0,
      refundedAmount: 0,
      netAmount: 0,
      cashReceiptCount: 0,
      cashReceiptAmount: 0,
      cardEasyPayAmount: 0,
    };
  // 판매는 판매한 달에 그대로 넣는다
  for (const r of receipts) {
    const ym = r.saleDate.slice(0, 6);
    const m = monthRow(ym);
    m.receiptCount += 1;
    m.taxableSupply += r.taxableSupply;
    m.taxFreeAmount += r.taxFreeAmount;
    m.serviceCharge += r.serviceCharge;
    m.taxAmount += r.taxAmount;
    m.roundingDelta += r.roundingDelta;
    m.totalAmount += r.totalAmount;
    m.netAmount += r.totalAmount;
    monthlyTaxMap.set(ym, m);
  }
  // A2 (2026-12-10 사용자 결정 "반품한 달 (원본과 같게)"): 반품은 반품한 날(sale_date)의 달에서 빼고, 금액은 반품 기록에 저장한 몫
  // (판매 때 규칙으로 다시 계산 · 마지막 반품은 남은 몫) — 합계 비율로 깎지 않는다. 같은 영수증 반품의 칸별 합 = 원 판매
  for (const rf of refunds) {
    const ym = rf.saleDate.slice(0, 6);
    const m = monthRow(ym);
    m.taxableSupply -= rf.taxableSupply ?? 0;
    m.taxFreeAmount -= rf.taxFreeAmount ?? 0;
    m.serviceCharge -= rf.serviceCharge ?? 0;
    m.taxAmount -= rf.taxAmount ?? 0;
    m.roundingDelta -= rf.roundingDelta ?? 0;
    m.refundedAmount += rf.amount;
    m.netAmount -= rf.amount;
    monthlyTaxMap.set(ym, m);
  }

  for (const p of pays) {
    const rc = receiptById.get(p.receiptId);
    if (!rc) continue;
    const ym = rc.saleDate.slice(0, 6);
    const m = monthlyTaxMap.get(ym);
    if (!m) continue;
    if (p.cashReceiptNo) {
      m.cashReceiptCount += 1;
      m.cashReceiptAmount += p.amount;
    }
    if (p.tenderKind === 'CARD' || p.tenderKind === 'EASYPAY' || p.tenderKind === 'QR') {
      m.cardEasyPayAmount += p.amount;
    }
  }

  return {
    fromDate: params.fromDate,
    toDate: params.toDate,
    country: profile.code,
    currency: profile.currency,
    currencySymbol: profile.currencySymbol,
    summary: {
      receiptCount: receipts.length,
      grossSales,
      discountTotal,
      refundCount: refunds.length,
      refundTotal,
      netSales,
      taxNet,
      serviceChargeNet,
      complimentaryAmount,
      voidCount: voidLines.length,
      voidAmount,
      averageTicket,
    },
    byDay: [...dailyMap.values()].sort((a, b) => b.saleDate.localeCompare(a.saleDate)),
    byTender: [...tenderMap.values()].sort((a, b) => b.amount - a.amount),
    byAcquirer: [...acquirerMap.values()].sort((a, b) => b.amount - a.amount),
    byProduct: byProductAbc,
    unsoldProducts,
    byCategory,
    byHour,
    byWeekday,
    byServiceType,
    byChannel,
    byDiscount,
    byEmployee,
    byPos,
    receipts,
    cancelAndRefunds,
    closingHistory,
    cashIoRows,
    taxReport: [...monthlyTaxMap.values()].sort((a, b) => b.yearMonth.localeCompare(a.yearMonth)),
  };
}
