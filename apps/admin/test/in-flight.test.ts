import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runExclusive, type InFlightLock } from '../src/in-flight.js';

// 관리자 웹 "새로 만들기" 저장은 요청 중에 다시 누르면 무시한다 (원본 POS c007a928 · ccc436c3).
// 새 상품 · 카테고리처럼 ID 없이 만드는 저장은 두 번 누르면 두 개가 생긴다.
const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('runExclusive — 요청 중 다시 누름 무시', () => {
  it('요청이 끝나기 전에 두 번 부르면 저장은 한 번만 간다', async () => {
    const lock: InFlightLock = { running: false };
    const gate = deferred();
    let calls = 0;
    const task = async () => {
      calls += 1;
      await gate.promise;
    };
    const first = runExclusive(lock, task, () => {});
    const second = runExclusive(lock, task, () => {});
    expect(await second).toBe(false);
    gate.resolve();
    expect(await first).toBe(true);
    expect(calls).toBe(1);
    expect(lock.running).toBe(false);
  });

  it('끝난 뒤에는 다시 저장할 수 있다', async () => {
    const lock: InFlightLock = { running: false };
    let calls = 0;
    await runExclusive(lock, async () => void (calls += 1), () => {});
    await runExclusive(lock, async () => void (calls += 1), () => {});
    expect(calls).toBe(2);
  });

  it('실패하면 그 이유를 알리고 잠금을 푼다 (예전에는 실패해도 아무 알림이 없었다)', async () => {
    const lock: InFlightLock = { running: false };
    const errors: string[] = [];
    const ok = await runExclusive(
      lock,
      async () => {
        throw new Error('TABLE_LABEL_DUPLICATE');
      },
      (m) => errors.push(m),
    );
    expect(ok).toBe(false);
    expect(errors).toEqual(['TABLE_LABEL_DUPLICATE']);
    expect(lock.running).toBe(false);
  });

  it('바뀌는 상태를 알려 줘 버튼을 막을 수 있다', async () => {
    const lock: InFlightLock = { running: false };
    const states: boolean[] = [];
    await runExclusive(lock, async () => {}, () => {}, (busy) => states.push(busy));
    expect(states).toEqual([true, false]);
  });
});

describe('새로 만들기 저장 6곳이 잠금을 쓴다', () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
  it.each([
    ['CatalogTablesStaffSections.tsx', ['handleSaveProduct', 'handleSaveCategory', 'handleSaveOptionGroup']],
    ['MembersStaffSections.tsx', ['handleRegisterMember', 'handleSaveEmployee']],
    ['TableFloorAndOrderConfig.tsx', ['handleAddZone']],
  ])('%s', (file, handlers) => {
    const text = src(file);
    for (const h of handlers) expect(text).toMatch(new RegExp(`runExclusive\\([^)]*${h}`));
  });
});
