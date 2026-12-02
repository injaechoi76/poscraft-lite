import { describe, expect, it } from 'vitest';
import { brightnessCoverOpacity, normalizeBrightness } from '../src/brightness.js';

// 화면 밝기 (2026-12-02 사용자 결정 — 원본 POS 와 같은 방식): 10~100%, 화면 위에 검은 막을 덮는다.
describe('화면 밝기', () => {
  it('저장값은 10~100 의 10 단위로 맞추고, 깨졌으면 100 이다', () => {
    expect(normalizeBrightness(70)).toBe(70);
    expect(normalizeBrightness('40')).toBe(40);
    expect(normalizeBrightness(44)).toBe(40);
    expect(normalizeBrightness(0)).toBe(10);
    expect(normalizeBrightness(250)).toBe(100);
    expect(normalizeBrightness('abc')).toBe(100);
  });

  it('100% 면 막이 없고, 낮출수록 짙어지되 10% 에서도 화면이 보인다', () => {
    expect(brightnessCoverOpacity(100)).toBe(0);
    expect(brightnessCoverOpacity(50)).toBe(0.425);
    expect(brightnessCoverOpacity(10)).toBe(0.765);
  });
});
