import { useEffect, useMemo, useRef, useState } from 'react';
import { formatReceiptText, getCountryProfile, quotePartialRefund, receiptStoreInfo, receiptTenderLabel, tableDisplayName, type TaxProfilePreset, type UiLang } from '@poscraft-lite/core';
import { posApi, storeBaseLang, type ReceiptDetailDto, type ReceiptDto, type StoreSettingsDto } from './api';
import { t } from './i18n';
import { RemoteApprovalModal } from './RemoteApprovalModal';
import { refundSteps } from './refund-steps';

interface Props {
  lang: UiLang;
  settings: StoreSettingsDto;
  taxPreset: TaxProfilePreset;
  initialReceipt: ReceiptDetailDto | null;
  canRefund?: boolean;
  cashierName?: string;
  onDataChanged: () => void;
}

export function ReceiptsRefundView({
  lang,
  settings,
  taxPreset,
  initialReceipt,
  canRefund = true,
  cashierName,
  onDataChanged,
}: Props) {
  const profile = getCountryProfile(settings.country);
  // 서버에 저장되어 다른 기기에서 보이는 문구(반품 사유 · 승인 요청)는 매장 기준 언어로 쓴다
  const baseLang = storeBaseLang(settings.country);
  const requesterName = cashierName ?? t('refund.defaultCashier', baseLang);
  const [receipts, setReceipts] = useState<ReceiptDto[]>([]);
  const [selected, setSelected] = useState<ReceiptDetailDto | null>(initialReceipt);
  const [refundQtyMap, setRefundQtyMap] = useState<Record<string, number>>({});
  const [refundReason, setRefundReason] = useState(() => t('refund.defaultReason', baseLang));
  const [message, setMessage] = useState<string | null>(null);
  const [pendingRefundApproval, setPendingRefundApproval] = useState<{
    fullRefund: boolean;
    amount: number;
    reapprovalNos?: string[];
  } | null>(null);
  /** 카드가 걸린 반품: 단말기에서 카드 취소 · 다시 결제를 마칠 때까지 보여 주는 순서와 새 승인번호 */
  const [cardStep, setCardStep] = useState<{ fullRefund: boolean; reapprovalNos: string[] } | null>(null);
  /**
   * 반품 요청 번호: 같은 반품(같은 영수증 · 같은 수량)을 다시 보내면(두 번 눌림 · 응답을 못 받고 다시 누름) 허브가 새로 반품하지 않는다.
   * 영수증이나 수량을 바꾸면, 반품이 끝나면 새 번호를 쓴다. 요청 중에는 반품 버튼을 잠근다.
   */
  const refundRequestIdRef = useRef<string | null>(null);
  const refundingRef = useRef(false);
  const [refunding, setRefunding] = useState(false);
  useEffect(() => {
    refundRequestIdRef.current = null;
  }, [selected?.receipt.receiptId, refundQtyMap]);
  // 다른 영수증을 고르면 열려 있던 반품 단계 창 · 현금영수증 입력을 닫는다 (영수증마다 다르다)
  useEffect(() => {
    setCardStep(null);
    setCrForm(null);
  }, [selected?.receipt.receiptId]);
  /** 한국 현금영수증 사후 기록: 결제 뒤 단말기에서 발급한 구분 + 승인번호 (계산대는 번호를 만들지 않는다 — 2026-12-10) */
  const [crForm, setCrForm] = useState<{ paymentId: string; type: 'INCOME' | 'EXPENSE'; no: string } | null>(null);
  const [crSaving, setCrSaving] = useState(false);
  const saveCashReceipt = async () => {
    if (!selected || !crForm || crSaving) return;
    setCrSaving(true);
    try {
      const updated = await posApi.recordCashReceipt(selected.receipt.receiptId, crForm.paymentId, crForm.type, crForm.no);
      setSelected(updated);
      setCrForm(null);
      setMessage(t('refund.cr.saved', lang));
    } catch (e) {
      setMessage(t('common.errorPrefix', lang, { msg: (e as Error).message }));
    } finally {
      setCrSaving(false);
    }
  };

  const loadList = async () => {
    const rows = await posApi.listReceipts();
    setReceipts(rows);
    if (!selected && rows[0]) {
      const d = await posApi.getReceiptDetail(rows[0].receiptId);
      setSelected(d);
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    if (selected) {
      const nextMap: Record<string, number> = {};
      for (const l of selected.lines) {
        nextMap[l.lineId] = 0;
      }
      setRefundQtyMap(nextMap);
    }
    setCardStep(null);
  }, [selected?.receipt.receiptId, selected?.receipt.refundedAmount]);

  const quotedPartial = useMemo(() => {
    if (!selected) return 0;
    return quotePartialRefund({
      receiptTotal: selected.receipt.totalAmount,
      alreadyRefundedTotal: selected.receipt.refundedAmount,
      lines: selected.lines.map((l) => ({
        lineId: l.lineId,
        totalQty: l.qty,
        refundedQty: l.refundedQty,
        lineNetAmount: l.lineNetAmount,
      })),
      selectedQtyByLine: refundQtyMap,
      rounding: taxPreset.rounding,
    });
  }, [selected, refundQtyMap, taxPreset.rounding]);

  /**
   * 반품 단계 (결제 수단별 할 일): 🔒 허브와 같은 규칙(core planRefundTenders — 카드가 있으면 늘 카드를 통째로 취소하고 차액을 다시 결제,
   * refundPointShare — 포인트 몫) + A3 (2026-12-10): 카드가 없어도 현금 · 직접 돌려줄 몫 · 현금영수증 취소를 보인다. 금액 계산은 바꾸지 않는다.
   */
  const stepsFor = (fullRefund: boolean) => {
    if (!selected) return null;
    const r = selected.receipt;
    const refundAmt = fullRefund ? Math.max(0, r.totalAmount - r.refundedAmount) : quotedPartial;
    return refundSteps({
      country: settings.country,
      refundAmount: refundAmt,
      receipt: r,
      roundingUnit: taxPreset.rounding.unit,
      payments: selected.payments,
      reapprovalPayments: selected.reapprovalPayments ?? [],
      priorRefunds: selected.refunds,
    });
  };
  const cardPlan = cardStep ? stepsFor(cardStep.fullRefund) : null;
  const approvalNoOf = (paymentId: string) =>
    [...(selected?.payments ?? []), ...(selected?.reapprovalPayments ?? [])].find((p) => p.paymentId === paymentId)?.approvalNo ?? '-';

  const receiptPreviewText = useMemo(() => {
    if (!selected) return '';
    const r = selected.receipt;
    return formatReceiptText({
      country: settings.country,
      currency: settings.currency,
      storeName: settings.storeName,
      // 실제 인쇄와 같은 규칙 — 샘플 매장 견본 값(가짜 사업자번호 등)은 보이지 않는다
      ...receiptStoreInfo(settings),
      footerText: settings.receiptFooterText,
      receiptNo: r.receiptNo,
      saleDate: r.saleDate,
      cashierName: r.cashierName,
      isTest: r.isTest,
      callNo: r.callNo,
      tableLabel: r.tableLabel,
      reapprovalOfReceiptNo: selected.originReceiptNo ?? null,
      items: selected.lines.map((l) => ({
        name: l.productName,
        qty: l.qty,
        amount: l.lineNetAmount || (l.unitPrice + l.optionExtraPrice) * l.qty,
        optionsSummary: l.optionsSummary,
      })),
      bill: {
        grossSubtotal: r.grossSubtotal,
        discountTotal: r.discountTotal,
        netSubtotal: r.grossSubtotal - r.discountTotal,
        serviceCharge: r.serviceCharge,
        taxableSupply: r.taxableSupply,
        taxFreeAmount: r.taxFreeAmount,
        taxAmount: r.taxAmount,
        taxLines: [],
        roundingDelta: r.roundingDelta,
        total: r.totalAmount,
        lineNetAmounts: {},
      },
      // 결제 줄 이름은 결제 종류로 만들고, 인쇄되는 영수증과 같게 매장 기본 언어로 보여 준다
      lang: baseLang,
      tenders: selected.payments.map((p) => ({
        tenderKind: p.tenderKind,
        providerCode: p.providerCode,
        amount: p.amount,
        approvalNo: p.approvalNo,
        cashReceived: p.cashReceived,
        cashChange: p.cashChange,
        canceled: !!p.canceledRefundId,
      })),
      memberSummary:
        r.memberId && settings.memberEnabled
          ? { maskedName: r.memberId, earnedPoints: r.earnedPoints, remainingPoints: r.earnedPoints }
          : null,
    });
  }, [selected, settings, baseLang]);

  /** 반품 버튼: 결제 수단별 할 일(카드 취소 → 다시 결제 → 승인번호 · 현금 · 직접 돌려주기 · 현금영수증 취소)을 먼저 보여 준다 */
  const startRefund = (fullRefund: boolean) => {
    const s = stepsFor(fullRefund);
    if (!s) return;
    setCardStep({ fullRefund, reapprovalNos: s.reapprovals.map(() => '') });
  };

  const executeRefund = async (fullRefund: boolean, approvedByLabel?: string, approvalId?: string, reapprovalNos?: string[]) => {
    if (!selected) return;
    const refundAmt = fullRefund
      ? Math.max(0, selected.receipt.totalAmount - selected.receipt.refundedAmount)
      : quotedPartial;
    if (!canRefund && !approvedByLabel) {
      setPendingRefundApproval({ fullRefund, amount: refundAmt, reapprovalNos });
      return;
    }
    if (refundingRef.current) return;
    refundingRef.current = true;
    setRefunding(true);
    refundRequestIdRef.current ??= `rfd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      const reasonWithApproval = approvedByLabel
        ? `${refundReason} ${t('refund.approvedTag', baseLang, { by: approvedByLabel })}`
        : refundReason;
      const updated = await posApi.refundReceipt(
        selected.receipt.receiptId,
        reasonWithApproval,
        fullRefund ? undefined : refundQtyMap,
        approvalId,
        reapprovalNos?.map((no) => ({ approvalNo: no.trim() || null })),
        refundRequestIdRef.current,
      );
      refundRequestIdRef.current = null;
      setCardStep(null);
      setSelected(updated);
      await loadList();
      onDataChanged();
      const done = t(fullRefund ? 'refund.doneFull' : 'refund.donePartial', lang);
      // 카드 차액 영수증을 만들었으면 손님에게 줄 영수증을 바로 인쇄한다 (실패는 그대로 알린다)
      const reapprovalId = updated.refunds[0]?.reapprovalReceiptId;
      if (reapprovalId) {
        const made = (updated.reapprovalReceipts ?? []).find((x) => x.receiptId === reapprovalId);
        const madeText = t('refund.reapprovalMade', lang, { no: String(made?.receiptNo ?? '').padStart(4, '0') });
        try {
          const res = await posApi.printReceipt(reapprovalId, false);
          setMessage(
            `${done} ${madeText} ${
              res.ok
                ? t('refund.printSent', lang, { mode: res.mode, target: res.target ?? '' })
                : t('refund.printError', lang, { msg: res.error ?? t('refund.checkConnection', lang) })
            }`,
          );
        } catch (e) {
          setMessage(`${done} ${madeText} ⚠️ ${(e as Error).message}`);
        }
        return;
      }
      setMessage(done);
    } catch (e) {
      setMessage(t('common.errorPrefix', lang, { msg: (e as Error).message }));
    } finally {
      refundingRef.current = false;
      setRefunding(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 grid grid-cols-12 grid-rows-[minmax(0,1fr)] gap-5 p-6 overflow-hidden">
      {/* 영수증 목록 */}
      <div className="col-span-5 min-h-0 rounded-2xl bg-slate-900 border border-slate-800 p-5 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-extrabold">{t('refund.listTitle', lang, { count: receipts.length })}</h2>
          <button
            type="button"
            onClick={() => void loadList()}
            className="px-3 py-1 rounded-lg bg-slate-800 text-xs font-semibold"
          >
            {t('refund.refresh', lang)}
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto space-y-2">
          {receipts.length === 0 && <div className="text-xs text-slate-500 py-10 text-center">{t('refund.empty', lang)}</div>}
          {receipts.map((r) => {
            const active = selected?.receipt.receiptId === r.receiptId;
            return (
              <button
                key={r.receiptId}
                type="button"
                onClick={async () => setSelected(await posApi.getReceiptDetail(r.receiptId))}
                className={`w-full text-left p-3.5 rounded-xl border transition ${
                  active ? 'bg-slate-800 border-emerald-500' : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold">
                    #{String(r.receiptNo).padStart(4, '0')}{' '}
                    {r.callNo ? `· ${t('refund.callNo', lang, { no: r.callNo })}` : r.tableLabel ? `· ${tableDisplayName(r.tableLabel, lang)}` : ''}
                    {r.originReceiptId && (
                      <span className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 font-bold">
                        {t('refund.reapprovalBadge', lang, {
                          no: String(receipts.find((x) => x.receiptId === r.originReceiptId)?.receiptNo ?? '').padStart(4, '0'),
                        })}
                      </span>
                    )}
                  </span>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${
                      r.status === 'PAID'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : r.status === 'PARTIAL_REFUNDED'
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-rose-500/20 text-rose-300'
                    }`}
                  >
                    {t(r.status === 'PAID' ? 'refund.statusPaid' : r.status === 'PARTIAL_REFUNDED' ? 'refund.statusPartial' : 'refund.statusRefunded', lang)}
                  </span>
                </div>
                <div className="flex justify-between items-center mt-1.5 text-xs text-slate-400">
                  <span>{new Date(r.paidAt).toLocaleTimeString()}</span>
                  <span className="text-sm font-extrabold text-slate-100">
                    {profile.currencySymbol} {r.totalAmount.toLocaleString()}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 영수증 인쇄 미리보기 및 전액·부분 반품 처리 */}
      <div className="col-span-7 min-h-0 rounded-2xl bg-slate-900 border border-slate-800 p-5 flex flex-col justify-between overflow-y-auto space-y-4">
        {!selected ? (
          <div className="text-sm text-slate-500 text-center py-20">{t('refund.selectHint', lang)}</div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-bold">{t('refund.previewTitle', lang)}</h3>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await posApi.printReceipt(selected.receipt.receiptId, false);
                        setMessage(
                          res.ok
                            ? t('refund.printSent', lang, { mode: res.mode, target: res.target ?? '' })
                            : t('refund.printError', lang, { msg: res.error ?? t('refund.checkConnection', lang) }),
                        );
                      } catch (e) {
                        setMessage(`⚠️ ${(e as Error).message}`);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-[11px] font-extrabold text-emerald-300 hover:bg-emerald-500/30"
                  >
                    {t('refund.reprint', lang)}
                  </button>
                </div>
                <pre className="rounded-xl bg-slate-950 border border-slate-800 p-4 text-[11px] font-mono leading-relaxed text-slate-200 whitespace-pre-wrap overflow-x-auto">
                  {receiptPreviewText}
                </pre>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-bold">{t('refund.processTitle', lang)}</h3>
                <div className={`text-xs text-slate-400 ${selected.receipt.originReceiptId ? 'hidden' : ''}`}>
                  {t('refund.accumulated', lang, {
                    refunded: `${profile.currencySymbol} ${selected.receipt.refundedAmount.toLocaleString()}`,
                    remaining: `${profile.currencySymbol} ${(selected.receipt.totalAmount - selected.receipt.refundedAmount).toLocaleString()}`,
                  })}
                </div>

                <div className="space-y-2 max-h-52 overflow-y-auto">
                  {selected.lines.map((l) => {
                    const avail = Math.max(0, l.qty - l.refundedQty);
                    const pick = refundQtyMap[l.lineId] ?? 0;
                    return (
                      <div key={l.lineId} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs flex items-center justify-between">
                        <div>
                          <div className="font-semibold">{l.productName}</div>
                          <div className="text-slate-400">
                            {t('refund.lineRemain', lang, { avail, total: l.qty })}
                          </div>
                        </div>
                        {avail > 0 && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setRefundQtyMap((m) => ({ ...m, [l.lineId]: Math.max(0, pick - 1) }))}
                              className="h-10 w-10 rounded-lg bg-slate-800 text-lg font-bold"
                            >
                              -
                            </button>
                            <span className="w-5 text-center font-bold">{pick}</span>
                            <button
                              type="button"
                              onClick={() => setRefundQtyMap((m) => ({ ...m, [l.lineId]: Math.min(avail, pick + 1) }))}
                              className="h-10 w-10 rounded-lg bg-slate-800 text-lg font-bold"
                            >
                              +
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <input
                  type="text"
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  placeholder={t('refund.reasonPh', lang)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs"
                />

                {selected.receipt.originReceiptId && (
                  <div className="p-2.5 rounded-lg bg-sky-500/15 border border-sky-500/30 text-[11px] text-sky-200 font-semibold">
                    {t('refund.reapprovalNotice', lang, { no: String(selected.originReceiptNo ?? '').padStart(4, '0') })}
                  </div>
                )}

                {settings.country === 'KR' &&
                  selected.receipt.status !== 'REFUNDED' &&
                  selected.payments
                    .filter((p) => p.tenderKind === 'CASH' && !p.cashReceiptNo && !p.canceledRefundId)
                    .map((p) =>
                      crForm?.paymentId === p.paymentId ? (
                        <div key={p.paymentId} className="p-3 rounded-xl bg-slate-950 border border-emerald-500/40 space-y-2 text-xs">
                          <div className="font-extrabold text-emerald-300">
                            {t('refund.cr.title', lang, { amount: `${profile.currencySymbol} ${p.amount.toLocaleString()}` })}
                          </div>
                          <div className="text-slate-400">{t('refund.cr.hint', lang)}</div>
                          <div className="flex gap-2">
                            {(['INCOME', 'EXPENSE'] as const).map((ty) => (
                              <button
                                key={ty}
                                type="button"
                                onClick={() => setCrForm((f) => (f ? { ...f, type: ty } : f))}
                                className={`flex-1 py-1.5 rounded-lg font-bold ${crForm.type === ty ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}
                              >
                                {t(ty === 'INCOME' ? 'refund.cr.income' : 'refund.cr.expense', lang)}
                              </button>
                            ))}
                          </div>
                          <input
                            type="text"
                            value={crForm.no}
                            maxLength={40}
                            onChange={(e) => setCrForm((f) => (f ? { ...f, no: e.target.value } : f))}
                            placeholder={t('refund.cr.noPh', lang)}
                            className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono"
                          />
                          <div className="flex gap-2">
                            <button type="button" onClick={() => setCrForm(null)} className="flex-1 py-2 rounded-lg bg-slate-800 font-bold">
                              {t('common.cancel', lang)}
                            </button>
                            <button
                              type="button"
                              disabled={crSaving || !crForm.no.trim()}
                              onClick={() => void saveCashReceipt()}
                              className="flex-[2] py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-extrabold"
                            >
                              {t('refund.cr.save', lang)}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          key={p.paymentId}
                          type="button"
                          onClick={() => setCrForm({ paymentId: p.paymentId, type: 'INCOME', no: '' })}
                          className="w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-300 font-bold text-xs"
                        >
                          {t('refund.cr.open', lang, { amount: `${profile.currencySymbol} ${p.amount.toLocaleString()}` })}
                        </button>
                      ),
                    )}

                {selected.receipt.freeSaleReason && (
                  <div className="p-2.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-[11px] text-amber-200 font-semibold">
                    {t('refund.freeSaleLine', lang, { reason: selected.receipt.freeSaleReason, by: selected.receipt.freeSaleApprovedBy ?? '' })}
                  </div>
                )}

                {cardStep && cardPlan && (
                  <div className="p-3 rounded-xl bg-slate-950 border border-amber-500/50 space-y-2 text-xs">
                    <div className="font-extrabold text-amber-300">
                      {t(cardPlan.cardCancels.length > 0 ? 'refund.cardPlanTitle' : 'refund.stepsTitle', lang)}
                    </div>
                    {cardPlan.cardCancels.map((c) => (
                      <div key={c.paymentId} className="text-slate-200">
                        {t('refund.cardCancelStep', lang, { amount: `${profile.currencySymbol} ${c.amount.toLocaleString()}`, no: approvalNoOf(c.paymentId) })}
                      </div>
                    ))}
                    {cardPlan.reapprovals.map((ra, i) => (
                      <div key={ra.fromPaymentId} className="space-y-1">
                        <div className="text-slate-200">
                          {t('refund.cardReapproveStep', lang, { amount: `${profile.currencySymbol} ${ra.amount.toLocaleString()}` })}
                        </div>
                        <input
                          type="text"
                          value={cardStep.reapprovalNos[i] ?? ''}
                          onChange={(e) =>
                            setCardStep((cs) => (cs ? { ...cs, reapprovalNos: cs.reapprovalNos.map((v, j) => (j === i ? e.target.value : v)) } : cs))
                          }
                          placeholder={t('refund.newApprovalPh', lang)}
                          className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs"
                        />
                      </div>
                    ))}
                    {cardPlan.cashRefund > 0 && (
                      <div className="text-slate-200">
                        {t('refund.cashRefundStep', lang, { amount: `${profile.currencySymbol} ${cardPlan.cashRefund.toLocaleString()}` })}
                      </div>
                    )}
                    {cardPlan.cashReceiptCancel && <div className="text-amber-200">{t('refund.cashReceiptCancelStep', lang)}</div>}
                    {cardPlan.direct > 0 && (
                      <div className="text-amber-200">
                        {t('refund.directStep', lang, {
                          amount: `${profile.currencySymbol} ${cardPlan.direct.toLocaleString()}`,
                          kinds: cardPlan.directKinds.map((k) => receiptTenderLabel({ tenderKind: k }, lang)).join(' · '),
                        })}
                      </div>
                    )}
                    {cardPlan.returnedPoints > 0 && (
                      <div className="text-slate-400">{t('refund.pointStep', lang, { points: cardPlan.returnedPoints.toLocaleString() })}</div>
                    )}
                    <div className="flex gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setCardStep(null)}
                        className="flex-1 py-2 rounded-lg bg-slate-800 font-bold"
                      >
                        {t('common.cancel', lang)}
                      </button>
                      <button
                        type="button"
                        disabled={refunding}
                        onClick={() => void executeRefund(cardStep.fullRefund, undefined, undefined, cardStep.reapprovalNos)}
                        className="flex-[2] py-2 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-extrabold"
                      >
                        {t(cardPlan.cardCancels.length > 0 ? 'refund.cardPlanConfirm' : 'refund.stepsConfirm', lang)}
                      </button>
                    </div>
                  </div>
                )}

                {/* 돌려줄 금액이 남은 영수증만 반품 버튼 · 권한 안내를 보인다 (0원 무료 영수증 · 전액 반품은 반품할 것이 없다 — 승인 요청도 만들지 않는다) */}
                {selected.receipt.status !== 'REFUNDED' &&
                  !selected.receipt.originReceiptId &&
                  !cardStep &&
                  selected.receipt.totalAmount - selected.receipt.refundedAmount > 0 && (
                  <div className="space-y-2 pt-2">
                    {!canRefund && (
                      <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-[11px] text-amber-200 font-semibold">
                        {t('refund.noPermNotice', lang)
                          .split('**')
                          .map((part, i) => (i % 2 === 1 ? <b key={i}>{part}</b> : part))}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={quotedPartial <= 0 || refunding}
                      onClick={() => startRefund(false)}
                      className="w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-extrabold text-xs"
                    >
                      {t('refund.partialBtn', lang, { amount: `${profile.currencySymbol} ${quotedPartial.toLocaleString()}` })}
                    </button>
                    <button
                      type="button"
                      disabled={refunding}
                      onClick={() => startRefund(true)}
                      className="w-full py-2.5 rounded-xl bg-rose-500 hover:bg-rose-400 disabled:opacity-40 text-white font-extrabold text-xs"
                    >
                      {t('refund.fullBtn', lang, {
                        amount: `${profile.currencySymbol} ${(selected.receipt.totalAmount - selected.receipt.refundedAmount).toLocaleString()}`,
                      })}
                    </button>
                  </div>
                )}

                {message && <div className="p-2.5 rounded-lg bg-slate-800 text-xs text-emerald-300 font-semibold">{message}</div>}
              </div>
            </div>
          </>
        )}
      </div>

      {pendingRefundApproval && selected && (
        <RemoteApprovalModal
          lang={lang}
          baseLang={baseLang}
          kind="REFUND"
          requiredPerm="RCPT_REFUND"
          title={t('refund.approvalTitle', baseLang, {
            no: String(selected.receipt.receiptNo).padStart(4, '0'),
            kind: t(pendingRefundApproval.fullRefund ? 'refund.kindFull' : 'refund.kindPartial', baseLang),
          })}
          detail={t('refund.approvalDetail', baseLang, {
            reason: refundReason,
            original: `${profile.currencySymbol}${selected.receipt.totalAmount.toLocaleString()}`,
          })}
          amount={pendingRefundApproval.amount}
          currencySymbol={profile.currencySymbol}
          requestedBy={requesterName}
          tableLabel={selected.receipt.tableLabel}
          onCancel={() => setPendingRefundApproval(null)}
          onApproved={(decidedBy, approvalId) => {
            const isFull = pendingRefundApproval.fullRefund;
            const nos = pendingRefundApproval.reapprovalNos;
            setPendingRefundApproval(null);
            void executeRefund(isFull, decidedBy, approvalId, nos);
          }}
        />
      )}
    </div>
  );
}
