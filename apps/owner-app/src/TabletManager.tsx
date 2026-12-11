import { useCallback, useEffect, useRef, useState } from 'react';
import { KDS_ROLES, deviceDisplayName, tableDisplayName, tr, type CoreDictKey, type UiLang } from '@poscraft-lite/core';
import { ownerApi, type DeviceKioskRow, type KioskActionDto, type TabletProbeDto, type TabletScanRow, type TabletSetupStepDto } from './api';

const ACTION_LABEL: Record<KioskActionDto, CoreDictKey> = {
  lock: 'kio.lock',
  unlock: 'kio.unlock',
  releaseDeviceOwner: 'kio.release',
  update: 'kio.update',
};

/** 하트비트(1분마다)가 3분 넘게 없으면 연결 끊김 — "상태 모름 · 앱을 켜 주세요" 대신 마지막 신호 시각을 보여 준다.
 *  24시간 넘게 신호가 없는 옛 기록은 허브가 목록에서 지운다(listLiveDevices) — 화면에서 따로 접지 않는다 */
const OFFLINE_MS = 3 * 60 * 1000;
const isOfflineDevice = (lastSeenAt: string): boolean => Date.now() - Date.parse(lastSeenAt) > OFFLINE_MS;

/** 기기 종류 → 그 기기 앱의 APK 파일 */
const APK_OF_KIND: Record<string, string> = {
  KDS_PC: 'POSCraft-Lite-KDS.apk',
  KDS_APK: 'POSCraft-Lite-KDS.apk',
  TABLE_ORDER_APK: 'POSCraft-Lite-TableOrder.apk',
};


const STEP_LABEL: Record<TabletSetupStepDto['key'], CoreDictKey> = {
  connect: 'tab.step.connect',
  install: 'tab.step.install',
  home: 'tab.step.home',
  deviceOwner: 'tab.step.deviceOwner',
  launch: 'tab.step.launch',
};

/**
 * 사장님앱 태블릿 관리 — 관리자 웹의 [태블릿 설치 · 잠금] · [기기별 잠금]과 같은 일을 휴대폰에서 한다.
 * 실제 ADB 연결 · 앱 설치는 계산대(허브)가 하고, 휴대폰은 매장 와이파이(같은 공유기)에서 지시만 한다.
 * 허브는 사장님앱 세션 + [설정] 권한 + 요청마다 그 권한 사원의 PIN 을 확인하고, 외부 접속 주소로 온 요청은 거절한다.
 */
