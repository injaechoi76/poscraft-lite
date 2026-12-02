// 테이블 이름 (2026-12-01 사용자 결정): 테이블은 번호만 갖는다(관리자 웹에서 숫자로만 정한다).
// 화면 · 전표는 보는 사람(또는 매장)의 언어로 "[테이블] [번호]"를 붙여 보인다 — tableDisplayName 하나만 쓴다.
import type { UiLang } from './countries.js';
import { tr } from './i18n.js';

/** 테이블 번호: 1~4자리 숫자 (0 으로 시작하지 않는다) */
export function isTableNumberLabel(label: string): boolean {
  return /^[1-9]\d{0,3}$/.test(label);
}

/**
 * 화면에 보일 테이블 이름. 번호면 그 언어의 틀("테이블 7" · "Meja 7" · "7号桌")로, 번호가 아닌 예전 이름은 그대로.
 * 테이블이 없으면(포장 주문 등) 빈 글자.
 */
export function tableDisplayName(label: string | null | undefined, lang: UiLang): string {
  const text = (label ?? '').trim();
  return isTableNumberLabel(text) ? tr('table.name', lang, { no: text }) : text;
}

/**
 * 예전에 프로그램이 만든 이름("1번" · "Meja 1" · "Table 1" · "1号桌" · "1番")이면 그 번호를, 사람이 지은 이름이면 null.
 * DB 를 열 때 한 번 옛 이름을 번호로 바꾸는 데 쓴다.
 */
export function legacyTableLabelToNumber(label: string): string | null {
  const text = label.trim();
  const m = /^(?:(\d{1,4})번|Meja (\d{1,4})|Table (\d{1,4})|(\d{1,4})号桌|(\d{1,4})番|(\d{1,4}))$/.exec(text);
  const no = m ? String(Number(m.slice(1).find((g) => g !== undefined))) : null;
  return no && isTableNumberLabel(no) ? no : null;
}
