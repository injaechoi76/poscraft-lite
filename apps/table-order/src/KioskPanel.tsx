import { useEffect, useState } from 'react';
import { DEVICE_ADMIN_PIN_LENGTH, PIN_MAX_FAILS, tr, type UiLang } from '@poscraft-lite/core';
import { devicePinLock, syncDevicePinInfo, tryDevicePin } from './device-pin';
import { kioskAction, kioskStatus, type KioskStatus } from './kiosk-native';

/**
 * 태블릿 잠금(키오스크) 관리 (apps/kds · apps/table-order 에 같은 파일). 상태를 보여 주고, 태블릿 관리자 PIN 을 확인한 뒤에만
 * 잠그기 · 풀기 · 안드로이드 설정 · 기기 소유자 해제를 할 수 있다. PIN 은 이 기기가 기억한 값으로 확인하므로 계산대가 꺼져 있어도 풀 수 있다.
 * unlocked: 이미 PIN 을 통과한 화면(테이블오더 관리자 화면) 안이면 다시 묻지 않는다.
 * 기기 소유자 지정은 adb 로 한다(계정이 없는 태블릿만).
 */
export function KioskPanel({ hubUrl, lang, appPackage, unlocked = false }: { hubUrl: string; lang: UiLang; appPackage: string; unlocked?: boolean }) {
  const [status, setStatus] = useState<KioskStatus | null>(null);
  const [pin, setPin] = useState('');
  const [verified, setVerified] = useState(unlocked);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void kioskStatus().then(setStatus);
    // 계산대에 닿으면 PIN 확인용 값을 새로 받아 둔다 (다른 태블릿에서 PIN 을 바꿨을 수 있다)
    void syncDevicePinInfo(hubUrl);
  }, [hubUrl]);

  if (!status?.available) return null;

  const verify = () => {
    const r = tryDevicePin(pin);
    setPin('');
    if (r.ok) {
      setVerified(true);
      setMessage(null);
      return;
    }
    setMessage(r.lock.locked ? tr('devpin.locked', lang) : tr('devpin.wrong', lang, { n: r.lock.fails, max: PIN_MAX_FAILS }));
  };

  const run = async (action: 'lock' | 'unlock' | 'releaseDeviceOwner' | 'openSettings') => {
    if (action === 'releaseDeviceOwner' && !window.confirm(tr('kiosk.releaseConfirm', lang))) return;
    setBusy(true);
    setMessage(null);
    try {
      setStatus(await kioskAction(action));
    } catch (e) {
      const code = (e as { code?: string; message?: string }).code ?? (e as Error).message;
      setMessage(code === 'LOCKED' ? tr('kiosk.unlockFirst', lang) : code === 'NOT_DEVICE_OWNER' ? tr('kiosk.notOwner', lang) : String(code));
    } finally {
      setBusy(false);
    }
  };

  const btn = 'px-3 py-2 rounded-xl text-xs font-extrabold disabled:opacity-40';
  return (
    <div className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-extrabold text-white">{tr('kiosk.title', lang)}</span>
        <span className="text-[11px] font-bold text-slate-400">
          {tr(status.isDeviceOwner ? 'kiosk.ownerYes' : 'kiosk.ownerNo', lang)} · {tr(status.locked ? 'kiosk.lockedYes' : 'kiosk.lockedNo', lang)}
        </span>
      </div>
      {!status.isDeviceOwner && (
        <p className="text-[11px] text-slate-400 leading-relaxed">
          {tr('kiosk.ownerHint', lang)} <code className="text-slate-200">adb shell dpm set-device-owner {appPackage}/.KioskAdminReceiver</code>
        </p>
      )}
      {!verified ? (
        <div className="flex gap-2">
          <input
            type="password"
            inputMode="numeric"
            maxLength={DEVICE_ADMIN_PIN_LENGTH}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            placeholder={tr('devpin.title', lang)}
            className="w-44 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white"
          />
          <button type="button" disabled={busy || pin.length !== DEVICE_ADMIN_PIN_LENGTH || devicePinLock().locked} onClick={verify} className={`${btn} bg-slate-700 text-white`}>
            {tr('kiosk.verify', lang)}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {status.isDeviceOwner && !status.locked && (
            <button type="button" disabled={busy} onClick={() => void run('lock')} className={`${btn} bg-emerald-500 text-slate-950`}>
              {tr('kiosk.lock', lang)}
            </button>
          )}
          {status.locked && (
            <button type="button" disabled={busy} onClick={() => void run('unlock')} className={`${btn} bg-amber-400 text-slate-950`}>
              {tr('kiosk.unlock', lang)}
            </button>
          )}
          {!status.locked && (
            <button type="button" disabled={busy} onClick={() => void run('openSettings')} className={`${btn} bg-slate-700 text-white`}>
              {tr('kiosk.openSettings', lang)}
            </button>
          )}
          {status.isDeviceOwner && (
            <button type="button" disabled={busy} onClick={() => void run('releaseDeviceOwner')} className={`${btn} bg-rose-600 text-white`}>
              {tr('kiosk.releaseOwner', lang)}
            </button>
          )}
        </div>
      )}
      {message && <p className="text-[11px] font-bold text-rose-300">{message}</p>}
    </div>
  );
}
