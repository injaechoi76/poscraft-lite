import { describe, expect, it } from 'vitest';
import {
  calculateBill,
  getCountryProfile,
  makeSaleTaxSnapshot,
  parseSaleTaxSnapshot,
  presetFromSaleTaxSnapshot,
  quotePartialRefund,
  ratioRefundTaxParts,
  refundTaxParts,
  type CalcLineInput,
  type RefundTaxParts,
  type SaleTaxSnapshot,
} from '../src/index.js';

/**
 * A2 반품 세금 다시 계산 (2026-12-10 사용자 결정 "세금 몫만 다시 계산" — 원본 POS R-153):
 * 반품 줄의 실금액(전체 할인 배분 뒤)에 판매와 같은 계산(calculateBill)을 다시 적용해 세금 · 봉사료 · 과세 공급가 · 면세 몫을 구한다.
 * 마지막 반품(영수증 전액에 닿는 반품)은 남은 몫을 전부 가져가 칸별 합 = 원 판매. 반품 금액 자체는 바꾸지 않는다.
 */
const preset = (country: 'KR' | 'ID', id?: string) => {
  const p = getCountryProfile(country);
  return p.taxPresets.find((x) => x.id === (id ?? p.defaultTaxPresetId))!;
};
const zero: RefundTaxParts = { taxAmount: 0, serviceCharge: 0, taxableSupply: 0, taxFreeAmount: 0, roundingDelta: 0 };
const add = (a: RefundTaxParts, b: RefundTaxParts): RefundTaxParts => ({
  taxAmount: a.taxAmount + b.taxAmount,
  serviceCharge: a.serviceCharge + b.serviceCharge,
  taxableSupply: a.taxableSupply + b.taxableSupply,
  taxFreeAmount: a.taxFreeAmount + b.taxFreeAmount,
  roundingDelta: a.roundingDelta + b.roundingDelta,
});

/** 판매 한 건을 계산하고, 반품을 여러 번 나눠 했을 때 칸별로 돌려준 몫을 모은다 */
function sellAndRefund(
  snap: SaleTaxSnapshot,
  lines: CalcLineInput[],
  serviceType: 'DINE_IN' | 'TAKEOUT',
  steps: { lineIds: string[]; amount?: number }[],
  orderDiscount?: { type: 'AMOUNT' | 'PERCENT'; value: number },
) {
  const p = presetFromSaleTaxSnapshot(snap);
  const bill = calculateBill(lines, p, {
    serviceType,
    orderDiscounts: orderDiscount ? [orderDiscount] : [],
    krVatRoundingMode: snap.krVatRoundingMode,
    takeoutServiceCharge: snap.takeoutServiceCharge,
  });
  const receipt = { ...bill, totalAmount: bill.total };
  let prior = zero;
  let priorAmount = 0;
  const parts: RefundTaxParts[] = [];
  const refundedQty: Record<string, number> = {};
  for (const s of steps) {
    // 반품 금액은 계산대 · 허브와 같은 quotePartialRefund (바꾸지 않는다)
    const amount =
      s.amount ??
      quotePartialRefund({
        receiptTotal: bill.total,
        alreadyRefundedTotal: priorAmount,
        lines: lines.map((l) => ({ lineId: l.lineId, totalQty: l.qty, refundedQty: refundedQty[l.lineId] ?? 0, lineNetAmount: bill.lineNetAmounts[l.lineId] ?? 0 })),
        selectedQtyByLine: Object.fromEntries(s.lineIds.map((id) => [id, lines.find((x) => x.lineId === id)!.qty])),
        rounding: p.rounding,
      });
    for (const id of s.lineIds) refundedQty[id] = lines.find((x) => x.lineId === id)!.qty;
    const r = refundTaxParts({
      snapshot: snap,
      serviceType,
      lines: s.lineIds.map((id) => {
        const l = lines.find((x) => x.lineId === id)!;
        return { net: bill.lineNetAmounts[id] ?? 0, taxCategory: l.taxCategory ?? (snap.country === 'ID' ? 'LOCAL_TAX' : 'TAXABLE'), takeout: !!l.takeout };
      }),
      refundAmount: amount,
      receipt,
      prior,
      priorAmount,
    });
    parts.push(r);
    prior = add(prior, r);
    priorAmount += amount;
  }
  return { bill, parts, sum: prior };
}

