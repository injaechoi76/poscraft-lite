import { describe, expect, it, vi } from 'vitest';
import { createRelayLookup, parseDohAnswer } from '../src/relay-dns.js';

// 새로 만든 workers.dev 주소는 통신사 DNS 가 "없음"을 30분까지 기억한다 → 허브는 공용 DNS(HTTPS)로 한 번 더 찾는다
const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });

type Cb = (err: NodeJS.ErrnoException | null, address?: unknown, family?: number) => void;

function lookupOnce(fn: ReturnType<typeof createRelayLookup>, host: string, opts: Record<string, unknown>) {
  return new Promise<{ err: NodeJS.ErrnoException | null; address?: unknown; family?: number }>((resolve) => {
    fn(host, opts, ((err, address, family) => resolve({ err, address, family })) as Cb);
  });
}

describe('relay DNS fallback', () => {
  it('uses the normal system answer when it works (no DoH call)', async () => {
    const doh = vi.fn();
    const fn = createRelayLookup({
      osLookup: (_h, _o, cb) => cb(null, [{ address: '10.0.0.5', family: 4 }]),
      doh,
    });
    expect(await lookupOnce(fn, 'a.b.workers.dev', {})).toEqual({ err: null, address: '10.0.0.5', family: 4 });
    expect(await lookupOnce(fn, 'a.b.workers.dev', { all: true })).toEqual({ err: null, address: [{ address: '10.0.0.5', family: 4 }], family: undefined });
    expect(doh).not.toHaveBeenCalled();
  });

  it('falls back to public DNS over HTTPS when the system says the name does not exist', async () => {
    const fn = createRelayLookup({
      osLookup: (_h, _o, cb) => cb(notFound, []),
      doh: async (host) => (host === 'a.b.workers.dev' ? ['104.21.91.112', '172.67.215.250'] : []),
    });
    expect(await lookupOnce(fn, 'a.b.workers.dev', {})).toEqual({ err: null, address: '104.21.91.112', family: 4 });
    const all = await lookupOnce(fn, 'a.b.workers.dev', { all: true });
    expect(all.address).toEqual([
      { address: '104.21.91.112', family: 4 },
      { address: '172.67.215.250', family: 4 },
    ]);
  });

  it('returns the original system error when public DNS also has nothing or fails', async () => {
    const empty = createRelayLookup({ osLookup: (_h, _o, cb) => cb(notFound, []), doh: async () => [] });
    expect((await lookupOnce(empty, 'x.workers.dev', {})).err?.code).toBe('ENOTFOUND');
    const broken = createRelayLookup({ osLookup: (_h, _o, cb) => cb(notFound, []), doh: async () => { throw new Error('offline'); } });
    expect((await lookupOnce(broken, 'x.workers.dev', {})).err?.code).toBe('ENOTFOUND');
  });

  it('does not use public DNS for errors other than "name not found" (e.g. network down)', async () => {
    const doh = vi.fn(async () => ['1.2.3.4']);
    const down = Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' });
    const fn = createRelayLookup({ osLookup: (_h, _o, cb) => cb(down, []), doh });
    expect((await lookupOnce(fn, 'x.workers.dev', {})).err?.code).toBe('ENETUNREACH');
    expect(doh).not.toHaveBeenCalled();
  });

  it('reads only IPv4 A records from a DoH JSON answer', () => {
    expect(
      parseDohAnswer({
        Status: 0,
        Answer: [
          { type: 5, data: 'alias.example.' },
          { type: 1, data: '104.21.91.112' },
          { type: 1, data: 'not-an-ip' },
          { type: 1, data: '172.67.215.250' },
        ],
      }),
    ).toEqual(['104.21.91.112', '172.67.215.250']);
    expect(parseDohAnswer({ Status: 3 })).toEqual([]);
    expect(parseDohAnswer(null)).toEqual([]);
  });
});
