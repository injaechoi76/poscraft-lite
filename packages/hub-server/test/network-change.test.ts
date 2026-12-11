import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { extractSubnetPrefix3 } from '@poscraft-lite/core';
import { initializeStoreIfEmpty, openLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer } from '../src/index.js';

/** 공유기(네트워크) 교체 감지 — 매장 대역이 지난번과 하나도 겹치지 않으면 24시간 동안 계산대 · 관리자 웹에 순서 안내를 준다 */
describe('공유기 교체 알림 (network-state.json)', () => {
  const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261129-network-change-test');
  afterAll(() => fs.rmSync(WORK, { recursive: true, force: true }));

  // 이 PC 의 매장 대역 (VPN · 가상 어댑터 제외) — 공유기에 붙어 있지 않은 PC 면 감지할 것이 없다
  const liveSubnets = Object.entries(os.networkInterfaces())
    .filter(([name]) => !/tailscale|zerotier|vethernet|vmware|vbox|virtualbox/i.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((n) => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.') && !n.address.startsWith('192.168.56.') && !n.address.startsWith('100.'))
    .map((n) => extractSubnetPrefix3(n.address))
    .filter((v): v is string => Boolean(v));

  const bootOnce = async (dir: string, installRole?: 'ADMIN_DB_ONLY') => {
    fs.mkdirSync(dir, { recursive: true });
    const opened = openLiteDb(path.join(dir, 'store.sqlite'));
    initializeStoreIfEmpty(opened, { storeName: 'Net Change', country: 'KR', seedSampleCatalog: false });
    const hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, allowDefaultPins: true, ...(installRole ? { installRole } : {}) });
    const boot = (await (await fetch(`http://127.0.0.1:${hub.port}/api/store/bootstrap`)).json()) as {
      networkChange: { from: string[]; to: string[]; hubUrls: string[] } | null;
    };
    await hub.close();
    opened.close();
    return { boot, state: JSON.parse(fs.readFileSync(path.join(dir, 'network-state.json'), 'utf8')) as { subnets: string[] } };
  };

  it.skipIf(liveSubnets.length === 0)('지난번 대역과 겹치지 않으면 바뀜으로 알리고, 지금 계산대 주소를 준다', async () => {
    const dir = path.join(WORK, 'changed');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'network-state.json'), JSON.stringify({ subnets: ['10.250.250'], change: null }));
    const { boot, state } = await bootOnce(dir);
    expect(boot.networkChange?.from).toEqual(['10.250.250']);
    expect(boot.networkChange?.to.sort()).toEqual([...new Set(liveSubnets)].sort());
    expect(boot.networkChange?.hubUrls.length).toBeGreaterThan(0);
    expect(state.subnets.sort()).toEqual([...new Set(liveSubnets)].sort());
  });

  it.skipIf(liveSubnets.length === 0)('관리자+DB PC 에는 띄우지 않는다 — 태블릿을 다시 붙이는 순서 안내라 맞지 않고, 노트북이면 집 · 매장을 오갈 때마다 뜬다', async () => {
    const dir = path.join(WORK, 'admin-pc');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'network-state.json'), JSON.stringify({ subnets: ['10.250.250'], change: null }));
    const { boot } = await bootOnce(dir, 'ADMIN_DB_ONLY');
    expect(boot.networkChange).toBeNull();
  });

  it.skipIf(liveSubnets.length === 0)('처음 켠 PC 나 같은 공유기면 알리지 않는다', async () => {
    const dir = path.join(WORK, 'first');
    const first = await bootOnce(dir);
    expect(first.boot.networkChange).toBeNull();
    const again = await bootOnce(dir);
    expect(again.boot.networkChange).toBeNull();
  });
});
