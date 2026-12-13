import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';

interface Protection {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
}

/** DB·백업 밖의 OS 보호 파일에 설치 ID 와 마지막 승인 중계의 지문을 함께 보관한다. */
export function loadRelayIdentity(dir: string, protection: Protection) {
  try {
    if (!protection.isEncryptionAvailable()) return null;
    const file = path.join(dir, 'installation.bin');
    const fresh = !existsSync(file);
    const state = fresh
      ? { id: randomBytes(32).toString('hex'), relay: null as string | null }
      : JSON.parse(protection.decryptString(readFileSync(file))) as { id: string; relay: string | null };
    if (!/^[a-f0-9]{64}$/.test(state.id) || !(state.relay === null || /^[a-f0-9]{64}$/.test(state.relay))) return null;
    const save = (relay: string | null, initial = false) => {
      const encrypted = protection.encryptString(JSON.stringify({ id: state.id, relay }));
      if (initial) writeFileSync(file, encrypted, { flag: 'wx', mode: 0o600 });
      else {
        const pending = file + '.new';
        writeFileSync(pending, encrypted, { mode: 0o600 });
        renameSync(pending, file);
      }
      state.relay = relay;
    };
    mkdirSync(dir, { recursive: true });
    if (fresh) save(null, true);
    return {
      installationId: state.id,
      approval: {
        matches: (relay: string) => state.relay === relay,
        approve: (relay: string) => {
          if (!/^[a-f0-9]{64}$/.test(relay)) throw Error('Invalid relay fingerprint');
          save(relay);
        },
      },
    };
  } catch { return null; }
}