describe('반품 세금 다시 계산 — 한국 (VAT 10% 포함)', () => {
  const snap = makeSaleTaxSnapshot(preset('KR'), { krVatRoundingMode: 'FLOOR', takeoutServiceCharge: false });

  it('과세 + 면세 영수증에서 면세 상품만 반품하면 부가세 몫은 0 (합계 비율로 깎지 않는다)', () => {
    const lines: CalcLineInput[] = [
      { lineId: 'A', unitPrice: 11_000, qty: 1, taxCategory: 'TAXABLE' },
      { lineId: 'B', unitPrice: 11_000, qty: 1, taxCategory: 'EXEMPT' },
    ];
    const { bill, parts } = sellAndRefund(snap, lines, 'DINE_IN', [{ lineIds: ['B'], amount: 11_000 }]);
    expect(bill.taxAmount).toBe(1_000);
    expect(parts[0]).toEqual({ taxAmount: 0, serviceCharge: 0, taxableSupply: 0, taxFreeAmount: 11_000, roundingDelta: 0 });
  });

  it('과세 상품을 3번 나눠 반품하면 칸별 합 = 원 판매 (마지막 반품이 남은 몫)', () => {
    const lines: CalcLineInput[] = [
      { lineId: 'A', unitPrice: 3_333, qty: 1 },
      { lineId: 'B', unitPrice: 3_333, qty: 1 },
      { lineId: 'C', unitPrice: 3_334, qty: 1, taxCategory: 'EXEMPT' },
    ];
    const { bill, sum, parts } = sellAndRefund(snap, lines, 'DINE_IN', [
      { lineIds: ['A'], amount: 3_333 },
      { lineIds: ['B'], amount: 3_333 },
      { lineIds: ['C'], amount: 3_334 },
    ]);
    expect(parts[0]!.taxAmount).toBe(Math.floor((3_333 * 1000) / 11_000));
    expect(sum).toEqual({ taxAmount: bill.taxAmount, serviceCharge: bill.serviceCharge, taxableSupply: bill.taxableSupply, taxFreeAmount: bill.taxFreeAmount, roundingDelta: bill.roundingDelta });
  });

  it('전체 할인이 있으면 할인 배분 뒤 실금액으로 계산한다', () => {
    const lines: CalcLineInput[] = [
      { lineId: 'A', unitPrice: 20_000, qty: 1 },
      { lineId: 'B', unitPrice: 10_000, qty: 1, taxCategory: 'EXEMPT' },
    ];
    const { bill, parts, sum } = sellAndRefund(snap, lines, 'DINE_IN', [{ lineIds: ['A'], amount: 18_000 }, { lineIds: ['B'], amount: 9_000 }], { type: 'PERCENT', value: 1000 });
    expect(bill.lineNetAmounts.A).toBe(18_000);
    expect(parts[0]!.taxAmount).toBe(Math.floor((18_000 * 1000) / 11_000));
    expect(parts[0]!.taxFreeAmount).toBe(0);
    expect(sum.taxAmount).toBe(bill.taxAmount);
  });
});

