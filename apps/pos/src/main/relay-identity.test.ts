import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRelayIdentity } from './relay-identity.js';

describe('OS 보호된 설치별 중계 증명', () => {
  it('같은 설치는 재시작해도 유지하고 같은 이름의 다른 PC·복사된 파일은 수락하지 않는다', () => {
    const root = mkdtempSync(path.resolve('../../TEMP/relay-identity-'));
    const temp = path.resolve('../../TEMP');
    expect(path.dirname(root)).toBe(temp);
    const one = path.join(root, 'one'), two = path.join(root, 'two');
    const protect = (key: string) => ({
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(key + ':' + value),
      decryptString: (value: Buffer) => {
        const raw = value.toString();
        if (!raw.startsWith(key + ':')) throw Error('different OS');
        return raw.slice(key.length + 1);
      },
    });
    try {
      const first = loadRelayIdentity(one, protect('os-a'))!;
      const a = first.installationId;
      expect(a).toMatch(/^[a-f0-9]{64}$/);
      expect(loadRelayIdentity(one, protect('os-a'))?.installationId).toBe(a);
      const relay = 'a'.repeat(64);
      expect(first.approval.matches(relay)).toBe(false);
      first.approval.approve(relay);
      expect(loadRelayIdentity(one, protect('os-a'))?.approval.matches(relay)).toBe(true);
      expect(loadRelayIdentity(one, protect('os-a'))?.approval.matches('b'.repeat(64))).toBe(false);
      expect(loadRelayIdentity(two, protect('os-b'))?.installationId).not.toBe(a);
      const file = path.join(one, 'installation.bin');
      const before = readFileSync(file);
      expect(loadRelayIdentity(one, protect('os-b'))).toBeNull();
      expect(readFileSync(file)).toEqual(before);
      writeFileSync(file, 'broken');
      expect(loadRelayIdentity(one, protect('os-a'))).toBeNull();
      expect(loadRelayIdentity(two, { ...protect('os-b'), isEncryptionAvailable: () => false })).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
