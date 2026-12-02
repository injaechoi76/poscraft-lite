import { describe, expect, it } from 'vitest';
import { parseExternalLink } from '../src/remote-access';

describe('사장님앱 외부 주소 입력 풀기', () => {
  it('1회용 등록 링크는 주소와 등록 경로로 나눈다', () => {
    expect(parseExternalLink(' https://ktteok-semarang.owner-1.workers.dev/p/AbC_12-x ')).toEqual({
      origin: 'https://ktteok-semarang.owner-1.workers.dev',
      pairPath: '/p/AbC_12-x',
    });
  });

  it('외부 주소만 넣으면 등록 경로 없이 받는다', () => {
    expect(parseExternalLink('https://store.acct.workers.dev/owner/')).toEqual({ origin: 'https://store.acct.workers.dev', pairPath: null });
  });

  it('매장 LAN 주소 · http · IP 주소 · 포트 지정은 외부 주소로 보지 않는다', () => {
    expect(parseExternalLink('http://192.168.1.100:4110')).toBeNull();
    expect(parseExternalLink('http://store.acct.workers.dev/p/abc')).toBeNull();
    expect(parseExternalLink('https://192.168.1.100/p/abc')).toBeNull();
    expect(parseExternalLink('https://store.acct.workers.dev:8443/p/abc')).toBeNull();
    expect(parseExternalLink('192.168.1.100')).toBeNull();
  });

  it('workers.dev 가 아닌 주소(예전 내 도메인 포함)는 등록 링크여도 받지 않는다 (내 도메인 기능 없앰, 2026-12-02)', () => {
    expect(parseExternalLink('https://pos.mystore.com/p/AbC_12')).toBeNull();
    expect(parseExternalLink('https://pos.mystore.com/owner/')).toBeNull();
    expect(parseExternalLink('https://pos.mystore.com')).toBeNull();
  });
});
