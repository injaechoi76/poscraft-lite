/**
 * 계산대가 켜질 때, DB 를 열기 전에 관리자 웹 [복원]이 준비한 백업으로 바꾼다 (@poscraft-lite/db applyPendingRestore).
 * 바꾸다가 멈췄는데 DB 파일이 제자리에 없으면 열지 않는다 — 열면 새 빈 DB 에 샘플 매장이 심어지고,
 * 다음에 켤 때 거래 수가 달라 준비한 복원마저 치워진다 (CONTROL N1). 옮긴 파일은 before-restore 폴더에 남아 있다.
 */
export function prepareDatabaseBeforeOpen<R>(
  dbPath: string,
  apply: (dbPath: string) => R | null,
  exists: (file: string) => boolean,
): { open: boolean; result: R | null; error?: string } {
  try {
    return { open: true, result: apply(dbPath) };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { open: exists(dbPath), result: null, error };
  }
}
