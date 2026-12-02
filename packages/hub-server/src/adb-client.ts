// 매장 태블릿 설치용 최소 ADB 클라이언트 (TCP 5555 · "adb tcpip" 방식). Google adb 프로그램은 MIT 배포본에 넣을 수 없어서,
// 태블릿 설치에 필요한 만큼만(연결 · RSA 인증 · 명령 실행 · APK 설치) Node 기본 기능으로 새로 구현했다. 외부 의존성 없음.
//
// 프로토콜 요약 (AOSP system/core/adb/protocol.txt):
//   메시지 = 24바이트 머리(command, arg0, arg1, length, checksum, magic) + 본문
//   CNXN → (AUTH TOKEN → AUTH SIGNATURE | AUTH RSAPUBLICKEY → 기기 화면 "허용") → CNXN
//   OPEN(local, 0, "exec:<명령>") → OKAY(remote, local) → WRTE ↔ OKAY … → CLSE
// 안드로이드 11 의 "무선 디버깅(페어링 코드, TLS)"은 다루지 않는다.
import { createPrivateKey, createPublicKey, generateKeyPairSync, privateEncrypt, constants as cryptoConstants } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';

const A_CNXN = 0x4e584e43;
const A_AUTH = 0x48545541;
const A_OPEN = 0x4e45504f;
const A_OKAY = 0x59414b4f;
const A_CLSE = 0x45534c43;
const A_WRTE = 0x45545257;
const ADB_VERSION = 0x01000001;
const MAX_PAYLOAD = 256 * 1024;
const AUTH_TOKEN = 1;
const AUTH_SIGNATURE = 2;
const AUTH_RSAPUBLICKEY = 3;
/** SHA-1 DigestInfo 머리 — adbd 는 받은 토큰을 SHA-1 해시처럼 보고 RSA PKCS#1 v1.5 서명을 확인한다 */
const SHA1_DIGEST_INFO = Buffer.from('3021300906052b0e03021a05000414', 'hex');

export class AdbError extends Error {
  constructor(
    readonly code: 'CONNECT_FAILED' | 'AUTH_NEEDS_APPROVAL' | 'AUTH_REJECTED' | 'TIMEOUT' | 'CLOSED' | 'PROTOCOL',
    message: string,
  ) {
    super(message);
    this.name = 'AdbError';
  }
}

interface AdbMessage {
  command: number;
  arg0: number;
  arg1: number;
  data: Buffer;
}

/** 이 PC 의 ADB 열쇠 (PEM). 없으면 만들어 둔다 — 태블릿은 처음 한 번 화면에서 이 열쇠를 "허용"한다 */
export function loadOrCreateAdbKey(pemPath: string | null): string {
  if (pemPath && existsSync(pemPath)) return readFileSync(pemPath, 'utf8');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  if (pemPath) writeFileSync(pemPath, pem, { mode: 0o600 });
  return pem;
}

/** 안드로이드 adbd 가 읽는 공개 열쇠 형식 (mincrypt RSAPublicKey 구조체 base64 + " 이름\0") */
export function androidPublicKey(privatePem: string, label = `poscraft-lite@${os.hostname()}`): Buffer {
  const jwk = createPublicKey(createPrivateKey(privatePem)).export({ format: 'jwk' }) as { n: string; e: string };
  const n = BigInt('0x' + Buffer.from(jwk.n, 'base64url').toString('hex'));
  const e = Number(BigInt('0x' + Buffer.from(jwk.e, 'base64url').toString('hex')));
  const words = 64; // 2048비트
  const b32 = 1n << 32n;
  const out = Buffer.alloc(4 + 4 + words * 4 + words * 4 + 4);
  out.writeUInt32LE(words, 0);
  // n0inv = -1 / n[0] mod 2^32
  const n0 = n % b32;
  let inv = 1n;
  for (let i = 0; i < 32; i++) inv = (inv * (2n - n0 * inv)) % b32;
  out.writeUInt32LE(Number((b32 - inv) % b32), 4);
  let rr = (1n << BigInt(words * 32 * 2)) % n;
  let nn = n;
  for (let i = 0; i < words; i++) {
    out.writeUInt32LE(Number(nn % b32), 8 + i * 4);
    out.writeUInt32LE(Number(rr % b32), 8 + words * 4 + i * 4);
    nn /= b32;
    rr /= b32;
  }
  out.writeUInt32LE(e, 8 + words * 8);
  return Buffer.concat([Buffer.from(out.toString('base64') + ' ' + label, 'utf8'), Buffer.from([0])]);
}

/** 받은 토큰 서명 (RSA PKCS#1 v1.5, SHA-1 DigestInfo + 토큰) */
export function signAdbToken(privatePem: string, token: Buffer): Buffer {
  return privateEncrypt({ key: privatePem, padding: cryptoConstants.RSA_PKCS1_PADDING }, Buffer.concat([SHA1_DIGEST_INFO, token]));
}

function checksum(data: Buffer): number {
  let sum = 0;
  for (const b of data) sum = (sum + b) >>> 0;
  return sum;
}

