// 공인 IP 에서 온 요청 거절 — 매장 허브는 매장 공유기 안(사설 대역)과 VPN(100.64.0.0/10)에서만 받는다.
// 누군가 공유기 포트포워딩 · 방화벽을 열어도 로그인 없이 되는 기기용 기능과 /ws 방송, 평문 동기화 열쇠가 인터넷에 열리지 않게 한다.
// 사장님앱 중계는 허브 안에서 inject 로 넘기므로 loopback 이라 영향이 없다.
import { LITE_NETWORK_DEFAULTS } from '@poscraft-lite/core';

const parseIpv4 = (ip: string): number[] | null => {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null;
};

const isPrivateIpv4 = ([a, b]: number[]): boolean =>
  a === 127 || // loopback
  a === 10 ||
  (a === 172 && b! >= 16 && b! <= 31) ||
  (a === 192 && b === 168) ||
  (a === 169 && b === 254) || // 링크로컬
  (a === 100 && b! >= 64 && b! <= 127); // CGNAT — Tailscale 등 VPN

/** 요청 출발지가 매장 안(사설 · loopback · 링크로컬) 또는 VPN(CGNAT)인지 */
export function isPrivateSourceAddress(address: string | undefined | null): boolean {
  if (!address) return false;
  let ip = address.trim().toLowerCase();
  const zone = ip.indexOf('%');
  if (zone >= 0) ip = ip.slice(0, zone);
  if (ip.startsWith('::ffff:') && ip.includes('.')) ip = ip.slice('::ffff:'.length);
  const v4 = parseIpv4(ip);
  if (v4) return isPrivateIpv4(v4);
  if (!ip.includes(':') || !/^[0-9a-f:]+$/.test(ip)) return false;
  if (ip === '::1') return true;
  const first = parseInt(ip.split(':')[0] || '0', 16);
  return (first & 0xffc0) === 0xfe80 || (first & 0xfe00) === 0xfc00; // fe80::/10 링크로컬 · fc00::/7 ULA
}

/** UDP 41234 찾기 신호에 답할지 — 우리 신호이고, 매장 안 · VPN 에서 왔을 때만 */
export function shouldAnswerDiscovery(text: string, fromAddress: string): boolean {
  return text.startsWith(LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC) && isPrivateSourceAddress(fromAddress);
}

const BLOCK_LOG_EVERY_MS = 10 * 60 * 1000;
const BLOCK_LOG_MAX_KEYS = 500;
const blockLoggedAt = new Map<string, number>();

/** 거절 기록 한 줄 (같은 주소는 10분에 한 번 — 인터넷 스캐너가 로그를 채우지 않게) */
export function logPublicBlocked(address: string | undefined, what: string, now = Date.now()): void {
  const key = address ?? '?';
  const last = blockLoggedAt.get(key);
  if (last !== undefined && now - last < BLOCK_LOG_EVERY_MS) return;
  if (blockLoggedAt.size >= BLOCK_LOG_MAX_KEYS) blockLoggedAt.clear();
  blockLoggedAt.set(key, now);
  console.warn(`[hub] PUBLIC_NETWORK_BLOCKED from ${key}: ${what} (only store LAN and VPN 100.64.0.0/10 are accepted)`);
}
