import { describe, expect, it } from 'vitest';
import { deviceDisplayName, deviceKindName } from '../src/device-label.js';

// 기기 목록에 KDS 가 "KDS (MONITOR)"처럼 역할 코드로 보이던 것 — 화면 언어의 역할 이름으로 보인다.
// 보내는 값(이름표 · 기기 종류 · 역할)과 API 는 그대로 두고 보여 줄 때만 바꾼다.
describe('기기 이름 표시', () => {
  it('KDS 는 역할 이름으로: "KDS · 전체 모니터"', () => {
    const kds = { label: 'KDS (MONITOR)', deviceKind: 'KDS_PC', kdsRole: 'MONITOR' };
    expect(deviceDisplayName(kds, 'ko')).toBe('KDS · 전체 모니터');
    expect(deviceDisplayName(kds, 'en')).toBe('KDS · Overview Monitor');
    expect(deviceDisplayName(kds, 'id')).toBe('KDS · Monitor keseluruhan');
    expect(deviceDisplayName({ ...kds, kdsRole: 'PREP' }, 'ko')).toBe('KDS · 주방 모니터');
  });

  it('역할이 없거나 모르는 값이면 기기가 보낸 이름표 그대로 (테이블오더 · 보조 계산대는 이미 매장 언어 이름표)', () => {
    expect(deviceDisplayName({ label: '테이블 T01', deviceKind: 'TABLE_ORDER_APK', kdsRole: null }, 'en')).toBe('테이블 T01');
    expect(deviceDisplayName({ label: 'KDS (EXPO)', deviceKind: 'KDS_PC', kdsRole: 'EXPO' }, 'ko')).toBe('KDS (EXPO)');
    expect(deviceDisplayName({ label: null, deviceKind: 'KDS_APK', kdsRole: null }, 'ko')).toBeNull();
  });

  it('기기 종류도 코드 대신 화면 언어 이름으로, 모르는 종류는 코드 그대로', () => {
    expect(deviceKindName('KDS_PC', 'ko')).toBe('KDS PC');
    expect(deviceKindName('TABLE_ORDER_APK', 'en')).toBe('Table order tablet');
    expect(deviceKindName('SUB_POS', 'id')).toBe('Kasir pendukung');
    expect(deviceKindName('SOMETHING_NEW', 'ko')).toBe('SOMETHING_NEW');
  });
});
