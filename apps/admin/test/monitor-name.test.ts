import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ADMIN_DICT } from '../src/i18n/index.js';

// 전체 모니터는 언어마다 이름 하나 (원본 POS 5fde3bf8) — core kds.role.MONITOR 와 같은 표 (packages/core/test/monitor-name.test.ts)
const MONITOR_NAME = { ko: '전체 모니터', en: 'Overview monitor', id: 'Monitor keseluruhan', zh: '总览屏', ja: '全体モニター' } as const;
const LANGS = Object.keys(MONITOR_NAME) as (keyof typeof MONITOR_NAME)[];

describe('전체 모니터 이름 — 관리자 웹 오늘 현황 안내', () => {
  it.each(LANGS)('cat.dashDevHint 가 역할 이름과 같은 이름을 쓴다 (%s)', (lang) => {
    expect(ADMIN_DICT['cat.dashDevHint'][lang].toLowerCase()).toContain(MONITOR_NAME[lang].toLowerCase());
  });
});

// 태블릿 설치의 KDS 역할 칸은 코드(PREP · SERVE · PICKUP · MONITOR)가 아니라 역할 이름을 보인다.
// 화면(DOM) 시험 환경이 없어 소스에서 <option> 글자를 확인한다 — 실제 화면은 검증 허브 브라우저로 확인
describe('태블릿 설치 — KDS 역할 칸', () => {
  it('관리자 웹 TabletSetupCard: 역할 칸 글자는 kds.role 이름이다', () => {
    const src = readFileSync(new URL('../src/TabletSetupCard.tsx', import.meta.url), 'utf8');
    const block = src.slice(src.indexOf('KDS_ROLES.map'), src.indexOf('</select>', src.indexOf('KDS_ROLES.map')));
    expect(block).toMatch(/kds\.role\.\$\{r\}/);
    expect(block).not.toMatch(/>\s*\{r\}\s*</);
  });
});
