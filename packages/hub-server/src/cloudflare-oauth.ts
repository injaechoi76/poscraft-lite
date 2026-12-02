// Cloudflare 공식 로그인(OAuth · PKCE) — 관리자 웹 [Cloudflare로 로그인]이 쓰는 값.
// 배포자 계정에 등록한 공개 OAuth 앱(POSCraft Lite)과, 배포자 도메인의 정거장 Worker(tools/cloudflare/deploy-broker-worker.js)를 쓴다.
// 정거장은 1회용 코드를 같은 PC 의 매장 허브로 넘기기만 하고, 토큰 교환은 매장 허브가 PKCE 비밀(code_verifier)로 직접 한다.
// 받은 토큰은 지금의 "API 토큰 붙여넣기"와 같이 이 요청 동안만 쓰고 저장하지 않는다.
import { createHash, randomBytes } from 'node:crypto';

export interface CloudflareOAuthConfig {
  /** 공개 OAuth 앱의 클라이언트 ID (비밀 아님). 비어 있으면 로그인 버튼을 숨기고 토큰 붙여넣기만 쓴다 */
  clientId: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** 정거장 주소 — OAuth 앱에 등록한 돌려보내는 주소와 같아야 한다 */
  redirectUri: string;
  scopes: readonly string[];
}

// 배포자 Cloudflare 계정의 공개 OAuth 앱 "POSCraft Lite" (2026-11-30 등록 · 공개 · 도메인 확인됨 — 클라이언트 ID 는 비밀이 아니다)
// 권한은 workers.dev 주소 만들기에 필요한 두 가지뿐이다 (Workers Admin · 계정 설정 읽기). 내 도메인 기능은 없앴다(2026-12-02 사용자 결정) — 경로 편집 · 도메인 읽기는 요청하지 않는다.
// 주의: workers-scripts.edit("Workers Editor")는 Worker 를 새로 만들지 못하고 workers.dev 이름 만들기도 403 이다 (2026-11-30 실계정 확인). Cloudflare 화면에서 고를 수 있는 "Workers Admin"(workers-scripts.admin)을 쓴다 — 클라이언트 설정과 같아야 한다
export const CLOUDFLARE_OAUTH: CloudflareOAuthConfig = {
  clientId: '0017ce61b66328aa0a6cae97f481c136',
  authorizeUrl: 'https://dash.cloudflare.com/oauth2/auth',
  tokenUrl: 'https://dash.cloudflare.com/oauth2/token',
  redirectUri: 'https://deploy.poscraft.biz/callback',
  scopes: ['workers-scripts.admin', 'account-settings.read'],
};

export const isCloudflareOAuthReady = (cfg: CloudflareOAuthConfig): boolean => cfg.clientId.trim().length > 0;

/** PKCE: 매장 PC 에만 두는 비밀(verifier)과 동의 화면에 보내는 값(challenge = SHA-256) */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** 정거장이 돌려보낼 곳을 알 수 있게 state 끝에 이 허브의 포트를 붙인다 ("<난수>.<포트>") */
export function createOAuthState(port: number): { nonce: string; state: string } {
  const nonce = randomBytes(24).toString('base64url');
  return { nonce, state: `${nonce}.${port}` };
}

export function buildAuthorizeUrl(cfg: CloudflareOAuthConfig, state: string, challenge: string): string {
  const u = new URL(cfg.authorizeUrl);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', cfg.redirectUri);
  if (cfg.scopes.length > 0) u.searchParams.set('scope', cfg.scopes.join(' '));
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

/** 1회용 코드 → 접근 토큰 (공개 클라이언트: 비밀 없이 code_verifier 로) */
export async function exchangeOAuthCode(
  cfg: CloudflareOAuthConfig,
  code: string,
  verifier: string,
  doFetch: typeof fetch = fetch,
): Promise<string> {
  const res = await doFetch(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: cfg.redirectUri,
      client_id: cfg.clientId,
      code_verifier: verifier,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) {
    throw new Error(body.error_description || body.error || `HTTP ${res.status}`);
  }
  return body.access_token;
}
