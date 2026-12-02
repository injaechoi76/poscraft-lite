// 테이블오더 화면 방향 (2026-12-01 사용자 결정): 관리자 웹의 방향 설정(자동 · 가로 · 세로)은 모든 테이블오더에 적용된다.
// 태블릿 관리자 화면에서 가로 · 세로를 고르면 그 태블릿은 그 값을 우선한다(이 기기에만 저장).
// 그 뒤 관리자 웹에서 방향 설정을 다른 값으로 바꿔 적용하면 다시 매장 설정을 따른다 — 그래서 고를 때의 매장 설정을 함께 적어 둔다.

export type OrientationMode = 'AUTO' | 'PORTRAIT' | 'LANDSCAPE';

export interface OrientationOverride {
  mode: 'PORTRAIT' | 'LANDSCAPE';
  /** 이 태블릿에서 고를 때의 매장 설정 */
  storeMode: OrientationMode;
}

const KEY = 'poscraft_lite_to_orientation';

/** 지금 따라야 할 방향과, 아직 살아 있는 태블릿 설정(없거나 매장 설정이 바뀌어 끝났으면 null) */
export function effectiveOrientation(storeMode: OrientationMode, override: OrientationOverride | null): { mode: OrientationMode; override: OrientationOverride | null } {
  const valid =
    override !== null && typeof override === 'object' && (override.mode === 'PORTRAIT' || override.mode === 'LANDSCAPE') && override.storeMode === storeMode ? override : null;
  return { mode: valid ? valid.mode : storeMode, override: valid };
}

export function loadOrientationOverride(): OrientationOverride | null {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as OrientationOverride | null;
  } catch {
    return null;
  }
}

export function saveOrientationOverride(value: OrientationOverride | null): void {
  try {
    if (value) window.localStorage.setItem(KEY, JSON.stringify(value));
    else window.localStorage.removeItem(KEY);
  } catch {
    // 저장소를 못 쓰면 매장 설정을 따른다
  }
}
