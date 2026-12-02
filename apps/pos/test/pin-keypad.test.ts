import { describe, expect, it } from 'vitest';
import { applyPinKey } from '../src/renderer/PinKeypad';

describe('계산대 로그인 숫자 키패드', () => {
  it('숫자는 뒤에 붙고, 정한 자리 수를 넘지 않는다', () => {
    expect(applyPinKey('12', '3', 6)).toBe('123');
    expect(applyPinKey('123456', '7', 6)).toBe('123456');
  });

  it('⌫ 는 한 자, C 는 모두 지운다', () => {
    expect(applyPinKey('1234', '⌫', 6)).toBe('123');
    expect(applyPinKey('', '⌫', 6)).toBe('');
    expect(applyPinKey('1234', 'C', 6)).toBe('');
  });
});
