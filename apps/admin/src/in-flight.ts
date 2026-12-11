/** 요청 하나가 도는 동안 같은 저장을 다시 보내지 않기 위한 표시 (화면마다 useRef 로 하나씩 둔다) */
export interface InFlightLock {
  running: boolean;
}

/**
 * 저장 요청을 한 번에 하나만 보낸다 (원본 POS c007a928 · ccc436c3).
 * ID 없이 새로 만드는 저장은 두 번 누르면 두 개가 생기므로, 도는 중에 다시 부르면 무시하고 false 를 돌려준다.
 * 실패하면 허브가 보낸(요청 언어로 바뀐) 오류 글을 onError 로 넘긴다 — 예전에는 실패해도 아무 알림이 없었다.
 */
export async function runExclusive(
  lock: InFlightLock,
  task: () => Promise<unknown>,
  onError: (message: string) => void,
  onBusy?: (busy: boolean) => void,
): Promise<boolean> {
  if (lock.running) return false;
  lock.running = true;
  onBusy?.(true);
  try {
    await task();
    return true;
  } catch (e) {
    onError(e instanceof Error ? e.message : String(e));
    return false;
  } finally {
    lock.running = false;
    onBusy?.(false);
  }
}
