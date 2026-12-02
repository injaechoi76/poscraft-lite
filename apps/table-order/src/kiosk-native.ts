// 매장 태블릿 키오스크 잠금(PosCraftKiosk 네이티브 플러그인)을 부르는 얇은 층 — tools/android/kiosk 원본과 짝. 브라우저에서는 "없음".
export interface KioskStatus {
  available: boolean;
  isDeviceOwner: boolean;
  locked: boolean;
  wantsLock: boolean;
}

interface KioskPlugin {
  status(): Promise<KioskStatus>;
  lock(): Promise<KioskStatus>;
  unlock(): Promise<KioskStatus>;
  releaseDeviceOwner(): Promise<KioskStatus>;
  openSettings(): Promise<KioskStatus>;
}

const plugin = (): KioskPlugin | null =>
  (window as unknown as { Capacitor?: { Plugins?: { PosCraftKiosk?: KioskPlugin } } }).Capacitor?.Plugins?.PosCraftKiosk ?? null;

const NONE: KioskStatus = { available: false, isDeviceOwner: false, locked: false, wantsLock: false };

export async function kioskStatus(): Promise<KioskStatus> {
  const p = plugin();
  if (!p) return NONE;
  return p.status().catch(() => NONE);
}

/** 잠그기 · 풀기 · 기기 소유자 해제 · 설정 열기 (실패하면 오류 코드를 던진다 — NOT_DEVICE_OWNER · LOCKED) */
export async function kioskAction(action: 'lock' | 'unlock' | 'releaseDeviceOwner' | 'openSettings'): Promise<KioskStatus> {
  const p = plugin();
  if (!p) return NONE;
  return p[action]();
}
