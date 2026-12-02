// 서버(허브 · DB 도메인 · 프린터)가 만드는 문구를 요청한 사람의 화면 언어로 돌려주는 장치.
//
//   - 문구는 사전 키 + 값(vars)으로 들고 다니다가, 응답을 보낼 때 그 요청의 언어로 바꾼다.
//     `throw new LocalizedError('db.orderNotFound')` → 허브 오류 처리기가 `Accept-Language` 언어로 번역한다.
//   - `err.message` 는 지금까지처럼 한국어 원문이다 (로그 · 기존 비교 코드 · 테스트가 그대로 동작한다).
//   - 값(vars)에는 다른 문구({ key, vars })를 넣을 수 있다 — 같은 언어로 함께 번역된다.
//   - 영수증 · 주방 주문서 · 감사 기록처럼 "남는 기록"은 매장 기본 언어(국가의 첫 언어)로 만든다.
import { UI_LANG_CODES, getLanguageOrderForCountry, type UiLang } from './countries.js';
import type { I18nEntry } from './i18n.js';
import { SERVER_DB_DICT } from './server-db-i18n.js';
import { SERVER_HUB_DICT } from './server-i18n.js';

/** 서버 문구 사전 (DB 도메인 + 허브 + 프린터 + 영수증 + 연결 진단). 다섯 언어 품질 검사는 core 테스트가 한다 */
export const SERVER_DICT = { ...SERVER_DB_DICT, ...SERVER_HUB_DICT } as const satisfies Record<string, I18nEntry>;

export type ServerTextKey = keyof typeof SERVER_DICT;

/** 번역을 미뤄 둔 문구 (사전 키 + 값) */
export interface LocalizedText {
  key: ServerTextKey;
  vars?: TextVars;
}

export type TextVarValue = string | number | LocalizedText | null | undefined;
export type TextVars = Record<string, TextVarValue>;

const isLocalizedText = (v: unknown): v is LocalizedText =>
  typeof v === 'object' && v !== null && typeof (v as { key?: unknown }).key === 'string';

/** 서버 문구를 그 언어로 (사전에 없는 언어 값은 영어로, 키가 사전에 없으면 키 그대로) */
export function serverText(key: ServerTextKey, lang: UiLang, vars?: TextVars): string {
  const entry = (SERVER_DICT as Record<string, I18nEntry>)[key];
  const raw = entry ? entry[lang] || entry.en : String(key);
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, k: string) => {
    if (!(k in vars)) return m;
    const v = vars[k];
    if (v === null || v === undefined) return '';
    return isLocalizedText(v) ? serverText(v.key, lang, v.vars) : String(v);
  });
}

/** 미뤄 둔 문구를 만든다 */
export const ltext = (key: ServerTextKey, vars?: TextVars): LocalizedText => (vars ? { key, vars } : { key });

/** 미뤄 둔 문구를 그 언어로 */
export const localizeText = (text: LocalizedText, lang: UiLang): string => serverText(text.key, lang, text.vars);

/** 문자열이 서버 사전 키인지 (Zod 검사 메시지에 키를 넣어 두고 응답 때 번역하는 데 쓴다) */
export const isServerTextKey = (text: string): text is ServerTextKey => Object.prototype.hasOwnProperty.call(SERVER_DICT, text);

export interface LocalizedErrorOptions {
  /** `message`(한국어 원문) 앞에 붙는 기계용 표식 (예: "INVALID_CREDENTIALS: …") — 허브가 오류를 나누는 데만 쓰고, `localize()` 화면 문구에는 붙이지 않는다 */
  prefix?: string;
  /** 응답 code 필드 (허브가 이 값을 쓰는 오류에서) */
  code?: string;
  /** HTTP 상태 (허브가 이 값을 쓰는 오류에서) */
  status?: number;
}

/**
 * 번역 가능한 오류. `message` 는 한국어 원문(+표식)이고, `localize(lang)` 이 그 언어 화면 문구(표식 없음)를 만든다.
 * `key` · `vars` 를 가지고 있어 그 자체로 LocalizedText 로도 쓸 수 있다 (다른 문구의 값으로 넣기).
 */
export class LocalizedError extends Error {
  readonly key: ServerTextKey;
  readonly vars?: TextVars;
  readonly prefix?: string;
  readonly errorCode?: string;
  readonly httpStatus?: number;

  constructor(key: ServerTextKey, vars?: TextVars, options: LocalizedErrorOptions = {}) {
    super(withPrefix(options.prefix, serverText(key, 'ko', vars)));
    this.name = 'LocalizedError';
    this.key = key;
    if (vars) this.vars = vars;
    if (options.prefix) this.prefix = options.prefix;
    if (options.code) this.errorCode = options.code;
    if (options.status) this.httpStatus = options.status;
  }

  localize(lang: UiLang): string {
    return serverText(this.key, lang, this.vars);
  }
}

function withPrefix(prefix: string | undefined, text: string): string {
  return prefix ? `${prefix}: ${text}` : text;
}

/** 오류를 그 언어 문구로 (LocalizedError 가 아니면 message 그대로) */
export function localizeError(err: unknown, lang: UiLang): string {
  if (err instanceof LocalizedError) return err.localize(lang);
  return err instanceof Error ? err.message : String(err);
}

/** 오류를 다른 문구의 값으로 넣을 때 (번역 가능하면 그대로, 아니면 message 문자열) */
export function errorDetail(err: unknown): TextVarValue {
  if (err instanceof LocalizedError) return { key: err.key, vars: err.vars };
  return err instanceof Error ? err.message : String(err);
}

/**
 * `Accept-Language` 의 첫 언어 태그를 화면 언어로 (지원하지 않는 언어 · 빈 값이면 null).
 * 예: 'en-US,en;q=0.9' → 'en', 'zh-CN' → 'zh', 'in-ID'(인니어 옛 코드) → 'id'
 */
export function parseAcceptLanguage(header: string | readonly string[] | null | undefined): UiLang | null {
  const raw = typeof header === 'string' ? header : header?.[0];
  if (!raw) return null;
  const first = raw.split(',')[0]!.split(';')[0]!.trim().toLowerCase();
  const primary = first.split(/[-_]/)[0] ?? '';
  const code = primary === 'in' ? 'id' : primary;
  return (UI_LANG_CODES as readonly string[]).includes(code) ? (code as UiLang) : null;
}

/** 매장 기본 언어 = 국가의 첫 언어 (KR → ko, ID → id). 모르는 국가면 영어 */
export function storeBaseLang(country: string | null | undefined): UiLang {
  try {
    return getLanguageOrderForCountry(country ?? '')[0] ?? 'en';
  } catch {
    return 'en';
  }
}
