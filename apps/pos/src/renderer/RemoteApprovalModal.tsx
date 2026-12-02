import { useEffect, useRef, useState } from 'react';
import type { OwnerApprovalKind, OwnerApprovalRequestDto, PosPermissionCode, UiLang } from '@poscraft-lite/core';
import { posApi } from './api';
import { t } from './i18n';

interface RemoteApprovalModalProps {
  /** 화면 언어 */
  lang: UiLang;
  /** 매장 기준 언어 — 승인 기록처럼 서버에 저장돼 다른 기기에서 보이는 문구는 이 언어로 쓴다 */
  baseLang: UiLang;
  kind: OwnerApprovalKind;
  requiredPerm: PosPermissionCode;
  title: string;
  detail: string;
  amount: number;
  currencySymbol: string;
  requestedBy: string;
  tableLabel?: string | null;
  /** approvalId 를 실제 반품·할인·무상 증정 요청에 붙여야 허브가 받는다 */
  onApproved: (decidedBy: string, approvalId: string) => void;
  onCancel: () => void;
}

export function RemoteApprovalModal({
  lang,
  baseLang,
  kind,
  requiredPerm,
  title,
  detail,
  amount,
  currencySymbol,
  requestedBy,
  tableLabel,
  onApproved,
  onCancel,
}: RemoteApprovalModalProps) {
  const [reqItem, setReqItem] = useState<OwnerApprovalRequestDto | null>(null);
  const [remainSec, setRemainSec] = useState<number>(60);
  const [sending, setSending] = useState<boolean>(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // 현장 관리자 PIN 즉시 승인 폴백
  const [overrideEmpNo, setOverrideEmpNo] = useState('');
  const [overridePin, setOverridePin] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);

  const approvedHandledRef = useRef(false);

  const sendRequest = async () => {
    setSending(true);
    setErrMsg(null);
    approvedHandledRef.current = false;
    try {
      const created = await posApi.requestRemoteApproval({
        kind,
        title,
        detail,
        amount,
        requestedBy,
        tableLabel: tableLabel ?? null,
      });
      setReqItem(created);
      setRemainSec(Math.max(0, Math.ceil((Date.parse(created.expiresAt) - Date.now()) / 1000)));
    } catch (e) {
      setErrMsg((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    void sendRequest();
  }, []);

  // 1초 카운트다운 + 1.2초 상태 폴링 + WebSocket 실시간 수신
  useEffect(() => {
    if (!reqItem || reqItem.status !== 'PENDING') return;

    const handleDecision = (next: OwnerApprovalRequestDto) => {
      setReqItem(next);
      if (next.status === 'APPROVED' && !approvedHandledRef.current) {
        approvedHandledRef.current = true;
        onApproved(next.decidedBy || t('approval.ownerApp', baseLang), next.approvalId);
      }
    };

    const unsubWs = posApi.subscribeRealtime((ev) => {
      if (ev.type === 'approval.decided' && ev.payload) {
        const p = ev.payload as OwnerApprovalRequestDto;
        if (p.approvalId === reqItem.approvalId) {
          handleDecision(p);
        }
      }
    });

    const secTimer = setInterval(() => {
      const left = Math.max(0, Math.ceil((Date.parse(reqItem.expiresAt) - Date.now()) / 1000));
      setRemainSec(left);
      if (left <= 0) {
        setReqItem((prev) => (prev && prev.status === 'PENDING' ? { ...prev, status: 'EXPIRED' } : prev));
      }
    }, 500);

    const pollTimer = setInterval(() => {
      void posApi
        .getRemoteApprovalStatus(reqItem.approvalId)
        .then((latest) => {
          if (latest.status !== 'PENDING') {
            handleDecision(latest);
          }
        })
        .catch(() => {});
    }, 1200);

    return () => {
      unsubWs();
      clearInterval(secTimer);
      clearInterval(pollTimer);
    };
  }, [reqItem?.approvalId, reqItem?.status, reqItem?.expiresAt, onApproved]);

  const handleLocalManagerPinApprove = async () => {
    if (!overrideEmpNo.trim() || !overridePin.trim()) {
      setErrMsg(t('approval.enterEmpPin', lang));
      return;
    }
    setVerifyingPin(true);
    setErrMsg(null);
    try {
      // 요청이 만료됐거나 아직 없으면 새로 만든 뒤 승인한다 — 승인 건이 허브에 있어야 실제 처리에 쓸 수 있다
      const target =
        reqItem && reqItem.status === 'PENDING'
          ? reqItem
          : await posApi.requestRemoteApproval({ kind, title, detail, amount, requestedBy, tableLabel: tableLabel ?? null });
      // 사번·PIN 과 승인 권한은 허브가 확인한다
      const decided = await posApi.approveOnSite(target, requiredPerm, { empNo: overrideEmpNo.trim(), pin: overridePin.trim() });
      setReqItem(decided);
      if (!approvedHandledRef.current) {
        approvedHandledRef.current = true;
        onApproved(decided.decidedBy || t('api.onsitePin', baseLang), decided.approvalId);
      }
    } catch (e) {
      setErrMsg((e as Error).message);
    } finally {
      setVerifyingPin(false);
    }
  };

  const pct = Math.max(0, Math.min(100, (remainSec / 60) * 100));

  return (
    <div className="fixed inset-0 z-[70] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-3xl bg-slate-900 border border-slate-700 p-6 shadow-2xl text-slate-100 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-400/20 text-amber-300 text-[11px] font-extrabold">
              {t('approval.badge', lang)}
            </span>
            <h3 className="text-lg font-extrabold mt-1.5">{title}</h3>
            <p className="text-xs text-slate-400 mt-0.5">{detail}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-xs text-slate-400 hover:text-white px-2 py-1 font-bold"
          >
            {t('approval.cancel', lang)}
          </button>
        </div>

        <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-400">{t('approval.amount', lang)}</span>
            <span className="text-lg font-black text-emerald-400">
              {currencySymbol} {amount.toLocaleString()}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>{t('approval.requestedBy', lang, { name: requestedBy })}</span>
            <span className="font-mono">{reqItem?.approvalId ?? t('approval.sending', lang)}</span>
          </div>

          {(!reqItem || reqItem.status === 'PENDING') && (
            <div className="pt-2 space-y-1.5">
              <div className="flex items-center justify-between text-xs font-extrabold">
                <span className="text-amber-300">{t('approval.waiting', lang)}</span>
                <span className="font-mono text-base text-white">{t('approval.seconds', lang, { sec: remainSec })}</span>
              </div>
              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-400 transition-all duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <p className="text-[11px] text-slate-400 pt-0.5">
                {t('approval.howTo', lang)
                  .split('**')
                  .map((part, i) => (i % 2 === 1 ? <b key={i}>{part}</b> : part))}
              </p>
            </div>
          )}

          {reqItem?.status === 'REJECTED' && (
            <div className="p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200 space-y-2">
              <div className="font-extrabold">{t('approval.rejected', lang, { by: reqItem.decidedBy ?? t('approval.owner', lang) })}</div>
              <button
                type="button"
                disabled={sending}
                onClick={() => void sendRequest()}
                className="px-3 py-1.5 rounded-lg bg-rose-500 text-white font-bold text-[11px]"
              >
                {t('approval.resend', lang)}
              </button>
            </div>
          )}

          {reqItem?.status === 'EXPIRED' && (
            <div className="p-3 rounded-xl bg-amber-500/20 border border-amber-500/40 text-xs text-amber-200 space-y-2">
              <div className="font-extrabold">{t('approval.expired', lang)}</div>
              <button
                type="button"
                disabled={sending}
                onClick={() => void sendRequest()}
                className="px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-extrabold text-[11px]"
              >
                {t('approval.retry', lang)}
              </button>
            </div>
          )}
        </div>

        {/* 현장 점주·매니저 PIN 즉시 승인 폴백 */}
        <div className="rounded-2xl bg-slate-950/70 border border-slate-800 p-3.5 space-y-2">
          <div className="text-[11px] font-bold text-slate-300">
            {t('approval.onsiteTitle', lang)}
          </div>
          <div className="grid grid-cols-12 gap-2">
            <input
              type="text"
              value={overrideEmpNo}
              onChange={(e) => setOverrideEmpNo(e.target.value)}
              placeholder={t('approval.empNoPh', lang)}
              className="col-span-4 rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs font-mono"
            />
            <input
              type="password"
              value={overridePin}
              onChange={(e) => setOverridePin(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void handleLocalManagerPinApprove()}
              placeholder={t('approval.adminPin', lang)}
              className="col-span-5 rounded-xl bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs font-mono tracking-widest"
            />
            <button
              type="button"
              disabled={verifyingPin}
              onClick={() => void handleLocalManagerPinApprove()}
              className="col-span-3 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-xs font-extrabold"
            >
              {t('approval.approveNow', lang)}
            </button>
          </div>
        </div>

        {errMsg && (
          <div className="p-2.5 rounded-xl bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200 font-semibold">
            ⚠️ {errMsg}
          </div>
        )}
      </div>
    </div>
  );
}
