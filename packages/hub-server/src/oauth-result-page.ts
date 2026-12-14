import { serverText, type UiLang } from '@poscraft-lite/core';

/**
 * Cloudflare 로그인 끝 페이지 — 허브 /api/external-access/oauth/callback 이 관리자 웹이 연 작은 로그인 창 안에 보인다.
 * - 같은 출처의 관리자 웹에 "끝났다"만 알린다(BroadcastChannel). code · state · 토큰 · 메시지는 넣지 않는다 —
 *   관리자 웹은 이 알림을 믿지 않고 허브의 /oauth/result 를 다시 읽는다.
 * - 성공이면 1.5초 뒤 스스로 닫는다(Chrome · Edge 159 흉내 시험: Cloudflare 의 COOP 화면을 거친 뒤에도 닫힘). 닫히지 않으면 안내가 남는다.
 * - 실패면 닫지 않고 이유를 남긴다.
 * - notify=false: 지금 기다리는 로그인과 이어지지 않는 콜백(예전 · 모르는 state, 다른 기기) — 알리지도 닫지도 않고 안내만 보인다.
 */
export const OAUTH_RESULT_CHANNEL = 'poscraft-cf-login';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function oauthResultPage(lang: UiLang, ok: boolean, message: string, notify = true): string {
  const notice = JSON.stringify({ type: 'cloudflare-login', ok });
  const script =
    `<script>(function () {` +
    `try { var ch = new BroadcastChannel(${JSON.stringify(OAUTH_RESULT_CHANNEL)}); ch.postMessage(${notice}); ch.close(); } catch (e) {}` +
    (ok ? ` setTimeout(function () { window.close(); }, 1500);` : '') +
    `})();</script>`;
  return (
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>POSCraft Lite</title>` +
    `<body style="font-family:sans-serif;max-width:560px;margin:48px auto;padding:0 20px;line-height:1.6">` +
    `<h2>${ok ? '✅' : '⚠️'} POSCraft Lite</h2><p>${escapeHtml(message)}</p>` +
    `<p style="color:#64748b">${escapeHtml(serverText(ok ? 'ext.oauthAutoClose' : 'ext.oauthCloseWindow', lang))}</p>` +
    (notify ? script : '') +
    `</body>`
  );
}
