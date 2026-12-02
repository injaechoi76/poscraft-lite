import { describe, expect, it } from 'vitest';
import { createLatestOnlyRunner, receiptStoreInfo } from '../src/index.js';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('겹친 새로 고침은 한 번에 하나만 (createLatestOnlyRunner)', () => {
  it('도는 중에 여러 번 불러도 끝난 뒤 한 번만 더 돈다', async () => {
    let runs = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const run = createLatestOnlyRunner(async () => {
      runs++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await tick(20);
      inFlight--;
    });
    const all = [run(), run(), run(), run(), run()];
    await Promise.all(all);
    expect(runs).toBe(2);
    expect(maxInFlight).toBe(1);
  });

  it('마지막으로 부른 뒤에 시작한 읽기가 끝나야 기다림이 끝난다 (옛 응답으로 끝나지 않는다)', async () => {
    let version = 0;
    let shown = -1;
    const run = createLatestOnlyRunner(async () => {
      const read = version;
      await tick(15);
      shown = read;
    });
    const first = run();
    await tick(5);
    version = 7; // 첫 읽기가 도는 중에 값이 바뀌고 방송이 온다
    await run();
    await first;
    expect(shown).toBe(7);
  });

  it('방송이 계속 와도 기다림은 다음 읽기 한 번이면 끝난다 (끝없이 밀리지 않는다)', async () => {
    let runs = 0;
    const run = createLatestOnlyRunner(async () => {
      runs++;
      await tick(20);
    });
    const timer = setInterval(() => void run(), 5);
    await tick(12);
    const before = runs;
    const done = await Promise.race([run().then(() => true), tick(500).then(() => false)]);
    const used = runs - before;
    clearInterval(timer);
    expect(done).toBe(true);
    expect(used).toBeLessThanOrEqual(2);
  });

  it('작업이 실패해도 다음 호출은 다시 돈다', async () => {
    let runs = 0;
    const run = createLatestOnlyRunner(async () => {
      runs++;
      if (runs === 1) throw new Error('boom');
    });
    await expect(run()).rejects.toThrow('boom');
    await run();
    expect(runs).toBe(2);
  });
});

describe('영수증에 찍을 매장 정보 (receiptStoreInfo) — 화면 미리보기도 같은 규칙', () => {
  it('샘플 매장 견본 값은 비우고, 점주가 넣은 값은 그대로 둔다', () => {
    expect(receiptStoreInfo({ bizNo: '123-45-67890', phone: '02-334-5678', address: '서울특별시 마포구 월드컵북로 42' })).toEqual({ bizNo: '', phone: '', address: '' });
    expect(receiptStoreInfo({ bizNo: '01.234.567.8-901.000', phone: '024-8899-1234', address: 'Jl. Pemuda No. 18, Semarang' })).toEqual({ bizNo: '', phone: '', address: '' });
    expect(receiptStoreInfo({ bizNo: '111-22-33333', phone: null, address: ' 실제 주소 ' })).toEqual({ bizNo: '111-22-33333', phone: '', address: '실제 주소' });
  });
});
