import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CORE_DICT } from '@poscraft-lite/core';

// 관리자 웹 Cloudflare 원터치 로그인: 새 탭 대신 작은 로그인 창(팝업). 끝나면 끝 페이지가 같은 출처로 알리고(BroadcastChannel),
// 메인 창은 결과를 바로 다시 읽는다. 화면(DOM) 시험 환경이 없어 소스에서 확인한다 — 실제 흐름은 Chrome · Edge 흉내 시험과 검증 허브 브라우저로 확인
const card = readFileSync(new URL('../src/ExternalAccessCard.tsx', import.meta.url), 'utf8');
const startFn = card.slice(card.indexOf('const startCloudflareLogin'), card.indexOf('const createPair'));

describe('관리자 웹 — Cloudflare 로그인 창', () => {
  it('누르자마자 빈 팝업 창을 연다(팝업 막힘을 알 수 있게, 기다린 뒤 열면 막힐 수 있음) — 작은 창 · 화면 가운데', () => {
    const open = startFn.indexOf("window.open('about:blank'");
    expect(open).toBeGreaterThan(-1);
    // 허브에 시작 요청(await)보다 먼저 연다
    expect(open).toBeLessThan(startFn.indexOf('await adminApi.startCloudflareLogin'));
    expect(startFn).toMatch(/`popup,width=\$\{w\},height=\$\{h\},left=\$\{left\},top=\$\{top\}`/);
  });

  it('로그인 창이 관리자 웹을 건드리지 못하게 opener 를 끊고, 그다음 동의 화면으로 보낸다', () => {
    expect(startFn).toMatch(/popup\.opener = null/);
    expect(startFn).toMatch(/popup!?\.location\.href = r\.authorizeUrl/);
    // 예전처럼 새 탭(_blank)으로 바로 열지 않는다
    expect(startFn).not.toMatch(/window\.open\(r\.authorizeUrl, '_blank'/);
  });

  it('팝업이 막히면 안내와 함께 직접 여는 링크(새 탭, opener 없음)를 보인다', () => {
    expect(card).toMatch(/setOauthBlockedUrl\(r\.authorizeUrl\)/);
    expect(card).toMatch(/href=\{oauthBlockedUrl\} target="_blank" rel="noopener noreferrer"/);
    expect(card).toMatch(/'ext\.oauth\.blocked'/);
  });

  it('끝 페이지 알림(BroadcastChannel poscraft-cf-login)을 받으면 결과를 바로 다시 읽는다 — 알림 내용은 믿지 않고 허브 결과로', () => {
    expect(card).toMatch(/new BroadcastChannel\('poscraft-cf-login'\)/);
    expect(card).toMatch(/onmessage = \(\) => void checkOauthResult\(\)/);
    // 알림이 안 와도(다른 출처로 연 관리자 웹 등) 3초마다 읽기는 그대로
    expect(card).toMatch(/window\.setInterval\(\(\) => void checkOauthResult\(\), 3000\)/);
  });

  it('기다리는 동안 [다시 열기] · [취소]', () => {
    expect(card).toMatch(/t\('ext\.oauth\.reopen'\)/);
    expect(card).toMatch(/t\('ext\.oauth\.cancel'\)/);
  });

  it('토스트는 실제 상태대로: 동의 화면으로 보냈을 때만 "열었습니다", 막혔으면 막힘, 시작 전에 닫혔으면 닫힘', () => {
    expect(startFn).toMatch(/const sent = Boolean\(popup && !popup\.closed\)/);
    expect(startFn).toMatch(/if \(sent\) \{\s*popup!?\.location\.href = r\.authorizeUrl;/);
    expect(startFn).toMatch(/sent \? \(reopen && !reused \? 'ext\.oauth\.reopened' : 'ext\.oauth\.opened'\) : popup \? 'ext\.oauth\.closedEarly' : 'ext\.oauth\.blocked'/);
    // 빈 창을 다시 쓴 경우는 새 창이 아니므로 '예전 창 닫으세요' 대신 '열었습니다'
    expect(startFn).toMatch(/reused = true;/);
    // 화면 안내도 같은 구분(막힘 · 닫힘)
    expect(card).toMatch(/t\(oauthIssue === 'closed' \? 'ext\.oauth\.closedEarly' : 'ext\.oauth\.blocked'\)/);
  });

  it('[다시 열기]: 예전 로그인 창에 아직 닿으면(동의 화면 전) 그 창을 다시 쓰고, 닿지 않으면 새 창 + 예전 창을 닫으라는 안내', () => {
    expect(startFn).toMatch(/const startCloudflareLogin = \(reopen = false\)/);
    expect(startFn).toMatch(/const reuse = oauthPopup\.current && !oauthPopup\.current\.closed \? oauthPopup\.current : null;/);
    expect(card).toMatch(/onClick=\{\(\) => void startCloudflareLogin\(true\)\}/);
  });

  it('새 문구는 5개 언어 모두', () => {
    const dict = CORE_DICT as Record<string, Record<string, string>>;
    for (const key of ['ext.oauth.blocked', 'ext.oauth.openLink', 'ext.oauth.reopen', 'ext.oauth.cancel', 'ext.oauth.closedEarly', 'ext.oauth.reopened']) {
      for (const lang of ['ko', 'en', 'id', 'zh', 'ja']) expect(dict[key]?.[lang], `${key} ${lang}`).toBeTruthy();
    }
  });
});
