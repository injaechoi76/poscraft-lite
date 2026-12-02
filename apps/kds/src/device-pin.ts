// 태블릿 관리자 PIN (apps/kds · apps/table-order 에 같은 파일) — 2026-12-01 사용자 결정.
// 계산대가 가진 확인용 값(소금 · 해시)을 받아 이 기기에 기억해 두고, PIN 은 이 기기에서 확인한다
// → 계산대가 꺼져 있어도 관리자 화면 · 잠금 칸을 열 수 있다. 한 태블릿에서 바꾸면 계산대가 모든 태블릿에 알린다.
// 한 번도 받지 못한 태블릿은 기본 PIN(000000)으로 확인한다. 5번 틀리면 1분 잠근다(앱을 다시 켜도 유지).
import {
  defaultDeviceAdminPinInfo,
  pinLockAfterFailure,
  readPinLock,
  verifyDeviceAdminPin,
  type DeviceAdminPinInfo,
  type PinLockState,
} from '@poscraft-lite/core';

const INFO_KEY = 'poscraft_lite_device_pin_info';
const LOCK_KEY = 'poscraft_lite_device_pin_lock';

const readJson = (key: string): unknown => {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
};
const writeJson = (key: string, value: unknown): void => {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 저장소를 못 쓰면 다음에 다시 받는다
  }
};

/** 이 기기가 기억하는 확인용 값 (없으면 기본 PIN) */
export function cachedDevicePinInfo(): DeviceAdminPinInfo {
  const v = readJson(INFO_KEY) as Partial<DeviceAdminPinInfo> | null;
  return v && typeof v.salt === 'string' && typeof v.hash === 'string' ? { salt: v.salt, hash: v.hash, isDefault: Boolean(v.isDefault) } : defaultDeviceAdminPinInfo();
}

/** 계산대에서 확인용 값을 받아 기억한다 (켜질 때 · PIN 이 바뀌었다는 방송을 받았을 때). 못 받으면 기억해 둔 값을 그대로 쓴다 */
export async function syncDevicePinInfo(hubUrl: string): Promise<DeviceAdminPinInfo> {
  try {
    const res = await fetch(`${hubUrl.replace(/\/+$/, '')}/api/device-admin/pin-info`);
    if (res.ok) {
      const v = (await res.json()) as DeviceAdminPinInfo;
      if (typeof v.salt === 'string' && typeof v.hash === 'string') writeJson(INFO_KEY, { salt: v.salt, hash: v.hash, isDefault: Boolean(v.isDefault) });
    }
  } catch {
    // 계산대가 꺼져 있다 — 기억해 둔 값으로 확인한다
  }
  return cachedDevicePinInfo();
}

/** 지금 잠금 상태 */
export function devicePinLock(now: number = Date.now()): PinLockState {
  const r = readPinLock(readJson(LOCK_KEY), now);
  if (r.save) writeJson(LOCK_KEY, r.save);
  return r.state;
}

/** PIN 을 확인한다. 틀리면 횟수를 세고(5번째에 1분 잠금) 그 상태를 돌려준다 */
export function tryDevicePin(pin: string, now: number = Date.now()): { ok: true } | { ok: false; lock: PinLockState } {
  const lock = devicePinLock(now);
  if (lock.locked) return { ok: false, lock };
  if (verifyDeviceAdminPin(pin, cachedDevicePinInfo())) {
    window.localStorage.removeItem(LOCK_KEY);
    return { ok: true };
  }
  const next = pinLockAfterFailure(readJson(LOCK_KEY), now);
  writeJson(LOCK_KEY, next.save);
  return { ok: false, lock: next.state };
}

/** 계산대에 새 PIN 을 저장한다 (모든 태블릿에 적용된다). 계산대에 연결되어 있어야 한다 */
export async function changeDevicePin(hubUrl: string, lang: string, currentPin: string, newPin: string): Promise<{ ok: true } | { ok: false; message: string | null }> {
  try {
    const res = await fetch(`${hubUrl.replace(/\/+$/, '')}/api/device-admin/pin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'accept-language': lang },
      body: JSON.stringify({ currentPin, newPin }),
    });
    if (!res.ok) return { ok: false, message: ((await res.json().catch(() => null)) as { message?: string } | null)?.message ?? null };
    await syncDevicePinInfo(hubUrl);
    return { ok: true };
  } catch {
    return { ok: false, message: null };
  }
}