export function encodeAdbMessage(command: number, arg0: number, arg1: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(24);
  head.writeUInt32LE(command, 0);
  head.writeUInt32LE(arg0 >>> 0, 4);
  head.writeUInt32LE(arg1 >>> 0, 8);
  head.writeUInt32LE(data.length, 12);
  head.writeUInt32LE(checksum(data), 16);
  head.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20);
  return Buffer.concat([head, data]);
}

/** TCP 로 받은 바이트를 ADB 메시지로 나눈다 */
export class AdbMessageReader {
  private buf = Buffer.alloc(0);
  push(chunk: Buffer): AdbMessage[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: AdbMessage[] = [];
    while (this.buf.length >= 24) {
      const len = this.buf.readUInt32LE(12);
      if (this.buf.length < 24 + len) break;
      out.push({ command: this.buf.readUInt32LE(0), arg0: this.buf.readUInt32LE(4), arg1: this.buf.readUInt32LE(8), data: this.buf.subarray(24, 24 + len) });
      this.buf = this.buf.subarray(24 + len);
    }
    return out;
  }
}

export interface AdbDeviceInfo {
  /** CNXN 배너의 기기 속성 (ro.product.model 등) */
  props: Record<string, string>;
}

/** 태블릿 한 대와의 ADB 연결 */
export class AdbConnection {
  private readonly reader = new AdbMessageReader();
  private waiters: { match: (m: AdbMessage) => boolean; resolve: (m: AdbMessage) => void }[] = [];
  private streamHandlers = new Map<number, (m: AdbMessage) => void>();
  private nextLocalId = 1;
  private closed = false;
  info: AdbDeviceInfo = { props: {} };
  maxPayload = 4096;

  private constructor(private readonly socket: net.Socket) {
    socket.on('data', (chunk) => {
      for (const m of this.reader.push(chunk)) this.dispatch(m);
    });
    socket.on('close', () => {
      this.closed = true;
      for (const w of this.waiters) w.resolve({ command: A_CLSE, arg0: 0, arg1: 0, data: Buffer.alloc(0) });
      this.waiters = [];
      for (const h of this.streamHandlers.values()) h({ command: A_CLSE, arg0: 0, arg1: 0, data: Buffer.alloc(0) });
      this.streamHandlers.clear();
    });
    socket.on('error', () => {});
  }

  private dispatch(m: AdbMessage) {
    const handler = m.command === A_OKAY || m.command === A_WRTE || m.command === A_CLSE ? this.streamHandlers.get(m.arg1) : undefined;
    if (handler) {
      handler(m);
      return;
    }
    const i = this.waiters.findIndex((w) => w.match(m));
    if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(m);
  }

