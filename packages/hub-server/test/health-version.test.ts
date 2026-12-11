import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer } from '../src/index.js';

/** 허브가 알리는 프로그램 버전 — 지어낸 값('0.1.0') 대신 넘겨받은 값, 없으면 허브 package.json 버전 */
describe('허브 버전 (/api/health · /api/discover)', () => {
  const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261211-health-version-test');
  afterAll(() => fs.rmSync(WORK, { recursive: true, force: true }));
  const packageVersion = (JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8')) as { version: string }).version;

  const readVersions = async (name: string, version?: string) => {
    const dir = path.join(WORK, name);
    fs.mkdirSync(dir, { recursive: true });
    const opened = openLiteDb(path.join(dir, 'store.sqlite'));
    initializeStoreIfEmpty(opened, { storeName: 'Version', country: 'KR', seedSampleCatalog: false });
    const hub = await startLiteHubServer({ openedDb: opened, host: '127.0.0.1', port: 0, enableUdpBeacon: false, ...(version ? { version } : {}) });
    try {
      const health = (await (await fetch(`http://127.0.0.1:${hub.port}/api/health`)).json()) as { version: string };
      const beacon = (await (await fetch(`http://127.0.0.1:${hub.port}/api/discover`)).json()) as { version: string };
      return { health: health.version, beacon: beacon.version };
    } finally {
      await hub.close();
      opened.close();
    }
  };

  it('넘겨받은 버전을 그대로 알린다', async () => {
    expect(await readVersions('given', '9.8.7')).toEqual({ health: '9.8.7', beacon: '9.8.7' });
  });

  it('넘겨받지 않으면 허브 package.json 버전을 알린다', async () => {
    expect(packageVersion).not.toBe('0.1.0');
    expect(await readVersions('default')).toEqual({ health: packageVersion, beacon: packageVersion });
  });
});
