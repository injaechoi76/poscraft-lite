import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

// 옵션 그룹을 다시 저장해도 항목 품절 표시는 풀리지 않는다 — 품절은 품절 스위치로만 바꾼다
// (예전: 관리자 폼이 항목을 IT-1… 로 새로 만들고 soldOutYn: false 를 보내 품절이 모두 풀렸다)
describe('옵션 그룹 저장 — 항목 품절 유지', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  let admin: Record<string, string>;

  type Item = { itemId: string; name: string; extraPrice: number; soldOutYn?: boolean };
  const call = async <T = unknown>(method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...admin },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as T };
  };
  const itemsOf = (groupId: string) =>
    JSON.parse((opened.sqlite.prepare('select items_json as j from option_groups where group_id = ?').get(groupId) as { j: string }).j) as Item[];

  beforeAll(async () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Option Store', country: 'KR', seedSampleCatalog: false });
    hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true });
    base = `http://127.0.0.1:${hub.port}`;
    admin = await adminSessionHeaders(hub);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
  });

  it('품절로 바꾼 항목은 그룹을 다시 저장해도(항목 번호가 새로 매겨져도) 품절이고, 새 항목은 판매 중으로 들어간다', async () => {
    const group = { name: '맵기', requiredYn: true, multiSelectYn: false, minSelect: 1, maxSelect: 1 };
    const created = await call<{ groupId: string }>('POST', '/api/catalog/option-groups', {
      ...group,
      items: [
        { itemId: 'IT-1', name: '순한맛', extraPrice: 0 },
        { itemId: 'IT-2', name: '매운맛', extraPrice: 500 },
      ],
    });
    expect(created.status).toBe(200);
    const groupId = created.data.groupId;
    expect((await call('PATCH', `/api/catalog/option-groups/${groupId}/items/IT-2/sold-out`, { soldOutYn: true })).status).toBe(200);

    // 폼처럼 항목 순서를 바꾸고 번호를 새로 매겨 soldOutYn: false 로 다시 저장
    const saved = await call('POST', '/api/catalog/option-groups', {
      ...group,
      groupId,
      items: [
        { itemId: 'IT-1', name: '매운맛', extraPrice: 500, soldOutYn: false },
        { itemId: 'IT-2', name: '순한맛', extraPrice: 0, soldOutYn: false },
        { itemId: 'IT-3', name: '아주 매운맛', extraPrice: 1000, soldOutYn: false },
      ],
    });
    expect(saved.status).toBe(200);
    const items = itemsOf(groupId);
    expect(items.find((i) => i.name === '매운맛')?.soldOutYn).toBe(true);
    expect(items.find((i) => i.name === '순한맛')?.soldOutYn).toBe(false);
    expect(items.find((i) => i.name === '아주 매운맛')?.soldOutYn).toBe(false);
  });

  it('고치기: 항목 번호 · 번역은 이어받고(이름이 같을 때만), 번호가 겹치면 새로 주고, 빈 이름은 버린다', async () => {
    const created = await call<{ groupId: string }>('POST', '/api/catalog/option-groups', {
      name: '토핑', requiredYn: false, multiSelectYn: true, minSelect: 0, maxSelect: 2,
      items: [
        { itemId: 'T-1', name: '치즈', nameI18n: { en: 'Cheese' }, extraPrice: 3000 },
        { itemId: 'T-2', name: '계란', nameI18n: { en: 'Egg' }, extraPrice: 500 },
      ],
    });
    const groupId = created.data.groupId;
    // 관리자 고치기 화면처럼 번역 없이 다시 저장 + 이름 바꾸기 + 새 항목(번호 겹침) + 빈 줄
    const saved = await call('POST', '/api/catalog/option-groups', {
      groupId, name: '토핑', requiredYn: false, multiSelectYn: true, minSelect: 0, maxSelect: 2,
      items: [
        { itemId: 'T-1', name: '치즈', extraPrice: 3000 },
        { itemId: 'T-2', name: '반숙 계란', extraPrice: 700 },
        { itemId: 'T-2', name: '김', extraPrice: 300 },
        { itemId: 'T-9', name: '   ', extraPrice: 0 },
      ],
    });
    expect(saved.status).toBe(200);
    const items = itemsOf(groupId) as (Item & { nameI18n?: Record<string, string> })[];
    expect(items.map((i) => i.name)).toEqual(['치즈', '반숙 계란', '김']);
    expect(items[0]).toMatchObject({ itemId: 'T-1', nameI18n: { en: 'Cheese' } });
    expect(items[1]!.itemId).toBe('T-2');
    expect(items[1]!.nameI18n).toBeUndefined();
    expect(new Set(items.map((i) => i.itemId)).size).toBe(3);
  });

  it('선택 수를 말이 되게 맞추고, 항목이 없으면 거절한다', async () => {
    const single = await call<{ minSelect: number; maxSelect: number }>('POST', '/api/catalog/option-groups', {
      name: '사이즈', requiredYn: true, multiSelectYn: false, minSelect: 0, maxSelect: 5,
      items: [{ itemId: 'S', name: '보통', extraPrice: 0 }, { itemId: 'L', name: '곱빼기', extraPrice: 1000 }],
    });
    expect(single.data).toMatchObject({ minSelect: 1, maxSelect: 1 });
    const multi = await call<{ minSelect: number; maxSelect: number }>('POST', '/api/catalog/option-groups', {
      name: '추가', requiredYn: false, multiSelectYn: true, minSelect: 9, maxSelect: 9,
      items: [{ itemId: 'A', name: '가', extraPrice: 0 }, { itemId: 'B', name: '나', extraPrice: 0 }],
    });
    expect(multi.data).toMatchObject({ minSelect: 2, maxSelect: 2 });
    const empty = await call('POST', '/api/catalog/option-groups', {
      name: '빈', requiredYn: false, multiSelectYn: false, items: [{ itemId: 'X', name: ' ', extraPrice: 0 }],
    });
    expect(empty.status).toBe(400);
  });
});
