import { z } from 'zod';

/**
 * POSCraft Lite 확정 KDS 4종 역할 (패스 EXPO 는 제외, 서빙은 기존 SERVE 방식 그대로 유지)
 * - PREP    : 주방 조리 모니터 (코너별 접수·조리중·완료·품절)
 * - SERVE   : 서빙 모니터 (조리 끝난 코너 몫 테이블 서빙 / 포장·호출번호 픽업 완료 처리)
 * - PICKUP  : 픽업 모니터 (손님용 DID — 준비중 / 준비완료 2열 + 호출 알림음·음성)
 * - MONITOR : 전체 모니터 (관리자용 전 과정 읽기 전용 현황판)
 */
export const KDS_ROLES = ['PREP', 'SERVE', 'PICKUP', 'MONITOR'] as const;
export const KdsRoleSchema = z.enum(KDS_ROLES);
export type KdsRole = z.infer<typeof KdsRoleSchema>;

export const KDS_TICKET_STATES = ['RECEIVED', 'COOKING', 'DONE', 'CALLED', 'PICKED', 'CANCELLED'] as const;
export const KdsTicketStateSchema = z.enum(KDS_TICKET_STATES);
export type KdsTicketState = z.infer<typeof KdsTicketStateSchema>;

const ALLOWED_TRANSITIONS: Record<KdsTicketState, readonly KdsTicketState[]> = {
  RECEIVED: ['COOKING', 'DONE', 'PICKED', 'CANCELLED'],
  COOKING: ['RECEIVED', 'DONE', 'PICKED', 'CANCELLED'],
  DONE: ['RECEIVED', 'COOKING', 'CALLED', 'PICKED'],
  CALLED: ['RECEIVED', 'DONE', 'PICKED'],
  PICKED: ['RECEIVED', 'DONE'],
  CANCELLED: [],
};

