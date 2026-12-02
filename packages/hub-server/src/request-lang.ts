// 요청한 사람의 화면 언어: 앱이 모든 요청에 붙이는 `Accept-Language: <화면 언어>` 의 첫 태그.
// 없거나 지원하지 않는 언어면 매장 기본 언어(국가의 첫 언어 — KR 한국어, ID 인도네시아어).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { parseAcceptLanguage, serverText, type ServerTextKey, type TextVars, type UiLang } from '@poscraft-lite/core';

declare module 'fastify' {
  interface FastifyRequest {
    /** 이 요청에 돌려줄 문구의 언어 */
    readonly uiLang: UiLang;
  }
}

/** 모든 요청에 `req.uiLang` 을 붙인다 (읽을 때 계산 — 헤더가 없을 때만 매장 설정을 읽는다) */
export function installRequestLanguage(app: FastifyInstance, storeBaseLang: () => UiLang): void {
  app.decorateRequest('uiLang', {
    getter(this: FastifyRequest): UiLang {
      return parseAcceptLanguage(this.headers['accept-language']) ?? storeBaseLang();
    },
  });
}

/** 요청 언어로 서버 문구 */
export const reqText = (req: FastifyRequest, key: ServerTextKey, vars?: TextVars): string => serverText(key, req.uiLang, vars);
