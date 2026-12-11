import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ADMIN_TWO_PC_DICT } from '../src/i18n/two-pc';

// 2-PC 카드: [메인 주소] 칸 안내(매장 밖은 VPN 주소) · 연결된 뒤 "메인 주소 바꾸기"(다시 페어링 없이 POST /api/sync/peer-url).
// 화면(DOM) 시험 환경이 없어 소스에서 확인한다 — 실제 화면은 검증 허브 브라우저로 확인
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');

describe('관리자 웹 2-PC 카드 — 매장 밖(VPN) 관리자 PC', () => {
  it('[메인 주소] 칸 근처에 같은 공유기 · 매장 밖(VPN 100.x) 안내가 있다 (5개 언어 모두 VPN 주소 예시)', () => {
    const card = src('TwoPcSyncCard.tsx');
    expect(card).toMatch(/t\('tpc\.mainUrlHint', lang\)/);
    const hint = (ADMIN_TWO_PC_DICT as Record<string, Record<string, string>>)['tpc.mainUrlHint'];
    for (const lang of ['ko', 'en', 'id', 'zh', 'ja']) expect(hint?.[lang], lang).toMatch(/100\.x\.x\.x/);
  });

  it('연결된 관리자 PC 에서 메인 주소만 바꾼다 — 다시 연결(connect · PIN)이 아니라 peer-url', () => {
    const card = src('TwoPcSyncCard.tsx');
    expect(card).toMatch(/adminApi\.changeMainUrl\(/);
    expect(card).toMatch(/t\('tpc\.changeUrl', lang\)/);
    const api = src('api.ts');
    expect(api).toMatch(/async changeMainUrl\(mainUrl: string\)/);
    expect(api).toMatch(/'\/api\/sync\/peer-url'/);
  });
});
