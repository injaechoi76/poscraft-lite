import fsDefault from 'node:fs';

/** 매장 DB 를 가진 역할 — 역할 파일 국가를 DB 국가로 맞출 대상 */
const DB_ROLES = new Set(['ALL_IN_ONE', 'MAIN_POS_ONLY', 'ADMIN_DB_ONLY']);

export type RoleCountrySync = 'updated' | 'same' | 'skipped' | 'failed';

/**
 * 역할 파일(%APPDATA%\POSCraft-Lite\device-role.json)의 country 를 매장 DB 국가로 맞춘다.
 * 영업은 DB 국가를 따르지만(관리자 웹에서 바꿀 수 있음), 설치기(시작 메뉴 바로가기 이름 · 다시 설치 때 국가 미리 고르기)와
 * 빈 DB 만들기 · 복원 실패 창 언어는 역할 파일을 읽으므로 둘이 어긋나면 옛 국가가 보인다.
 * - DB 를 가진 역할(통합 · 2-PC 메인 · 2-PC 관리자+DB)만. 보조 계산대 · KDS-PC · 파일 없음 · 깨진 파일은 건드리지 않는다.
 * - country 만 바꾸고 다른 칸은 그대로. 임시 파일에 다 쓴 뒤 이름을 바꾼다. 실패해도 던지지 않는다(계산대 시작 · 끝은 계속).
 */
export function syncRoleFileCountry(cfgPath: string, dbCountry: string | null | undefined, fsImpl: typeof fsDefault = fsDefault): RoleCountrySync {
  if (typeof dbCountry !== 'string' || !/^[A-Z]{2}$/.test(dbCountry)) return 'skipped';
  let parsed: Record<string, unknown>;
  try {
    if (!fsImpl.existsSync(cfgPath)) return 'skipped';
    parsed = JSON.parse(fsImpl.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
  } catch {
    return 'skipped';
  }
  if (!parsed || typeof parsed !== 'object' || !DB_ROLES.has(String(parsed.role))) return 'skipped';
  if (parsed.country === dbCountry) return 'same';
  const pending = `${cfgPath}.tmp`;
  try {
    fsImpl.writeFileSync(pending, JSON.stringify({ ...parsed, country: dbCountry }));
    fsImpl.renameSync(pending, cfgPath);
    return 'updated';
  } catch {
    try {
      fsImpl.rmSync(pending, { force: true });
    } catch {
      // 임시 파일을 못 지워도 원래 파일은 그대로다
    }
    return 'failed';
  }
}
