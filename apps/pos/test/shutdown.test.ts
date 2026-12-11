import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { quitAfterHubClosed } from '../src/main/shutdown.js';

/** 창을 모두 닫으면 프로그램이 끝나야 한다 — 허브가 없는 역할(KDS-PC · 보조 계산대)도 프로세스가 남지 않게 */
describe('모든 창이 닫혔을 때 프로그램 끝내기', () => {
  it('허브가 있으면 허브를 닫은 뒤 끝낸다', async () => {
    const order: string[] = [];
    const hub = { close: vi.fn(async () => void order.push('hub')) };
    await new Promise<void>((resolve) => quitAfterHubClosed(hub, () => (order.push('quit'), resolve())));
    expect(order).toEqual(['hub', 'quit']);
  });

  it('허브를 닫다 실패해도 끝낸다', async () => {
    const quit = vi.fn();
    quitAfterHubClosed({ close: () => Promise.reject(new Error('close failed')) }, quit);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it('허브가 없는 역할(KDS-PC · 보조 계산대)도 끝낸다', () => {
    const quit = vi.fn();
    quitAfterHubClosed(null, quit);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('계산대 프로그램은 window-all-closed 에서 이 함수를 쓴다', () => {
    const main = fs.readFileSync(path.resolve(import.meta.dirname, '../src/main/index.ts'), 'utf8');
    const handler = main.slice(main.indexOf("app.on('window-all-closed'"));
    expect(handler.slice(0, handler.indexOf('});') + 3)).toMatch(/quitAfterHubClosed\(hub,/);
  });
});
