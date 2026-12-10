import type { PriceTaxMode, ProductTaxCategory, TaxProfilePreset, TaxRuleDef } from './countries.js';
import { calculateBill, type OrderServiceType } from './money.js';

/**
 * A2 반품 세금 다시 계산 (2026-12-10 사용자 결정 "세금 몫만 다시 계산" · "반품한 달 (원본과 같게)" — 원본 POS R-153 · BUG-0168/0169 규칙을 Lite 구조로):
 * - 판매할 때 쓴 세금 규칙을 영수증에 스냅샷으로 남긴다(makeSaleTaxSnapshot). 세율 · 봉사료가 나중에 바뀌어도 반품은 판매 때 규칙으로 계산한다.
 * - 반품 줄의 실금액(전체 할인 배분 뒤 lineNetAmount 의 반품 수량 몫)에 판매와 같은 계산(calculateBill)을 다시 적용해
 *   세금 · 봉사료 · 과세 공급가 · 면세 몫을 구한다(포장 품목의 봉사료 규칙 그대로). 반품 금액 자체는 바꾸지 않는다(quotePartialRefund 그대로).
 * - 영수증 합계 전액에 닿는 마지막 반품은 남은 몫을 전부 가져간다 — 칸별 합 = 원 판매.
 * - 스냅샷이 없는 예전 영수증은 지금까지처럼 누적 금액 비율로 나눈다(ratioRefundTaxParts). 스냅샷이 이상하면 믿지 않는다(부르는 쪽이 매장 프리셋으로 대신).
 */

const CATEGORIES: readonly ProductTaxCategory[] = ['TAXABLE', 'EXEMPT', 'ZERO', 'LOCAL_TAX'];

export interface SaleTaxSnapshot {
  v: 1;
  presetId: string;
  country: string;
  priceMode: PriceTaxMode;
  rules: { code: string; rateBp: number; appliesTo: ProductTaxCategory; base: TaxRuleDef['base'] }[];
  serviceCharge: { rateBp: number; taxable: boolean } | null;
  krVatRoundingMode: 'FLOOR' | 'ROUND_HALF_UP';
  /** 매장 식사 주문 안의 포장 품목에도 봉사료를 붙였는가 (판매 때 매장 설정) */
  takeoutServiceCharge: boolean;
}

export function makeSaleTaxSnapshot(
  preset: TaxProfilePreset,
  opts: { krVatRoundingMode: 'FLOOR' | 'ROUND_HALF_UP'; takeoutServiceCharge: boolean },
): SaleTaxSnapshot {
  return {
    v: 1,
    presetId: preset.id,
    country: preset.country,
    priceMode: preset.priceMode,
    rules: preset.rules.map((r) => ({ code: r.code, rateBp: r.rateBp, appliesTo: r.appliesTo, base: r.base })),
    serviceCharge: preset.serviceCharge ? { rateBp: preset.serviceCharge.rateBp, taxable: preset.serviceCharge.taxable } : null,
    krVatRoundingMode: opts.krVatRoundingMode,
    takeoutServiceCharge: opts.takeoutServiceCharge,
  };
}

const isRate = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 10_000;

/** 영수증의 세금 스냅샷을 읽는다 — 없거나 이상하면(모르는 분류 · 세율 범위 밖 · 같은 규칙 두 번 · 가격 방식 이상) null */
export function parseSaleTaxSnapshot(json: string | null | undefined): SaleTaxSnapshot | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  const o = raw as Partial<SaleTaxSnapshot> | null;
  if (!o || typeof o !== 'object' || o.v !== 1) return null;
  if (typeof o.presetId !== 'string' || typeof o.country !== 'string') return null;
  if (o.priceMode !== 'INCLUSIVE' && o.priceMode !== 'EXCLUSIVE') return null;
  if (o.krVatRoundingMode !== 'FLOOR' && o.krVatRoundingMode !== 'ROUND_HALF_UP') return null;
  if (typeof o.takeoutServiceCharge !== 'boolean') return null;
  if (!Array.isArray(o.rules)) return null;
  const seen = new Set<string>();
  for (const r of o.rules) {
    if (!r || typeof r.code !== 'string' || !r.code.trim() || !isRate(r.rateBp)) return null;
    if (!CATEGORIES.includes(r.appliesTo)) return null;
    if (r.base !== 'SUBTOTAL' && r.base !== 'SUBTOTAL_PLUS_SERVICE') return null;
    const key = `${r.code}|${r.appliesTo}`;
    if (seen.has(key)) return null;
    seen.add(key);
  }
  if (o.serviceCharge !== null) {
    const sc = o.serviceCharge as { rateBp?: unknown; taxable?: unknown } | undefined;
    if (!sc || !isRate(sc.rateBp) || typeof sc.taxable !== 'boolean') return null;
  }
  return o as SaleTaxSnapshot;
}

