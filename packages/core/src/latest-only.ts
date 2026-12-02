/**
 * 겹쳐 부른 새로 고침을 한 번에 하나만 돌린다.
 * 허브 방송 한 건마다 화면이 통째로 다시 읽으면, 주문이 몰릴 때 요청이 수백 건 쌓이고 늦게 온 옛 응답이 새 화면을 덮는다.
 * 도는 중에 또 부르면 "끝난 뒤 한 번 더"만 예약한다 — 요청은 늘 1건이고, 마지막 방송 뒤에 시작한 읽기가 마지막으로 반영된다.
 * 돌려주는 약속은 "이 호출 뒤에 시작한 읽기 한 번"이 끝나면 풀린다 (방송이 계속 와도 기다림이 끝없이 밀리지 않는다).
 */
export function createLatestOnlyRunner(task: () => Promise<void>): () => Promise<void> {
  let current: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  const run = (): Promise<void> => {
    if (!current) {
      current = (async () => {
        try {
          await task();
        } finally {
          current = null;
        }
      })();
      return current;
    }
    if (!queued) {
      queued = current
        .catch(() => undefined)
        .then(() => {
          queued = null;
          return run();
        });
    }
    return queued;
  };
  return run;
}
