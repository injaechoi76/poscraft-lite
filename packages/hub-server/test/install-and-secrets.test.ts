import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initializeStoreIfEmpty, openLiteDb, type OpenedLiteDb } from '@poscraft-lite/db';
import { redactPaymentConfigJson, startLiteHubServer, type RunningHubServer } from '../src/index.js';
import { adminSessionHeaders } from './admin-session.js';

const WORK = path.resolve(import.meta.dirname, '../../../TEMP/20261129-install-secrets-test');

describe('설치본 경로 · 설치 페이지 APK 내려받기 · 결제 연동 키 숨기기', () => {
  let opened: OpenedLiteDb;
  let hub: RunningHubServer;
  let base: string;
  const secretConfig = {
    krPg: { provider: 'TOSS', primaryKey: 'live_ck_PUBLIC', secondaryKey: 'live_sk_SECRET', webhookSecret: 'whsec_SECRET', mid: 'MID123' },
    idPay: { qrisProvider: 'MIDTRANS', apiServerKey: 'SB-Mid-server-SECRET', apiClientKey: 'SB-Mid-client-PUBLIC', nmid: 'ID1234' },
    krOpts: { vatRoundingMode: 'FLOOR', tableOrderPrepaidMode: 'PG_DYNAMIC_QR' },
  };

  beforeAll(async () => {
    fs.rmSync(WORK, { recursive: true, force: true });
    fs.mkdirSync(path.join(WORK, 'downloads'), { recursive: true });
    fs.mkdirSync(path.join(WORK, 'photos'), { recursive: true });
    fs.writeFileSync(path.join(WORK, 'downloads', 'POSCraft-Lite-KDS.apk'), 'apk-bytes');
    fs.writeFileSync(path.join(WORK, 'photos', 'builtin-only.jpg'), 'jpg-bytes');
    opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, { storeName: 'Install Store', country: 'KR', seedSampleCatalog: false });
    hub = await startLiteHubServer({
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false,
      allowDefaultPins: true,
      downloadsDir: path.join(WORK, 'downloads'),
      builtinMediaDir: path.join(WORK, 'photos'),
    });
    base = `http://127.0.0.1:${hub.port}`;
    const admin = await adminSessionHeaders(hub);
    const saved = await fetch(`${base}/api/store/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...admin },
      body: JSON.stringify({ paymentConfigJson: JSON.stringify(secretConfig) }),
    });
    expect(saved.status).toBe(200);
  });

  afterAll(async () => {
    await hub.close();
    opened.close();
    fs.rmSync(WORK, { recursive: true, force: true });
  });

  it('기기용 매장 정보에는 결제 비밀 값이 "설정됨" 표시로만 나가고, 나머지 결제 설정은 그대로다', async () => {
    const boot = (await (await fetch(`${base}/api/store/bootstrap`)).json()) as { settings: { paymentConfigJson: string } };
    const cfg = JSON.parse(boot.settings.paymentConfigJson) as typeof secretConfig;
    expect(boot.settings.paymentConfigJson).not.toMatch(/SECRET/);
    // apiClientKey 칸에는 Xendit 의 콜백 확인 토큰(비밀)이 들어간다 — Midtrans 공개 키여도 같은 칸이라 가린다
    expect(cfg.idPay.apiClientKey).toBe('********');
    expect(cfg.krPg.secondaryKey).toBe('********');
    expect(cfg.krPg.webhookSecret).toBe('********');
    expect(cfg.krPg.primaryKey).toBe('********');
    expect(cfg.idPay.apiServerKey).toBe('********');
    // 비밀이 아닌 값은 기기의 결제 수단 판정에 필요하다
    expect(cfg.krPg.mid).toBe('MID123');
    expect(cfg.idPay.nmid).toBe('ID1234');
    expect(cfg.krOpts).toEqual(secretConfig.krOpts);
  });

  it('로그인한 관리자 웹에는 결제 설정을 그대로 준다 (설정 화면에서 고칠 수 있게)', async () => {
    const boot = (await (await fetch(`${base}/api/store/bootstrap`, { headers: await adminSessionHeaders(hub) })).json()) as {
      settings: { paymentConfigJson: string };
    };
    // 저장한 결제 설정 그대로 + 이 허브의 식별값(hubUid — 저장해도 남는다)
    expect(JSON.parse(boot.settings.paymentConfigJson)).toEqual({ ...secretConfig, hubUid: expect.stringMatching(/^HUB-/) });
  });

  it('관리자 웹이 결제 설정을 화면 값으로 통째로 저장해도 이 허브의 식별값(hubUid)은 남는다', async () => {
    const uidOf = () => (JSON.parse((opened.sqlite.prepare('select payment_config_json as j from store_settings').get() as { j: string }).j) as { hubUid?: string }).hubUid;
    const before = uidOf();
    expect(before).toMatch(/^HUB-/);
    const saved = await fetch(`${base}/api/store/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...(await adminSessionHeaders(hub)) },
      body: JSON.stringify({ paymentConfigJson: JSON.stringify(secretConfig) }),
    });
    expect(saved.status).toBe(200);
    expect(uidOf()).toBe(before);
  });

  it('비밀 값 숨기기: 빈 값은 빈 값으로 두고(미설정), 깨진 JSON 은 빈 설정으로', () => {
    expect(JSON.parse(redactPaymentConfigJson(JSON.stringify({ krPg: { secondaryKey: '', mid: 'M' } })))).toEqual({ krPg: { secondaryKey: '', mid: 'M' } });
    expect(redactPaymentConfigJson('{broken')).toBe('{}');
    expect(redactPaymentConfigJson(null)).toBe('{}');
  });

  it('설치 페이지는 이 허브에 있는 APK 를 바로 내려받는 버튼을 주고, 없는 APK 는 없다고 알린다', async () => {
    const html = await (await fetch(`${base}/install`)).text();
    expect(html).toContain('href="/downloads/POSCraft-Lite-KDS.apk"');
    expect(html).not.toContain('href="/downloads/POSCraft-Lite-TableOrder.apk"');
    expect(html).toContain('POSCraft-Lite-TableOrder.apk');
    expect(html).not.toContain('poscraft-kds://');
    const apk = await fetch(`${base}/downloads/POSCraft-Lite-KDS.apk`);
    expect(apk.status).toBe(200);
    expect(await apk.text()).toBe('apk-bytes');
    // 요청 언어를 따른다
    const en = await (await fetch(`${base}/install`, { headers: { 'accept-language': 'en' } })).text();
    expect(en).toContain('Download POSCraft-Lite-KDS.apk');
  });

  it('설치본의 기본 사진 폴더(builtinMediaDir)에서 견본 사진을 내준다', async () => {
    const res = await fetch(`${base}/media/builtin-only.jpg`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('jpg-bytes');
  });
});
