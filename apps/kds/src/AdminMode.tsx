// KDS 관리자 화면 (2026-12-02 사용자 결정 — 테이블오더 관리자 화면과 같은 규칙, 원본 POS KDS 관리자 모드 참고).
//  - 들어가는 길: 왼쪽 위 KDS 배지(또는 매장 이름)를 3초 안에 5번 누르거나 3초 동안 누르고 있는다. 한 번 눌러서는 아무 일도 없다.
//  - 태블릿 관리자 PIN(6자리, 테이블오더와 같은 PIN)을 이 기기에서 확인한다 — 5번 틀리면 1분 잠금. 계산대가 꺼져 있어도 열린다.
//  - 안에서: 이 태블릿 상태 · 화면 밝기 · 계산대 연결 · 앱 업데이트 · 잠금 · PIN 바꾸기
import { useEffect, useRef, useState } from 'react';
import { DEVICE_ADMIN_PIN_LENGTH, PIN_MAX_FAILS, tr, type KdsRole, type UiLang } from '@poscraft-lite/core';
import { appInfo, findUpdate, installUpdate, type ApkLatest } from './app-update';
import { closeOnBackdrop } from './backdrop';
import { BRIGHTNESS_MAX, BRIGHTNESS_MIN, BRIGHTNESS_STEP, brightnessCoverOpacity } from './brightness';
import { cachedDevicePinInfo, changeDevicePin, devicePinLock, tryDevicePin } from './device-pin';
import { t } from './i18n';
import { KioskPanel } from './KioskPanel';

const ADMIN_TAPS = 5;
const ADMIN_WINDOW_MS = 3000;
const ADMIN_PRESS_MS = 3000;

/** 3초 안에 5번 누르거나 3초 동안 누르고 있으면 onAdmin — KDS 배지 · 매장 이름에 펼쳐 넣는다 */
export function useAdminGesture(onAdmin: () => void) {
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const taps = useRef<number[]>([]);
  const fire = useRef(onAdmin);
  fire.current = onAdmin;
  const cancelPress = () => {
    if (press.current) clearTimeout(press.current);
    press.current = null;
  };
  useEffect(() => cancelPress, []);
  return {
    onPointerDown: () => {
      cancelPress();
      press.current = setTimeout(() => {
        press.current = null;
        taps.current = [];
        fire.current();
      }, ADMIN_PRESS_MS);
    },
    onPointerUp: () => {
      if (!press.current) return; // 길게 눌러 이미 열었다
      cancelPress();
      const now = Date.now();
      taps.current = [...taps.current.filter((x) => now - x < ADMIN_WINDOW_MS), now];
      if (taps.current.length >= ADMIN_TAPS) {
        taps.current = [];
        fire.current();
      }
    },
    onPointerLeave: cancelPress,
    onPointerCancel: cancelPress,
    onContextMenu: (e: { preventDefault(): void }) => e.preventDefault(),
  };
}

/** 화면 밝기 덮개 — 누르기를 막지 않는 검은 막. 관리자 화면(z-[60])보다 아래라 어둡게 해도 관리자 화면은 그대로 보인다 */
export function BrightnessCover({ brightness }: { brightness: number }) {
  const opacity = brightnessCoverOpacity(brightness);
  if (opacity <= 0) return null;
  return <div aria-hidden className="fixed inset-0 z-[58] bg-black pointer-events-none" style={{ opacity }} />;
}

