import { readFileSync } from 'node:fs';

export const INSTALLED_EXECUTABLE_ROLES = [
  'ALL_IN_ONE',
  'MAIN_POS_ONLY',
  'ADMIN_DB_ONLY',
  'SUB_POS',
  'KDS_PREP',
  'KDS_SERVE',
  'KDS_PICKUP',
  'KDS_MONITOR',
] as const;

export type InstalledExecutableRole = (typeof INSTALLED_EXECUTABLE_ROLES)[number];

export interface DeviceRoleConfig {
  role: InstalledExecutableRole;
  country?: 'KR' | 'ID';
  storeName?: string;
  fixedIp?: string;
}

/** device-role.json 내용을 해석한다. JSON 이 깨졌거나 role 이 없거나 모르는 값이면 null. */
export function parseDeviceRoleConfig(rawJson: string): DeviceRoleConfig | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<DeviceRoleConfig> | null;
    if (parsed && (INSTALLED_EXECUTABLE_ROLES as readonly unknown[]).includes(parsed.role)) {
      return parsed as DeviceRoleConfig;
    }
  } catch {
    // malformed JSON
  }
  return null;
}

/**
 * 설치 때 고른 국가 — 설치 프로그램이 역할 파일(device-role.json)에 쓴 country (KR · ID).
 * 시작 메뉴 바로가기 이름이 이 국가로 정해진다(2026-12-14 사용자 결정 — 관리자 웹에서 매장 국가를 바꿔도 그대로). 계산대는 이 파일을 고치지 않는다.
 * 파일이 없거나 깨졌거나 국가가 없으면 undefined.
 */
export function readInstallCountry(cfgPath: string): 'KR' | 'ID' | undefined {
  try {
    const cfg = parseDeviceRoleConfig(readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    return cfg?.country === 'KR' || cfg?.country === 'ID' ? cfg.country : undefined;
  } catch {
    return undefined;
  }
}

/** 포트 설정값(환경 변수)을 해석한다. 비었거나 1~65535 정수가 아니면 fallback. */
export function parsePortSetting(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}
