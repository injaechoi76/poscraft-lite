import { useCallback, useEffect, useState } from 'react';
import type { UiLang } from '@poscraft-lite/core';
import { adminApi, type TwoPcSyncStatusDto } from './api';
import { t } from './i18n';

/** 허브가 연결 해제를 메인 계산대 PC(loopback)에서 온 요청만 받는다 */
const ON_THIS_PC = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

const formatLocal = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '-');

/** 2-PC 연결 상태를 주기적으로 읽는다 (1-PC 올인원이면 null 로 둔다) */
export function useTwoPcStatus(pollMs = 3000): [TwoPcSyncStatusDto | null, () => Promise<void>] {
  const [status, setStatus] = useState<TwoPcSyncStatusDto | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await adminApi.getSyncStatus());
    } catch {
      // 허브 미연결(오프라인 미리보기)
    }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), pollMs);
    return () => window.clearInterval(timer);
  }, [refresh, pollMs]);
  return [status, refresh];
}

/** 관리자 웹 상단 안내: 메인(연결됨) = 읽기 전용, 관리자 PC(끊김) = 몇 시 기준 자료 */
export function TwoPcBanner({ lang }: { lang: UiLang }) {
  const [status] = useTwoPcStatus(5000);
  if (!status?.linked) return null;
  if (status.side === 'MAIN') {
    return <div className="px-8 py-2 bg-amber-50 border-b border-amber-200 text-xs font-bold text-amber-900">🔗 {t('tpc.banner.main', lang)}</div>;
  }
  if (status.side === 'ADMIN' && status.connected === false) {
    return (
      <div className="px-8 py-2 bg-rose-50 border-b border-rose-200 text-xs font-bold text-rose-900">
        ⚠️ {t('tpc.banner.adminOffline', lang, { time: formatLocal(status.lastPeerAt) })}
      </div>
    );
  }
  return null;
}

/**
 * 설정 > 2-PC 연결 카드 (docs/03-two-pc-sync.md)
 * - 관리자 PC: 같은 공유기의 메인 계산대를 찾아(매장 밖은 VPN 주소 입력) 점주 PIN 으로 연결 · 상태 · 지금 맞추기 · 메인 주소 바꾸기 · 연결 끊기
 * - 메인 계산대: 관리자 PC 상태 · (고장 시) 점주 PIN 으로 연결 해제 — 메인 PC 에서만
 */