describe('반품 세금 다시 계산 — 인도네시아 (PBJT 10% 별도 · 봉사료 5%)', () => {
  const p = preset('ID', 'ID_PBJT10_SC5_EXCL');
  const snap = makeSaleTaxSnapshot(p, { krVatRoundingMode: 'FLOOR', takeoutServiceCharge: false });

  it('테이블 주문 안의 포장 품목을 반품하면 봉사료 몫은 0 (포장 품목은 봉사료가 없었다)', () => {
    const lines: CalcLineInput[] = [
      { lineId: 'A', unitPrice: 50_000, qty: 1 },
      { lineId: 'T', unitPrice: 30_000, qty: 1, takeout: true },
    ];
    const { bill, parts } = sellAndRefund(snap, lines, 'DINE_IN', [{ lineIds: ['T'], amount: 33_000 }]);
    expect(bill.serviceCharge).toBe(2_500);
    expect(parts[0]!.serviceCharge).toBe(0);
    expect(parts[0]!.taxAmount).toBe(3_000);
    expect(parts[0]!.taxableSupply).toBe(30_000);
  });

  it('지방세(PBJT)만 있는 영수증을 3번 나눠 반품하면 칸별 합 = 원 판매 · 반품 금액은 quotePartialRefund 그대로', () => {
    const lines: CalcLineInput[] = [
      { lineId: 'A', unitPrice: 27_000, qty: 1 },
      { lineId: 'B', unitPrice: 31_500, qty: 1 },
      { lineId: 'C', unitPrice: 18_200, qty: 1 },
    ];
    const { bill, sum, parts } = sellAndRefund(snap, lines, 'DINE_IN', [{ lineIds: ['A'] }, { lineIds: ['B'] }, { lineIds: ['C'] }]);
    // 첫 반품: 27,000 에 판매와 같은 계산 — 봉사료 5% · PBJT 10%
    expect(parts[0]!.serviceCharge).toBe(1_350);
    expect(parts[0]!.taxAmount).toBe(Math.floor((27_000 + 1_350) * 0.1));
    expect(sum).toEqual({ taxAmount: bill.taxAmount, serviceCharge: bill.serviceCharge, taxableSupply: bill.taxableSupply, taxFreeAmount: bill.taxFreeAmount, roundingDelta: bill.roundingDelta });
  });

  it('포장(TAKEOUT) 영수증은 봉사료가 없다 · 마지막 반품이 남은 몫을 가져가 합계가 맞는다', () => {
    const lines: CalcLineInput[] = [
      { lineId: 'A', unitPrice: 27_000, qty: 1 },
      { lineId: 'B', unitPrice: 31_500, qty: 1 },
    ];
    const bill = calculateBill(lines, presetFromSaleTaxSnapshot(snap), { serviceType: 'TAKEOUT' });
    const first = 29_700;
    const { sum, parts } = sellAndRefund(snap, lines, 'TAKEOUT', [
      { lineIds: ['A'], amount: first },
      { lineIds: ['B'], amount: bill.total - first },
    ]);
    expect(parts[0]!.serviceCharge).toBe(0);
    expect(parts[0]!.taxAmount).toBe(2_700);
    expect(sum).toEqual({ taxAmount: bill.taxAmount, serviceCharge: 0, taxableSupply: bill.taxableSupply, taxFreeAmount: bill.taxFreeAmount, roundingDelta: bill.roundingDelta });
  });
});

describe('세금 스냅샷 · 예전 영수증', () => {
  it('스냅샷이 이상하면(모르는 분류 · 세율 범위 밖 · 중복) 믿지 않는다 — 원본 BUG-0169 규칙', () => {
    const good = makeSaleTaxSnapshot(preset('KR'), { krVatRoundingMode: 'FLOOR', takeoutServiceCharge: false });
    expect(parseSaleTaxSnapshot(JSON.stringify(good))).toEqual(good);
    expect(parseSaleTaxSnapshot(null)).toBeNull();
    expect(parseSaleTaxSnapshot('not json')).toBeNull();
    expect(parseSaleTaxSnapshot(JSON.stringify({ ...good, rules: [{ ...good.rules[0], rateBp: 20_000 }] }))).toBeNull();
    expect(parseSaleTaxSnapshot(JSON.stringify({ ...good, rules: [{ ...good.rules[0], appliesTo: 'FOOD' }] }))).toBeNull();
    expect(parseSaleTaxSnapshot(JSON.stringify({ ...good, rules: [good.rules[0], good.rules[0]] }))).toBeNull();
    expect(parseSaleTaxSnapshot(JSON.stringify({ ...good, priceMode: 'MIXED' }))).toBeNull();
  });

  it('스냅샷이 없는 예전 영수증은 지금처럼 누적 비율로 나누고, 칸별 합 = 원 판매', () => {
    const receipt = { taxAmount: 909, serviceCharge: 0, taxableSupply: 9_091, taxFreeAmount: 0, roundingDelta: 0, totalAmount: 10_000 };
    const a = ratioRefundTaxParts({ receipt, prior: zero, priorAmount: 0, refundAmount: 3_333 });
    const b = ratioRefundTaxParts({ receipt, prior: a, priorAmount: 3_333, refundAmount: 3_333 });
    const c = ratioRefundTaxParts({ receipt, prior: add(a, b), priorAmount: 6_666, refundAmount: 3_334 });
    expect(a.taxAmount).toBe(Math.floor((909 * 3_333) / 10_000));
    const s = add(add(a, b), c);
    expect(s).toEqual({ taxAmount: 909, serviceCharge: 0, taxableSupply: 9_091, taxFreeAmount: 0, roundingDelta: 0 });
  });
});
