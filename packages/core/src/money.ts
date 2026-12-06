import type { ProductTaxCategory, RoundingDef, RoundingMode, TaxProfilePreset } from './countries.js';

export type OrderServiceType = 'DINE_IN' | 'TAKEOUT';

export interface CalcLineInput {
  lineId: string;
  unitPrice: number;
  optionExtraPrice?: number;
  qty: number;
  /** 무상 서비스 제공 여부 (true 이면 금액 0) */
  isComplimentary?: boolean;
  /** 라인 직접 할인 금액 (0 이상 정수) */
  lineDiscount?: number;
  /** 상품 과세 분류 (한국 기본 TAXABLE, 인니 식당 기본 LOCAL_TAX) */
  taxCategory?: ProductTaxCategory;
  /** 매장 식사 주문 안의 포장 품목 — 봉사료는 매장 설정(takeoutServiceCharge)이 켜졌을 때만 붙는다. 세금은 그대로 */
  takeout?: boolean;
}

export interface OrderDiscountInput {
  type: 'AMOUNT' | 'PERCENT';
  /** AMOUNT 면 금액, PERCENT 면 만분율(10% = 1000) */
  value: number;
}

export interface BillBreakdown {
  /** 할인 전 상품+옵션 총액 */
  grossSubtotal: number;
  /** 라인 할인 + 전체 할인 합계 */
  discountTotal: number;
  /** 할인 후 순 소계 */
  netSubtotal: number;
  /** 봉사료/서비스차지 (매장 식사 DINE_IN 일 때만 부과, 포장 TAKEOUT 은 0) */
  serviceCharge: number;
  /** 과세 공급가액 (한국 내세: 과세분 - 부가세 / 인니 외세: DPP) */
  taxableSupply: number;
  /** 면세·영세 공급가액 합계 */
  taxFreeAmount: number;
  /** 세금 총액 (부가세 VAT 또는 지방세 PBJT) */
  taxAmount: number;
  /** 세목별 상세 */
  taxLines: { code: string; rateBp: number; amount: number }[];
  /** 단수 조정액 (인니 Pembulatan: DOWN 이면 0 또는 음수) */
  roundingDelta: number;
  /** 고객이 실제로 결제할 최종 합계 */
  total: number;
  /** 라인별 할인 안분 후 순금액 (부분 반품 기준액) */
  lineNetAmounts: Record<string, number>;
}

/**
 * 단위 단수 처리 (원본 규칙 완벽 계승):
 * - NEAREST 의 정확히 절반(예: unit=100 일 때 50)은 올림 처리 (34,650 → 34,700)
 * - 음수 입력이 들어오지 않는 양수 합계에 대해 동작
 */
export function roundAmount(value: number, unit: number, mode: RoundingMode): number {
  if (!Number.isInteger(unit) || unit <= 1) return Math.trunc(value);
  const v = Math.trunc(value);
  if (v <= 0) return 0;
  const rem = v % unit;
  if (rem === 0) return v;
  if (mode === 'DOWN') return v - rem;
  if (mode === 'UP') return v + (unit - rem);
  // NEAREST: 절반 이상이면 올림
  return rem * 2 >= unit ? v + (unit - rem) : v - rem;
}

/** 비율(만분율) 내림 계산 */
function calcBpFloor(base: number, rateBp: number): number {
  if (base <= 0 || rateBp <= 0) return 0;
  return Math.floor((base * rateBp) / 10_000);
}

/**
 * 주문 금액·할인·봉사료·세금·단수 통합 계산기
 * - 주문 화면 · 테이블오더 · 고객 화면 · 결제창 · 영수증 · 마감 집계가 모두 이 단일 함수를 사용한다 (크로스 체크 3번 원칙).
 */
