import { describe, expect, it } from 'vitest';
import { isCustomerDisplayRole, parseCustomerMemberAction, pickCustomerDisplay } from '../src/main/customer-display-rules.js';

const display = (id: number, x: number) => ({ id, bounds: { x, y: 0, width: 1920, height: 1080 } });

describe('고객용 화면(CDP) — 보조 모니터 선택과 고객 입력 검사', () => {
  it('주 모니터가 아닌 첫 모니터에 띄우고, 모니터가 하나뿐이면 띄우지 않는다', () => {
    const main = display(1, 0);
    const second = display(2, 1920);
    const third = display(3, 3840);
    expect(pickCustomerDisplay([main], 1)).toBeNull();
    expect(pickCustomerDisplay([], 1)).toBeNull();
    expect(pickCustomerDisplay([main, second], 1)).toBe(second);
    expect(pickCustomerDisplay([second, main, third], 1)).toBe(second);
    // 보조 모니터가 주 모니터로 지정된 PC: 나머지 모니터가 고객 화면이 된다
    expect(pickCustomerDisplay([main, second], 2)).toBe(main);
  });

  it('환경 변수로 순번을 지정하면 그 모니터를 쓰고, 잘못된 값이면 기본 규칙으로 돌아간다', () => {
    const main = display(1, 0);
    const second = display(2, 1920);
    const third = display(3, 3840);
    expect(pickCustomerDisplay([main, second, third], 1, '2')).toBe(third);
    expect(pickCustomerDisplay([main, second, third], 1, ' 0 ')).toBe(main);
    expect(pickCustomerDisplay([main, second, third], 1, '9')).toBe(second);
    expect(pickCustomerDisplay([main, second, third], 1, 'abc')).toBe(second);
    expect(pickCustomerDisplay([main, second, third], 1, '-1')).toBe(second);
    expect(pickCustomerDisplay([main, second, third], 1, '')).toBe(second);
  });

  it('고객 화면은 계산대 역할에서만 띄운다 (KDS · 관리자 전용 PC 제외)', () => {
    expect(['ALL_IN_ONE', 'MAIN_POS_ONLY', 'SUB_POS'].every(isCustomerDisplayRole)).toBe(true);
    expect(['ADMIN_DB_ONLY', 'KDS_PREP', 'KDS_SERVE', 'KDS_PICKUP', 'KDS_MONITOR', ''].some(isCustomerDisplayRole)).toBe(false);
  });

  it('고객 화면에서 온 회원 동작은 정해진 모양만 통과한다', () => {
    expect(parseCustomerMemberAction({ type: 'CLEAR', extra: 1 })).toEqual({ type: 'CLEAR' });
    expect(parseCustomerMemberAction({ type: 'LOOKUP', phone: '010-1234-5678' })).toEqual({ type: 'LOOKUP', phone: '01012345678' });
    expect(parseCustomerMemberAction({ type: 'REGISTER', phone: '01012345678', name: `  ${'가'.repeat(60)}  ` })).toEqual({
      type: 'REGISTER',
      phone: '01012345678',
      name: '가'.repeat(40),
    });
    expect(parseCustomerMemberAction({ type: 'REGISTER', phone: '01012345678' })).toEqual({ type: 'REGISTER', phone: '01012345678', name: '' });
    for (const bad of [
      null,
      undefined,
      'LOOKUP',
      {},
      { type: 'DELETE_ALL' },
      { type: 'LOOKUP' },
      { type: 'LOOKUP', phone: 12345678 },
      { type: 'LOOKUP', phone: '123' },
      { type: 'LOOKUP', phone: '1'.repeat(16) },
      { type: 'REGISTER', phone: 'abcd' },
    ]) {
      expect(parseCustomerMemberAction(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
