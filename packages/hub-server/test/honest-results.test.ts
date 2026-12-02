import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, receiptStoreInfo, SAMPLE_STORE_INFO, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

// "가짜는 안돼" — 영수증 회원 줄 · 샘플 매장 정보 · 프린터 없음 · 백업 결과를 지어내거나 숨기지 않는다
describe('가짜 결과 금지 (영수증 · 출력 · 백업)', () => {
  const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261130-honest-results-test');
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base = '';
  let admin: Record<string, string> = {};
  let staff: Record<string, string> = {};

  const call = async <T = Record<string, unknown>>(method: string, p: string, body?: unknown, auth: Record<string, string> = staff) => {
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...auth },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = JSON.parse(text);
    } catch {
      // 상태 코드만 본다
    }
    return { status: res.status, data: data as T };
  };

  beforeAll(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    fs.mkdirSync(WORK, { recursive: true });
    opened = openLiteDb(path.join(WORK, 'store.sqlite'));
    initializeStoreIfEmpty(opened, { storeName: 'Honest Store', country: 'KR', seedSampleCatalog: true, memberEnabled: true });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, mediaDir: path.join(WORK, 'media') });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
    const login = await call<{ sessionToken: string }>('POST', '/api/auth/login', { empNo: '0001', pin: '000000' }, {});
    staff = { authorization: `Bearer ${login.data.sessionToken}` };
    expect((await call('POST', '/api/day/open', { openCash: 0 })).status).toBe(200);
    // 시드의 LAN 프린터(가짜 주소)는 지운다 — 이 시험은 "프린터 없음"을 본다
    const printers = (await call<{ printers: { printerId: string }[] }>('GET', '/api/store/bootstrap', undefined, admin)).data.printers;
    for (const p of printers) await call('DELETE', `/api/printers/${p.printerId}`, undefined, admin);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('샘플 매장의 견본 사업자번호 · 전화 · 주소는 영수증에 찍지 않는다 (고친 값은 찍는다)', () => {
    expect(receiptStoreInfo({ ...SAMPLE_STORE_INFO.KR })).toEqual({ bizNo: '', phone: '', address: '' });
    expect(receiptStoreInfo({ ...SAMPLE_STORE_INFO.ID })).toEqual({ bizNo: '', phone: '', address: '' });
    expect(receiptStoreInfo({ bizNo: '220-81-12345', phone: '031-000-0000', address: SAMPLE_STORE_INFO.KR.address })).toEqual({
      bizNo: '220-81-12345',
      phone: '031-000-0000',
      address: '',
    });
  });

  it('회원 결제 영수증: 가린 이름 · 이번 적립 · 회원의 실제 잔여 포인트, 프린터가 없으면 "보냈다"가 아니라 실패', async () => {
    const m = await call<{ memberId: string }>('POST', '/api/members', { phone: '01077778888', name: '정직손님', consentPrivacy: true, adjustPoints: 3_000 });
    expect(m.status).toBe(200);
    const prod = (await call<{ products: { productId: string; price: number }[] }>('GET', '/api/store/bootstrap')).data.products.find((p) => p.price >= 3_000)!;
    const paid = await call<{ receipt: { receiptId: string; earnedPoints: number } }>('POST', '/api/checkout', {
      tableId: null,
      serviceType: 'TAKEOUT',
      memberId: m.data.memberId,
      draftLines: [{ productId: prod.productId, qty: 1 }],
      tenders: [{ tenderKind: 'CASH', amount: prod.price, cashReceived: prod.price }],
    });
    expect(paid.status).toBe(200);
    const balance = (opened.sqlite.prepare('SELECT points FROM members WHERE member_id = ?').get(m.data.memberId) as { points: number }).points;
    expect(balance).toBe(3_000 + paid.data.receipt.earnedPoints);

    const printed = await call<{ ok: boolean; error?: string; previewText: string }>('POST', `/api/receipts/${paid.data.receipt.receiptId}/print`, {});
    expect(printed.status).toBe(200);
    expect(printed.data.ok).toBe(false);
    expect(printed.data.error).toBeTruthy();
    const text = printed.data.previewText;
    expect(text).toContain('정**님');
    expect(text).not.toContain(m.data.memberId);
    expect(text).toContain(`${balance}P`);
    expect(text).not.toContain(SAMPLE_STORE_INFO.KR.bizNo);
  });

  it('백업 결과(성공 · 실패)를 남기고 관리자 화면에 보여 준다', async () => {
    const ok = await call<{ backupFile: string }>('POST', '/api/backup/run', {}, admin);
    expect(ok.status).toBe(200);
    let boot = (await call<{ lastBackup: { ok: boolean; kind: string; backupFile: string | null } | null }>('GET', '/api/store/bootstrap', undefined, admin)).data;
    expect(boot.lastBackup).toMatchObject({ ok: true, kind: 'MANUAL', backupFile: ok.data.backupFile });
    expect(fs.existsSync(path.join(WORK, 'backup-status.json'))).toBe(true);

    // 백업 폴더 자리에 파일이 있어 폴더를 만들 수 없다 → 실패가 그대로 남는다
    fs.writeFileSync(path.join(WORK, 'blocker'), 'x');
    expect((await call('PATCH', '/api/store/settings', { backupDir: 'blocker/sub' }, admin)).status).toBe(200);
    const fail = await call('POST', '/api/backup/run', {}, admin);
    expect(fail.status).toBeGreaterThanOrEqual(400);
    boot = (await call<{ lastBackup: { ok: boolean; kind: string } | null }>('GET', '/api/store/bootstrap', undefined, admin)).data;
    expect(boot.lastBackup).toMatchObject({ ok: false, kind: 'MANUAL' });
    // 계산대(관리자 세션 없음)에는 내보내지 않는다
    const posBoot = (await call<{ lastBackup: unknown }>('GET', '/api/store/bootstrap', undefined, {})).data;
    expect(posBoot.lastBackup).toBeNull();
  });
});
