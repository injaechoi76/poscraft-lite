import { describe, expect, it } from 'vitest';
import { refundSteps, type RefundStepsInput } from '../src/renderer/refund-steps.js';

/**
 * A3 수기 결제 반품 안내 (2026-12-10 사용자 결정): 반품 단계 창이 결제 수단별로 직원이 할 일을 보인다.
 * 금액은 허브와 같은 규칙(core planRefundTenders · refundPointShare)으로만 나누고, 새로 계산하지 않는다.
 */
const pay = (paymentId: string, tenderKind: string, amount: number, extra: Partial<RefundStepsInput['payments'][number]> = {}) => ({
  paymentId,
  tenderKind,
  amount,
  canceledRefundId: null,
  cashReceiptNo: null,
  approvalNo: null,
  ...extra,
});

describe.each([
  ['KR', 1],
  ['ID', 100],
] as const)('반품 단계 — %s', (country, unit) => {
  const base = (payments: RefundStepsInput['payments'], refundAmount: number, total: number): RefundStepsInput => ({
    country,
    refundAmount,
    receipt: { totalAmount: total, refundedAmount: 0, usedPoints: 0 },
    roundingUnit: unit,
    payments,
    reapprovalPayments: [],
    priorRefunds: [],
  });

  it('현금만: 현금 돌려주기만', () => {
    const s = refundSteps(base([pay('P1', 'CASH', 30_000)], 10_000, 30_000));
    expect(s.cashRefund).toBe(10_000);
    expect(s.direct).toBe(0);
    expect(s.cardCancels).toEqual([]);
    expect(s.cashReceiptCancel).toBe(false);
  });

  it('QRIS · 간편결제 · 계좌이체 몫은 손님에게 직접 돌려준다 (현금이 먼저)', () => {
    const s = refundSteps(base([pay('P1', 'CASH', 5_000), pay('P2', country === 'ID' ? 'QR' : 'EASYPAY', 25_000)], 12_000, 30_000));
    expect(s.cashRefund).toBe(5_000);
    expect(s.direct).toBe(7_000);
    expect(s.directKinds).toEqual([country === 'ID' ? 'QR' : 'EASYPAY']);
  });

  it('카드가 있으면 🔒 카드 취소 후 재결제 — 직접 돌려줄 몫은 남지 않는다', () => {
    const s = refundSteps(base([pay('P1', 'CASH', 10_000), pay('P2', 'CARD', 20_000, { approvalNo: '30001234' })], 8_000, 30_000));
    expect(s.cardCancels.map((c) => [c.paymentId, c.absorbed])).toEqual([['P2', 8_000]]);
    expect(s.reapprovals).toEqual([{ fromPaymentId: 'P2', amount: 12_000 }]);
    expect(s.cashRefund).toBe(0);
    expect(s.direct).toBe(0);
  });

  it('한국 현금영수증이 붙은 현금을 돌려주면 단말기에서 현금영수증 취소를 안내한다', () => {
    const s = refundSteps(base([pay('P1', 'CASH', 30_000, { cashReceiptNo: 'CR-123' })], 10_000, 30_000));
    expect(s.cashReceiptCancel).toBe(country === 'KR');
  });

  it('포인트로 낸 몫은 포인트로 돌려준다 (돈 몫은 단수 단위로 반올림 — refundPointShare)', () => {
    const input = base([pay('P1', 'CASH', 27_000)], 10_000, 30_000);
    input.receipt.usedPoints = 3_000;
    const s = refundSteps(input);
    expect(s.returnedPoints + s.cashRefund + s.direct).toBe(10_000);
    expect(s.cashRefund % unit).toBe(0);
  });
});
