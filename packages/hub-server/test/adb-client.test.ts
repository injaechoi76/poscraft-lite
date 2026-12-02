import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdbConnection, AdbError, androidPublicKey, loadOrCreateAdbKey, scanAdbPort } from '../src/adb-client.js';
import { startFakeAdbd } from './fake-adbd.js';

/** 안드로이드 adbd 공개 열쇠 형식을 다시 읽는다 (n 과 검증용 값) */
function parseAndroidKey(buf: Buffer) {
  const text = buf.toString('utf8').replace(/\0$/, '');
  const raw = Buffer.from(text.split(' ')[0]!, 'base64');
  const words = raw.readUInt32LE(0);
  const n0inv = raw.readUInt32LE(4);
  let n = 0n;
  let rr = 0n;
  for (let i = words - 1; i >= 0; i--) {
    n = (n << 32n) | BigInt(raw.readUInt32LE(8 + i * 4));
    rr = (rr << 32n) | BigInt(raw.readUInt32LE(8 + words * 4 + i * 4));
  }
  return { words, n0inv, n, rr, e: raw.readUInt32LE(8 + words * 8), label: text.split(' ')[1] };
}

describe('최소 ADB 클라이언트 (태블릿 설치용, TCP 5555)', () => {
  const pem = loadOrCreateAdbKey(null);
  const publicPem = createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'pem' }).toString();
  const approving = startFakeAdbd({ approve: true, publicPem, respond: (cmd) => (cmd === 'getprop ro.build.version.sdk' ? '30\n' : `ran ${cmd}\n`) });
  const refusing = startFakeAdbd({ approve: false, publicPem });
  let approvePort = 0;
  let refusePort = 0;

  beforeAll(async () => {
    approvePort = await approving.listen();
    refusePort = await refusing.listen();
  });

  afterAll(() => {
    approving.server.close();
    refusing.server.close();
  });

  it('안드로이드 공개 열쇠 형식이 올바르다 (n · n0inv · rr · 지수)', () => {
    const k = parseAndroidKey(androidPublicKey(pem, 'test@pc'));
    const jwk = createPublicKey(createPrivateKey(pem)).export({ format: 'jwk' }) as { n: string };
    const n = BigInt('0x' + Buffer.from(jwk.n, 'base64url').toString('hex'));
    expect(k.words).toBe(64);
    expect(k.n).toBe(n);
    expect(k.e).toBe(65537);
    expect(((BigInt(k.n0inv) * (n % (1n << 32n))) + 1n) % (1n << 32n)).toBe(0n);
    expect(k.rr).toBe((1n << 4096n) % n);
    expect(k.label).toBe('test@pc');
  });

  it('처음 보는 PC 는 공개 열쇠를 보내 "허용"을 받은 뒤 연결되고, 다음부터는 서명만으로 붙는다', async () => {
    const first = await AdbConnection.connect('127.0.0.1', { privatePem: pem, port: approvePort, approvalWaitMs: 2000 });
    expect(first.info.props['ro.product.model']).toBe('FakeTab');
    first.close();
    const again = await AdbConnection.connect('127.0.0.1', { privatePem: pem, port: approvePort, approvalWaitMs: 2000 });
    expect(await again.exec('getprop ro.build.version.sdk')).toBe('30\n');
    expect(await again.exec('pm list packages')).toBe('ran pm list packages\n');
    again.close();
  });

  it('태블릿에서 "허용"을 누르지 않으면 AUTH_NEEDS_APPROVAL', async () => {
    await expect(AdbConnection.connect('127.0.0.1', { privatePem: pem, port: refusePort, approvalWaitMs: 300 })).rejects.toMatchObject({
      code: 'AUTH_NEEDS_APPROVAL',
    });
  });

  it('APK 를 조각으로 흘려 보내 설치하고 기기 응답(Success)을 돌려준다', async () => {
    const conn = await AdbConnection.connect('127.0.0.1', { privatePem: pem, port: approvePort });
    const apk = randomBytes(20_000);
    expect(await conn.installApk(apk)).toBe('Success');
    expect(approving.installed()?.equals(apk)).toBe(true);
    conn.close();
  });

  it('포트 찾기는 열린 주소만 돌려주고, 닫힌 주소는 연결 실패로 끝난다', async () => {
    expect(await scanAdbPort(['127.0.0.1'], approvePort, 500)).toEqual(['127.0.0.1']);
    expect(await scanAdbPort(['127.0.0.1'], 1, 300)).toEqual([]);
    await expect(AdbConnection.connect('127.0.0.1', { privatePem: pem, port: 1, connectTimeoutMs: 500 })).rejects.toBeInstanceOf(AdbError);
  });
});
