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

/** 포트 설정값(환경 변수)을 해석한다. 비었거나 1~65535 정수가 아니면 fallback. */
export function parsePortSetting(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw && Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
}
