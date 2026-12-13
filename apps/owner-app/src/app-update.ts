import { PLAY } from '../../../tools/android/owner/flavor';
// 앱 업데이트 (APK 인앱 업데이트) — 메인 계산대가 가진 최신 APK 를 같은 공유기에서 받아 설치한다 (인터넷 · 스토어 없음).
// 허브 GET /api/apk/latest 의 버전 번호가 이 앱보다 크면 /downloads/<파일> 을 받고, 네이티브(PosCraftNative.installUpdate)가
// SHA-256 · 패키지 이름 · 버전을 확인한 뒤 설치한다. 기기 소유자(잠긴 매장 태블릿)는 확인 없이, 그 밖의 기기는 안드로이드 확인 창을 거친다.
// (apps/kds · apps/table-order · apps/owner-app 에 같은 파일)
import { useCallback, useEffect, useRef, useState } from 'react';

export interface AppInfo {
  packageName: string;
  versionCode: number;
  versionName?: string;
  deviceOwner: boolean;
  canRequestInstall: boolean;
  /** 안드로이드 기기 고유값 (같은 서명 키면 다시 깔아도 같다) */
  androidId?: string;
}

export interface ApkLatest {
  file: string;
  url: string;
  packageName: string;
  versionCode: number;
  versionName: string;
  sha256: string;
  size: number;
}

interface NativeUpdatePlugin {
  appInfo?(): Promise<AppInfo>;
  installUpdate?(o: { url: string; sha256: string }): Promise<{ started: boolean; deviceOwner: boolean }>;
}

const plugin = (): NativeUpdatePlugin | null =>
  (window as unknown as { Capacitor?: { Plugins?: { PosCraftNative?: NativeUpdatePlugin } } }).Capacitor?.Plugins?.PosCraftNative ?? null;

let cachedInfo: AppInfo | null = null;

/** 이 앱의 버전 (브라우저 · 예전 앱이면 null) */
export async function appInfo(): Promise<AppInfo | null> {
  if (cachedInfo) return cachedInfo;
  const p = plugin();
  if (!p?.appInfo) return null;
  cachedInfo = await p.appInfo().catch(() => null);
  return cachedInfo;
}

/** 기기 하트비트에 싣는 버전 이름 (관리자 웹 기기 목록에 보인다) */
export async function appVersionLabel(): Promise<string | undefined> {
  const info = await appInfo();
  return info?.versionName ?? (info ? String(info.versionCode) : undefined);
}

/** 기기 하트비트에 싣는 기기 고유값 — 허브가 같은 태블릿의 옛 줄을 지운다 */
export async function hardwareIdLabel(): Promise<string | undefined> {
  return (await appInfo())?.androidId || undefined;
}

/** 계산대에 이 앱의 새 버전이 있으면 돌려준다 */
export async function findUpdate(hubUrl: string): Promise<{ info: AppInfo; latest: ApkLatest } | null> {
  if (PLAY) return null;
  const info = await appInfo();
  if (!info) return null;
  try {
    const res = await fetch(`${hubUrl.replace(/\/+$/, '')}/api/apk/latest`);
    if (!res.ok) return null;
    const body = (await res.json()) as { apps?: ApkLatest[] };
    const latest = (body.apps ?? []).find((a) => a.packageName === info.packageName);
    return latest && latest.versionCode > info.versionCode ? { info, latest } : null;
  } catch {
    return null;
  }
}

/** 새 APK 를 받아 설치한다 (성공하면 앱이 새 버전으로 다시 켜진다). 실패하면 오류 코드를 던진다 — NEED_PERMISSION · CHECKSUM · NOT_NEWER … */
export async function installUpdate(hubUrl: string, latest: ApkLatest): Promise<void> {
  if (PLAY) throw new Error('UNSUPPORTED');
  const p = plugin();
  if (!p?.installUpdate) throw new Error('UNSUPPORTED');
  await p.installUpdate({ url: `${hubUrl.replace(/\/+$/, '')}${latest.url}`, sha256: latest.sha256 });
}

// 마지막으로 화면을 만진 때 — 잠긴 매장 태블릿은 아무도 만지지 않는 조용한 때만 스스로 업데이트한다
let lastTouchAt = Date.now();
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => (lastTouchAt = Date.now()), true);
}
export const idleMs = (): number => Date.now() - lastTouchAt;

/** 잠긴 매장 태블릿이 스스로 업데이트하기 전에 기다리는 무조작 시간 */
export const AUTO_UPDATE_IDLE_MS = 2 * 60 * 1000;

/**
 * 언제 확인하는가. 계기(recheckKey)를 주는 앱(사장님앱: 로그인 화면 · 홈 진입)은 그때마다 바로 한 번만 확인하고,
 * 주지 않는 앱(늘 켜 두는 매장 태블릿)은 켜진 15초 뒤와 30분마다 확인한다.
 */
export function updateCheckPlan(recheckKey: string | undefined): { firstDelayMs: number; repeatMs: number | null } {
  return recheckKey === undefined ? { firstDelayMs: 15_000, repeatMs: 30 * 60_000 } : { firstDelayMs: 1_000, repeatMs: null };
}

/**
 * 화면용: 계산대에 새 버전이 있는지 확인한다(시점은 updateCheckPlan). 잠긴 매장 태블릿(기기 소유자)은 2분 넘게 아무도 만지지 않고
 * isQuiet() 가 참이면 스스로 설치한다(실패하면 다시 자동으로 시도하지 않고 [업데이트] 버튼만 남긴다).
 * recheckKey: 값이 바뀔 때마다 다시 확인한다 (사장님앱이 로그인 화면 ↔ 홈을 오갈 때).
 */
export function useAppUpdate(hubUrl: string | null, isQuiet: () => boolean, recheckKey?: string) {
  if (PLAY) hubUrl = null;
  const [offer, setOffer] = useState<ApkLatest | null>(null);
  const [deviceOwner, setDeviceOwner] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const quietRef = useRef(isQuiet);
  quietRef.current = isQuiet;
  const autoFailedRef = useRef(false);

  useEffect(() => {
    if (!hubUrl) return;
    let alive = true;
    const check = async () => {
      const u = await findUpdate(hubUrl);
      if (!alive) return;
      setOffer(u?.latest ?? null);
      setDeviceOwner(Boolean(u?.info.deviceOwner));
    };
    const plan = updateCheckPlan(recheckKey);
    const first = setTimeout(() => void check(), plan.firstDelayMs);
    const every = plan.repeatMs === null ? null : setInterval(() => void check(), plan.repeatMs);
    return () => {
      alive = false;
      clearTimeout(first);
      if (every !== null) clearInterval(every);
    };
  }, [hubUrl, recheckKey]);

  const install = useCallback(async () => {
    if (!offer || !hubUrl) return;
    setBusy(true);
    setError(null);
    try {
      await installUpdate(hubUrl, offer);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setError(String(err.code ?? err.message ?? e));
      throw e;
    } finally {
      setBusy(false);
    }
  }, [offer, hubUrl]);

  useEffect(() => {
    if (!offer || !deviceOwner || !hubUrl) return;
    const timer = setInterval(() => {
      if (autoFailedRef.current || idleMs() < AUTO_UPDATE_IDLE_MS || !quietRef.current()) return;
      void install().catch(() => {
        autoFailedRef.current = true;
      });
    }, 30_000);
    return () => clearInterval(timer);
  }, [offer, deviceOwner, hubUrl, install]);

  return { offer, deviceOwner, busy, error, install };
}
