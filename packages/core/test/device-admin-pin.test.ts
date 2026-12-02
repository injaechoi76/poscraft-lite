import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEVICE_ADMIN_DEFAULT_PIN,
  PIN_LOCK_MS,
  PIN_MAX_FAILS,
  deviceAdminPinHash,
  isValidDeviceAdminPin,
  pinLockAfterFailure,
  readPinLock,
  sha256Hex,
  verifyDeviceAdminPin,
} from '../src/index.js';

/**
 * 태블릿 관리자 PIN (2026-12-01 사용자 결정): 매장 태블릿(테이블오더 · KDS)의 관리자 화면을 여는 6자리 PIN.
 * 기본값 000000, 관리자 화면에서 바꾸면 계산대가 저장하고 모든 태블릿이 받아 기억한다 (계산대가 꺼져 있어도 열린다).
 */
describe('태블릿 관리자 PIN', () => {
  it('기본 PIN 은 000000 이고, PIN 은 숫자 6자리다', () => {
    expect(DEVICE_ADMIN_DEFAULT_PIN).toBe('000000');
    expect(isValidDeviceAdminPin('000000')).toBe(true);
    expect(isValidDeviceAdminPin('12345')).toBe(false);
    expect(isValidDeviceAdminPin('1234567')).toBe(false);
    expect(isValidDeviceAdminPin('12a456')).toBe(false);
  });

  it('브라우저 암호 기능 없이 계산하는 SHA-256 이 표준 값과 같다 (구형 WebView · 평문 주소에서도 돌아야 한다)', () => {
    for (const text of ['', 'abc', 'poscraft|salt|000000', '가나다 테이블 7', 'x'.repeat(200)]) {
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });

  it('같은 PIN · 같은 소금이면 같은 값, PIN 이나 소금이 다르면 다른 값이다', () => {
    const a = deviceAdminPinHash('135790', 'salt-1');
    expect(deviceAdminPinHash('135790', 'salt-1')).toBe(a);
    expect(deviceAdminPinHash('135791', 'salt-1')).not.toBe(a);
    expect(deviceAdminPinHash('135790', 'salt-2')).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('태블릿은 계산대가 준 값(소금 · 해시)만으로 PIN 을 확인한다', () => {
    const info = { salt: 's', hash: deviceAdminPinHash('246810', 's'), isDefault: false };
    expect(verifyDeviceAdminPin('246810', info)).toBe(true);
    expect(verifyDeviceAdminPin('000000', info)).toBe(false);
    expect(verifyDeviceAdminPin('24681', info)).toBe(false);
  });
});

describe('PIN 잠금 — 5번 틀리면 1분', () => {
  const now = 1_000_000;
  it('틀릴 때마다 세고, 5번째에 1분 잠근다', () => {
    let saved: unknown = null;
    for (let i = 1; i <= PIN_MAX_FAILS; i++) {
      const next = pinLockAfterFailure(saved, now);
      saved = next.save;
      expect(next.state.fails).toBe(i);
      expect(next.state.locked).toBe(i === PIN_MAX_FAILS);
    }
    expect(readPinLock(saved, now + PIN_LOCK_MS - 1).state.locked).toBe(true);
  });

  it('잠금 시간이 지나면 풀리고 횟수도 처음부터 센다', () => {
    let saved: unknown = null;
    for (let i = 0; i < PIN_MAX_FAILS; i++) saved = pinLockAfterFailure(saved, now).save;
    const after = readPinLock(saved, now + PIN_LOCK_MS);
    expect(after.state).toEqual({ fails: 0, until: 0, locked: false });
  });

  it('저장값이 깨졌으면 잠기지 않은 것으로 읽고, 시계가 뒤로 가도 1분 넘게 잠기지 않는다', () => {
    expect(readPinLock('garbage', now).state.locked).toBe(false);
    expect(readPinLock({ fails: -1, until: 'x' }, now).state.locked).toBe(false);
    const rolledBack = readPinLock({ fails: 5, until: now + 10 * PIN_LOCK_MS }, now);
    expect(rolledBack.state.locked).toBe(true);
    expect(rolledBack.state.until).toBe(now + PIN_LOCK_MS);
    expect(rolledBack.save).toEqual({ fails: 5, until: now + PIN_LOCK_MS });
  });
});
