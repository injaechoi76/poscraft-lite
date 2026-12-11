import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateDictionaryQuality } from '@poscraft-lite/core';
// @ts-expect-error 저장소 도구(.mjs)에는 타입 선언이 없다
import { scanDirs } from '../../../tools/i18n/hangul-scan.mjs';
import { ADMIN_CATALOG_DICT, ADMIN_RESTORE_DICT, ADMIN_SETTINGS_DICT } from '../src/i18n/index.js';

describe('관리자 웹 다국어 — 사전 품질 · 박힌 한국어 0개', () => {
  it('사전은 다섯 언어가 모두 있고, 외국어 값에 한글이 없고, 자리 표시가 언어마다 같다', () => {
    expect(validateDictionaryQuality(ADMIN_SETTINGS_DICT)).toEqual([]);
    expect(validateDictionaryQuality(ADMIN_CATALOG_DICT)).toEqual([]);
    expect(validateDictionaryQuality(ADMIN_RESTORE_DICT)).toEqual([]);
    expect(Object.keys(ADMIN_RESTORE_DICT).filter((k) => k in ADMIN_SETTINGS_DICT || k in ADMIN_CATALOG_DICT)).toEqual([]);
    // 두 부분 사전의 키가 겹치면 합칠 때 한쪽이 조용히 덮인다
    const dup = Object.keys(ADMIN_SETTINGS_DICT).filter((k) => k in ADMIN_CATALOG_DICT);
    expect(dup).toEqual([]);
  });

  it('화면 소스에 사전을 거치지 않은 한국어 문구가 없다', () => {
    const left = scanDirs([path.resolve(import.meta.dirname, '../src')]) as Record<string, { line: number; text: string }[]>;
    const flat = Object.entries(left).flatMap(([file, hits]) => hits.map((h) => `${path.basename(file)}:${h.line} ${h.text}`));
    expect(flat).toEqual([]);
  });
});
