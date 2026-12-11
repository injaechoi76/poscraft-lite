import { describe, expect, it } from 'vitest';
import { KDS_DICT } from '../src/i18n.js';

// 전체 모니터는 언어마다 이름 하나 (원본 POS 5fde3bf8) — core kds.role.MONITOR 와 같은 표 (packages/core/test/monitor-name.test.ts)
const MONITOR_NAME = { ko: '전체 모니터', en: 'Overview Monitor', id: 'Monitor keseluruhan', zh: '总览屏', ja: '全体モニター' } as const;
const LANGS = Object.keys(MONITOR_NAME) as (keyof typeof MONITOR_NAME)[];

describe('전체 모니터 이름 — KDS 화면 제목', () => {
  it.each(LANGS)('monitor.title 이 역할 이름과 같은 이름을 쓴다 (%s)', (lang) => {
    expect(KDS_DICT['monitor.title'][lang].toLowerCase()).toContain(MONITOR_NAME[lang].toLowerCase());
  });
});
