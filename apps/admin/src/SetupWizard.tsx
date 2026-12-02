// 관리자 웹 [처음 설정] 마법사 — 매장 정보 · 운영 방식 · 부가 기능 · 테이블 · 시작 데이터(샘플 유지/지우기 · 개점 전 초기화) · 마침.
// 지우는 기능은 사용자가 직접 누를 때만 돈다 (기본은 "샘플 그대로 두기"). 허브: packages/hub-server/src/store-setup.ts
import { useCallback, useEffect, useState } from 'react';
import { getCountryProfile, type UiLang } from '@poscraft-lite/core';
import { adminApi, type AdminBootstrapPayload, type StoreSetupStatusDto } from './api';
import { t } from './i18n';

type StepId = 'info' | 'mode' | 'features' | 'tables' | 'data' | 'finish';
const STEPS: StepId[] = ['info', 'mode', 'features', 'tables', 'data', 'finish'];

interface Props {
  boot: AdminBootstrapPayload;
  lang: UiLang;
  onClose(): void;
  onChanged(): void;
  onToast(msg: string): void;
}

const inputCls = 'w-full rounded-xl border border-slate-300 px-3 py-2 text-sm';
const labelCls = 'block text-xs font-bold text-slate-600 mb-1';

export function SetupWizard({ boot, lang, onClose, onChanged, onToast }: Props) {
  const s = boot.settings;
  const [step, setStep] = useState(0);
  const [status, setStatus] = useState<StoreSetupStatusDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [storeName, setStoreName] = useState(s.storeName);
  const [bizNo, setBizNo] = useState(s.bizNo);
  const [phone, setPhone] = useState(s.phone);
  const [address, setAddress] = useState(s.address);
  const [mode, setMode] = useState<'POSTPAID' | 'PREPAID'>(s.operationMode);
  const [memberOn, setMemberOn] = useState(s.memberEnabled);
  const [cdpOn, setCdpOn] = useState(s.cdpEnabled);
  const [tableCount, setTableCount] = useState(12);
  const [dataChoice, setDataChoice] = useState<'keep' | 'clear'>('keep');
  const [empNo, setEmpNo] = useState('0001');
  const [pin, setPin] = useState('');
  const [resetMembers, setResetMembers] = useState(false);
  const [resetAttendance, setResetAttendance] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await adminApi.getSetupStatus());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const linkedMain = Boolean(status?.syncLinked && status.syncSide === 'MAIN');
  const canDelete = Boolean(status && status.mainPc && !status.syncLinked);
  const tx = status?.transactions ?? {};
  const hasSales = (tx.order_tickets ?? 0) > 0 || (tx.sale_receipts ?? 0) > 0;
  const sample = status?.sample;
  const hasSample = Boolean(sample && sample.categories + sample.optionGroups + sample.products + sample.ads + sample.employees > 0);
  const countryName = getCountryProfile(s.country).nameI18n[lang] ?? s.country;
  const stepId = STEPS[step]!;

  const pinOk = () => {
    if (!empNo.trim() || !pin.trim()) {
      setError(t('sw.pinRequired', lang));
      return false;
    }
    return true;
  };

  /** 지금 단계를 저장하고 다음으로 */
  const saveAndNext = async () => {
    const ok = await run(async () => {
      if (stepId === 'info') {
        if (!storeName.trim()) throw new Error(t('sw.info.nameRequired', lang));
        await adminApi.patchSettings({ storeName: storeName.trim(), bizNo: bizNo.trim(), phone: phone.trim(), address: address.trim() });
      } else if (stepId === 'mode') {
        await adminApi.patchSettings({ operationMode: mode });
      } else if (stepId === 'features') {
        await adminApi.patchSettings({ memberEnabled: memberOn, cdpEnabled: cdpOn });
      } else if (stepId === 'tables') {
        if ((status?.tableCount ?? 0) === 0 && tableCount > 0) {
          const n = Math.max(1, Math.min(40, Math.trunc(tableCount)));
          await adminApi.bulkCreateTables({ zoneName: '', startNo: 1, count: n, seats: 4 });
          onToast(t('sw.tables.created', lang, { n }));
        }
      } else if (stepId === 'data') {
        if (dataChoice === 'clear' && hasSample) {
          if (!pinOk()) throw new Error(t('sw.pinRequired', lang));
          const res = await adminApi.clearSampleCatalog({ empNo: empNo.trim(), pin: pin.trim() });
          setPin('');
          setDataChoice('keep');
          onToast(
            t('sw.data.cleared', lang, {
              products: res.removed.products,
              groups: res.removed.optionGroups,
              categories: res.removed.categories,
              ads: res.removed.ads,
              employees: res.removed.employees,
            }),
          );
        }
      }
    });
    if (!ok) return;
    onChanged();
    await loadStatus();
    setStep((cur) => Math.min(STEPS.length - 1, cur + 1));
  };

  const doReset = async () => {
    if (!pinOk()) return;
    if (!window.confirm(t('sw.reset.confirm', lang))) return;
    const ok = await run(async () => {
      const res = await adminApi.resetTransactions({
        empNo: empNo.trim(),
        pin: pin.trim(),
        includeMembers: resetMembers,
        includeAttendance: resetAttendance,
      });
      setPin('');
      onToast(t('sw.reset.done', lang, { file: res.backupFile ?? '-' }));
    });
    if (ok) {
      onChanged();
      await loadStatus();
    }
  };

  const finish = async (skipped: boolean) => {
    await run(async () => {
      await adminApi.completeSetup(skipped);
      if (!skipped) onToast(t('sw.done', lang));
    });
    onChanged();
    onClose();
  };

  const radio = (checked: boolean, onSelect: () => void, label: string) => (
    <label
      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer text-sm font-semibold ${
        checked ? 'border-emerald-500 bg-emerald-50 text-slate-900' : 'border-slate-200 bg-white text-slate-700'
      }`}
    >
      <input type="radio" checked={checked} onChange={onSelect} className="mt-0.5" />
      <span>{label}</span>
    </label>
  );

  const check = (checked: boolean, onToggle: (v: boolean) => void, label: string) => (
    <label className="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 bg-white cursor-pointer text-sm font-semibold text-slate-700">
      <input type="checkbox" checked={checked} onChange={(e) => onToggle(e.target.checked)} />
      <span className="flex-1">{label}</span>
      <span className={`text-xs font-extrabold ${checked ? 'text-emerald-600' : 'text-slate-400'}`}>{checked ? t('sw.on', lang) : t('sw.off', lang)}</span>
    </label>
  );

  const pinFields = (
    <div className="space-y-2">
      <p className="text-[11px] text-slate-500">{t('sw.pinTitle', lang)}</p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className={labelCls}>{t('sw.empNo', lang)}</label>
          <input value={empNo} onChange={(e) => setEmpNo(e.target.value)} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>{t('sw.pin', lang)}</label>
          <input type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} className={inputCls} />
        </div>
      </div>
    </div>
  );

  const deleteBlockedNote = !status ? null : !status.mainPc ? t('sw.mainPcOnly', lang) : status.syncLinked ? t('sw.syncLinked', lang) : null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">🧭 {t('sw.title', lang)}</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">{t('sw.subtitle', lang)}</p>
          </div>
          <button type="button" onClick={onClose} className="text-xs font-bold text-slate-400 hover:text-slate-700 px-2 py-1">
            ✕
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {STEPS.map((id, i) => (
            <div key={id} className={`h-1.5 flex-1 rounded-full ${i <= step ? 'bg-emerald-500' : 'bg-slate-200'}`} />
          ))}
        </div>
        <p className="text-[11px] font-bold text-slate-500">{t('sw.stepOf', lang, { n: step + 1, total: STEPS.length })}</p>

        {linkedMain && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-900">{t('sw.linkedMainNote', lang)}</div>
        )}

        {stepId === 'info' && (
          <section className="space-y-3">
            <h4 className="text-base font-extrabold text-slate-900">{t('sw.info.title', lang)}</h4>
            <p className="text-xs text-slate-500">{t('sw.info.desc', lang)}</p>
            <div>
              <label className={labelCls}>{t('sw.info.storeName', lang)}</label>
              <input value={storeName} onChange={(e) => setStoreName(e.target.value)} className={inputCls} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>{t('sw.info.bizNo', lang)}</label>
                <input value={bizNo} onChange={(e) => setBizNo(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>{t('sw.info.phone', lang)}</label>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} className={inputCls} />
              </div>
            </div>
            <div>
              <label className={labelCls}>{t('sw.info.address', lang)}</label>
              <input value={address} onChange={(e) => setAddress(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>{t('sw.info.country', lang)}</label>
              <div className="px-3 py-2 rounded-xl bg-slate-100 text-sm font-bold text-slate-700">
                {countryName} ({s.country} · {s.currency})
              </div>
              <p className="text-[11px] text-slate-500 mt-1">{t('sw.info.countryNote', lang)}</p>
            </div>
          </section>
        )}

        {stepId === 'mode' && (
          <section className="space-y-3">
            <h4 className="text-base font-extrabold text-slate-900">{t('sw.mode.title', lang)}</h4>
            <p className="text-xs text-slate-500">{t('sw.mode.desc', lang)}</p>
            {radio(mode === 'POSTPAID', () => setMode('POSTPAID'), t('sw.mode.postpaid', lang))}
            {radio(mode === 'PREPAID', () => setMode('PREPAID'), t('sw.mode.prepaid', lang))}
          </section>
        )}

        {stepId === 'features' && (
          <section className="space-y-3">
            <h4 className="text-base font-extrabold text-slate-900">{t('sw.feat.title', lang)}</h4>
            <p className="text-xs text-slate-500">{t('sw.feat.desc', lang)}</p>
            {check(memberOn, setMemberOn, t('sw.feat.member', lang))}
            {check(cdpOn, setCdpOn, t('sw.feat.cdp', lang))}
          </section>
        )}

        {stepId === 'tables' && (
          <section className="space-y-3">
            <h4 className="text-base font-extrabold text-slate-900">{t('sw.tables.title', lang)}</h4>
            <p className="text-xs text-slate-500">{t('sw.tables.desc', lang)}</p>
            {mode === 'PREPAID' && <p className="text-xs font-semibold text-sky-800 bg-sky-50 border border-sky-200 rounded-xl p-3">{t('sw.tables.prepaidNote', lang)}</p>}
            {(status?.tableCount ?? 0) > 0 ? (
              <p className="text-sm font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3">
                {t('sw.tables.existing', lang, { n: status?.tableCount ?? 0 })}
              </p>
            ) : (
              <div className="max-w-xs">
                <label className={labelCls}>{t('sw.tables.count', lang)}</label>
                <input
                  type="number"
                  min={1}
                  max={40}
                  value={tableCount}
                  onChange={(e) => setTableCount(Number(e.target.value) || 0)}
                  className={inputCls}
                />
              </div>
            )}
          </section>
        )}

        {stepId === 'data' && (
          <section className="space-y-4">
            <h4 className="text-base font-extrabold text-slate-900">{t('sw.data.title', lang)}</h4>
            {hasSample && sample ? (
              <div className="space-y-2">
                <p className="text-xs text-slate-600">
                  {t('sw.data.sampleFound', lang, {
                    categories: sample.categories,
                    groups: sample.optionGroups,
                    products: sample.products,
                    ads: sample.ads,
                    employees: sample.employees,
                  })}
                </p>
                {radio(dataChoice === 'keep', () => setDataChoice('keep'), t('sw.data.keep', lang))}
                {radio(dataChoice === 'clear', () => setDataChoice('clear'), t('sw.data.clear', lang))}
                {dataChoice === 'clear' && (
                  <div className="p-3 rounded-xl border border-rose-200 bg-rose-50 space-y-2">
                    <p className="text-[11px] text-rose-900 font-semibold">{t('sw.data.clearNote', lang)}</p>
                    {deleteBlockedNote ? (
                      <p className="text-xs font-bold text-rose-800">{deleteBlockedNote}</p>
                    ) : hasSales ? (
                      <p className="text-xs font-bold text-rose-800">{t('sw.data.needReset', lang)}</p>
                    ) : (
                      pinFields
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-600">{t('sw.data.noSample', lang)}</p>
            )}

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
              <h5 className="text-sm font-extrabold text-slate-900">{t('sw.reset.title', lang)}</h5>
              <p className="text-[11px] text-slate-600">{t('sw.reset.desc', lang)}</p>
              <p className="text-[11px] font-mono text-slate-700">
                {t('sw.reset.counts', lang, {
                  orders: tx.order_tickets ?? 0,
                  receipts: tx.sale_receipts ?? 0,
                  cash: tx.cash_io_logs ?? 0,
                  days: tx.business_days ?? 0,
                  members: tx.members ?? 0,
                  attendance: tx.attendance_logs ?? 0,
                })}
              </p>
              {deleteBlockedNote ? (
                <p className="text-xs font-bold text-amber-800">{deleteBlockedNote}</p>
              ) : status?.businessDayOpen ? (
                <p className="text-xs font-bold text-amber-800">{t('sw.reset.dayOpen', lang)}</p>
              ) : (
                <div className="space-y-2">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                    <input type="checkbox" checked={resetMembers} onChange={(e) => setResetMembers(e.target.checked)} />
                    {t('sw.reset.members', lang)}
                  </label>
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                    <input type="checkbox" checked={resetAttendance} onChange={(e) => setResetAttendance(e.target.checked)} />
                    {t('sw.reset.attendance', lang)}
                  </label>
                  {!(dataChoice === 'clear' && hasSample && !hasSales) && pinFields}
                  <button
                    type="button"
                    disabled={busy || !canDelete}
                    onClick={() => void doReset()}
                    className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-extrabold"
                  >
                    {t('sw.reset.do', lang)}
                  </button>
                </div>
              )}
            </div>
          </section>
        )}

        {stepId === 'finish' && (
          <section className="space-y-3">
            <h4 className="text-base font-extrabold text-slate-900">✅ {t('sw.finishTitle', lang)}</h4>
            <p className="text-xs text-slate-600">{t('sw.finishDesc', lang)}</p>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              <dt className="font-bold text-slate-500">{t('sw.summary.name', lang)}</dt>
              <dd className="font-extrabold text-slate-900">{boot.settings.storeName}</dd>
              <dt className="font-bold text-slate-500">{t('sw.summary.mode', lang)}</dt>
              <dd className="font-extrabold text-slate-900">
                {boot.settings.operationMode === 'PREPAID' ? t('sw.mode.prepaid', lang) : t('sw.mode.postpaid', lang)}
              </dd>
              <dt className="font-bold text-slate-500">{t('sw.summary.tables', lang)}</dt>
              <dd className="font-extrabold text-slate-900">{status?.tableCount ?? boot.tables.length}</dd>
              <dt className="font-bold text-slate-500">{t('sw.summary.products', lang)}</dt>
              <dd className="font-extrabold text-slate-900">{boot.products.length}</dd>
            </dl>
          </section>
        )}

        {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800">{error}</div>}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            disabled={busy}
            onClick={() => void finish(true)}
            className="px-3 py-2 rounded-xl text-xs font-bold text-slate-500 hover:text-slate-800"
          >
            {t('sw.later', lang)}
          </button>
          <div className="flex gap-2">
            {step > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setStep((cur) => Math.max(0, cur - 1))}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-600"
              >
                {t('sw.prev', lang)}
              </button>
            )}
            {stepId !== 'finish' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setStep((cur) => Math.min(STEPS.length - 1, cur + 1));
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-600"
              >
                {t('sw.skipStep', lang)}
              </button>
            )}
            {stepId === 'finish' ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void finish(false)}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
              >
                {t('sw.finish', lang)}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || linkedMain}
                onClick={() => void saveAndNext()}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-extrabold"
              >
                {busy ? t('sw.saving', lang) : t('sw.next', lang)}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
