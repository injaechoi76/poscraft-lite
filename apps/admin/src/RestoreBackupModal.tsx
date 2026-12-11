import { useEffect, useRef, useState } from 'react';
import { UI_LANG_META, type UiLang } from '@poscraft-lite/core';
import { adminApi, type BackupListDto, type RestorePreviewDto, type RestoreResultDto } from './api';
import { t } from './i18n';

/**
 * 백업에서 되돌리기 — 목록 → 미리 보기(사라지는 판매 · 반품, 영수증 번호 겹침) → 점주 사원번호 · PIN → 준비.
 * 실제 바꾸기는 계산대 프로그램이 다시 켜질 때 한다(허브 backup-restore.ts · DB applyPendingRestore).
 */
export function RestoreBackupModal({ lang, onClose }: { lang: UiLang; onClose: () => void }) {
  const [list, setList] = useState<BackupListDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RestorePreviewDto | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [empNo, setEmpNo] = useState('');
  const [pin, setPin] = useState('');
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [done, setDone] = useState<RestoreResultDto | null>(null);

  useEffect(() => {
    adminApi
      .listBackups()
      .then(setList)
      .catch((e) => setError((e as Error).message));
  }, []);

  const pick = async (file: string) => {
    setError(null);
    setChecking(file);
    try {
      setPreview(await adminApi.previewRestore(file));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(null);
    }
  };

  const run = async () => {
    if (!preview || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setError(null);
    try {
      setDone(await adminApi.restoreBackup({ file: preview.file, empNo: empNo.trim(), pin }));
      setPin('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  const blocked = Boolean(list?.dayOpen || list?.syncLinked || preview?.dayOpen || preview?.syncLinked);
  const locale = UI_LANG_META[lang].bcp47;
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale) : t('rst.noSales', lang));

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-slate-900">♻️ {t('rst.title', lang)}</h3>
            <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">{t('rst.desc', lang)}</p>
          </div>
          <button type="button" disabled={running} onClick={onClose} className="text-xs font-bold text-slate-400 hover:text-slate-700 px-2 py-1">
            ✕
          </button>
        </div>

        {(list?.dayOpen || preview?.dayOpen) && <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900">{t('rst.dayOpen', lang)}</div>}
        {(list?.syncLinked || preview?.syncLinked) && <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900">{t('rst.syncLinked', lang)}</div>}
        {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-xs font-bold text-rose-800 break-words">⚠️ {error}</div>}

        {done ? (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-300 text-xs font-bold text-emerald-900 break-all">
            {t(done.restarting ? 'rst.doneRestart' : 'rst.doneManual', lang, { file: done.file, before: done.beforeBackup })}
          </div>
        ) : preview ? (
          <div className="space-y-3">
            <div className="text-xs font-extrabold text-slate-800">{t('rst.previewTitle', lang)}</div>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1 break-all">
              <div className="font-mono text-[11px] text-slate-500">{preview.file}</div>
              <div>{t('rst.storeName', lang, { name: preview.storeName ?? '-' })}</div>
              <div>{t('rst.inBackup', lang, { receipts: preview.receipts, refunds: preview.refunds, time: when(preview.lastPaidAt) })}</div>
            </div>
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-xs font-extrabold text-rose-800">
              {t('rst.lost', lang, { receipts: preview.lost.receipts, refunds: preview.lost.refunds })}
            </div>
            {preview.receiptReuse && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900">
                {t('rst.receiptReuse', lang, { date: preview.receiptReuse.saleDate, from: preview.receiptReuse.from, to: preview.receiptReuse.to })}
              </div>
            )}
            {preview.openSaleDate && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900">{t('rst.openDay', lang, { date: preview.openSaleDate })}</div>
            )}
            {preview.otherStoreFreshInstall && (
              <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs font-bold text-indigo-900">{t('rst.freshInstall', lang)}</div>
            )}
            <div className="space-y-2">
              <div className="text-[11px] font-bold text-slate-600">{t('rst.pinTitle', lang)}</div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[11px] font-bold text-slate-500">{t('rst.empNo', lang)}</span>
                  <input value={empNo} onChange={(e) => setEmpNo(e.target.value)} disabled={running} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono" />
                </label>
                <label className="block">
                  <span className="text-[11px] font-bold text-slate-500">{t('rst.pin', lang)}</span>
                  <input
                    type="password"
                    inputMode="numeric"
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                    disabled={running}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </label>
              </div>
            </div>
            <div className="flex justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  setPreview(null);
                  setError(null);
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-600 disabled:opacity-50"
              >
                {t('rst.back', lang)}
              </button>
              <button
                type="button"
                disabled={running || blocked || !empNo.trim() || pin.length < 4}
                onClick={() => void run()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-extrabold disabled:opacity-50"
              >
                {running ? t('rst.running', lang) : t('rst.confirm', lang)}
              </button>
            </div>
          </div>
        ) : !list ? (
          !error && <div className="text-xs text-slate-500">{t('rst.loading', lang)}</div>
        ) : (
          <div className="space-y-2">
            <div className="text-[11px] text-slate-500 font-mono break-all">{t('rst.folder', lang, { dir: list.backupDir })}</div>
            {list.files.length === 0 ? (
              <div className="text-xs text-slate-500">{t('rst.empty', lang)}</div>
            ) : (
              <div className="rounded-xl border border-slate-200 divide-y divide-slate-200">
                {list.files.map((f) => (
                  <div key={f.name} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900">{new Date(f.modifiedAt).toLocaleString(locale)}</div>
                      <div className="text-[11px] text-slate-500 font-mono break-all">
                        {f.name} · {t('rst.size', lang, { n: Math.max(1, Math.round(f.size / 1024)) })}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={checking !== null}
                      onClick={() => void pick(f.name)}
                      className="shrink-0 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-800 disabled:opacity-50"
                    >
                      {checking === f.name ? t('rst.checking', lang) : t('rst.pick', lang)}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end">
          <button type="button" disabled={running} onClick={onClose} className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-600 disabled:opacity-50">
            {t('rst.close', lang)}
          </button>
        </div>
      </div>
    </div>
  );
}
