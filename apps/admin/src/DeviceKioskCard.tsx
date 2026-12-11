import { useCallback, useEffect, useState } from 'react';
import { deviceDisplayName, tr, type CoreDictKey, type UiLang } from '@poscraft-lite/core';
import { adminApi, type AdminBootstrapPayload, type ApkLatestDto, type DeviceKioskRow, type KioskActionDto } from './api';

/** 장비 설정은 매장주(점주)로 로그인했을 때만 (2026-11-30 사용자 결정 — 사번 · PIN 을 다시 받지 않는다. 허브도 세션으로 확인한다) */
/** 하트비트(1분마다)가 3분 넘게 없으면 연결 끊김 — "상태 모름 · 앱을 켜 주세요" 대신 마지막 신호 시각을 보여 준다.
 *  24시간 넘게 신호가 없는 옛 기록은 허브가 목록에서 지운다(listLiveDevices) — 화면에서 따로 접지 않는다 */
const OFFLINE_MS = 3 * 60 * 1000;
const isOfflineDevice = (lastSeenAt: string): boolean => Date.now() - Date.parse(lastSeenAt) > OFFLINE_MS;
const isOwnerNow = (): boolean => Boolean(adminApi.getSavedSession()?.isAdmin);

const ACTION_LABEL: Record<KioskActionDto, CoreDictKey> = {
  lock: 'kio.lock',
  unlock: 'kio.unlock',
  releaseDeviceOwner: 'kio.release',
  update: 'kio.update',
};

/** 기기 종류 → 그 기기 앱의 APK 파일 */
const APK_OF_KIND: Record<string, string> = {
  KDS_PC: 'POSCraft-Lite-KDS.apk',
  KDS_APK: 'POSCraft-Lite-KDS.apk',
  TABLE_ORDER_APK: 'POSCraft-Lite-TableOrder.apk',
};


/**
 * 기기별 잠금(키오스크 3단계) — 계산대에 붙은 태블릿마다 잠그기 · 풀기 · 기기 소유자 해제.
 * 명령은 허브가 쌓아 두고 그 태블릿을 깨워 하트비트 응답으로 넘긴다(ADB 없이). 풀기 · 해제는 [설정] 권한 PIN 을 다시 받는다.
 */
