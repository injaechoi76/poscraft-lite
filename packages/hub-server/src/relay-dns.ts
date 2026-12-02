// 중계 Worker 주소 찾기 — 시스템 DNS 가 "그런 이름 없음"이라고 하면 공용 DNS(HTTPS)로 한 번 더 찾는다.
//
// 새로 만든 workers.dev 주소는 만든 직후 몇 초 동안 아직 퍼지지 않는다. 그때 허브가 물어보면 매장 PC 와
// 통신사 DNS 가 "없음"을 최대 30분(workers.dev 의 SOA 1800초) 기억해서, 주소가 살아 있는데도 허브가 붙지 못한다.
// 인도네시아 통신사는 53번 DNS 를 가로채는 곳이 많아 공용 DNS 도 HTTPS(DoH)로 묻는다.
// 받은 IP 로 붙어도 TLS 인증서는 원래 이름으로 확인하므로 다른 서버로 붙을 수 없다.
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';

/** 공용 DNS(HTTPS) — IP 주소로 부르므로 이 질문 자체에는 DNS 가 필요 없다 */
const DOH_ENDPOINTS = ['https://1.1.1.1/dns-query', 'https://8.8.8.8/resolve'];
const DOH_TIMEOUT_MS = 5000;
/** 시스템 DNS 가 "이름 없음"으로 답한 경우만 공용 DNS 로 다시 묻는다 (네트워크가 끊긴 경우는 그대로 실패) */
const NOT_FOUND_CODES = new Set(['ENOTFOUND', 'ENODATA', 'EAI_NONAME', 'EAI_NODATA', 'EAI_AGAIN']);
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

type OsLookup = (
  hostname: string,
  options: { all: true; family?: number },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void;

/** DoH JSON 답에서 IPv4(A) 주소만 꺼낸다 */
export function parseDohAnswer(body: unknown): string[] {
  const answer = (body as { Answer?: unknown } | null)?.Answer;
  if (!Array.isArray(answer)) return [];
  return answer
    .filter((a): a is { type: number; data: string } => a?.type === 1 && typeof a?.data === 'string')
    .map((a) => a.data)
    .filter((ip) => IPV4.test(ip) && ip.split('.').every((n) => Number(n) <= 255));
}

/** 공용 DNS 두 곳에 차례로 묻는다 — 첫 번째로 답을 준 곳의 IPv4 목록 */
export async function dohResolve4(hostname: string): Promise<string[]> {
  for (const endpoint of DOH_ENDPOINTS) {
    try {
      const res = await fetch(`${endpoint}?name=${encodeURIComponent(hostname)}&type=A`, {
        headers: { accept: 'application/dns-json' },
        signal: AbortSignal.timeout(DOH_TIMEOUT_MS),
      });
      if (!res.ok) continue;
      const ips = parseDohAnswer(await res.json());
      if (ips.length > 0) return ips;
    } catch {
      // 다음 곳에 묻는다
    }
  }
  return [];
}

/** ws 의 `lookup` 옵션 (Node net · tls 의 lookup 과 같은 모양) */
export function createRelayLookup(
  deps: { osLookup?: OsLookup; doh?: (hostname: string) => Promise<string[]> } = {},
) {
  const osLookup: OsLookup = deps.osLookup ?? ((h, o, cb) => dnsLookup(h, o, cb));
  const doh = deps.doh ?? dohResolve4;
  return (hostname: string, options: { all?: boolean; family?: number } | undefined, callback: LookupCallback): void => {
    const all = Boolean(options?.all);
    const reply = (list: LookupAddress[]) => {
      if (all) callback(null, list);
      else callback(null, list[0]!.address, list[0]!.family);
    };
    osLookup(hostname, { all: true, ...(options?.family ? { family: options.family } : {}) }, (err, addresses) => {
      if (!err && addresses.length > 0) return reply(addresses);
      const failure = err ?? Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
      if (!NOT_FOUND_CODES.has(String(failure.code)) || options?.family === 6) return callback(failure);
      doh(hostname).then(
        (ips) => (ips.length > 0 ? reply(ips.map((address) => ({ address, family: 4 }))) : callback(failure)),
        () => callback(failure),
      );
    });
  };
}

/** 허브가 중계 Worker 에 붙을 때 쓰는 주소 찾기 */
export const relayLookup = createRelayLookup();
