import { describe, expect, it } from 'vitest';
import { ID_EDC_BANKS, IdPaymentConfigSchema, idEdcBanksForPos, resolveIdEdcBanks } from '../src/payments';

/** 인니 은행 EDC — 원본 POS 와 같은 규칙 (은행마다 한 대 · 카탈로그 순서 · 계산대 지정) */
describe('인니 은행 EDC 목록 · 계산대별 은행', () => {
  const cfg = (edcBanks: Record<string, unknown>[]) => IdPaymentConfigSchema.parse({ edcBanks });

  it('카탈로그는 원본과 같은 20개 은행 · 묶음이고, 코드는 겹치지 않는다', () => {
    expect(ID_EDC_BANKS).toHaveLength(20);
    expect(new Set(ID_EDC_BANKS.map((b) => b.code)).size).toBe(20);
    expect(ID_EDC_BANKS.filter((b) => b.group === 'REGIONAL').map((b) => b.code)).toEqual(['BJB', 'JATENG', 'DKI', 'JATIM', 'BPD_BALI']);
  });

  it('은행 한 줄의 기본값은 수기 입력 · 승인번호 필수 · 모든 계산대', () => {
    expect(cfg([{ code: 'BCA' }]).edcBanks[0]).toEqual({
      code: 'BCA', enabled: true, connection: 'MANUAL', mid: '', tid: '', requireApprovalNo: true, posNos: '', defaultPosNos: '',
    });
  });

  it('저장 순서와 상관없이 카탈로그 순서로 돌려준다', () => {
    expect(resolveIdEdcBanks(cfg([{ code: 'BRI' }, { code: 'BCA' }, { code: 'MANDIRI' }])).map((b) => b.code)).toEqual(['BCA', 'MANDIRI', 'BRI']);
  });

  it('예전 설정(켠 은행 목록)만 있으면 그것으로 만든다', () => {
    expect(resolveIdEdcBanks(IdPaymentConfigSchema.parse({ enabledEdcBanks: ['BNI', 'BCA'] })).map((b) => b.code)).toEqual(['BCA', 'BNI']);
  });

  it('계산대마다 쓰는 은행과 첫 은행이 다르다 (사용 계산대 · 기본 계산대)', () => {
    const c = cfg([
      { code: 'BCA', posNos: '01' },
      { code: 'MANDIRI', defaultPosNos: '02' },
      { code: 'BRI', enabled: false },
      { code: 'BNI', posNos: '01, 02', defaultPosNos: '01' },
    ]);
    const main = idEdcBanksForPos(c, '01');
    expect(main.list.map((b) => b.code)).toEqual(['BCA', 'MANDIRI', 'BNI']);
    expect(main.def?.code).toBe('BNI');
    const sub = idEdcBanksForPos(c, '02');
    expect(sub.list.map((b) => b.code)).toEqual(['MANDIRI', 'BNI']);
    expect(sub.def?.code).toBe('MANDIRI');
  });

  it('기본 계산대 * 는 모든 계산대, 지정이 없으면 목록 첫 은행', () => {
    const c = cfg([{ code: 'BCA' }, { code: 'BRI', defaultPosNos: '*' }]);
    expect(idEdcBanksForPos(c, '01').def?.code).toBe('BRI');
    expect(idEdcBanksForPos(cfg([{ code: 'BRI' }, { code: 'BCA' }]), '02').def?.code).toBe('BCA');
  });

  it('켠 은행이 없으면 빈 목록 — 모든 은행을 늘어놓지 않는다', () => {
    // 관리자에서 은행을 모두 빼면 edcBanks · enabledEdcBanks 가 함께 비어 저장된다 (새 매장 기본은 주요 은행 6곳)
    expect(idEdcBanksForPos(IdPaymentConfigSchema.parse({ edcBanks: [], enabledEdcBanks: [] }), '01')).toEqual({ list: [], def: null });
    expect(idEdcBanksForPos(IdPaymentConfigSchema.parse({}), '01').list.map((b) => b.code)).toEqual(['BCA', 'MANDIRI', 'BRI', 'BNI', 'CIMB', 'BSI']);
    expect(idEdcBanksForPos(cfg([{ code: 'BCA', enabled: false }]), '01').list).toEqual([]);
  });
});
