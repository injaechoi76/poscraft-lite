import { useState } from 'react';
import { KDS_ROLES, deviceDisplayName, tableDisplayName, tr, type CoreDictKey, type UiLang } from '@poscraft-lite/core';
import { adminApi, type DiningTableDto, type TabletProbeDto, type TabletScanRow, type TabletSetupStepDto } from './api';

/** 장비 설정은 매장주(점주)로 로그인했을 때만 (2026-11-30 사용자 결정 — 사번 · PIN 을 다시 받지 않는다. 허브도 세션으로 확인한다) */
const isOwnerNow = (): boolean => Boolean(adminApi.getSavedSession()?.isAdmin);

/** 허브가 태블릿 설치 · 잠금을 메인 계산대 PC(loopback)에서 온 요청만 받는다 */
const ON_MAIN_PC = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

const STEP_LABEL: Record<TabletSetupStepDto['key'], CoreDictKey> = {
  connect: 'tab.step.connect',
  install: 'tab.step.install',
  home: 'tab.step.home',
  deviceOwner: 'tab.step.deviceOwner',
  launch: 'tab.step.launch',
};

/**
 * 태블릿 설치 · 잠금 — 같은 공유기의 태블릿을 찾아(ADB 5555), 앱 설치 → 홈 앱 → (선택) 기기 소유자 → 역할 · 테이블 지정까지 한 번에.
 * 매장 기기를 바꾸는 일이라 외부 접속 설정처럼 메인 계산대 PC 에서, 설정 권한 사원의 PIN 을 요청마다 허브가 확인한다.
 */
