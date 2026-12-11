/**
 * 모든 창이 닫혔을 때: 허브가 있으면 닫은 뒤 프로그램을 끝낸다.
 * 허브가 없는 역할(KDS-PC · 보조 계산대)도 끝낸다 — 예전에는 `hub?.close()` 가 건너뛰어져 창 없는 프로세스가 남았다.
 */
export function quitAfterHubClosed(hub: { close(): Promise<void> } | null, quit: () => void): void {
  if (!hub) return quit();
  // 허브를 닫다 실패해도 끝낸다 (실패를 처리되지 않은 오류로 남기지 않는다)
  void hub.close().catch(() => {}).finally(quit);
}
