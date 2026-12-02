// 코어가 내주는 공용 라벨(카드사 · 은행 · VAN · 결제 수단 · POS 권한 · 세금 프로필 이름 등)의 번역표.
//
// 라벨 원문(한국어)을 키로 쓴다 — 라벨 상수의 모양을 바꾸지 않고도 화면이 `coreLabel(원문, 언어)` 로 감싸기만 하면 된다.
// 표에 없는 원문은 그대로 돌려준다 (고유명사처럼 번역하지 않는 것은 넣지 않아도 된다).
// 표 본체는 labels-i18n.ts 에 있다 (payments.ts · store-policies.ts · countries.ts 의 라벨 원문 → en / id / zh / ja).
import type { UiLang } from './countries.js';
import { CORE_LABEL_TABLE } from './labels-i18n.js';

export type LabelTranslations = Partial<Record<Exclude<UiLang, 'ko'>, string>>;

export const CORE_LABEL_I18N: Readonly<Record<string, LabelTranslations>> = CORE_LABEL_TABLE;

/** 코어 공용 라벨을 화면 언어로 (표에 없으면 원문 그대로) */
export function coreLabel(ko: string, lang: UiLang): string {
  if (lang === 'ko') return ko;
  return CORE_LABEL_I18N[ko]?.[lang] ?? CORE_LABEL_I18N[ko]?.en ?? ko;
}
