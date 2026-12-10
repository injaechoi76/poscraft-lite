import { planRefundTenders, refundPointShare } from '@poscraft-lite/core';

/**
 * A3 수기 결제 반품 안내 (2026-12-10 사용자 결정 — 원본 POS: 수기 QRIS · 수기 카드는 계산대가 돌려줄 수 없으니 직원이 직접 돌려주고 기록만):
 * 반품 한 건을 결제 수단별 "직원이 할 일"로 나눈다. 금액은 허브 반품(domain refundReceipt)과 같은 규칙만 쓴다 —
 * 🔒 카드 취소 후 재결제(core planRefundTenders), 포인트 몫 반올림(core refundPointShare), 예전 카드 반품 기록이 있으면 현금 먼저.
 * 새로 계산하는 것은 "나머지(직접 돌려줄 몫) = 반품액 − 포인트 − 카드가 떠안은 몫 − 현금"뿐이다.
 */
export interface RefundStepsInput {
  country: string;
  /** 이번 반품 금액 (계산대 화면 견적 그대로) */
  refundAmount: number;
  receipt: { totalAmount: number; refundedAmount: number; usedPoints: number };
  roundingUnit: number;
  payments: { paymentId: string; tenderKind: string; amount: number; canceledRefundId?: string | null; cashReceiptNo?: string | null; approvalNo?: string | null }[];
  /** 카드 차액 영수증의 카드 결제 (취소 대상이 될 수 있다) */
  reapprovalPayments: RefundStepsInput['payments'];
  priorRefunds: { cashRefundAmount: number; cardCancelAmount?: number | null }[];
}

export interface RefundSteps {
  returnedPoints: number;
  cardCancels: { paymentId: string; amount: number; absorbed: number }[];
  reapprovals: { fromPaymentId: string; amount: number }[];
  cashRefund: number;
  /** 계산대가 돌려줄 수 없어 손님에게 직접 돌려줄 몫 (QRIS · 간편결제 · 계좌이체 · 예전 카드 등) */
  direct: number;
  directKinds: string[];
  /** 한국: 현금영수증이 붙은 현금을 돌려준다 → 단말기(또는 홈택스)에서 현금영수증 취소 */
  cashReceiptCancel: boolean;
  /** 카드 정보 없이 기록된 예전 반품이 있어 현금 먼저 규칙을 쓴다 */
  legacy: boolean;
}

export function refundSteps(i: RefundStepsInput): RefundSteps {
  const r = i.receipt;
  const share = (refunded: number) => refundPointShare({ usedPoints: r.usedPoints, refundedTotal: refunded, receiptTotal: r.totalAmount, roundingUnit: i.roundingUnit });
  const returnedPoints = share(r.refundedAmount + i.refundAmount) - share(r.refundedAmount);
  const cashPaid = i.payments.filter((p) => p.tenderKind === 'CASH').reduce((a, p) => a + p.amount, 0);
  const cashAvailable = Math.max(0, cashPaid - i.priorRefunds.reduce((a, x) => a + x.cashRefundAmount, 0));
  const liveCards = [...i.payments, ...i.reapprovalPayments].filter((p) => p.tenderKind === 'CARD' && !p.canceledRefundId);
  const legacy = liveCards.length > 0 && i.priorRefunds.some((x) => x.cardCancelAmount == null);
  const plan = legacy
    ? null
    : planRefundTenders({
        refundAmount: i.refundAmount,
        returnedPoints,
        cashAvailable,
        cards: liveCards.map((p) => ({ paymentId: p.paymentId, amount: p.amount })),
      });
  const cashRefund = plan ? plan.cashRefund : Math.min(cashAvailable, Math.max(0, i.refundAmount - returnedPoints));
  const absorbed = plan ? plan.cardCancels.reduce((a, c) => a + c.absorbed, 0) : 0;
  const direct = Math.max(0, i.refundAmount - returnedPoints - absorbed - cashRefund);
  const directKinds = direct > 0
    ? [...new Set(i.payments.filter((p) => !p.canceledRefundId && p.tenderKind !== 'CASH' && p.tenderKind !== 'POINT' && (legacy || p.tenderKind !== 'CARD')).map((p) => p.tenderKind))]
    : [];
  return {
    returnedPoints,
    cardCancels: plan?.cardCancels ?? [],
    reapprovals: plan?.reapprovals ?? [],
    cashRefund,
    direct,
    directKinds,
    cashReceiptCancel: i.country === 'KR' && cashRefund > 0 && i.payments.some((p) => p.tenderKind === 'CASH' && !!p.cashReceiptNo),
    legacy,
  };
}
