// 화면 밝기 (2026-12-02 사용자 결정 — 원본 POS 와 같은 방식): 태블릿 관리자 화면에서 10~100% 를 고른다.
// 시스템 밝기를 바꾸지 않고, 앱 화면 위에 누르기를 막지 않는 검은 막을 덮는다(권한 · 네이티브 기능 없음). 이 기기에만 저장한다.

export const BRIGHTNESS_MIN = 10;
export const BRIGHTNESS_MAX = 100;
export const BRIGHTNESS_STEP = 10;

const KEY = 'poscraft_lite_brightness';

/** 저장값을 10~100 의 10 단위로 맞춘다. 깨졌으면 100 */
export function normalizeBrightness(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return BRIGHTNESS_MAX;
  const stepped = Math.round(n / BRIGHTNESS_STEP) * BRIGHTNESS_STEP;
  return Math.min(BRIGHTNESS_MAX, Math.max(BRIGHTNESS_MIN, stepped));
}

/** 검은 막의 불투명도 — 100% 면 0(막 없음), 10% 면 0.765 (원본과 같은 비율: (100-밝기)/100 × 0.85) */
export function brightnessCoverOpacity(brightness: number): number {
  const b = normalizeBrightness(brightness);
  return Math.round(((BRIGHTNESS_MAX - b) / 100) * 0.85 * 1000) / 1000;
}

export function loadBrightness(): number {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw === null ? BRIGHTNESS_MAX : normalizeBrightness(raw);
  } catch {
    return BRIGHTNESS_MAX;
  }
}

export function saveBrightness(value: number): number {
  const v = normalizeBrightness(value);
  try {
    window.localStorage.setItem(KEY, String(v));
  } catch {
    // 저장소를 못 쓰면 이번에만 적용된다
  }
  return v;
}
