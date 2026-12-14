import { describe, expect, it } from 'vitest';
import { serverText } from '@poscraft-lite/core';
import { OAUTH_RESULT_CHANNEL, oauthResultPage } from '../src/oauth-result-page.js';

// Cloudflare 로그인 끝 페이지(허브 /oauth/callback 이 보이는 화면) — 관리자 웹이 연 작은 로그인 창 안에 뜬다.
// 같은 출처의 관리자 웹에 끝난 것만 알리고(비밀 없음), 성공이면 잠시 뒤 스스로 닫는다. 실패면 닫지 않고 이유를 남긴다.
describe('Cloudflare 로그인 끝 페이지', () => {
  it('성공: 관리자 웹에 {type, ok:true} 만 알리고 1.5초 뒤 창을 닫는다 · 닫히지 않으면 닫아도 된다는 안내', () => {
    const html = oauthResultPage('ko', true, '주소를 만들었습니다.');
    expect(OAUTH_RESULT_CHANNEL).toBe('poscraft-cf-login');
    expect(html).toContain(`new BroadcastChannel("${OAUTH_RESULT_CHANNEL}")`);
    expect(html).toContain('postMessage({"type":"cloudflare-login","ok":true})');
    expect(html).toMatch(/setTimeout\(function \(\) \{ window\.close\(\); \}, 1500\)/);
    expect(html).toContain(serverText('ext.oauthAutoClose', 'ko'));
    expect(html).not.toContain(serverText('ext.oauthCloseWindow', 'ko'));
  });

  it('실패: {type, ok:false} 만 알리고 창을 닫지 않는다 · 이유와 닫아도 된다는 안내를 남긴다', () => {
    const html = oauthResultPage('id', false, 'Persetujuan dibatalkan.');
    expect(html).toContain('postMessage({"type":"cloudflare-login","ok":false})');
    expect(html).not.toContain('window.close');
    expect(html).toContain('Persetujuan dibatalkan.');
    expect(html).toContain(serverText('ext.oauthCloseWindow', 'id'));
  });

  it('메시지는 HTML 로 이스케이프하고, 스크립트에는 메시지를 넣지 않는다', () => {
    const html = oauthResultPage('en', false, '<img src=x onerror=alert(1)> code=SECRET');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    const script = html.slice(html.indexOf('<script>'), html.indexOf('</script>'));
    expect(script).not.toContain('SECRET');
    expect(script).not.toContain('code=');
  });

  it('5개 언어 모두 자동 닫힘 안내가 있다', () => {
    for (const lang of ['ko', 'en', 'id', 'zh', 'ja'] as const) {
      expect(serverText('ext.oauthAutoClose', lang), lang).not.toBe('ext.oauthAutoClose');
      expect(oauthResultPage(lang, true, 'ok')).toContain(serverText('ext.oauthAutoClose', lang));
    }
  });
});
