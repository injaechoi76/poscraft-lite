/**
 * 테이블 목록의 "무엇이 있는가"만 담은 표시 (원본 POS 4446526e 를 Lite 구조로).
 * 관리자 웹은 허브 방송이 오면 종류와 상관없이 첫 화면 정보를 다시 읽는다 — 자리(격자 위치)만 다르면 같은 값,
 * 다른 곳에서 테이블을 더하거나 지우거나 번호 · 구역을 바꿨을 때만 값이 달라진다.
 * 저장하지 않은 배치가 있는 동안 이 값이 바뀌면 배치를 덮지 않고 알림만 띄운다.
 */
export function tableSetSignature(tables: ReadonlyArray<{ tableId: string; label: string; zoneName: string }>): string {
  return tables
    .map((tb) => `${tb.tableId}\u0001${tb.label}\u0001${tb.zoneName}`)
    .sort()
    .join('\u0002');
}
