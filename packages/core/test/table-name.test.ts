import { describe, expect, it } from 'vitest';
import { isTableNumberLabel, legacyTableLabelToNumber, tableDisplayName } from '../src/index.js';

/**
 * 테이블 이름 (2026-12-01 사용자 결정): 관리자 웹에서는 번호만 정하고, 화면은 보는 사람의 언어로 "[테이블] [번호]"를 붙여 보인다.
 * (예전에는 "1번" · "Meja 1" 같은 글자를 만들 때의 언어로 저장해, 국가를 바꾸면 옛 언어가 남았다)
 */
describe('테이블 이름 표시', () => {
  it('번호는 보는 사람의 언어로 붙여 보인다', () => {
    expect(tableDisplayName('7', 'ko')).toBe('테이블 7');
    expect(tableDisplayName('7', 'en')).toBe('Table 7');
    expect(tableDisplayName('7', 'id')).toBe('Meja 7');
    expect(tableDisplayName('7', 'zh')).toBe('7号桌');
    expect(tableDisplayName('7', 'ja')).toBe('テーブル7');
  });

  it('번호가 아닌 이름(아직 바꾸지 않은 예전 자료)은 그대로 보인다', () => {
    expect(tableDisplayName('테라스 A', 'en')).toBe('테라스 A');
    expect(tableDisplayName('', 'ko')).toBe('');
    expect(tableDisplayName(null, 'ko')).toBe('');
  });

  it('테이블 번호는 1~4자리 숫자다 (0 으로 시작하지 않는다)', () => {
    expect(isTableNumberLabel('1')).toBe(true);
    expect(isTableNumberLabel('120')).toBe(true);
    expect(isTableNumberLabel('007')).toBe(false);
    expect(isTableNumberLabel('0')).toBe(false);
    expect(isTableNumberLabel('12345')).toBe(false);
    expect(isTableNumberLabel('1번')).toBe(false);
    expect(isTableNumberLabel('A1')).toBe(false);
  });

  it('예전에 프로그램이 만든 이름은 번호로 바꿀 수 있고, 사람이 지은 이름은 건드리지 않는다', () => {
    expect(legacyTableLabelToNumber('1번')).toBe('1');
    expect(legacyTableLabelToNumber('Meja 12')).toBe('12');
    expect(legacyTableLabelToNumber('Table 3')).toBe('3');
    expect(legacyTableLabelToNumber('4号桌')).toBe('4');
    expect(legacyTableLabelToNumber('5番')).toBe('5');
    expect(legacyTableLabelToNumber('9')).toBe('9');
    expect(legacyTableLabelToNumber('테라스 A')).toBeNull();
    expect(legacyTableLabelToNumber('룸 1번')).toBeNull();
  });
});
