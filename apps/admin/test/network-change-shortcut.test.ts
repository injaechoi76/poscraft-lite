import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 공유기 교체 안내 ④ 의 바로가기 이름은 화면 언어도 매장 국가도 아닌 "설치 때 고른 국가"(허브가 알림에 싣는 installCountry)로 채운다 — 관리자 웹 · 계산대 둘 다
const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

describe('공유기 교체 안내 — 바로가기 이름은 설치 국가로', () => {
  for (const [label, banner, main, calls] of [
    ['관리자 웹', 'admin/src/NetworkChangeBanner.tsx', 'admin/src/main.tsx', 1],
    ['계산대', 'pos/src/renderer/NetworkChangeBanner.tsx', 'pos/src/renderer/main.tsx', 2],
  ] as const) {
    it(`${label}: 배너가 알림의 installCountry 로 startMenuShortcutName('rebind', …) 을 채운다`, () => {
      const src = read(banner);
      expect(src).toMatch(/tr\('net\.change\.step4', lang, \{ shortcut: startMenuShortcutName\('rebind', notice\.installCountry\) \}\)/);
      const m = read(main);
      expect([...m.matchAll(/<NetworkChangeBanner notice=\{boot\.networkChange\} lang=\{lang\} \/>/g)].length).toBe(calls);
      expect(m).not.toMatch(/<NetworkChangeBanner[^>]*country=/);
    });
  }
  it('core 알림 형식에 installCountry 가 있다', () => {
    expect(read('../packages/core/src/network.ts')).toMatch(/installCountry: string;/);
  });
});
