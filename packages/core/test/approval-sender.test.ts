import { describe, expect, it } from 'vitest';
import { normalizeApprovalSender } from '../src/index.js';

// 사장님앱 승인 알림 발신 서버 주소 — 허브와 설치 파일 만들기(tools/package-desktop.mjs)가 같은 규칙을 쓴다
describe('승인 알림 발신 주소 규칙 (normalizeApprovalSender)', () => {
  it('https + 호스트 이름만이면 받는다 — 매장주가 정한 도메인과 예전 workers.dev 주소 모두', () => {
    expect(normalizeApprovalSender('https://push.poscraft.biz')).toBe('https://push.poscraft.biz');
    expect(normalizeApprovalSender('https://lite-approval-0a1b2c.example-acct.workers.dev')).toBe('https://lite-approval-0a1b2c.example-acct.workers.dev');
    expect(normalizeApprovalSender('https://alerts.my-shop.co.id')).toBe('https://alerts.my-shop.co.id');
  });

  it('끝 / 하나와 대문자 · 앞뒤 빈칸은 같은 주소로 맞춘다 (허브가 주소 뒤에 /send 를 붙인다)', () => {
    expect(normalizeApprovalSender('https://push.poscraft.biz/')).toBe('https://push.poscraft.biz');
    expect(normalizeApprovalSender('  HTTPS://Push.PosCraft.biz \n')).toBe('https://push.poscraft.biz');
  });

  it('http · IP · localhost · 경로 · 쿼리 · 사용자 정보 · 포트 · 점 없는 이름은 거절한다', () => {
    for (const bad of [
      'http://push.poscraft.biz',
      'https://203.0.113.7',
      'https://[2001:db8::1]',
      'https://localhost',
      'https://push.localhost',
      'https://push.poscraft.biz/send',
      'https://push.poscraft.biz//',
      'https://push.poscraft.biz?x=1',
      'https://push.poscraft.biz#a',
      'https://user@push.poscraft.biz',
      'https://push.poscraft.biz:8443',
      'https://push',
      'https://-push.poscraft.biz',
      'https://push..poscraft.biz',
      'push.poscraft.biz',
      '',
      undefined,
      null,
    ]) expect(normalizeApprovalSender(bad), String(bad)).toBeNull();
  });
});
