import { describe, expect, it } from 'vitest';
import { alertKey, clockTime, pruneSeenAlerts, shortDateTime, unseenAlertCount } from '../src/alerts.js';

// changeKey: 허브가 알림마다 붙이는 내용 표시(화면 언어와 무관) — 반품이면 반품 번호들
const refund1 = { code: 'REFUND_OCCURRED', changeKey: 'RFD-1' };
const refund2 = { code: 'REFUND_OCCURRED', changeKey: 'RFD-2,RFD-1' };
const soldOut = { code: 'ITEMS_SOLD_OUT', changeKey: 'P1,P2,P3' };

describe('시각 표시 — 휴대폰 언어와 상관없이 시:분', () => {
  it('오후 시각도 잘리지 않고 24시간 시:분으로 나온다 (한국어 휴대폰에서 "오후 6:" 로 잘리던 것)', () => {
    expect(clockTime(new Date(2026, 11, 1, 18, 52, 38))).toBe('18:52');
    expect(clockTime(new Date(2026, 11, 1, 6, 5, 0))).toBe('06:05');
  });

  it('ISO 글자도 휴대폰 시간대의 시:분으로 바꾼다', () => {
    const d = new Date(2026, 11, 1, 9, 7, 0);
    expect(clockTime(d.toISOString())).toBe('09:07');
  });

  it('오늘이 아닌 날의 일은 날짜를 앞에 붙인다', () => {
    const now = new Date(2026, 11, 1, 18, 0, 0);
    expect(shortDateTime(new Date(2026, 11, 1, 12, 10, 0).toISOString(), now)).toBe('12:10');
    expect(shortDateTime(new Date(2026, 10, 29, 12, 10, 0).toISOString(), now)).toBe('11-29 12:10');
  });
});

describe('알림 배지 — 아직 안 본 알림 수', () => {
  it('본 적 없는 알림만 센다', () => {
    expect(unseenAlertCount([refund1, soldOut], [])).toBe(2);
    expect(unseenAlertCount([refund1, soldOut], [alertKey(refund1)])).toBe(1);
    expect(unseenAlertCount([refund1, soldOut], [alertKey(refund1), alertKey(soldOut)])).toBe(0);
  });

  it('본 알림도 내용이 바뀌면(반품 1건 → 2건) 다시 센다', () => {
    expect(unseenAlertCount([refund2], [alertKey(refund1)])).toBe(1);
  });

  it('상황이 끝난 알림의 본 기록은 지운다 — 같은 내용으로 다시 생기면 다시 센다', () => {
    const seen = pruneSeenAlerts([alertKey(refund1), alertKey(soldOut)], [soldOut]);
    expect(seen).toEqual([alertKey(soldOut)]);
    expect(unseenAlertCount([refund1, soldOut], seen)).toBe(1);
  });
});