/** 관리자 PIN 입력 창 — 6자리를 다 누르면 바로 확인한다 */
export function AdminPinGate({ lang, onOk, onCancel }: { lang: UiLang; onOk(): void; onCancel(): void }) {
  const [pin, setPin] = useState('');
  const [lock, setLock] = useState(() => devicePinLock());
  // 잠금 시간이 끝나면 숫자판을 다시 푼다
  useEffect(() => {
    if (!lock.locked) return;
    const h = setTimeout(() => setLock(devicePinLock()), Math.max(0, lock.until - Date.now()) + 50);
    return () => clearTimeout(h);
  }, [lock]);

  const pressKey = (d: string) => {
    if (lock.locked) return;
    const next = (pin + d).slice(0, DEVICE_ADMIN_PIN_LENGTH);
    if (next.length < DEVICE_ADMIN_PIN_LENGTH) {
      setPin(next);
      return;
    }
    const r = tryDevicePin(next);
    setPin('');
    if (r.ok) onOk();
    else setLock(r.lock);
  };

  const key = 'h-14 rounded-2xl bg-slate-800 text-xl font-black text-white active:bg-slate-700 disabled:opacity-40';
  return (
    <div className="fixed inset-0 z-[60] bg-black/85 flex items-center justify-center p-4" {...closeOnBackdrop(onCancel)}>
      <div className="w-full max-w-xs rounded-3xl bg-slate-900 border border-slate-700 p-6 space-y-4">
        <h3 className="text-base font-extrabold text-center">{tr('devpin.title', lang)}</h3>
        <div className="flex justify-center">
          {Array.from({ length: DEVICE_ADMIN_PIN_LENGTH }, (_, i) => (
            <span key={i} className={`mx-1 h-3.5 w-3.5 rounded-full border border-slate-500 ${i < pin.length ? 'bg-emerald-400 border-emerald-400' : ''}`} />
          ))}
        </div>
        <p className="h-4 text-center text-xs font-bold text-rose-300">
          {lock.locked ? tr('devpin.locked', lang) : lock.fails > 0 ? tr('devpin.wrong', lang, { n: lock.fails, max: PIN_MAX_FAILS }) : ''}
        </p>
        <div className="grid grid-cols-3 gap-2">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button key={d} type="button" disabled={lock.locked} onClick={() => pressKey(d)} className={key}>
              {d}
            </button>
          ))}
          <button type="button" onClick={onCancel} className="h-14 rounded-2xl bg-slate-800 text-sm font-bold text-slate-300">
            {t('common.cancel', lang)}
          </button>
          <button type="button" disabled={lock.locked} onClick={() => pressKey('0')} className={key}>
            0
          </button>
          <button type="button" disabled={lock.locked} onClick={() => setPin((p) => p.slice(0, -1))} className={key}>
            ⌫
          </button>
        </div>
      </div>
    </div>
  );
}

export interface AdminScreenProps {
  lang: UiLang;
  storeName: string;
  hubUrl: string;
  connectedToHub: boolean;
  role: KdsRole;
  brightness: number;
  onBrightness(value: number): void;
  onOpenConnection(): void;
  notify(message: string): void;
  onClose(): void;
}

