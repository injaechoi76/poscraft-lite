import { afterEach, describe, expect, it } from 'vitest';
import { StoreDomainService, initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '../src/index.js';

/** 기기가 앱 버전을 알리지 않으면 기기 목록의 앱 버전은 비어 있다 — 지어낸 '0.1.0' 을 적지 않는다 */
describe('기기 하트비트 앱 버전', () => {
  let opened: OpenedLiteDb;
  afterEach(() => opened.close());

  const setup = () => {
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Device version', country: 'KR', seedSampleCatalog: false });
    return new StoreDomainService(opened);
  };
  const versionOf = (rows: { deviceId: string; appVersion: string | null }[], id: string) => rows.find((r) => r.deviceId === id)?.appVersion;

  it('처음 온 하트비트에 버전이 없으면 비워 둔다', () => {
    const domain = setup();
    const rows = domain.registerDeviceHeartbeat({ deviceId: 'KDS-PC-1', deviceKind: 'KDS_PC', label: 'KDS PC' });
    expect(versionOf(rows, 'KDS-PC-1')).toBeNull();
  });

  it('알린 버전은 그대로 적고, 그 뒤 버전 없는 하트비트는 비워 둔다', () => {
    const domain = setup();
    const first = domain.registerDeviceHeartbeat({ deviceId: 'TAB-1', deviceKind: 'KDS_APK', label: 'Tab', appVersion: '0.1.3+20261211.1215' });
    expect(versionOf(first, 'TAB-1')).toBe('0.1.3+20261211.1215');
    const next = domain.registerDeviceHeartbeat({ deviceId: 'TAB-1', deviceKind: 'KDS_APK', label: 'Tab' });
    expect(versionOf(next, 'TAB-1')).toBeNull();
  });
});
