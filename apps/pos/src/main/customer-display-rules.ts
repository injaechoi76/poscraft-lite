// 고객용 화면(CDP) 창의 판단 규칙 — Electron 에 의존하지 않아 단위 테스트로 검증한다.

export interface DisplayLike {
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
}

/**
 * 고객 화면을 띄울 모니터를 고른다. 없으면 null.
 * `preferredIndex`(환경 변수 POS_LITE_CDP_DISPLAY)가 유효하면 그 순번의 모니터, 아니면 주 모니터가 아닌 첫 모니터.
 */
export function pickCustomerDisplay<T extends DisplayLike>(displays: readonly T[], primaryId: number, preferredIndex?: string): T | null {
  if (preferredIndex !== undefined && /^\d+$/.test(preferredIndex.trim())) {
    const wanted = displays[Number(preferredIndex.trim())];
    if (wanted) return wanted;
  }
  return displays.find((d) => d.id !== primaryId) ?? null;
}

/** 손님이 고객 화면에서 할 수 있는 동작 */
export type CustomerMemberAction =
  | { type: 'LOOKUP'; phone: string }
  | { type: 'REGISTER'; phone: string; name: string }
  | { type: 'CLEAR' };

/** 고객 화면에서 온 값은 믿지 않는다 — 정해진 모양만 통과시킨다. 아니면 null */
export function parseCustomerMemberAction(raw: unknown): CustomerMemberAction | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as { type?: unknown; phone?: unknown; name?: unknown };
  if (r.type === 'CLEAR') return { type: 'CLEAR' };
  if (r.type !== 'LOOKUP' && r.type !== 'REGISTER') return null;
  const phone = typeof r.phone === 'string' ? r.phone.replace(/[^0-9]/g, '') : '';
  if (phone.length < 4 || phone.length > 15) return null;
  if (r.type === 'LOOKUP') return { type: 'LOOKUP', phone };
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 40) : '';
  return { type: 'REGISTER', phone, name };
}

/** 고객 화면을 띄우는 설치 역할인지 (계산대만 — KDS · 관리자 전용 PC 는 아니다) */
export function isCustomerDisplayRole(role: string): boolean {
  return role === 'ALL_IN_ONE' || role === 'MAIN_POS_ONLY' || role === 'SUB_POS';
}