export function calculateBill(
  lines: readonly CalcLineInput[],
  taxProfile: TaxProfilePreset,
  options: {
    serviceType?: OrderServiceType;
    orderDiscounts?: readonly OrderDiscountInput[];
    /** 한국 부가세 원단위 처리 기준: FLOOR(1원 미만 절사 · 기본) | ROUND_HALF_UP(원단위 반올림) */
    krVatRoundingMode?: 'FLOOR' | 'ROUND_HALF_UP';
    /** 매장별 결제금액 끝전 처리 오버라이드 (예: 인도네시아 최저단위 100 루피아 DOWN / NEAREST / UP) */
    roundingOverride?: Partial<RoundingDef>;
    /** 매장 식사 주문 안의 포장 품목에도 봉사료를 붙인다 (관리자 웹 설정, 기본 끔 = 원본 규칙: 포장 요율 0%) */
    takeoutServiceCharge?: boolean;
  } = {},
): BillBreakdown {
  const serviceType = options.serviceType ?? 'DINE_IN';
  const defaultTaxCat: ProductTaxCategory = taxProfile.country === 'ID' ? 'LOCAL_TAX' : 'TAXABLE';
  const effRounding: RoundingDef = {
    ...taxProfile.rounding,
    ...options.roundingOverride,
    // 인도네시아는 최저 화폐단위가 100 루피아이므로 최소 100 단위 보장
    unit: taxProfile.country === 'ID' ? Math.max(100, options.roundingOverride?.unit ?? taxProfile.rounding.unit) : (options.roundingOverride?.unit ?? taxProfile.rounding.unit),
  };

  let grossSubtotal = 0;
  let lineDiscountSum = 0;
  const working = lines.map((l) => {
    const qty = Math.max(0, Math.trunc(l.qty));
    const unit = Math.max(0, Math.trunc(l.unitPrice) + Math.trunc(l.optionExtraPrice ?? 0));
    const raw = l.isComplimentary ? 0 : unit * qty;
    const lineDisc = Math.min(raw, Math.max(0, Math.trunc(l.lineDiscount ?? 0)));
    grossSubtotal += raw;
    lineDiscountSum += lineDisc;
    return {
      lineId: l.lineId,
      afterLineDisc: raw - lineDisc,
      taxCategory: l.taxCategory ?? defaultTaxCat,
      // 봉사료를 매기는 품목인지 (포장 품목은 설정이 켜졌을 때만)
      bearsService: !l.takeout || Boolean(options.takeoutServiceCharge),
    };
  });

  const subtotalAfterLineDisc = grossSubtotal - lineDiscountSum;

  // 전체 주문 할인 순차 계산
  let remainingForOrderDisc = subtotalAfterLineDisc;
  for (const d of options.orderDiscounts ?? []) {
    if (remainingForOrderDisc <= 0) break;
    const cut =
      d.type === 'PERCENT'
        ? calcBpFloor(remainingForOrderDisc, Math.max(0, Math.min(10_000, Math.trunc(d.value))))
        : Math.max(0, Math.trunc(d.value));
    remainingForOrderDisc -= Math.min(remainingForOrderDisc, cut);
  }
  const orderDiscountAmount = subtotalAfterLineDisc - remainingForOrderDisc;

  // 전체 할인을 각 라인의 잔액 비율로 정밀 안분 (마지막 유효 라인에서 1원/1루피아 단수 오차 보정)
  const lineNetAmounts: Record<string, number> = {};
  if (subtotalAfterLineDisc <= 0 || orderDiscountAmount <= 0) {
    for (const w of working) lineNetAmounts[w.lineId] = w.afterLineDisc;
  } else {
    let allocated = 0;
    const nonZero = working.filter((w) => w.afterLineDisc > 0);
    working.forEach((w) => {
      if (w.afterLineDisc <= 0) {
        lineNetAmounts[w.lineId] = 0;
        return;
      }
      const isLast = w === nonZero[nonZero.length - 1];
      const share = isLast
        ? orderDiscountAmount - allocated
        : Math.floor((orderDiscountAmount * w.afterLineDisc) / subtotalAfterLineDisc);
      allocated += share;
      lineNetAmounts[w.lineId] = Math.max(0, w.afterLineDisc - share);
    });
  }

  const netSubtotal = remainingForOrderDisc;
  const discountTotal = lineDiscountSum + orderDiscountAmount;

  // 봉사료/서비스차지: 매장 식사(DINE_IN)에만 적용, 포장(TAKEOUT)은 0 (원본 확정 규칙).
  // 매장 식사 주문 안의 포장 품목은 할인 안분 뒤 금액을 봉사료 기준에서 뺀다 (설정을 켜면 포함). 포장 품목이 없으면 기준 = 순소계
  const scDef = taxProfile.serviceCharge;
  const scBaseByCategory: Record<ProductTaxCategory, number> = { TAXABLE: 0, EXEMPT: 0, ZERO: 0, LOCAL_TAX: 0 };
  for (const w of working) {
    if (w.bearsService) scBaseByCategory[w.taxCategory] += lineNetAmounts[w.lineId] ?? 0;
  }
  const scBase = scBaseByCategory.TAXABLE + scBaseByCategory.EXEMPT + scBaseByCategory.ZERO + scBaseByCategory.LOCAL_TAX;
  const serviceCharge =
    serviceType === 'DINE_IN' && scDef && scDef.rateBp > 0 ? calcBpFloor(scBase, scDef.rateBp) : 0;

  // 과세 분류별 순금액 집계
  const byCategory: Record<ProductTaxCategory, number> = {
    TAXABLE: 0,
    EXEMPT: 0,
    ZERO: 0,
    LOCAL_TAX: 0,
  };
  for (const w of working) {
    byCategory[w.taxCategory] += lineNetAmounts[w.lineId] ?? 0;
  }

  const taxLines: { code: string; rateBp: number; amount: number }[] = [];
  let taxAmount = 0;
  let taxableSupply = 0;
  let taxFreeAmount = byCategory.EXEMPT + byCategory.ZERO;

  if (taxProfile.priceMode === 'INCLUSIVE') {
    // 한국형 내세: 판매가에 부가세 포함 (역산 후 항상 supply = taxableGross - vat 로 1원 오차 원천 차단)
    const vatRule = taxProfile.rules.find((r) => r.appliesTo === 'TAXABLE' && r.rateBp > 0);
    const taxableGross = byCategory.TAXABLE;
    if (vatRule && taxableGross > 0) {
      const exactVat = (taxableGross * vatRule.rateBp) / (10_000 + vatRule.rateBp);
      // 한국 기본값: 원단위 절사(FLOOR), 반올림 선택 시에만 사사오입(ROUND_HALF_UP)
      const krVatMode = options.krVatRoundingMode ?? 'FLOOR';
      const vat = krVatMode === 'ROUND_HALF_UP' ? Math.round(exactVat) : Math.floor(exactVat);
      taxAmount = vat;
      taxableSupply = taxableGross - vat;
      taxLines.push({ code: vatRule.code, rateBp: vatRule.rateBp, amount: vat });
    } else {
      taxFreeAmount += taxableGross + byCategory.LOCAL_TAX;
    }
    const rawTotal = netSubtotal + serviceCharge;
    const rounded = roundAmount(rawTotal, effRounding.unit, effRounding.mode);
    return {
      grossSubtotal,
      discountTotal,
      netSubtotal,
      serviceCharge,
      taxableSupply,
      taxFreeAmount,
      taxAmount,
      taxLines,
      roundingDelta: rounded - rawTotal,
      total: rounded,
      lineNetAmounts,
    };
  }

  // 인도네시아형 외세(EXCLUSIVE): 소계 + (과세성 봉사료) 위에 세금 부과
  for (const rule of taxProfile.rules) {
    if (rule.rateBp <= 0) continue;
    const catBase = byCategory[rule.appliesTo] ?? 0;
    if (catBase <= 0) continue;
    // 서비스차지는 (봉사료를 낸 품목 중) 과세 대상 비중만큼(전액 LOCAL_TAX 면 전액) 포함
    const scShare =
      rule.base === 'SUBTOTAL_PLUS_SERVICE' && scDef?.taxable && scBase > 0
        ? Math.floor((serviceCharge * scBaseByCategory[rule.appliesTo]) / scBase)
        : 0;
    const dpp = catBase + scShare;
    const tAmt = calcBpFloor(dpp, rule.rateBp);
    taxableSupply += dpp;
    taxAmount += tAmt;
    taxLines.push({ code: rule.code, rateBp: rule.rateBp, amount: tAmt });
  }
  if (taxProfile.rules.length === 0) {
    taxFreeAmount = netSubtotal;
  }

  const rawTotal = netSubtotal + serviceCharge + taxAmount;
  const rounded = roundAmount(rawTotal, effRounding.unit, effRounding.mode);
  return {
    grossSubtotal,
    discountTotal,
    netSubtotal,
    serviceCharge,
    taxableSupply,
    taxFreeAmount,
    taxAmount,
    taxLines,
    roundingDelta: rounded - rawTotal,
    total: rounded,
    lineNetAmounts,
  };
}

