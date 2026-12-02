import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEARTBEAT_LIMITS, heartbeatWithKiosk } from '../src/kiosk-remote';

// 2026-11-30 KDS PREP: 주문판은 받는데 하트비트만 1시간 넘게 끊겼다 — 기다림 하나가 안 끝나면 다음 하트비트가 영영 안 나갔다
describe('heartbeat never gets stuck', () => {
  afterEach(() => vi.useRealTimers());

  it('sends the next heartbeat even when one request never answers', async () => {
    vi.useFakeTimers();
    const hang = vi.fn(() => new Promise<null>(() => {}));
    void heartbeatWithKiosk(hang);
    await vi.advanceTimersByTimeAsync(0);
    expect(hang).toHaveBeenCalledTimes(1);

    const ok = vi.fn(async () => null);
    void heartbeatWithKiosk(ok); // 앞 요청이 매달려 있는 동안 — 줄을 서서 기다린다
    await vi.advanceTimersByTimeAsync(HEARTBEAT_LIMITS.sendMs + 100);
    expect(ok).toHaveBeenCalledTimes(1);

    // 그다음 하트비트도 바로 나간다 (running 이 풀렸다)
    const again = vi.fn(async () => null);
    void heartbeatWithKiosk(again);
    await vi.advanceTimersByTimeAsync(0);
    expect(again).toHaveBeenCalledTimes(1);
  });
});
