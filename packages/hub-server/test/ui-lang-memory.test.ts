import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

/** 로그인한 사원이 고른 화면 언어를 사원 계정에 남기고, 다음 로그인 때 돌려준다 (관리자 웹 · 계산대) */
describe('사원별 화면 언어 기억 (employees.ui_lang)', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Lang Store', country: 'KR', seedSampleCatalog: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('계산대: 로그인 사원이 고른 언어를 저장하고 다음 로그인 응답에 준다 (세션 없으면 401, 모르는 언어는 400)', async () => {
    expect((await call('PUT', '/api/auth/me/lang', { lang: 'ja' })).status).toBe(401);
    const login = await call('POST', '/api/auth/login', { empNo: '1001', pin: '111111' });
    const auth = { authorization: `Bearer ${String(login.data.sessionToken)}` };
    expect((await call('PUT', '/api/auth/me/lang', { lang: 'fr' }, auth)).status).toBe(400);
    expect((await call('PUT', '/api/auth/me/lang', { lang: 'ja' }, auth)).status).toBe(200);
    const again = await call('POST', '/api/auth/login', { empNo: '1001', pin: '111111' });
    expect(again.data.uiLang).toBe('ja');
  });

  it('관리자 웹: 계정마다 고른 언어를 저장하고 세션 정보에 준다', async () => {
    const admin = await adminSessionHeaders(hub);
    expect((await call('PUT', '/api/admin/me/lang', { lang: 'id' })).status).toBe(401);
    expect((await call('PUT', '/api/admin/me/lang', { lang: 'id' }, admin)).status).toBe(200);
    const me = await call('GET', '/api/admin/session', undefined, admin);
    expect((me.data.admin as { uiLang: string }).uiLang).toBe('id');
  });
});