/**
 * 1/N 더치페이 몫 계산기 (원본 BUG-0161 확정 규칙):
 * 각 사람 몫을 세금 프로필의 단수 단위·방식에 맞춰 떨어지게 하고, 차액은 마지막 사람 몫에 더한다.
 * 반환 배열의 총합은 항상 `total`과 정확히 같다.
 */
export function splitDutchShares(total: number, people: number, rounding: Pick<RoundingDef, 'unit' | 'mode'>): number[] {
  const n = Math.trunc(people);
  if (n < 2 || n > 20) throw new Error('Dutch split count must be between 2 and 20');
  if (total <= 0) return Array.from({ length: n }, () => 0);
  const rawEach = Math.floor(total / n);
  const each = rounding.unit > 1 ? roundAmount(rawEach, rounding.unit, 'DOWN') : rawEach;
  const shares = Array.from({ length: n - 1 }, () => each);
  const rest = total - each * (n - 1);
  shares.push(rest);
  return shares;
}

/**
 * 부분 반품 금액 견적·확정 공통 계산기:
 * - 선택한 라인 수량 비율 × 영수증 총액 안분 + 단수 단위 적용
 * - 남은 미환불 수량을 전부 선택했으면 남은 미환불 잔액 그대로 반환 (1단위 짜투리 남김 방지)
 */