export function canTransitionKdsState(from: KdsTicketState, to: KdsTicketState, actorRole: KdsRole): boolean {
  if (actorRole === 'MONITOR') return false; // 전체 모니터는 완전 읽기 전용
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * 손님 픽업 모니터(PICKUP) 및 서빙 모니터(SERVE) 우측 '픽업' 열 대상 판정 (원본 확정 규칙):
 * - 포장(TAKEOUT) 주문이거나, 테이블 번호 없이 호출번호(callNo)로 부르는 선불 주문만 픽업 대상이다.
 * - 테이블에서 식사하는 매장 주문(DINE_IN + tableId 있음)은 호출번호가 있어도 테이블 서빙 대상이다.
 */
export function isPickupTargetOrder(order: { serviceType: 'DINE_IN' | 'TAKEOUT'; tableId: string | null; callNo: number | null }): boolean {
  if (order.serviceType === 'TAKEOUT') return true;
  return order.tableId === null && order.callNo !== null;
}

/** 손님 호출번호 범위 (두 자리 ~ 네 자리) */
export const CALL_NO_MIN = 10;
export const CALL_NO_MAX = 1999;

/**
 * 손님 호출번호(테이블 없이 바로 결제한 주문 — 포장 · 카운터 주문). 원본 POS 규칙(order-no.ts, 2026-11-13 확정)을 그대로 따른다:
 *   - 10 ~ 1999. 영업일 첫 번호는 두 자리(10~99) 무작위.
 *   - 바로 이어진 주문은 1~3 씩, 주문이 뜸했으면 흐른 시간만큼 더 건너뛴다(1분에 2, 끝 초까지 셈 · 상한 없음).
 *     비슷한 때 주문한 손님은 번호가 비슷하고 번호는 계속 커지므로 차례를 짐작할 수 있다. 번호 차이에 시간이 섞여 그날 주문 수는 드러나지 않는다.
 *   - 범위 끝에서 처음으로 돌고, 오늘 쓴 번호는 건너뛴다. 다 쓰면 범위 밖으로 이어 간다(주문을 막지 않고 겹치지도 않게).
 *   영수증 번호 · 매출 집계와는 무관하다. (원본의 계산대별 범위 나누기는 Lite 에 메인 계산대가 하나라 없다)
 */
export function nextCallNumber(params: {
  lastCallNo: number | null;
  lastIssuedAtMs: number | null;
  nowMs: number;
  usedToday: ReadonlySet<number>;
  /** 0 이상 1 미만 (시험용) */
  random?: () => number;
}): number {
  const random = params.random ?? Math.random;
  const lo = CALL_NO_MIN;
  const hi = CALL_NO_MAX;
  const size = hi - lo + 1;
  const wrap = (n: number) => lo + ((((n - lo) % size) + size) % size);
  const prev = params.lastCallNo;
  let n: number;
  if (prev === null || prev < lo || prev > hi) {
    n = lo + Math.floor(random() * Math.min(90, size));
  } else {
    // 시계가 뒤로 갔거나 시각을 모르면 뜸한 시간은 0 으로 본다
    const gapMin = params.lastIssuedAtMs !== null && params.nowMs > params.lastIssuedAtMs ? (params.nowMs - params.lastIssuedAtMs) / 60_000 : 0;
    n = wrap(prev + 1 + Math.floor(random() * 3) + Math.floor(gapMin * 2));
  }
  for (let i = 0; i < size; i++) {
    if (!params.usedToday.has(n)) return n;
    n = wrap(n + 1);
  }
  return Math.max(hi, ...params.usedToday) + 1;
}

/** 주문 단위로 묶는 데 필요한 최소 정보 (KDS 보드 카드 = 주문의 스테이션별 몫) */
export interface KdsOrderPartLike {
  kdsTicketId: string;
  ticketId: string;
  state: KdsTicketState;
  createdAt: string;
}

export interface KdsOrderGroup<T extends KdsOrderPartLike> {
  /** 주문 티켓 ID — 같은 주문번호(호출번호)는 하나로 묶인다 */
  key: string;
  /** 가장 먼저 만들어진 몫 (이름표 · 호출번호의 기준) */
  head: T;
  /** 이 주문의 모든 스테이션 몫 */
  parts: T[];
  /** 아직 손님에게 가지 않은 몫 (접수 · 조리 중 · 조리 완료 · 호출) */
  active: T[];
  /** 남은 몫이 모두 조리 완료(또는 호출) — 하나라도 접수·조리 중이면 false */
  ready: boolean;
  /** 준비가 끝났고 손님을 호출했다 */
  called: boolean;
}

/**
 * 스테이션별 몫을 주문 단위로 묶는다 (원본 확정 규칙: "픽업은 번호 하나로 손님을 부르므로 모든 몫이 끝나야 준비 완료").
 * - 같은 주문번호가 여러 스테이션(주방 · 그릴 · 음료)에 걸려 있으면 전부 끝나야 준비 완료, 아니면 준비 중이다.
 * - 이미 건넨 몫(PICKED)과 취소된 몫(CANCELLED)은 판정에서 빼고, 남은 몫이 없는 주문은 목록에서 빠진다.
 * - 추가 주문(다른 회차)도 같은 주문번호이므로 함께 묶는다 — 손님용 화면에 같은 번호가 두 번 나오지 않게.
 */
export function groupKdsOrders<T extends KdsOrderPartLike>(cards: readonly T[]): KdsOrderGroup<T>[] {
  const byOrder = new Map<string, T[]>();
  for (const card of cards) {
    const list = byOrder.get(card.ticketId);
    if (list) list.push(card);
    else byOrder.set(card.ticketId, [card]);
  }
  const groups: KdsOrderGroup<T>[] = [];
  for (const [key, parts] of byOrder) {
    const active = parts.filter((p) => p.state !== 'PICKED' && p.state !== 'CANCELLED');
    if (active.length === 0) continue;
    const head = [...parts].sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]!;
    const ready = active.every((p) => p.state === 'DONE' || p.state === 'CALLED');
    groups.push({ key, head, parts, active, ready, called: ready && active.some((p) => p.state === 'CALLED') });
  }
  return groups.sort((a, b) => a.head.createdAt.localeCompare(b.head.createdAt));
}