export function TabletManager({ lang, onClose, onToast }: { lang: UiLang; onClose: () => void; onToast: (m: string) => void }) {
  const t = (key: CoreDictKey, vars?: Record<string, string | number>) => tr(key, lang, vars);
  const [view, setView] = useState<'LOCK' | 'SETUP'>('LOCK');
  const external = ownerApi.isExternalHub();
  // 부모가 새 알림 함수를 줄 때마다 4초 새로고침이 다시 걸리지 않도록 최신 함수는 ref 로 쓴다
  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  // ── 기기 잠금 ──
  const [rows, setRows] = useState<DeviceKioskRow[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [latest, setLatest] = useState<{ file: string; versionName: string }[]>([]);
  const loadRows = useCallback(async () => {
    try {
      if (!external) setLatest(await ownerApi.listApkLatest().catch(() => []));
      setRows((await ownerApi.listDeviceKiosk()).filter((d) => d.deviceKind !== 'MAIN_POS' && d.deviceKind !== 'SUB_POS'));
    } catch (e) {
      toastRef.current((e as Error).message);
    }
  }, []);
  useEffect(() => {
    if (view !== 'LOCK') return;
    void loadRows();
    // 명령을 보낸 뒤 태블릿이 받아 실행하는 것을 화면이 따라가도록 열려 있는 동안 4초마다 다시 읽는다
    const timer = setInterval(() => void loadRows(), 4000);
    return () => clearInterval(timer);
  }, [view, loadRows]);

  // 매장주로 로그인한 세션이면 허브가 확인한다 — 사번 · PIN 을 다시 받지 않는다 (2026-11-30 사용자 결정)
  const auth = undefined;

  const sendKiosk = async (row: DeviceKioskRow, action: KioskActionDto) => {
    if (action === 'releaseDeviceOwner' && !window.confirm(t('kio.releaseConfirm'))) return;
    setBusyId(row.deviceId);
    try {
      await ownerApi.sendKioskCommand(row.deviceId, action);
      onToast(t('kio.sent'));
      await loadRows();
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  // ── 태블릿 설치 ──
  const [devices, setDevices] = useState<TabletScanRow[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [info, setInfo] = useState<TabletProbeDto | null>(null);
  const [app, setApp] = useState<'kds' | 'table-order'>('kds');
  const [kdsRole, setKdsRole] = useState<string>('PREP');
  const [tables, setTables] = useState<{ tableId: string; label: string }[]>([]);
  const [tableId, setTableId] = useState('');
  const [setHome, setSetHome] = useState(true);
  const [deviceOwner, setDeviceOwner] = useState(false);
  const [steps, setSteps] = useState<TabletSetupStepDto[] | null>(null);
  const [busy, setBusy] = useState<'scan' | 'probe' | 'setup' | null>(null);

  useEffect(() => {
    if (external || view !== 'SETUP' || tables.length > 0) return;
    void ownerApi.listTables().then(
      (list) => {
        setTables(list);
        setTableId((cur) => cur || list[0]?.tableId || '');
      },
      () => {},
    );
  }, [external, view, tables.length]);

  const guard = async (kind: 'scan' | 'probe' | 'setup', fn: () => Promise<void>) => {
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
      setDevices(await ownerApi.scanTablets(auth));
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
      const p = await ownerApi.probeTablet(auth, row.ip);
      setInfo(p);
      setDeviceOwner((p.accounts ?? 1) === 0 && !p.deviceOwner);
    });

  const start = () =>
    guard('setup', async () => {
      if (!selected) return;
      setSteps(null);
      const result = await ownerApi.setupTablet({ auth, ip: selected, app, ...(app === 'kds' ? { kdsRole } : { tableId }), setHome, deviceOwner });
      setSteps(result);
      if (result.every((s) => s.ok)) onToast(t('tab.done'));
    });

  const ownerAllowed = info !== null && (info.accounts ?? 1) === 0 && (!info.deviceOwner || info.deviceOwner.startsWith('biz.poscraft.lite.'));

  const stateBadge = (row: DeviceKioskRow) => {
    const k = row.kiosk;
    if (isOfflineDevice(row.lastSeenAt)) return { cls: 'bg-rose-900/60 text-rose-200', text: t('kio.state.offline', { time: new Date(row.lastSeenAt).toLocaleTimeString() }) };
    if (!k) return { cls: 'bg-slate-800 text-slate-300', text: t('kio.state.unknown') };
    if (!k.available) return { cls: 'bg-slate-800 text-slate-300', text: t('kio.state.unavailable') };
    if (!k.isDeviceOwner) return { cls: 'bg-amber-900/60 text-amber-200', text: t('kio.state.notOwner') };
    return k.locked ? { cls: 'bg-emerald-900/60 text-emerald-200', text: `🔒 ${t('kio.state.locked')}` } : { cls: 'bg-rose-900/60 text-rose-200', text: `🔓 ${t('kio.state.unlocked')}` };
  };

  const resultLine = (row: DeviceKioskRow) => {
    if (row.pending) return <span className="text-indigo-300">{t('kio.pending', { action: t(ACTION_LABEL[row.pending.action]) })}</span>;
    const r = row.lastResult;
    if (!r) return null;
    const action = t(ACTION_LABEL[r.action]);
    return r.ok ? (
      <span className="text-emerald-300">{t('kio.resultOk', { action })}</span>
    ) : (
      <span className="text-rose-300">{t('kio.resultFail', { action, error: r.error === 'EXPIRED' ? t('kio.expired') : (r.error ?? '') })}</span>
    );
  };

  const inputCls = 'w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-slate-100';
  const btn = 'px-3 py-2 rounded-xl text-xs font-extrabold disabled:opacity-40';

  return (
    <div className="fixed inset-0 z-[45] bg-slate-950/95 flex justify-center">
      <div className="w-full max-w-md h-full overflow-y-auto bg-slate-900 border-x border-slate-800 p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-black text-slate-100">📱 {t('kio.owner.title')}</h2>
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-xl bg-slate-800 text-slate-200 text-sm font-bold">
            ✕
          </button>
        </div>

        {
          <>
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-950 p-1">
              {(
                [
                  ['LOCK', t('kio.tab.lock')],
                  ['SETUP', t('kio.tab.setup')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setView(id)}
                  className={`py-2 rounded-lg text-sm font-extrabold ${view === id ? 'bg-emerald-600 text-white' : 'text-slate-400'}`}
                >
                  {label}
                </button>
              ))}
            </div>


            {view === 'LOCK' && (
              <div className="space-y-2">
                <p className="text-[11px] text-slate-400 leading-relaxed">{t('kio.card.desc')}</p>
                {rows && rows.length === 0 && <p className="text-xs font-bold text-slate-400">{t('kio.none')}</p>}
                {rows?.map((row) => {
                  const offline = isOfflineDevice(row.lastSeenAt);
                  const badge = stateBadge(row);
                  const k = row.kiosk;
                  const busyRow = busyId === row.deviceId || row.pending !== null;
                  return (
                    <div key={row.deviceId} className="rounded-2xl bg-slate-950 border border-slate-800 p-3 space-y-2">
                      <div className="text-sm font-bold text-slate-100">
                        {deviceDisplayName(row, lang)} <span className="text-[11px] font-mono text-slate-500">{row.ipAddress ?? ''}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                        <span className={`px-2 py-0.5 rounded-full ${badge.cls}`}>{badge.text}</span>
                        {resultLine(row)}
                      </div>
                      {(() => {
                        const newest = latest.find((a) => a.file === APK_OF_KIND[row.deviceKind]);
                        const outdated = Boolean(newest && row.appVersion && newest.versionName !== row.appVersion);
                        if (!row.appVersion && !outdated) return null;
                        return (
                          <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            {row.appVersion && <span className="text-slate-400 font-mono">{t('kio.appVersion', { v: row.appVersion })}</span>}
                            {outdated && newest && (
                              <button
                                type="button"
                                disabled={busyRow}
                                onClick={() => void sendKiosk(row, 'update')}
                                className="px-2 py-1 rounded-lg bg-indigo-600 text-white font-extrabold disabled:opacity-40"
                              >
                                <span>{t('kio.update')} · {newest.versionName}</span>
                              </button>
                            )}
                          </div>
                        );
                      })()}
                      {offline && (
                        <button
                          type="button"
                          onClick={async () => {
                            if (!window.confirm(t('kio.forgetConfirm', { name: deviceDisplayName(row, lang) }))) return;
                            try {
                              await ownerApi.deleteDevice(row.deviceId);
                              await loadRows();
                            } catch (e) {
                              onToast((e as Error).message);
                            }
                          }}
                          className="w-full py-2 rounded-xl border border-slate-700 text-xs font-bold text-slate-300"
                        >
                          {t('kio.forget')}
                        </button>
                      )}
                      <div className="grid grid-cols-3 gap-1.5">
                        <button type="button" disabled={busyRow || !(k?.available && k.isDeviceOwner && !k.locked)} onClick={() => void sendKiosk(row, 'lock')} className={`${btn} bg-slate-100 text-slate-900`}>
                          {t('kio.lock')}
                        </button>
                        <button
                          type="button"
                          disabled={busyRow || !(k?.available && k.isDeviceOwner && (k.locked || k.wantsLock))}
                          onClick={() => void sendKiosk(row, 'unlock')}
                          className={`${btn} bg-indigo-600 text-white`}
                        >
                          {t('kio.unlock')}
                        </button>
                        <button
                          type="button"
                          disabled={busyRow || !(k?.available && k.isDeviceOwner)}
                          onClick={() => void sendKiosk(row, 'releaseDeviceOwner')}
                          className={`${btn} border border-rose-500/60 text-rose-300`}
                        >
                          {t('kio.release')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {view === 'SETUP' && external && (
              <div className="rounded-2xl bg-slate-950 border border-slate-800 p-4 text-sm font-bold text-amber-200">{t('kio.owner.lanOnly')}</div>
            )}
            {view === 'SETUP' && !external && (
              <div className="space-y-3">
                <p className="text-[11px] text-slate-400 leading-relaxed">{t('tab.card.desc')}</p>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void scan()}
                  className="w-full py-3 rounded-xl bg-emerald-600 text-white text-sm font-extrabold disabled:opacity-50"
                >
                  {busy === 'scan' ? t('tab.scanning') : `🔎 ${t('tab.scan')}`}
                </button>
                {devices && devices.length === 0 && <p className="text-xs font-bold text-slate-400">{t('tab.none')}</p>}
                {devices?.map((d) => (
                  <button
                    key={d.ip}
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void pick(d)}
                    className={`w-full text-left rounded-2xl border p-3 ${selected === d.ip ? 'border-emerald-500 bg-emerald-950/40' : 'border-slate-800 bg-slate-950'}`}
                  >
                    <div className="text-sm font-bold text-slate-100">{d.ip}</div>
                    <div className="text-[11px] text-slate-400">{deviceDisplayName(d, lang) ?? t('tab.unknownDevice')}</div>
                  </button>
                ))}
                {busy === 'probe' && <p className="text-xs font-bold text-slate-300">{t('tab.probing')}</p>}

                {info && selected && (
                  <div className="rounded-2xl bg-slate-950 border border-slate-800 p-3 space-y-3">
                    <div className="text-[11px] text-slate-300">
                      {t('tab.info', { model: info.model ?? '-', android: info.android ?? '-', accounts: info.accounts ?? '-', owner: info.deviceOwner ?? '-' })}
                    </div>
                    {info.otherPosApps.length > 0 && <div className="text-[11px] font-bold text-amber-300">{t('tab.otherPos', { apps: info.otherPosApps.join(', ') })}</div>}
                    <label className="block">
                      <span className="text-[11px] font-bold text-slate-400">{t('tab.app')}</span>
                      <select value={app} onChange={(e) => setApp(e.target.value as 'kds' | 'table-order')} className={inputCls}>
                        <option value="kds">{t('tab.appKds')}</option>
                        <option value="table-order">{t('tab.appTableOrder')}</option>
                      </select>
                    </label>
                    {app === 'kds' ? (
                      <label className="block">
                        <span className="text-[11px] font-bold text-slate-400">{t('tab.role')}</span>
                        <select value={kdsRole} onChange={(e) => setKdsRole(e.target.value)} className={inputCls}>
                          {KDS_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {t(`kds.role.${r}`)}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <label className="block">
                        <span className="text-[11px] font-bold text-slate-400">{t('tab.table')}</span>
                        <select value={tableId} onChange={(e) => setTableId(e.target.value)} className={inputCls}>
                          {tables.map((tb) => (
                            <option key={tb.tableId} value={tb.tableId}>
                              {tableDisplayName(tb.label, lang)}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-200">
                      <input type="checkbox" checked={setHome} onChange={(e) => setSetHome(e.target.checked)} />
                      <span>{t('tab.setHome')}</span>
                    </label>
                    <label className={`flex items-center gap-2 text-xs font-bold ${ownerAllowed ? 'text-slate-200' : 'text-slate-500'}`}>
                      <input type="checkbox" disabled={!ownerAllowed} checked={deviceOwner && ownerAllowed} onChange={(e) => setDeviceOwner(e.target.checked)} />
                      <span>{t('tab.deviceOwner')}</span>
                    </label>
                    <button
                      type="button"
                      disabled={busy !== null || (app === 'table-order' && !tableId)}
                      onClick={() => void start()}
                      className="w-full py-3 rounded-xl bg-indigo-600 text-white text-sm font-extrabold disabled:opacity-50"
                    >
                      {busy === 'setup' ? t('tab.running') : t('tab.start')}
                    </button>
                    {steps && (
                      <ul className="space-y-1">
                        {steps.map((s) => (
                          <li key={s.key} className={`text-[11px] font-bold ${s.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                            {s.ok ? '✓' : '✕'} {t(STEP_LABEL[s.key])} — {s.detail}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        }
      </div>
    </div>
  );
}
