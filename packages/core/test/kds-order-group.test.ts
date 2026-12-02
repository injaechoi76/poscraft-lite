import { describe, expect, it } from 'vitest';
import { groupKdsOrders, type KdsTicketState } from '../src/index.js';

let seq = 0;
const part = (ticketId: string, stationCode: string, state: KdsTicketState, extra: { roundNo?: number; createdAt?: string } = {}) => ({
  kdsTicketId: `KDS-${++seq}`,
  ticketId,
  stationCode,
  roundNo: extra.roundNo ?? 1,
  state,
  createdAt: extra.createdAt ?? `2026-11-28T10:00:${String(seq).padStart(2, '0')}Z`,
});

describe('KDS 주문 단위 완료 판정 — 같은 주문번호는 모든 스테이션 몫이 끝나야 준비 완료', () => {
  it('스테이션이 하나뿐인 주문은 그 몫의 상태를 그대로 따른다', () => {
    expect(groupKdsOrders([part('A', 'HOT', 'COOKING')])[0]).toMatchObject({ ready: false, called: false });
    expect(groupKdsOrders([part('A', 'HOT', 'DONE')])[0]).toMatchObject({ ready: true, called: false });
    expect(groupKdsOrders([part('A', 'HOT', 'CALLED')])[0]).toMatchObject({ ready: true, called: true });
  });

  it('여러 스테이션에 걸린 주문은 하나라도 조리 중이면 준비 중이다 (번호는 한 번만 나온다)', () => {
    const groups = groupKdsOrders([part('A', 'HOT', 'DONE'), part('A', 'COLD', 'COOKING'), part('A', 'GRILL', 'RECEIVED')]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.parts).toHaveLength(3);
    expect(groups[0]!.ready).toBe(false);
    expect(groups[0]!.called).toBe(false);
    expect(groups[0]!.active.filter((p) => p.state === 'DONE').map((p) => p.stationCode)).toEqual(['HOT']);
  });

  it('모든 몫이 조리 완료(또는 호출)이면 준비 완료다', () => {
    expect(groupKdsOrders([part('A', 'HOT', 'DONE'), part('A', 'COLD', 'DONE')])[0]).toMatchObject({ ready: true, called: false });
    expect(groupKdsOrders([part('A', 'HOT', 'CALLED'), part('A', 'COLD', 'DONE')])[0]).toMatchObject({ ready: true, called: true });
  });

  it('한 몫만 먼저 호출됐어도 다른 몫이 조리 중이면 준비 중이다', () => {
    expect(groupKdsOrders([part('A', 'HOT', 'CALLED'), part('A', 'COLD', 'COOKING')])[0]).toMatchObject({ ready: false, called: false });
  });

  it('이미 건넨 몫(PICKED)과 취소된 몫은 판정에서 빼고, 남은 몫이 없으면 주문이 목록에서 빠진다', () => {
    expect(groupKdsOrders([part('A', 'HOT', 'PICKED'), part('A', 'COLD', 'COOKING')])[0]).toMatchObject({ ready: false });
    expect(groupKdsOrders([part('A', 'HOT', 'PICKED'), part('A', 'COLD', 'DONE')])[0]).toMatchObject({ ready: true });
    expect(groupKdsOrders([part('A', 'HOT', 'CANCELLED'), part('A', 'COLD', 'DONE')])[0]).toMatchObject({ ready: true });
    expect(groupKdsOrders([part('A', 'HOT', 'PICKED'), part('A', 'COLD', 'CANCELLED')])).toEqual([]);
  });

  it('추가 주문(다른 회차)도 같은 주문번호로 묶는다', () => {
    const groups = groupKdsOrders([part('A', 'HOT', 'DONE', { roundNo: 1 }), part('A', 'HOT', 'COOKING', { roundNo: 2 })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.ready).toBe(false);
  });

  it('주문끼리는 섞이지 않고, 먼저 들어온 주문이 앞에 온다', () => {
    const groups = groupKdsOrders([
      part('B', 'HOT', 'DONE', { createdAt: '2026-11-28T10:05:00Z' }),
      part('A', 'HOT', 'COOKING', { createdAt: '2026-11-28T10:01:00Z' }),
      part('B', 'COLD', 'DONE', { createdAt: '2026-11-28T10:05:01Z' }),
    ]);
    expect(groups.map((g) => [g.key, g.ready])).toEqual([
      ['A', false],
      ['B', true],
    ]);
    expect(groups[1]!.head.stationCode).toBe('HOT');
  });
});
