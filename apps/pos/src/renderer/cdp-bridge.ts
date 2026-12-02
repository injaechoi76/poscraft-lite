// 계산대 창 ↔ 고객 화면 창 연결 (Electron 설치본에서만 있다 — 브라우저로 연 /pos 에서는 null).
// 실제 전달은 메인 프로세스가 맡는다 (apps/pos/src/main/customer-display.ts · preload.cts).
import type { MembershipPolicy, StoreAdsConfig, UiLang } from '@poscraft-lite/core';
import type { MemberDto } from './api';

/** 계산대 창이 고객 화면 창에 보내는 내용 (그대로 직렬화되어 전달된다) */
export interface CustomerDisplayView {
  storeName: string;
  idleMessage: string;
  currencySymbol: string;
  lang: UiLang;
  memberEnabled: boolean;
  membershipPolicy?: MembershipPolicy;
  adsConfig?: StoreAdsConfig;
  items: { name: string; qty: number; amount: number }[];
  total: number;
  selectedMember: MemberDto | null;
}

/** 손님이 고객 화면에서 누른 회원 동작 — 계산대 창이 로그인 세션으로 대신 처리한다 */
export type CustomerMemberAction =
  | { type: 'LOOKUP'; phone: string }
  | { type: 'REGISTER'; phone: string; name: string }
  | { type: 'CLEAR' };

export interface CustomerMemberResult {
  ok: boolean;
  member?: MemberDto | null;
  message?: string;
}

export interface CustomerDisplayStatus {
  enabled: boolean;
  open: boolean;
  detail: string;
}

interface CdpBridge {
  configure(cfg: { enabled: boolean }): void;
  update(view: CustomerDisplayView): void;
  getStatus(): Promise<CustomerDisplayStatus>;
  onStatus(cb: (status: CustomerDisplayStatus) => void): () => void;
  onMemberAction(cb: (id: number, action: CustomerMemberAction) => void): () => void;
  replyMemberAction(id: number, result: CustomerMemberResult): void;
  getView(): Promise<CustomerDisplayView | null>;
  onView(cb: (view: CustomerDisplayView) => void): () => void;
  memberAction(action: CustomerMemberAction): Promise<CustomerMemberResult>;
}

export const cdpBridge: CdpBridge | null = (window as unknown as { posCraftBridge?: { cdp?: CdpBridge } }).posCraftBridge?.cdp ?? null;

/** 이 창이 보조 모니터에 뜬 고객 화면 창인지 (`?cdp=1`) */
export const isCustomerDisplayWindow = new URLSearchParams(window.location.search).get('cdp') === '1';
