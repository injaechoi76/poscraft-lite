import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

/** fetch 는 URL 의 `..` 를 미리 정규화하므로, 경로 탈출 시도는 원시 HTTP 요청으로 보낸다 */
function rawGet(
  port: number,
  rawPath: string,
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

describe('메인 허브 올인원 정적 웹 앱 서빙 (/admin · /kds · /table-order · /owner · /downloads)', () => {
  // 실행 위치(cwd)와 무관하게 항상 프로젝트 TEMP/ 아래에만 만든다
  const tempDir = path.resolve(import.meta.dirname, '../../../TEMP/20261128-hub-static-test');
  const kdsDist = path.join(tempDir, 'kds-dist');
  const adminDist = path.join(tempDir, 'admin-dist');
  const downloadsDir = path.join(tempDir, 'downloads');
  let hub: RunningHubServer;
  let base: string;

  beforeAll(async () => {
    rmSync(tempDir, { recursive: true, force: true });
    for (const [dir, marker] of [
      [kdsDist, 'KDS-INDEX'],
      [adminDist, 'ADMIN-INDEX'],
    ] as const) {
      mkdirSync(path.join(dir, 'assets'), { recursive: true });
      writeFileSync(path.join(dir, 'index.html'), `<!doctype html><title>${marker}</title>`);
      writeFileSync(path.join(dir, 'assets', 'index-abc123.js'), `console.log('${marker}');`);
    }
    mkdirSync(downloadsDir, { recursive: true });
    writeFileSync(path.join(downloadsDir, 'POSCraft-Lite-KDS.apk'), Buffer.from('PK-FAKE-APK'));
    writeFileSync(path.join(downloadsDir, 'notes.txt'), 'not an apk');
    // 앱 업데이트 버전 목록 — KDS 는 크기가 맞고, 테이블오더는 파일이 없어 알리지 않는다
    writeFileSync(
      path.join(downloadsDir, 'apk-versions.json'),
      JSON.stringify({
        'POSCraft-Lite-KDS.apk': { packageName: 'biz.poscraft.lite.kds', versionCode: 900, versionName: '0.1.0+t', sha256: 'ab', size: Buffer.byteLength('PK-FAKE-APK') },
        'POSCraft-Lite-TableOrder.apk': { packageName: 'biz.poscraft.lite.tableorder', versionCode: 900, versionName: '0.1.0+t', sha256: 'cd', size: 10 },
      }),
    );
    writeFileSync(path.join(tempDir, 'secret.txt'), 'TOP-SECRET');

    const opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Static Test Store', country: 'KR', seedSampleCatalog: false });
    hub = await startLiteHubServer({
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false,
      webAppDirs: {
        kds: kdsDist,
        admin: adminDist,
        pos: adminDist,
        'table-order': path.join(tempDir, 'not-built'),
        owner: path.join(tempDir, 'not-built'),
      },
      downloadsDir,
    });
    base = `http://127.0.0.1:${hub.port}`;
  });

  afterAll(async () => {
    await hub.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('hub 파라미터 없이 /kds 로 접속하면 접속한 주소 + 서버 지문(hubUid/mac/mdns)을 붙여 /kds/ 로 리다이렉트한다', async () => {
    const res = await fetch(`${base}/kds`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!, base);
    expect(loc.pathname).toBe('/kds/');
    expect(loc.searchParams.get('hub')).toBe(base);
    expect(loc.searchParams.get('hubUid')).toMatch(/^HUB-/);
    expect(loc.searchParams.get('mdns')).toBeTruthy();
  });

  it('리다이렉트 시 기존 쿼리(role, table 등)를 보존한다', async () => {
    const res = await fetch(`${base}/kds/?role=PICKUP`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!, base);
    expect(loc.searchParams.get('role')).toBe('PICKUP');
    expect(loc.searchParams.get('hub')).toBe(base);
  });

  it('hub 파라미터가 있으면 index.html 을 캐시 없이(no-cache) 서빙하고, 리다이렉트를 따라가면 최종 200 이다', async () => {
    const direct = await fetch(`${base}/admin/?hub=${encodeURIComponent(base)}`, { redirect: 'manual' });
    expect(direct.status).toBe(200);
    expect(direct.headers.get('content-type')).toContain('text/html');
    expect(direct.headers.get('cache-control')).toBe('no-cache');
    expect(await direct.text()).toContain('ADMIN-INDEX');

    const followed = await fetch(`${base}/kds`);
    expect(followed.status).toBe(200);
    expect(await followed.text()).toContain('KDS-INDEX');
  });

  it('hub 파라미터가 지금 접속한 허브가 아닌 다른 주소를 가리키면 접속한 주소로 교정해 되돌려 보낸다 (루프 없음)', async () => {
    const res = await fetch(`${base}/admin/?hub=${encodeURIComponent('http://localhost:9')}&hubUid=HUB-STALE&tab=menu`, {
      redirect: 'manual',
    });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!, base);
    expect(loc.searchParams.get('hub')).toBe(base);
    expect(loc.searchParams.get('hubUid')).toMatch(/^HUB-(?!STALE)/);
    expect(loc.searchParams.get('tab')).toBe('menu');

    const settled = await fetch(loc, { redirect: 'manual' });
    expect(settled.status).toBe(200);
    // 끝에 슬래시가 붙은 같은 주소는 같은 허브로 본다
    expect((await fetch(`${base}/admin/?hub=${encodeURIComponent(`${base}/`)}`, { redirect: 'manual' })).status).toBe(200);
  });

  it('index.html 과 같은 파일을 가리키는 Windows 동치 경로도 index 로 취급하고, 모호한 경로 표기는 거부한다', async () => {
    const hubQ = `hub=${encodeURIComponent(base)}`;
    // 대소문자만 다르거나 assets/.. 로 돌아온 index.html: hub 없으면 리다이렉트, 있으면 no-cache (장기 캐시 금지)
    for (const p of ['/kds/INDEX.HTML', '/kds/assets/..%2findex.html']) {
      expect((await rawGet(hub.port, p)).status, p).toBe(302);
      const ok = await rawGet(hub.port, `${p}?${hubQ}`);
      expect(ok.status, p).toBe(200);
      expect(ok.headers['cache-control'], p).toBe('no-cache');
      expect(ok.headers['content-type'], p).toContain('text/html');
    }
    // 드라이브 문자 · 대체 데이터 스트림 · 역슬래시 · 끝 슬래시/점/공백 표기는 400
    for (const p of [
      '/kds/D:index.html',
      '/kds/index.html::$DATA',
      '/kds/assets%5cindex-abc123.js',
      '/kds/index.html/',
      '/kds/index.html.',
      '/kds/index.html%20',
    ]) {
      expect((await rawGet(hub.port, `${p}?${hubQ}`)).status, p).toBe(400);
    }
  });

  it('쿼리 안에 ? 가 한 번 더 있어도 첫 ? 뒤 전체를 쿼리로 보존한다', async () => {
    const res = await rawGet(hub.port, '/kds/?a=1?b=2');
    expect(res.status).toBe(302);
    const loc = new URL(String(res.headers.location), base);
    expect(loc.searchParams.get('a')).toBe('1?b=2');
  });

  it('계산대 화면(/pos)도 같은 방식으로 서빙한다 (이 PC·보조 계산대 브라우저용)', async () => {
    const res = await fetch(`${base}/pos`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get('location')!, base).pathname).toBe('/pos/');
    const followed = await fetch(`${base}/pos`);
    expect(followed.status).toBe(200);
    expect(await followed.text()).toContain('ADMIN-INDEX');
  });

  it('해시가 붙은 /assets/* 정적 파일은 올바른 MIME + 장기 캐시(immutable) + ETag/304 로 서빙한다', async () => {
    const res = await fetch(`${base}/kds/assets/index-abc123.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(await res.text()).toContain('KDS-INDEX');

    const etag = res.headers.get('etag')!;
    expect(etag).toBeTruthy();
    const cached = await fetch(`${base}/kds/assets/index-abc123.js`, { headers: { 'if-none-match': etag } });
    expect(cached.status).toBe(304);
  });

  it('경로 탈출(../) 시도와 없는 파일은 dist 폴더 밖 내용을 절대 내주지 않는다', async () => {
    for (const p of ['/kds/../secret.txt', '/kds/%2e%2e/secret.txt', '/kds/assets/..%2f..%2fsecret.txt', '/kds/..%5csecret.txt']) {
      const res = await rawGet(hub.port, p);
      expect(res.status, p).toBeGreaterThanOrEqual(400);
      expect(res.body, p).not.toContain('TOP-SECRET');
    }
    expect((await fetch(`${base}/kds/assets/missing.js`)).status).toBe(404);
  });

  it('빌드 산출물이 없는 앱은 404 APP_NOT_BUILT 로 안내한다', async () => {
    const res = await fetch(`${base}/owner/?hub=${encodeURIComponent(base)}`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('APP_NOT_BUILT');
  });

  it('/api/apk/latest 는 실제로 있는(크기가 맞는) APK 의 버전만 알린다', async () => {
    const res = (await (await fetch(`${base}/api/apk/latest`)).json()) as { apps: { file: string; url: string; versionCode: number }[] };
    expect(res.apps).toEqual([expect.objectContaining({ file: 'POSCraft-Lite-KDS.apk', url: '/downloads/POSCraft-Lite-KDS.apk', versionCode: 900 })]);
  });

  it('/downloads/:filename 은 .apk 만 첨부파일로 내려주고 그 외·없는 파일·경로 탈출은 거부한다', async () => {
    const ok = await fetch(`${base}/downloads/POSCraft-Lite-KDS.apk`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(ok.headers.get('content-disposition')).toContain('attachment');
    expect(ok.headers.get('content-length')).toBe(String(Buffer.byteLength('PK-FAKE-APK')));
    expect(Buffer.from(await ok.arrayBuffer()).toString('utf8')).toBe('PK-FAKE-APK');

    const head = await fetch(`${base}/downloads/POSCraft-Lite-KDS.apk`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength('PK-FAKE-APK')));

    expect((await fetch(`${base}/downloads/notes.txt`)).status).toBe(400);
    expect((await fetch(`${base}/downloads/missing.apk`)).status).toBe(404);
    const escaped = await rawGet(hub.port, '/downloads/..%2fsecret.txt');
    expect(escaped.status).toBeGreaterThanOrEqual(400);
    expect(escaped.body).not.toContain('TOP-SECRET');
  });

  it('/install 페이지는 매장명을 HTML 이스케이프해서 넣는다 (관리자 웹과 같은 오리진)', async () => {
    const evil = `<img src=x onerror=alert(1)>&"'`;
    const admin = await adminSessionHeaders(hub);
    const patched = await fetch(`${base}/api/store/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...admin },
      body: JSON.stringify({ storeName: evil }),
    });
    expect(patched.status).toBe(200);
    try {
      const html = await (await fetch(`${base}/install`)).text();
      expect(html).not.toContain('<img src=x');
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;');
    } finally {
      await fetch(`${base}/api/store/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify({ storeName: 'Static Test Store' }),
      });
    }
  });

  it('UDP 비콘 포트를 다른 프로그램이 이미 쓰고 있어도 허브는 죽지 않고 비콘만 끈 채 기동한다', async () => {
    const udpPort = 41000 + Math.floor(Math.random() * 500);
    const openA = openLiteDb(':memory:');
    const openB = openLiteDb(':memory:');
    initializeStoreIfEmpty(openA, { storeName: 'A', country: 'KR', seedSampleCatalog: false });
    initializeStoreIfEmpty(openB, { storeName: 'B', country: 'KR', seedSampleCatalog: false });
    const first = await startLiteHubServer({ openedDb: openA, host: '127.0.0.1', port: 0, enableUdpBeacon: true, udpPort });
    try {
      expect(first.udpBeaconActive).toBe(true);
      const second = await startLiteHubServer({ openedDb: openB, host: '127.0.0.1', port: 0, enableUdpBeacon: true, udpPort });
      try {
        expect(second.udpBeaconActive).toBe(false);
        expect((await fetch(`http://127.0.0.1:${second.port}/api/health`)).status).toBe(200);
      } finally {
        await second.close();
      }
    } finally {
      await first.close();
    }
  });

  it('정적 서빙을 추가해도 기존 API(/api/health)와 /install 페이지는 그대로 동작한다', async () => {
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    const install = await fetch(`${base}/install`);
    expect(install.status).toBe(200);
    expect(install.headers.get('content-type')).toContain('text/html');
  });
});
