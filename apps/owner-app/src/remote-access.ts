// APK 사장님앱의 매장 밖 접속: 매장주 Cloudflare 계정의 고정 주소(https://<매장>.<계정>.workers.dev)를 앱 안에서 연다.
//
// 앱은 늘 APK 안의 화면(http://localhost)으로 시작한다. 시작할 때 같은 공유기에서 계산대를 찾으면 그대로 직결하고,
// 못 찾으면 저장해 둔 외부 주소의 사장님 화면(/owner/)으로 넘어간다. 외부 주소 화면은 계산대가 중계로 내주는 것이라
// 기기 등록(1회용 등록 링크 → 쿠키)과 접속 규칙이 브라우저로 쓸 때와 똑같다.
// 앱이 외부 주소로 넘어갈 수 있는 곳은 capacitor.config.json 의 allowNavigation 뿐이다 — Capacitor 의 * 는 한 마디만 맞으므로
// <매장>.<계정>.workers.dev 는 "*.*.workers.dev" 로 적는다. 매장주 본인 도메인은 받지 않는다(내 도메인 기능 없앰, 2026-12-02).

const RELAY_KEY = 'poscraft_lite_owner_relay_url';

/** 외부 주소로 받아 주는 호스트 (Cloudflare Worker 고정 주소) */
const RELAY_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.workers\.dev$/i;

export interface ExternalLink {
  /** https://<매장>.<계정>.workers.dev */
  origin: string;
  /** 1회용 등록 링크면 그 경로(/p/<코드>) */
  pairPath: string | null;
}

/**
 * 입력이 매장 외부 주소(또는 1회용 등록 링크)이면 풀어 주고, 아니면 null (매장 안 LAN 주소 등).
 * workers.dev 주소만 받는다 — 아무 https 주소나 앱 기능을 받지 않게.
 */
export function parseExternalLink(input: string): ExternalLink | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port) return null;
  const pair = /^\/p\/[A-Za-z0-9_-]+$/.exec(url.pathname);
  if (!RELAY_HOST.test(url.hostname)) return null;
  return { origin: url.origin, pairPath: pair ? pair[0] : null };
}

/** APK 안의 화면(http://localhost)에서 돌고 있는가 — 외부 주소 화면이나 브라우저에서는 false */
export function isBundledApkPage(): boolean {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.()) && window.location.hostname === 'localhost';
}

export function savedRelayOrigin(): string | null {
  const saved = window.localStorage.getItem(RELAY_KEY);
  return saved && parseExternalLink(saved) ? saved : null;
}

/** 외부 주소를 기억하고 앱 화면을 그 주소로 넘긴다 (등록 링크면 등록 확인 화면, 아니면 사장님 화면) */
export function openExternal(link: ExternalLink): void {
  const target = link.pairPath ? `${link.origin}${link.pairPath}` : `${link.origin}/owner/?hub=${encodeURIComponent(link.origin)}`;
  window.localStorage.setItem(RELAY_KEY, link.origin);
  window.location.href = target;
}

export function forgetRelay(): void {
  window.localStorage.removeItem(RELAY_KEY);
}