  private next(match: (m: AdbMessage) => boolean, timeoutMs: number): Promise<AdbMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.resolve !== done);
        reject(new AdbError('TIMEOUT', 'timeout'));
      }, timeoutMs);
      const done = (m: AdbMessage) => {
        clearTimeout(timer);
        resolve(m);
      };
      this.waiters.push({ match, resolve: done });
    });
  }

  private send(command: number, arg0: number, arg1: number, data?: Buffer) {
    if (this.closed) throw new AdbError('CLOSED', 'closed');
    this.socket.write(encodeAdbMessage(command, arg0, arg1, data));
  }

  /**
   * 연결 + 인증. 이 PC 열쇠를 처음 보는 태블릿이면 공개 열쇠를 보내고, 태블릿 화면에서 "허용"을 누르기를 approvalWaitMs 동안 기다린다.
   * 그동안 누르지 않으면 AUTH_NEEDS_APPROVAL (화면에 허용 창이 떠 있는 채로 — 누른 뒤 다시 부르면 된다).
   */
  static async connect(host: string, opts: { privatePem: string; port?: number; connectTimeoutMs?: number; approvalWaitMs?: number }): Promise<AdbConnection> {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect({ host, port: opts.port ?? 5555 });
      const timer = setTimeout(() => {
        s.destroy();
        reject(new AdbError('CONNECT_FAILED', 'connect timeout'));
      }, opts.connectTimeoutMs ?? 4000);
      s.once('connect', () => {
        clearTimeout(timer);
        resolve(s);
      });
      s.once('error', (e) => {
        clearTimeout(timer);
        reject(new AdbError('CONNECT_FAILED', e.message));
      });
    });
    const conn = new AdbConnection(socket);
    try {
      conn.send(A_CNXN, ADB_VERSION, MAX_PAYLOAD, Buffer.from('host::\0'));
      const isHandshake = (m: AdbMessage) => m.command === A_CNXN || m.command === A_AUTH;
      let m = await conn.next(isHandshake, 8000);
      let signed = false;
      let sentKey = false;
      while (m.command === A_AUTH) {
        if (m.arg0 !== AUTH_TOKEN) throw new AdbError('PROTOCOL', 'unexpected auth');
        if (!signed) {
          signed = true;
          conn.send(A_AUTH, AUTH_SIGNATURE, 0, signAdbToken(opts.privatePem, m.data));
        } else if (!sentKey) {
          sentKey = true;
          conn.send(A_AUTH, AUTH_RSAPUBLICKEY, 0, androidPublicKey(opts.privatePem));
          try {
            m = await conn.next(isHandshake, opts.approvalWaitMs ?? 25_000);
          } catch {
            throw new AdbError('AUTH_NEEDS_APPROVAL', 'approve on the tablet');
          }
          if (m.command === A_CNXN) break;
          throw new AdbError('AUTH_REJECTED', 'rejected');
        }
        m = await conn.next(isHandshake, sentKey ? (opts.approvalWaitMs ?? 25_000) : 8000);
      }
      if (m.command !== A_CNXN) throw new AdbError('CLOSED', 'closed during handshake');
      conn.maxPayload = Math.max(4096, Math.min(m.arg1 || 4096, MAX_PAYLOAD));
      conn.info = { props: parseBanner(m.data.toString('utf8')) };
      return conn;
    } catch (e) {
      conn.close();
      throw e;
    }
  }

  /** 스트림 하나를 열어 input(있으면)을 보내고, 기기가 닫을 때까지 받은 출력을 돌려준다 */
  async stream(service: string, input?: Buffer, timeoutMs = 60_000): Promise<string> {
    const localId = this.nextLocalId++;
    const chunks: Buffer[] = [];
    let remoteId = 0;
    let okayResolve: (() => void) | null = null;
    const okay = () => new Promise<void>((r) => (okayResolve = r));
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.streamHandlers.delete(localId);
        reject(new AdbError('TIMEOUT', 'stream timeout'));
      }, timeoutMs);
      this.streamHandlers.set(localId, (m) => {
        if (m.command === A_OKAY) {
          remoteId = m.arg0;
          const r = okayResolve;
          okayResolve = null;
          r?.();
        } else if (m.command === A_WRTE) {
          chunks.push(Buffer.from(m.data));
          this.send(A_OKAY, localId, m.arg0);
        } else if (m.command === A_CLSE) {
          clearTimeout(timer);
          this.streamHandlers.delete(localId);
          if (remoteId) {
            try {
              this.send(A_CLSE, localId, remoteId);
            } catch {
              // 이미 닫혔다
            }
          }
          const r = okayResolve;
          okayResolve = null;
          r?.();
          resolve();
        }
      });
    });
    const opened = okay();
    this.send(A_OPEN, localId, 0, Buffer.from(service + '\0'));
    await Promise.race([opened, done]);
    if (input && remoteId) {
      // 보낸 조각마다 기기의 OKAY 를 기다린다 (ADB 흐름 제어)
      for (let off = 0; off < input.length && this.streamHandlers.has(localId); off += this.maxPayload) {
        const ack = okay();
        this.send(A_WRTE, localId, remoteId, input.subarray(off, off + this.maxPayload));
        await Promise.race([ack, done]);
      }
    }
    await done;
    return Buffer.concat(chunks).toString('utf8');
  }

  /** 명령 하나 실행 (`exec:` — 출력 그대로) */
  exec(command: string, timeoutMs?: number): Promise<string> {
    return this.stream(`exec:${command}`, undefined, timeoutMs);
  }

  /** APK 설치 (`cmd package install -S <크기>` 에 바이트를 흘려 보낸다 — 안드로이드 7 이상). 기존 앱은 데이터를 두고 바꾼다 */
  async installApk(apk: Buffer, timeoutMs = 180_000): Promise<string> {
    return (await this.stream(`exec:cmd package install -r -S ${apk.length}`, apk, timeoutMs)).trim();
  }

  close() {
    this.closed = true;
    this.socket.destroy();
  }
}

/** "device::ro.product.name=x;ro.product.model=y;features=..." → 속성 */
function parseBanner(banner: string): Record<string, string> {
  const out: Record<string, string> = {};
  const props = banner.split('::')[1] ?? '';
  for (const kv of props.split(';')) {
    const i = kv.indexOf('=');
    if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1).replace(/\0/g, '');
  }
  return out;
}

/** 같은 대역에서 ADB 포트(5555)가 열린 주소 찾기 — 연결만 해 보고 닫는다(인증 · 명령 없음) */
export async function scanAdbPort(hosts: string[], port = 5555, timeoutMs = 600, concurrency = 64): Promise<string[]> {
  const found: string[] = [];
  let i = 0;
  const worker = async () => {
    while (i < hosts.length) {
      const host = hosts[i++]!;
      const open = await new Promise<boolean>((resolve) => {
        const s = net.connect({ host, port });
        const timer = setTimeout(() => {
          s.destroy();
          resolve(false);
        }, timeoutMs);
        s.once('connect', () => {
          clearTimeout(timer);
          s.destroy();
          resolve(true);
        });
        s.once('error', () => {
          clearTimeout(timer);
          resolve(false);
        });
      });
      if (open) found.push(host);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, hosts.length) }, worker));
  return found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