export function quotePartialRefund(params: {
  receiptTotal: number;
  alreadyRefundedTotal: number;
  lines: { lineId: string; totalQty: number; refundedQty: number; lineNetAmount: number }[];
  selectedQtyByLine: Record<string, number>;
  rounding: Pick<RoundingDef, 'unit' | 'mode'>;
}): number {
  const remainingMoney = Math.max(0, params.receiptTotal - params.alreadyRefundedTotal);
  if (remainingMoney <= 0) return 0;

  let totalLineNet = 0;
  let selectedNet = 0;
  let allRemainingSelected = true;
  let anySelected = false;

  for (const line of params.lines) {
    totalLineNet += line.lineNetAmount;
    const availQty = Math.max(0, line.totalQty - line.refundedQty);
    const pickQty = Math.max(0, Math.min(availQty, Math.trunc(params.selectedQtyByLine[line.lineId] ?? 0)));
    if (pickQty > 0) anySelected = true;
    if (pickQty < availQty) allRemainingSelected = false;
    if (line.totalQty > 0 && pickQty > 0) {
      selectedNet += Math.floor((line.lineNetAmount * pickQty) / line.totalQty);
    }
  }

  if (!anySelected) return 0;
  if (allRemainingSelected) return remainingMoney;
  if (totalLineNet <= 0) return 0;

  const rawRefund = Math.floor((selectedNet * params.receiptTotal) / totalLineNet);
  const rounded = roundAmount(rawRefund, params.rounding.unit, params.rounding.mode);
  return Math.min(remainingMoney, rounded);
}

/**
 * 반품 누계(refundedTotal)까지 포인트로 돌려준 몫의 누계 (2026-12-06 사용자 결정 "돈은 반올림").
 * 돈으로 돌려줄 몫(반품 누계 − 포인트 몫)을 단수 단위(ID Rp 100)로 반올림하고, 차이는 포인트 몫에 넣는다
 * — 포인트를 비율대로 내림하면 돈 몫이 단위를 벗어나 현금으로 줄 수 없는 금액(예: Rp 40,336)이 나왔다.
 * 전액 반품이면 쓴 포인트를 모두 돌려준다. 허브 · 계산대 화면 · 시뮬레이터가 같이 쓴다.
 */
export function refundPointShare(params: { usedPoints: number; refundedTotal: number; receiptTotal: number; roundingUnit: number }): number {
  const used = Math.max(0, params.usedPoints);
  if (params.refundedTotal >= params.receiptTotal || params.receiptTotal <= 0) return used;
  if (used <= 0 || params.refundedTotal <= 0) return 0;
  const proportional = Math.floor((used * params.refundedTotal) / params.receiptTotal);
  const money = roundAmount(params.refundedTotal - proportional, params.roundingUnit, 'NEAREST');
  return Math.min(used, Math.max(0, params.refundedTotal - money));
}

