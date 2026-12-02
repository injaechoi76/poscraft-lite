// 태블릿 관리자 PIN (2026-12-01 사용자 결정): 매장 태블릿(테이블오더 · KDS)의 관리자 화면 · 잠금 칸을 여는 6자리 PIN.
//  - 기본값은 000000 이고, 태블릿 관리자 화면(또는 관리자 웹)에서 바꾼다.
//  - 계산대(허브)가 소금 + 해시로 저장하고, 태블릿은 그 값을 받아 기기에 기억한다 → 한 곳에서 바꾸면 모든 태블릿이 바뀌고,
//    계산대가 꺼져 있어도 태블릿에서 확인할 수 있다(잠긴 태블릿을 계산대 없이 풀 수 있어야 한다).
//  - 6자리 숫자의 해시는 값을 가진 사람이 금방 풀 수 있다. 같은 공유기 안의 기기를 믿는 범위(매장 내부 네트워크)에서만 쓴다.
// 화면(구형 WebView · 평문 주소)과 계산대(Node)가 같은 계산을 하도록 SHA-256 을 직접 계산한다(crypto.subtle 은 평문 주소에서 없다).

export const DEVICE_ADMIN_DEFAULT_PIN = '000000';
export const DEVICE_ADMIN_PIN_LENGTH = 6;
/** 기본 PIN 일 때 쓰는 소금 (저장된 PIN 이 없는 매장) */
export const DEVICE_ADMIN_DEFAULT_SALT = 'poscraft-lite-default';
const HASH_ROUNDS = 1000;

/** 태블릿이 받아 기억하는 값 */
export interface DeviceAdminPinInfo {
  salt: string;
  hash: string;
  /** 아직 기본 PIN(000000) 그대로인가 — 관리자 화면이 바꾸라고 알린다 */
  isDefault: boolean;
}

export function isValidDeviceAdminPin(pin: string): boolean {
  return /^\d{6}$/.test(pin);
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
        i++;
      }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return out;
}

/** SHA-256 (글자는 UTF-8) → 16진수 64자 */
export function sha256Hex(text: string): string {
  const bytes = utf8Bytes(text);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 0xff);
  // 길이가 2^32 비트를 넘는 입력은 다루지 않는다 (PIN · 소금은 수십 글자)
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = ((bytes[off + i * 4]! << 24) | (bytes[off + i * 4 + 1]! << 16) | (bytes[off + i * 4 + 2]! << 8) | bytes[off + i * 4 + 3]!) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  let hex = '';
  for (let i = 0; i < 8; i++) hex += h[i]!.toString(16).padStart(8, '0');
  return hex;
}

/** PIN 을 소금과 섞어 여러 번 해시한다 (계산대와 태블릿이 같은 값을 낸다) */
export function deviceAdminPinHash(pin: string, salt: string): string {
  let out = sha256Hex(`poscraft-device-admin|${salt}|${pin}`);
  for (let i = 1; i < HASH_ROUNDS; i++) out = sha256Hex(`${out}|${salt}`);
  return out;
}

export function verifyDeviceAdminPin(pin: string, info: Pick<DeviceAdminPinInfo, 'salt' | 'hash'>): boolean {
  return isValidDeviceAdminPin(pin) && deviceAdminPinHash(pin, info.salt) === info.hash;
}

/** 저장된 PIN 이 없는 매장(기본 PIN)의 값 */
export function defaultDeviceAdminPinInfo(): DeviceAdminPinInfo {
  return { salt: DEVICE_ADMIN_DEFAULT_SALT, hash: deviceAdminPinHash(DEVICE_ADMIN_DEFAULT_PIN, DEVICE_ADMIN_DEFAULT_SALT), isDefault: true };
}

// ---------------------------------------------------------------- 틀린 입력 잠금 (기기 저장소에 둔다 — 창을 닫았다 열어도, 앱을 다시 켜도 유지)

export const PIN_MAX_FAILS = 5;
export const PIN_LOCK_MS = 60_000;

export interface PinLockState {
  fails: number;
  /** 잠금이 풀리는 시각(ms), 잠기지 않았으면 0 */
  until: number;
  locked: boolean;
}

const OPEN: PinLockState = { fails: 0, until: 0, locked: false };

/**
 * 저장값을 읽는다. 깨졌거나 잠금 시간이 지났으면 잠기지 않은 것으로 읽고, 시계가 뒤로 가 잠금이 1분보다 많이 남았으면 1분으로 줄인다.
 * save 가 있으면 그 값으로 저장값을 바꿔야 한다.
 */
export function readPinLock(saved: unknown, now: number): { state: PinLockState; save?: { fails: number; until: number } } {
  if (!saved || typeof saved !== 'object') return { state: OPEN };
  const { fails, until } = saved as Record<string, unknown>;
  if (typeof fails !== 'number' || typeof until !== 'number' || !Number.isInteger(fails) || fails < 0 || !Number.isFinite(until)) return { state: OPEN };
  if (until > 0 && until <= now) return { state: OPEN };
  if (until > now + PIN_LOCK_MS) return { state: { fails, until: now + PIN_LOCK_MS, locked: true }, save: { fails, until: now + PIN_LOCK_MS } };
  return { state: { fails, until, locked: until > now } };
}

/** 틀린 입력 1회. 5번째에 1분 잠근다. save 를 저장한다 */
export function pinLockAfterFailure(saved: unknown, now: number): { state: PinLockState; save: { fails: number; until: number } } {
  const fails = readPinLock(saved, now).state.fails + 1;
  const until = fails >= PIN_MAX_FAILS ? now + PIN_LOCK_MS : 0;
  return { state: { fails, until, locked: until > now }, save: { fails, until } };
}
