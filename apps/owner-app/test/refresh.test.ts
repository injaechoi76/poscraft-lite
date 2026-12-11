import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createBootstrapRefresher, targetInputAfterRefresh } from '../src/refresh.js';

// 사장님앱은 허브 방송이 올 때마다 전체를 다시 읽는다 (원본 POS 436c1459 · 97da60ff · f19e6c0e).
// 외부 중계처럼 응답이 늦은 길에서 먼저 보낸 요청의 응답이 늦게 오면 새 값을 옛 값으로 덮었다.
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe('createBootstrapRefresher — 겹친 새로 읽기', () => {
  it('읽는 중에 방송이 여러 번 와도 요청은 한 번에 하나이고, 마지막 방송 뒤에 시작한 읽기가 마지막에 반영된다', async () => {
    const loads: ReturnType<typeof deferred<string>>[] = [];
    const applied: string[] = [];
    const refresh = createBootstrapRefresher(
      () => {
        const d = deferred<string>();
        loads.push(d);
        return d.promise;
      },
      (v) => applied.push(v),
      () => {},
    );
    const a = refresh();
    const b = refresh();
    const c = refresh();
    expect(loads.length).toBe(1); // 겹쳐 부른 것은 끝난 뒤 한 번만 더
    loads[0]!.resolve('old');
    await a;
    await new Promise((r) => setTimeout(r, 0)); // 예약된 다음 읽기가 시작되기를 기다린다
    expect(loads.length).toBe(2);
    loads[1]!.resolve('new');
    await Promise.all([b, c]);
    expect(applied).toEqual(['old', 'new']);
  });

  it('읽기에 실패하면 마지막 값을 그대로 두고 오프라인 표시만 한다', async () => {
    const applied: string[] = [];
    let offline = 0;
    const refresh = createBootstrapRefresher(
      () => Promise.reject(new Error('relay down')),
      (v: string) => applied.push(v),
      () => void (offline += 1),
    );
    await refresh();
    expect(applied).toEqual([]);
    expect(offline).toBe(1);
  });
});

describe('targetInputAfterRefresh — 월 목표 입력', () => {
  it('사장님이 입력하는 중이면 다시 읽어도 입력을 지우지 않는다', () => {
    expect(targetInputAfterRefresh('4500', 30000000, true)).toBe('4500');
  });
  it('입력하지 않을 때는 허브 값을 보인다', () => {
    expect(targetInputAfterRefresh('4500', 30000000, false)).toBe('30000000');
  });
});

describe('사장님앱 화면이 이 둘을 쓴다', () => {
  const src = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  it('새로 읽기는 createBootstrapRefresher 로 겹침을 막는다', () => {
    expect(src).toMatch(/createBootstrapRefresher\(/);
  });
  it('목표 입력은 targetInputAfterRefresh 로만 채운다', () => {
    expect(src).toMatch(/targetInputAfterRefresh\(/);
    expect(src).not.toMatch(/setTargetInput\(String\(data\.status\.prefs\.monthlySalesTarget\)\)/);
  });
});