export function TabletSetupCard({ lang, tables, onToast }: { lang: UiLang; tables: DiningTableDto[]; onToast: (m: string) => void }) {
  const t = (key: CoreDictKey, vars?: Record<string, string | number>) => tr(key, lang, vars);
  // 지금 로그인한 계정이 매장주인지 — 그릴 때마다 본다 (파일을 불러올 때 한 번만 보면 로그인 전 값으로 굳는다)
  const IS_OWNER = isOwnerNow();
  const [devices, setDevices] = useState<TabletScanRow[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [info, setInfo] = useState<TabletProbeDto | null>(null);
  const [app, setApp] = useState<'kds' | 'table-order'>('kds');
  const [kdsRole, setKdsRole] = useState<string>('PREP');
  const [tableId, setTableId] = useState<string>(tables[0]?.tableId ?? '');
  const [setHome, setSetHome] = useState(true);
  const [deviceOwner, setDeviceOwner] = useState(false);
  const [steps, setSteps] = useState<TabletSetupStepDto[] | null>(null);
  const [busy, setBusy] = useState<'scan' | 'probe' | 'setup' | null>(null);

  // 매장주 세션이면 허브가 확인한다 — 사번 · PIN 을 보내지 않는다
  const auth = undefined;
  const authReady = IS_OWNER;
  const inputCls = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm';

  const guard = async (kind: 'scan' | 'probe' | 'setup', fn: () => Promise<void>) => {
    if (!authReady) {
      onToast(t('dev.ownerOnly'));
      return;
    }
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const scan = () =>
    guard('scan', async () => {
      setSelected(null);
      setInfo(null);
      setSteps(null);
      setDevices((await adminApi.scanTablets(auth)).devices);
    });

  const pick = (row: TabletScanRow) =>
    guard('probe', async () => {
      setSelected(row.ip);
      setInfo(null);
      setSteps(null);
      if (row.kdsRole) {
        setApp('kds');
        setKdsRole(row.kdsRole);
      } else if (row.tableId) {
        setApp('table-order');
        setTableId(row.tableId);
      }
      const p = await adminApi.probeTablet(auth, row.ip);
      setInfo(p);
      setDeviceOwner((p.accounts ?? 1) === 0 && !p.deviceOwner);
    });

  const start = () =>
    guard('setup', async () => {
      if (!selected) return;
      setSteps(null);
      const r = await adminApi.setupTablet({
        auth,
        ip: selected,
        app,
        ...(app === 'kds' ? { kdsRole } : { tableId }),
        setHome,
        deviceOwner,
      });
      setSteps(r.steps);
      if (r.steps.every((s) => s.ok)) onToast(t('tab.done'));
    });

  const locked = busy !== null || !ON_MAIN_PC || !IS_OWNER;
  const ownerAllowed = info !== null && (info.accounts ?? 1) === 0 && (!info.deviceOwner || info.deviceOwner.startsWith('biz.poscraft.lite.'));

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
      <div>
        <h3 className="text-base font-extrabold text-slate-900">{t('tab.card.title')}</h3>
        <p className="text-xs text-slate-500 mt-1 leading-relaxed">{t('tab.card.desc')}</p>
      </div>
      {!IS_OWNER && (
        <div className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-700">🔒 {t('dev.ownerOnly')}</div>
      )}
      {!ON_MAIN_PC && (
        <div className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-700">🔒 {t('ext.card.mainPcOnly')}</div>
      )}

      <div className="grid grid-cols-12 gap-3 items-end">
        <div className="col-span-12 flex justify-end">
          <button
            type="button"
            disabled={locked}
            onClick={() => void scan()}
            className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-extrabold"
          >
            {busy === 'scan' ? t('tab.scanning') : `🔎 ${t('tab.scan')}`}
          </button>
        </div>
      </div>

      {devices && devices.length === 0 && <p className="text-xs font-bold text-slate-500">{t('tab.none')}</p>}
      {devices && devices.length > 0 && (
        <div className="rounded-xl border border-slate-200 divide-y divide-slate-200">
          {devices.map((d) => (
            <div key={d.ip} className={`flex items-center justify-between gap-3 px-3 py-2 ${selected === d.ip ? 'bg-indigo-50' : ''}`}>
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-900">{d.ip}</div>
                <div className="text-[11px] text-slate-500">{deviceDisplayName(d, lang) ?? t('tab.unknownDevice')}</div>
              </div>
              <button
                type="button"
                disabled={locked}
                onClick={() => void pick(d)}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-800 disabled:opacity-50"
              >
                {t('tab.select')}
              </button>
            </div>
          ))}
        </div>
      )}

      {busy === 'probe' && <p className="text-xs font-bold text-amber-700">{t('tab.probing')}</p>}

      {selected && info && (
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="text-xs font-bold text-slate-800">
            {t('tab.info', {
              model: info.model ?? '-',
              android: info.android ?? '-',
              accounts: info.accounts ?? '?',
              owner: info.deviceOwner ?? t('tab.none2'),
            })}
          </div>
          {info.otherPosApps.length > 0 && <div className="text-[11px] font-bold text-amber-800">{t('tab.otherPos', { apps: info.otherPosApps.join(', ') })}</div>}
          <div className="grid grid-cols-12 gap-3 items-end">
            <label className="col-span-4 block">
              <span className="text-xs font-bold text-slate-700">{t('tab.app')}</span>
              <select value={app} onChange={(e) => setApp(e.target.value as 'kds' | 'table-order')} className={inputCls}>
                <option value="kds">{t('tab.appKds')}</option>
                <option value="table-order">{t('tab.appTableOrder')}</option>
              </select>
            </label>
            {app === 'kds' ? (
              <label className="col-span-4 block">
                <span className="text-xs font-bold text-slate-700">{t('tab.role')}</span>
                <select value={kdsRole} onChange={(e) => setKdsRole(e.target.value)} className={inputCls}>
                  {KDS_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {t(`kds.role.${r}`)}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="col-span-4 block">
                <span className="text-xs font-bold text-slate-700">{t('tab.table')}</span>
                <select value={tableId} onChange={(e) => setTableId(e.target.value)} className={inputCls}>
                  {tables.map((tb) => (
                    <option key={tb.tableId} value={tb.tableId}>
                      {tableDisplayName(tb.label, lang)} ({tb.tableId})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
            <input type="checkbox" checked={setHome} onChange={(e) => setSetHome(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
            {t('tab.setHome')}
          </label>
          <label className={`flex items-center gap-2 text-xs font-bold ${ownerAllowed ? 'text-slate-700' : 'text-slate-400'}`}>
            <input
              type="checkbox"
              checked={deviceOwner && ownerAllowed}
              disabled={!ownerAllowed}
              onChange={(e) => setDeviceOwner(e.target.checked)}
              className="h-4 w-4 accent-indigo-600"
            />
            {t('tab.deviceOwner')}
          </label>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={locked || (app === 'table-order' && !tableId)}
              onClick={() => void start()}
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-extrabold"
            >
              {busy === 'setup' ? t('tab.running') : t('tab.start')}
            </button>
          </div>
          {steps && (
            <ol className="space-y-1">
              {steps.map((s) => (
                <li key={s.key} className={`text-xs ${s.ok ? 'text-emerald-800' : 'text-rose-700 font-bold'}`}>
                  {s.ok ? '✅' : '❌'} {t(STEP_LABEL[s.key])} — {s.detail}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
