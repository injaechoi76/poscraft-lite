// 기기 목록(관리자 웹 · 사장님앱)에 보이는 기기 이름.
// KDS 는 이름표를 "KDS (PREP)"처럼 역할 코드로 보낸다 — 보내는 값과 API 는 그대로 두고, 보여 줄 때만 화면 언어의 역할 이름으로 바꾼다.
import { CORE_DICT, tr, type CoreDictKey } from './i18n.js';
import type { UiLang } from './countries.js';
import { KDS_ROLES } from './kds.js';

/** KDS 면 "KDS · <역할 이름>", 아니면 기기가 보낸 이름표 그대로 (테이블오더 · 보조 계산대는 이미 매장 언어 이름표를 보낸다) */
export function deviceDisplayName<L extends string | null>(device: { label: L; kdsRole?: string | null }, lang: UiLang): L | string {
  const role = device.kdsRole;
  if (role && (KDS_ROLES as readonly string[]).includes(role)) return `KDS · ${tr(`kds.role.${role}` as CoreDictKey, lang)}`;
  return device.label;
}

/** 기기 종류 코드(MAIN_POS · KDS_PC …)의 화면 언어 이름. 모르는 종류는 코드 그대로 */
export function deviceKindName(kind: string, lang: UiLang): string {
  const key = `device.kind.${kind}`;
  return key in CORE_DICT ? tr(key as CoreDictKey, lang) : kind;
}