export function TwoPcSyncCard({ lang, onToast, onChanged }: { lang: UiLang; onToast: (m: string) => void; onChanged: () => void }) {
  const [status, refresh] = useTwoPcStatus();
  const [found, setFound] = useState<{ url: string; hubUid: string; storeName: string }[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [mainUrl, setMainUrl] = useState('');
  const [empNo, setEmpNo] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  if (!status || status.role === 'ALL_IN_ONE') return null;
  const isAdminPc = status.role === 'ADMIN_DB_ONLY';
  const inputCls = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm';
  const btn = 'px-3 py-2 rounded-lg text-xs font-extrabold disabled:opacity-50';

  const badge = !status.linked
    ? { label: t('tpc.state.unlinked', lang), cls: 'bg-slate-200 text-slate-700' }
    : isAdminPc && status.connected === false
      ? { label: t('tpc.state.offline', lang), cls: 'bg-rose-100 text-rose-800' }
      : { label: t('tpc.state.linked', lang), cls: 'bg-emerald-100 text-emerald-800' };

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
    } catch (e) {
      onToast(t('tpc.failed', lang, { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  const search = async () => {
    setSearching(true);
    try {
      const r = await adminApi.discoverMainRegisters();
      setFound(r.found);
      if (r.found.length === 1) setMainUrl(r.found[0]!.url);
    } catch (e) {
      onToast(t('tpc.failed', lang, { error: (e as Error).message }));
    } finally {
      setSearching(false);
    }
  };

  const connect = () => {
    if (!mainUrl.trim() || !empNo.trim() || pin.trim().length < 4) {
      onToast(t('tpc.needAuth', lang));
      return;
    }
    void act(async () => {
      await adminApi.connectMainRegister({ mainUrl: mainUrl.trim(), empNo: empNo.trim(), pin: pin.trim() });
      setPin('');
      onToast(t('tpc.connected', lang));
      onChanged();
    });
  };

  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-3 text-xs">
      <span className="text-slate-500">{label}</span>
      <span className="font-bold text-slate-800 text-right break-all">{value}</span>
    </div>
  );

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-extrabold text-slate-900">🖥️ {t('tpc.title', lang)}</h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">{t(isAdminPc ? 'tpc.descAdmin' : 'tpc.descMain', lang)}</p>
        </div>
        <span className={`shrink-0 px-2.5 py-1 rounded-full text-xs font-extrabold ${badge.cls}`}>{badge.label}</span>
      </div>

      {/* ---------------- 관리자 PC ---------------- */}
      {isAdminPc && !status.linked && (
        <div className="space-y-3">
          <button type="button" disabled={searching || busy} onClick={() => void search()} className={`${btn} bg-slate-900 text-white`}>
            {searching ? t('tpc.finding', lang) : t('tpc.find', lang)}
          </button>
          {found && found.length === 0 && <p className="text-xs text-amber-800 font-bold">{t('tpc.foundNone', lang)}</p>}
          {found && found.length > 0 && (
            <div className="space-y-1">
              {found.map((f) => (
                <label key={f.hubUid} className="flex items-center gap-2 text-xs font-bold text-slate-800">
                  <input type="radio" name="tpc-main" checked={mainUrl === f.url} onChange={() => setMainUrl(f.url)} />
                  <span>
                    {f.storeName} · {f.url}
                  </span>
                </label>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <label className="text-xs font-bold text-slate-600 space-y-1">
              <span>{t('tpc.mainUrl', lang)}</span>
              <input className={inputCls} value={mainUrl} placeholder={t('tpc.mainUrlPh', lang)} onChange={(e) => setMainUrl(e.target.value)} />
            </label>
            <label className="text-xs font-bold text-slate-600 space-y-1">
              <span>{t('tpc.empNo', lang)}</span>
              <input className={inputCls} value={empNo} onChange={(e) => setEmpNo(e.target.value)} />
            </label>
            <label className="text-xs font-bold text-slate-600 space-y-1">
              <span>{t('tpc.pin', lang)}</span>
              <input className={inputCls} type="password" value={pin} onChange={(e) => setPin(e.target.value)} />
            </label>
          </div>
          <p className="text-[11px] text-slate-600 font-bold">ℹ️ {t('tpc.mainUrlHint', lang)}</p>
          <p className="text-[11px] text-slate-500">{t('tpc.connectWarn', lang)}</p>
          <button type="button" disabled={busy} onClick={connect} className={`${btn} bg-emerald-600 text-white`}>
            {t('tpc.connect', lang)}
          </button>
        </div>
      )}

      {isAdminPc && status.linked && (
        <div className="space-y-3">
          <div className="space-y-1.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
            {row(t('tpc.row.main', lang), `${status.peerLabel ?? '-'} · ${status.peerUrl ?? '-'}`)}
            {row(t('tpc.row.linkedAt', lang), formatLocal(status.linkedAt))}
            {row(t('tpc.row.lastSync', lang), formatLocal(status.lastPeerAt))}
            {row(t('tpc.row.pendingAdmin', lang), t('tpc.count', lang, { n: status.pending }))}
            {status.lastError && row(t('tpc.row.error', lang), status.lastError)}
          </div>
          <div className="space-y-2 p-3 rounded-xl border border-slate-200">
            <div className="text-xs font-extrabold text-slate-800">{t('tpc.changeUrl', lang)}</div>
            <p className="text-[11px] text-slate-500">{t('tpc.changeUrlDesc', lang)}</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs font-bold text-slate-600 space-y-1 grow">
                <span>{t('tpc.mainUrl', lang)}</span>
                <input className={inputCls} value={mainUrl} placeholder={t('tpc.mainUrlPh', lang)} onChange={(e) => setMainUrl(e.target.value)} />
              </label>
              <button
                type="button"
                disabled={busy || mainUrl.trim().length < 4}
                onClick={() =>
                  void act(async () => {
                    await adminApi.changeMainUrl(mainUrl.trim());
                    setMainUrl('');
                    onToast(t('tpc.urlChanged', lang));
                  })
                }
                className={`${btn} bg-slate-900 text-white`}
              >
                {t('tpc.changeUrlBtn', lang)}
              </button>
            </div>
            <p className="text-[11px] text-slate-600 font-bold">ℹ️ {t('tpc.mainUrlHint', lang)}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => void act(async () => void (await adminApi.syncNow()))} className={`${btn} bg-slate-900 text-white`}>
              {t('tpc.syncNow', lang)}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(t('tpc.disconnectConfirm', lang))) return;
                void act(async () => {
                  await adminApi.disconnectMainRegister();
                  onToast(t('tpc.disconnected', lang));
                });
              }}
              className={`${btn} bg-rose-50 text-rose-700 border border-rose-200`}
            >
              {t('tpc.disconnect', lang)}
            </button>
          </div>
        </div>
      )}

      {/* ---------------- 메인 계산대 ---------------- */}
      {!isAdminPc && !status.linked && <p className="text-xs text-slate-600 font-bold">{t('tpc.mainHowTo', lang)}</p>}

      {!isAdminPc && status.linked && (
        <div className="space-y-3">
          <div className="space-y-1.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
            {row(t('tpc.row.adminPc', lang), status.peerLabel ?? '-')}
            {row(t('tpc.row.linkedAt', lang), formatLocal(status.linkedAt))}
            {row(t('tpc.row.lastSeen', lang), formatLocal(status.lastPeerAt))}
            {row(t('tpc.row.pendingMain', lang), t('tpc.count', lang, { n: status.pending }))}
          </div>
          <div className="space-y-2 p-3 rounded-xl border border-rose-200 bg-rose-50/40">
            <div className="text-xs font-extrabold text-rose-800">{t('tpc.unlink', lang)}</div>
            <p className="text-[11px] text-slate-600">{t('tpc.unlinkDesc', lang)}</p>
            {!ON_THIS_PC ? (
              <p className="text-xs font-bold text-slate-700">🔒 {t('tpc.unlinkMainPcOnly', lang)}</p>
            ) : (
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-xs font-bold text-slate-600 space-y-1">
                  <span>{t('tpc.empNo', lang)}</span>
                  <input className={inputCls} value={empNo} onChange={(e) => setEmpNo(e.target.value)} />
                </label>
                <label className="text-xs font-bold text-slate-600 space-y-1">
                  <span>{t('tpc.pin', lang)}</span>
                  <input className={inputCls} type="password" value={pin} onChange={(e) => setPin(e.target.value)} />
                </label>
                <button
                  type="button"
                  disabled={busy || !empNo.trim() || pin.trim().length < 4}
                  onClick={() =>
                    void act(async () => {
                      await adminApi.unlinkAdminPc({ empNo: empNo.trim(), pin: pin.trim() });
                      setPin('');
                      onToast(t('tpc.unlinked', lang));
                      onChanged();
                    })
                  }
                  className={`${btn} bg-rose-600 text-white`}
                >
                  {t('tpc.unlink', lang)}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
