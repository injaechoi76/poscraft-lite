import { describe, expect, it } from 'vitest';
import { prepareDatabaseBeforeOpen } from '../src/main/restore-startup.js';

// 계산대가 켜질 때: 관리자 웹 [복원]이 준비한 백업으로 바꾼 뒤 DB 를 연다.
// 바꾸다가 멈췄는데 DB 파일이 없으면 새 빈 DB(샘플 매장)를 만들지 않고 멈춘다 (CONTROL N1)
describe('켜질 때 바꾸기 뒤 DB 를 열어도 되는지', () => {
  it('준비된 복원이 없거나 바꾸기가 끝났으면 연다', () => {
    expect(prepareDatabaseBeforeOpen('db', () => null, () => true)).toEqual({ open: true, result: null });
    const result = { applied: true };
    expect(prepareDatabaseBeforeOpen('db', () => result as never, () => true)).toEqual({ open: true, result });
  });

  it('바꾸기가 실패했어도 DB 파일이 제자리에 있으면(되돌려 놓음) 지금 DB 로 연다', () => {
    const r = prepareDatabaseBeforeOpen(
      'db',
      () => {
        throw new Error('EBUSY');
      },
      () => true,
    );
    expect(r).toMatchObject({ open: true, result: null, error: 'EBUSY' });
  });

  it('바꾸기가 실패하고 DB 파일도 없으면 열지 않는다 (새 빈 DB 에 샘플 매장을 심지 않게)', () => {
    const r = prepareDatabaseBeforeOpen(
      'db',
      () => {
        throw new Error('EBUSY');
      },
      () => false,
    );
    expect(r).toEqual({ open: false, result: null, error: 'EBUSY' });
  });
});
