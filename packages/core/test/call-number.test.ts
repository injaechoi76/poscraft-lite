import { describe, expect, it } from 'vitest';
import { CALL_NO_MAX, CALL_NO_MIN, nextCallNumber } from '../src/index.js';

/**
 * 손님 호출번호 (2026-12-02 사용자 결정 "원본 POS 와 같게" — 원본 order-no.ts):
 * 10~1999 · 영업일 첫 번호 두 자리 무작위 · 이어진 주문 1~3 · 뜸했으면 1분에 2 더(끝 초까지, 상한 없음) · 쓴 번호 건너뜀 · 다 쓰면 범위 밖
 */
describe('손님 호출번호', () => {
  const MIN = 60_000;
  const fixed = (v: number) => () => v;

  it('영업일 첫 번호는 두 자리(10~99)', () => {
    expect(nextCallNumber({ lastCallNo: null, lastIssuedAtMs: null, nowMs: 0, usedToday: new Set(), random: fixed(0) })).toBe(10);
    expect(nextCallNumber({ lastCallNo: null, lastIssuedAtMs: null, nowMs: 0, usedToday: new Set(), random: fixed(0.9999) })).toBe(99);
    for (let i = 0; i < 200; i++) {
      const n = nextCallNumber({ lastCallNo: null, lastIssuedAtMs: null, nowMs: 0, usedToday: new Set() });
      expect(n).toBeGreaterThanOrEqual(10);
      expect(n).toBeLessThanOrEqual(99);
    }
  });

  it('바로 이어진 주문은 1~3 씩 커진다', () => {
    const now = 1_000_000;
    expect(nextCallNumber({ lastCallNo: 50, lastIssuedAtMs: now, nowMs: now, usedToday: new Set([50]), random: fixed(0) })).toBe(51);
    expect(nextCallNumber({ lastCallNo: 50, lastIssuedAtMs: now, nowMs: now, usedToday: new Set([50]), random: fixed(0.9999) })).toBe(53);
  });

  it('뜸했으면 흐른 시간만큼(1분에 2) 더 건너뛴다 — 끝 초까지 세고 상한이 없다', () => {
    const t = 10 * MIN;
    // 1분 30초 → 3 더
    expect(nextCallNumber({ lastCallNo: 100, lastIssuedAtMs: t, nowMs: t + 1.5 * MIN, usedToday: new Set([100]), random: fixed(0) })).toBe(104);
    // 3시간 → 360 더 (예전 Lite 는 120 에서 멈췄다)
    expect(nextCallNumber({ lastCallNo: 100, lastIssuedAtMs: t, nowMs: t + 180 * MIN, usedToday: new Set([100]), random: fixed(0) })).toBe(461);
    // 시계가 뒤로 가면 뜸한 시간은 0
    expect(nextCallNumber({ lastCallNo: 100, lastIssuedAtMs: t, nowMs: t - 5 * MIN, usedToday: new Set([100]), random: fixed(0) })).toBe(101);
  });

  it('범위 끝에서 처음으로 돌고, 오늘 쓴 번호는 건너뛴다', () => {
    const t = 0;
    expect(nextCallNumber({ lastCallNo: CALL_NO_MAX, lastIssuedAtMs: t, nowMs: t, usedToday: new Set([CALL_NO_MAX]), random: fixed(0) })).toBe(CALL_NO_MIN);
    expect(nextCallNumber({ lastCallNo: 200, lastIssuedAtMs: t, nowMs: t, usedToday: new Set([200, 201, 202]), random: fixed(0) })).toBe(203);
  });

  it('범위를 다 쓰면 겹치지 않게 범위 밖으로 이어 간다', () => {
    const all = new Set<number>();
    for (let n = CALL_NO_MIN; n <= CALL_NO_MAX; n++) all.add(n);
    expect(nextCallNumber({ lastCallNo: 500, lastIssuedAtMs: 0, nowMs: 0, usedToday: all, random: fixed(0) })).toBe(CALL_NO_MAX + 1);
    all.add(CALL_NO_MAX + 1);
    expect(nextCallNumber({ lastCallNo: CALL_NO_MAX + 1, lastIssuedAtMs: 0, nowMs: 0, usedToday: all, random: fixed(0) })).toBe(CALL_NO_MAX + 2);
  });
});
