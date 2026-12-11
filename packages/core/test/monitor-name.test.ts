import { describe, expect, it } from 'vitest';
import { CORE_DICT } from '../src/i18n.js';
import { SERVER_HUB_DICT } from '../src/server-i18n.js';

// 전체 모니터(MONITOR)는 언어마다 이름 하나 (원본 POS 5fde3bf8, 2026-12-11 사용자 결정 "원본 이름으로 맞춤").
// 예전에는 같은 역할을 곳마다 달리 불렀다 — 인니어만 해도 Monitor Utama · monitor keseluruhan · monitor semua · monitor penuh.
// 같은 표가 KDS(apps/kds/test/monitor-name.test.ts) · 관리자 웹(apps/admin/test/monitor-name.test.ts) 시험에도 있다.
export const MONITOR_NAME = {
  ko: '전체 모니터',
  en: 'Overview Monitor',
  id: 'Monitor keseluruhan',
  zh: '总览屏',
  ja: '全体モニター',
} as const;
const LANGS = Object.keys(MONITOR_NAME) as (keyof typeof MONITOR_NAME)[];

describe('전체 모니터 이름 — core', () => {
  it.each(LANGS)('역할 이름 kds.role.MONITOR (%s)', (lang) => {
    expect(CORE_DICT['kds.role.MONITOR'][lang]).toBe(MONITOR_NAME[lang]);
  });

  it.each(LANGS)('설치 안내 install.kds.body 가 같은 이름을 쓴다 (%s)', (lang) => {
    // 문장 안에서는 첫 글자 대소문자만 문장에 맞춘다
    expect(SERVER_HUB_DICT['install.kds.body'][lang].toLowerCase()).toContain(MONITOR_NAME[lang].toLowerCase());
  });
});