/** 관리자 화면 — PIN 을 통과한 뒤에만 그린다 */
export function AdminScreen(p: AdminScreenProps) {
  const { lang } = p;
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<ApkLatest | 'none' | null>(null);
  const [busy, setBusy] = useState(false);
  const [pinCurrent, setPinCurrent] = useState('');
  const [pinNew, setPinNew] = useState('');
  const [pinAgain, setPinAgain] = useState('');
  const [usingDefaultPin, setUsingDefaultPin] = useState(() => cachedDevicePinInfo().isDefault);

  useEffect(() => {
    void appInfo().then((info) => setVersion(info?.versionName ?? null));
  }, []);

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, DEVICE_ADMIN_PIN_LENGTH);

  const checkUpdate = async () => {
    setBusy(true);
    try {
      setUpdate((await findUpdate(p.hubUrl))?.latest ?? 'none');
    } finally {
      setBusy(false);
    }
  };
  const install = async (latest: ApkLatest) => {
    setBusy(true);
    try {
      await installUpdate(p.hubUrl, latest);
    } catch (e) {
      p.notify(t('adm.updateFailed', lang, { code: String((e as { code?: string; message?: string }).code ?? (e as Error).message) }));
    } finally {
      setBusy(false);
    }
  };
  const savePin = async () => {
    if (pinNew !== pinAgain) {
      p.notify(t('adm.pinMismatch', lang));
      return;
    }
    setBusy(true);
    try {
      const r = await changeDevicePin(p.hubUrl, lang, pinCurrent, pinNew);
      if (!r.ok) {
        p.notify(r.message ?? t('adm.needHub', lang));
        return;
      }
      setPinCurrent('');
      setPinNew('');
      setPinAgain('');
      setUsingDefaultPin(cachedDevicePinInfo().isDefault);
      p.notify(t('adm.pinSaved', lang));
    } finally {
      setBusy(false);
    }
  };

  const card = 'rounded-2xl bg-slate-950 border border-slate-800 p-4 space-y-3';
  const title = 'text-sm font-extrabold text-emerald-400';
  const btn = 'min-h-11 px-4 rounded-xl text-sm font-bold disabled:opacity-40';
  const input = 'w-full rounded-xl bg-slate-900 border border-slate-700 px-3 py-2.5 text-sm text-white';
  const full = DEVICE_ADMIN_PIN_LENGTH;
  return (
    <div className="fixed inset-0 z-[60] bg-slate-950 text-slate-100 overflow-y-auto select-none">
      <div className="max-w-3xl mx-auto p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-black">{t('adm.title', lang)}</h2>
          <button type="button" onClick={p.onClose} className={`${btn} bg-emerald-500 text-slate-950`}>
            {t('common.close', lang)}
          </button>
        </div>

        {usingDefaultPin && <div className="rounded-2xl bg-rose-950/50 border border-rose-700/60 p-3.5 text-sm font-bold text-rose-100">{t('adm.defaultPinWarn', lang)}</div>}

        {/* 이 태블릿 */}
        <div className={card}>
          <div className={title}>{t('adm.status', lang)}</div>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div>
              <span className="text-slate-400">{t('adm.store', lang)}</span> <b>{p.storeName}</b>
            </div>
            <div>
              <span className="text-slate-400">{t('adm.role', lang)}</span> <b>{tr(`kds.role.${p.role}`, lang)}</b>
            </div>
            <div>
              <span className="text-slate-400">{t('adm.hub', lang)}</span>{' '}
              <b className={p.connectedToHub ? 'text-emerald-400' : 'text-rose-400'}>{t(p.connectedToHub ? 'adm.connected' : 'adm.disconnected', lang)}</b>
            </div>
            <div>
              <span className="text-slate-400">{t('adm.version', lang)}</span> <b>{version ?? '-'}</b>
            </div>
            <div className="col-span-2 text-xs text-slate-400 font-mono break-all">{p.hubUrl}</div>
          </div>
        </div>

        {/* 화면 밝기 — 이 태블릿만 */}
        <div className={card}>
          <div className={title}>{t('adm.brightness', lang, { n: p.brightness })}</div>
          <input
            type="range"
            min={BRIGHTNESS_MIN}
            max={BRIGHTNESS_MAX}
            step={BRIGHTNESS_STEP}
            value={p.brightness}
            onChange={(e) => p.onBrightness(Number(e.target.value))}
            className="w-full h-10"
          />
        </div>

        {/* 계산대 연결 */}
        <div className={card}>
          <div className={title}>{t('adm.connection', lang)}</div>
          <button type="button" onClick={p.onOpenConnection} className={`${btn} bg-slate-800 text-slate-100`}>
            {t('adm.openConnection', lang)}
          </button>
        </div>

        {/* 앱 업데이트 */}
        <div className={card}>
          <div className={title}>{t('adm.update', lang)}</div>
          <div className="grid grid-cols-2 gap-2 items-center">
            <button type="button" disabled={busy || !p.connectedToHub} onClick={() => void checkUpdate()} className={`${btn} bg-slate-800 text-slate-100`}>
              {t('adm.checkUpdate', lang)}
            </button>
            {update === 'none' && <span className="text-sm text-slate-300">{t('adm.upToDate', lang)}</span>}
            {update && update !== 'none' && (
              <button type="button" disabled={busy} onClick={() => void install(update)} className={`${btn} bg-emerald-500 text-slate-950`}>
                {t('adm.installUpdate', lang, { v: update.versionName })}
              </button>
            )}
          </div>
        </div>

        {/* 잠금 (기기 소유자 태블릿만 보인다) */}
        <KioskPanel hubUrl={p.hubUrl} lang={lang} appPackage="biz.poscraft.lite.kds" unlocked />

        {/* 관리자 PIN 바꾸기 — 모든 태블릿에 적용 */}
        <div className={card}>
          <div className={title}>{t('adm.pinChange', lang)}</div>
          <div className="grid grid-cols-3 gap-2">
            <input type="password" inputMode="numeric" value={pinCurrent} onChange={(e) => setPinCurrent(digits(e.target.value))} placeholder={t('adm.pinCurrent', lang)} className={input} />
            <input type="password" inputMode="numeric" value={pinNew} onChange={(e) => setPinNew(digits(e.target.value))} placeholder={t('adm.pinNew', lang)} className={input} />
            <input type="password" inputMode="numeric" value={pinAgain} onChange={(e) => setPinAgain(digits(e.target.value))} placeholder={t('adm.pinNewAgain', lang)} className={input} />
          </div>
          <button
            type="button"
            disabled={busy || !p.connectedToHub || pinCurrent.length !== full || pinNew.length !== full || pinAgain.length !== full}
            onClick={() => void savePin()}
            className={`${btn} bg-emerald-500 text-slate-950`}
          >
            {t('adm.pinSave', lang)}
          </button>
          <p className="text-xs text-slate-400 leading-relaxed">{t(p.connectedToHub ? 'adm.pinHint' : 'adm.needHub', lang)}</p>
        </div>
      </div>
    </div>
  );
}