/** 스냅샷으로 calculateBill 에 넣을 세금 프로필을 만든다 (이름 · 단수는 세금 몫에 쓰이지 않는다) */
export function presetFromSaleTaxSnapshot(s: SaleTaxSnapshot): TaxProfilePreset {
  return {
    id: s.presetId,
    country: s.country,
    name: s.presetId,
    description: '',
    priceMode: s.priceMode,
    rules: s.rules.map((r) => ({ ...r, nameI18n: { en: r.code } })),
    serviceCharge: s.serviceCharge ? { ...s.serviceCharge, labelI18n: { en: 'Service charge' } } : null,
    rounding: { unit: s.country === 'ID' ? 100 : 1, mode: 'DOWN', showLineOnReceipt: false },
  };
}

/** 반품 한 건이 돌려받는 세금 몫 (반품 기록에 저장) — roundingDelta = 반품액 − (상품 실금액 + 봉사료 + 별도세) */
export interface RefundTaxParts {
  taxAmount: number;
  serviceCharge: number;
  taxableSupply: number;
  taxFreeAmount: number;
  roundingDelta: number;
}

interface ReceiptTaxFields {
  taxAmount: number;
  serviceCharge: number;
  taxableSupply: number;
  taxFreeAmount: number;
  roundingDelta: number;
  totalAmount: number;
}

const KEYS = ['taxAmount', 'serviceCharge', 'taxableSupply', 'taxFreeAmount', 'roundingDelta'] as const;

const remainderOf = (receipt: ReceiptTaxFields, prior: RefundTaxParts): RefundTaxParts =>
  Object.fromEntries(KEYS.map((k) => [k, receipt[k] - prior[k]])) as unknown as RefundTaxParts;

/**
 * 반품 한 건의 세금 몫 (스냅샷이 있는 영수증).
 * - 마지막 반품(앞 반품 + 이번 반품 ≥ 영수증 합계)은 남은 몫 전부.
 * - 그 밖에는 반품 줄 실금액에 판매와 같은 계산을 다시 하고, 칸마다 영수증에 남은 몫(0 ~ 남은 값)을 넘지 않게 자른다.
 */
export function refundTaxParts(params: {
  snapshot: SaleTaxSnapshot;
  serviceType: OrderServiceType;
  /** 반품 줄: 실금액(전체 할인 배분 뒤 · 반품 수량 몫) · 과세 분류 · 포장 여부 */
  lines: { net: number; taxCategory: ProductTaxCategory; takeout: boolean }[];
  refundAmount: number;
  receipt: ReceiptTaxFields;
  /** 이 영수증에서 앞서 돌려준 몫의 합 */
  prior: RefundTaxParts;
  priorAmount: number;
}): RefundTaxParts {
  const { receipt, prior } = params;
  if (params.refundAmount <= 0) return { taxAmount: 0, serviceCharge: 0, taxableSupply: 0, taxFreeAmount: 0, roundingDelta: 0 };
  if (receipt.totalAmount <= 0 || params.priorAmount + params.refundAmount >= receipt.totalAmount) return remainderOf(receipt, prior);
  const s = params.snapshot;
  const bill = calculateBill(
    params.lines.map((l, i) => ({ lineId: `R${i}`, unitPrice: Math.max(0, Math.trunc(l.net)), qty: 1, taxCategory: l.taxCategory, takeout: l.takeout })),
    presetFromSaleTaxSnapshot(s),
    { serviceType: params.serviceType, krVatRoundingMode: s.krVatRoundingMode, takeoutServiceCharge: s.takeoutServiceCharge },
  );
  const left = remainderOf(receipt, prior);
  const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));
  const taxAmount = clamp(bill.taxAmount, left.taxAmount);
  const serviceCharge = clamp(bill.serviceCharge, left.serviceCharge);
  const goods = bill.netSubtotal;
  return {
    taxAmount,
    serviceCharge,
    taxableSupply: clamp(bill.taxableSupply, left.taxableSupply),
    taxFreeAmount: clamp(bill.taxFreeAmount, left.taxFreeAmount),
    // 반품액(quotePartialRefund)과 다시 계산한 몫의 차이는 단수 몫으로 남긴다
    roundingDelta: params.refundAmount - goods - serviceCharge - (s.priceMode === 'EXCLUSIVE' ? taxAmount : 0),
  };
}

/** 스냅샷이 없는 예전 영수증 · 예전 반품: 누적 반품 금액 비율로 나눈다 (마지막 반품은 남은 몫 — 칸별 합 = 원 판매) */
export function ratioRefundTaxParts(params: { receipt: ReceiptTaxFields; prior: RefundTaxParts; priorAmount: number; refundAmount: number }): RefundTaxParts {
  const { receipt, prior } = params;
  const cum = params.priorAmount + params.refundAmount;
  if (receipt.totalAmount <= 0 || cum >= receipt.totalAmount) return remainderOf(receipt, prior);
  const share = (whole: number) => Math.sign(whole) * Math.floor((Math.abs(whole) * cum) / receipt.totalAmount);
  return Object.fromEntries(KEYS.map((k) => [k, share(receipt[k]) - prior[k]])) as unknown as RefundTaxParts;
}
