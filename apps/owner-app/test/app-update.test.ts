import { describe, expect, it } from 'vitest';
import { updateCheckPlan } from '../src/app-update.js';

/**
 * 새 버전 확인 시점 (2026-12-01 사용자 결정):
 *  - 사장님앱(휴대폰): 로그인 화면이 뜰 때 한 번, 로그인(또는 잠금 해제)해 홈에 들어올 때 한 번 — 주기적으로는 확인하지 않는다.
 *  - 매장 태블릿(KDS · 테이블오더): 늘 켜 두므로 켜진 15초 뒤와 30분마다.
 */
describe('앱 업데이트 확인 시점', () => {
  it('확인 계기(로그인 화면 · 홈)가 주어지면 바로 한 번만 확인한다', () => {
    expect(updateCheckPlan('login')).toEqual({ firstDelayMs: 1_000, repeatMs: null });
    expect(updateCheckPlan('home')).toEqual({ firstDelayMs: 1_000, repeatMs: null });
  });

  it('계기가 없으면(매장 태블릿) 켜진 15초 뒤와 30분마다 확인한다', () => {
    expect(updateCheckPlan(undefined)).toEqual({ firstDelayMs: 15_000, repeatMs: 30 * 60_000 });
  });
});