/**
 * 🔒 반품 금액을 어느 결제에서 돌려줄지 (2026-12-06 사용자 결정 — "카드가 있으면 늘 카드 취소 후 재결제"):
 * - 지금은 수기 단말기라 카드 부분취소를 할 수 없다고 본다. 그래서 반품 몫이 걸린 카드는 그 카드 결제를 통째로 취소하고,
 *   (그 카드 금액 − 걸린 몫)을 새 승인으로 다시 결제한다(카드 차액 영수증).
 * - 카드가 여러 장이면(더치페이) 마지막 카드부터 반품 몫을 떠안는다. 건드리지 않은 카드는 그대로 둔다.
 * - 포인트로 낸 몫은 반품 비율만큼 포인트로 돌려주고(returnedPoints), 카드로 모자란 나머지만 현금으로 돌려준다.
 * - 그래도 남는 몫(QR · 간편결제 · 상품권 등)은 지금처럼 금액만 기록한다.
 * 계산대 화면과 허브가 같은 함수를 쓴다.
 */
export function planRefundTenders(params: {
  /** 이번 반품 금액 */
  refundAmount: number;
  /** 이번 반품에서 포인트로 돌려주는 몫 */
  returnedPoints: number;
  /** 아직 돌려주지 않은 현금 */
  cashAvailable: number;
  /** 아직 취소되지 않은 카드 결제 (결제한 순서) */
  cards: { paymentId: string; amount: number }[];
}): {
  cardCancels: { paymentId: string; amount: number; absorbed: number }[];
  reapprovals: { fromPaymentId: string; amount: number }[];
  cardCancelTotal: number;
  reapprovalTotal: number;
  cashRefund: number;
} {
  let rest = Math.max(0, params.refundAmount - Math.max(0, params.returnedPoints));
  const cardCancels: { paymentId: string; amount: number; absorbed: number }[] = [];
  const reapprovals: { fromPaymentId: string; amount: number }[] = [];
  for (const card of [...params.cards].reverse()) {
    if (rest <= 0) break;
    if (card.amount <= 0) continue;
    const absorbed = Math.min(rest, card.amount);
    cardCancels.push({ paymentId: card.paymentId, amount: card.amount, absorbed });
    if (card.amount > absorbed) reapprovals.push({ fromPaymentId: card.paymentId, amount: card.amount - absorbed });
    rest -= absorbed;
  }
  const cashRefund = Math.min(Math.max(0, params.cashAvailable), rest);
  return {
    cardCancels,
    reapprovals,
    cardCancelTotal: cardCancels.reduce((acc, c) => acc + c.amount, 0),
    reapprovalTotal: reapprovals.reduce((acc, r) => acc + r.amount, 0),
    cashRefund,
  };
}

/**
 * 한국 세법 봉사료(Service Charge) 원천징수 대상 판정기 (docs/02-kr-payments-deep-dive.md §3):
 * 공급대가(또는 공급가액) 대비 봉사료 비율이 20%를 초과하면 소득세 5% + 지방소득세 0.5% = 5.5% 원천징수 경고 및 세액 산출.
 */
export function checkKrServiceFeeWithholding(baseSupplyAmount: number, serviceFeeAmount: number): {
  exceeds20Percent: boolean;
  withholdingTaxKrw: number;
} {
  if (baseSupplyAmount <= 0 || serviceFeeAmount <= 0) {
    return { exceeds20Percent: false, withholdingTaxKrw: 0 };
  }
  const exceeds20Percent = serviceFeeAmount * 100 > baseSupplyAmount * 20;
  return {
    exceeds20Percent,
    withholdingTaxKrw: exceeds20Percent ? Math.floor((serviceFeeAmount * 55) / 1000) : 0,
  };
}

/**
 * 한국 지류 온누리상품권 · 금액상품권 최소 사용 비율(기본 60%) 검증 및 현금 거스름돈 계산기
 */
export function calculatePaperVoucherChange(params: {
  voucherFaceTotal: number;
  amountDue: number;
  minUsagePct?: number;
}): { allowed: boolean; cashChange: number; minRequiredAmount: number } {
  const pct = Math.max(0, Math.min(100, params.minUsagePct ?? 60));
  const minRequiredAmount = Math.ceil((params.voucherFaceTotal * pct) / 100);
  if (params.voucherFaceTotal <= 0) {
    return { allowed: false, cashChange: 0, minRequiredAmount: 0 };
  }
  if (params.amountDue < minRequiredAmount) {
    return { allowed: false, cashChange: 0, minRequiredAmount };
  }
  return {
    allowed: true,
    cashChange: Math.max(0, params.voucherFaceTotal - params.amountDue),
    minRequiredAmount,
  };
}

