import { describe, expect, it } from 'vitest';
import { effectiveOrientation } from '../src/orientation.js';

/**
 * 화면 방향 (2026-12-01 사용자 결정): 관리자 웹의 방향 설정(자동 · 가로 · 세로)은 모든 테이블오더에 적용된다.
 * 태블릿 관리자 화면에서 가로 · 세로를 고르면 그 태블릿은 그 값을 우선한다.
 * 그 뒤 관리자 웹에서 방향 설정을 다른 값으로 바꿔 적용하면 다시 모든 태블릿이 매장 설정을 따른다.
 */
describe('테이블오더 화면 방향 — 매장 설정과 태블릿 설정', () => {
  it('태블릿에서 고른 것이 없으면 매장 설정을 따른다', () => {
    expect(effectiveOrientation('AUTO', null)).toEqual({ mode: 'AUTO', override: null });
    expect(effectiveOrientation('PORTRAIT', null)).toEqual({ mode: 'PORTRAIT', override: null });
  });

  it('태블릿에서 고르면 그 태블릿은 그 값을 우선한다', () => {
    const o = { mode: 'PORTRAIT' as const, storeMode: 'LANDSCAPE' as const };
    expect(effectiveOrientation('LANDSCAPE', o)).toEqual({ mode: 'PORTRAIT', override: o });
  });

  it('고른 뒤에 관리자 웹에서 방향 설정을 다른 값으로 바꾸면 매장 설정을 다시 따른다', () => {
    const o = { mode: 'PORTRAIT' as const, storeMode: 'LANDSCAPE' as const };
    expect(effectiveOrientation('AUTO', o)).toEqual({ mode: 'AUTO', override: null });
  });

  it('저장값이 깨졌으면 없는 것으로 본다', () => {
    expect(effectiveOrientation('LANDSCAPE', { mode: 'SIDEWAYS', storeMode: 'LANDSCAPE' } as never)).toEqual({ mode: 'LANDSCAPE', override: null });
    expect(effectiveOrientation('LANDSCAPE', 'x' as never)).toEqual({ mode: 'LANDSCAPE', override: null });
  });
});
