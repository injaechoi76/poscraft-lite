import { createLatestOnlyRunner } from '@poscraft-lite/core';

/**
 * 사장님앱 전체 새로 읽기 (원본 POS 436c1459 · 97da60ff · f19e6c0e 를 Lite 구조로).
 * 허브 방송마다 다시 읽으면 외부 중계처럼 느린 길에서 늦게 온 옛 응답이 새 값을 덮었다.
 * KDS · 계산대와 같은 core 의 "한 번에 하나만" 실행기로 감싸, 겹쳐 부르면 끝난 뒤 한 번만 더 읽는다.
 * 읽기에 실패하면 거짓 0 대신 마지막 값을 그대로 두고 오프라인 표시만 한다(docs/18 §5 원칙 5).
 */
export function createBootstrapRefresher<T>(load: () => Promise<T>, apply: (data: T) => void, onOffline: () => void): () => Promise<void> {
  return createLatestOnlyRunner(async () => {
    let data: T;
    try {
      data = await load();
    } catch {
      onOffline();
      return;
    }
    apply(data);
  });
}

/** 월 목표 입력 칸: 사장님이 고치는 중이면 다시 읽어도 지우지 않는다 */
export function targetInputAfterRefresh(current: string, serverTarget: number, editing: boolean): string {
  return editing ? current : String(serverTarget);
}