export function DeviceKioskCard({ lang, boot, onToast }: { lang: UiLang; boot: AdminBootstrapPayload; onToast: (m: string) => void }) {
  const t = (key: CoreDictKey, vars?: Record<string, string | number>) => tr(key, lang, vars);
  // 지금 로그인한 계정이 매장주인지 — 그릴 때마다 본다 (파일을 불러올 때 한 번만 보면 로그인 전 값으로 굳는다)
  const IS_OWNER = isOwnerNow();
  const [rows, setRows] = useState<DeviceKioskRow[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // 태블릿 관리자 PIN (테이블오더 · KDS 관리자 화면) — 잊었을 때 매장주가 여기서 새로 정한다
  const [pinIsDefault, setPinIsDefault] = useState<boolean | null>(null);
  const [newDevicePin, setNewDevicePin] = useState('');
  const [savingPin, setSavingPin] = useState(false);
  const [latest, setLatest] = useState<ApkLatestDto[]>([]);

  const load = useCallback(async () => {
    try {
      setLatest(await adminApi.listApkLatest().catch(() => []));
      setPinIsDefault((await adminApi.getDeviceAdminPinInfo().catch(() => null))?.isDefault ?? null);
      setRows((await adminApi.listDeviceKiosk()).devices.filter((d) => d.deviceKind !== 'MAIN_POS' && d.deviceKind !== 'SUB_POS'));
    } catch (e) {
      onToast((e as Error).message);
    }
  }, [onToast]);

  // 기기 목록이 바뀌면(devices.updated → 관리자 화면 새로 읽기) 같이 새로 읽는다
  useEffect(() => {
    void load();
  }, [load, boot]);

  const send = async (row: DeviceKioskRow, action: KioskActionDto) => {
    if (action === 'releaseDeviceOwner' && !window.confirm(t('kio.releaseConfirm'))) return;
    if (!IS_OWNER) {
      onToast(t('dev.ownerOnly'));
      return;
    }
    setBusyId(row.deviceId);
    try {
      await adminApi.sendKioskCommand(row.deviceId, action);
      onToast(t('kio.sent'));
      await load();
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const stateBadge = (row: DeviceKioskRow) => {
    const k = row.kiosk;
    if (isOfflineDevice(row.lastSeenAt)) return { cls: 'bg-rose-100 text-rose-700', text: t('kio.state.offline', { time: new Date(row.lastSeenAt).toLocaleTimeString() }) };
    if (!k) return { cls: 'bg-slate-100 text-slate-600', text: t('kio.state.unknown') };
    if (!k.available) return { cls: 'bg-slate-100 text-slate-600', text: t('kio.state.unavailable') };
    if (!k.isDeviceOwner) return { cls: 'bg-amber-100 text-amber-800', text: t('kio.state.notOwner') };
    return k.locked ? { cls: 'bg-emerald-100 text-emerald-800', text: `🔒 ${t('kio.state.locked')}` } : { cls: 'bg-rose-100 text-rose-700', text: `🔓 ${t('kio.state.unlocked')}` };
  };

  const resultLine = (row: DeviceKioskRow) => {
    if (row.pending) return <span className="text-indigo-600">{t('kio.pending', { action: t(ACTION_LABEL[row.pending.action]) })}</span>;
    const r = row.lastResult;
    if (!r) return null;
    const action = t(ACTION_LABEL[r.action]);
    return r.ok ? (
      <span className="text-emerald-700">{t('kio.resultOk', { action })}</span>
    ) : (
      <span className="text-rose-600">{t('kio.resultFail', { action, error: r.error === 'EXPIRED' ? t('kio.expired') : (r.error ?? '') })}</span>
    );
  };

  const inputCls = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm';
  const btn = 'px-3 py-1.5 rounded-lg text-xs font-extrabold disabled:opacity-40';

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-extrabold text-slate-900">{t('kio.card.title')}</h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">{t('kio.card.desc')}</p>
        </div>
        <button type="button" onClick={() => void load()} className="shrink-0 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-700">
          {t('kio.refresh')}
        </button>
      </div>

      {!IS_OWNER && (
        <div className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-700">🔒 {t('dev.ownerOnly')}</div>
      )}

      <div className="rounded-xl border border-slate-200 p-3 space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-extrabold text-slate-900">{t('devpin.admin.title')}</span>
          {pinIsDefault !== null && (
            <span className={`ml-2 px-2 py-0.5 rounded-full text-[11px] font-bold ${pinIsDefault ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'}`}>
              {t(pinIsDefault ? 'devpin.admin.default' : 'devpin.admin.custom')}
            </span>
          )}
        </div>
        <p className="text-xs text-slate-500 leading-relaxed">{t('devpin.admin.desc')}</p>
        <div className="flex items-center">
          <input
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={newDevicePin}
            disabled={!IS_OWNER}
            onChange={(e) => setNewDevicePin(e.target.value.replace(/\D/g, ''))}
            placeholder={t('devpin.admin.new')}
            className="w-44 rounded-lg border border-slate-300 px-3 py-1.5 text-xs disabled:bg-slate-100"
          />
          <button
            type="button"
            disabled={!IS_OWNER || savingPin || newDevicePin.length !== 6}
            onClick={async () => {
              setSavingPin(true);
              try {
                setPinIsDefault((await adminApi.setDeviceAdminPin(newDevicePin)).isDefault);
                setNewDevicePin('');
                onToast(t('devpin.admin.saved'));
              } catch (e) {
                onToast((e as Error).message);
              } finally {
                setSavingPin(false);
              }
            }}
            className="ml-2 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold disabled:opacity-40"
          >
            {t('devpin.admin.save')}
          </button>
        </div>
      </div>

      {rows && rows.length === 0 && <p className="text-xs font-bold text-slate-500">{t('kio.none')}</p>}
      {rows && rows.length > 0 && (
        <div className="rounded-xl border border-slate-200 divide-y divide-slate-200">
          {rows.map((row) => {
            const offline = isOfflineDevice(row.lastSeenAt);
            const badge = stateBadge(row);
            const k = row.kiosk;
            const canLock = Boolean(k?.available && k.isDeviceOwner && !k.locked);
            const canUnlock = Boolean(k?.available && k.isDeviceOwner && (k.locked || k.wantsLock));
            const canRelease = Boolean(k?.available && k.isDeviceOwner);
            const busy = !IS_OWNER || busyId === row.deviceId || row.pending !== null;
            return (
              <div key={row.deviceId} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-sm font-bold text-slate-900 truncate">
                    {deviceDisplayName(row, lang)} <span className="text-[11px] font-mono text-slate-400">{row.ipAddress ?? ''}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                    <span className={`px-2 py-0.5 rounded-full ${badge.cls}`}>{badge.text}</span>
                    {resultLine(row)}
                  </div>
                  {(() => {
                    const newest = latest.find((a) => a.file === APK_OF_KIND[row.deviceKind]);
                    const outdated = Boolean(newest && row.appVersion && newest.versionName !== row.appVersion);
                    return (
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {row.appVersion && <span className="text-slate-500 font-mono">{t('kio.appVersion', { v: row.appVersion })}</span>}
                        {newest && (
                          <span className={outdated ? 'font-bold text-indigo-600' : 'text-emerald-600'}>
                            {outdated ? t('kio.newVersion', { v: newest.versionName }) : row.appVersion ? t('kio.upToDate') : ''}
                          </span>
                        )}
                        {outdated && row.kiosk && (
                          <button
                            type="button"
                            disabled={!IS_OWNER || busyId === row.deviceId || row.pending !== null}
                            onClick={() => void send(row, 'update')}
                            className="px-2 py-0.5 rounded-md bg-indigo-600 text-white font-extrabold disabled:opacity-40"
                          >
                            {t('kio.update')}
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </div>
                <div className="flex shrink-0 gap-1.5">
                  {offline && (
                    <button
                      type="button"
                      disabled={!IS_OWNER}
                      onClick={async () => {
                        if (!window.confirm(t('kio.forgetConfirm', { name: deviceDisplayName(row, lang) }))) return;
                        try {
                          await adminApi.deleteDevice(row.deviceId);
                          await load();
                        } catch (e) {
                          onToast((e as Error).message);
                        }
                      }}
                      className={`${btn} border border-slate-300 text-slate-600`}
                    >
                      {t('kio.forget')}
                    </button>
                  )}
                  <button type="button" disabled={busy || !canLock} onClick={() => void send(row, 'lock')} className={`${btn} bg-slate-900 text-white`}>
                    {t('kio.lock')}
                  </button>
                  <button type="button" disabled={busy || !canUnlock} onClick={() => void send(row, 'unlock')} className={`${btn} bg-indigo-600 text-white`}>
                    {t('kio.unlock')}
                  </button>
                  <button type="button" disabled={busy || !canRelease} onClick={() => void send(row, 'releaseDeviceOwner')} className={`${btn} border border-rose-300 text-rose-700`}>
                    {t('kio.release')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
