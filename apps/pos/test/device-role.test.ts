import { describe, expect, it } from 'vitest';
import { parseDeviceRoleConfig, parsePortSetting } from '../src/main/device-role.js';

describe('device-role.json 해석', () => {
  it('정상 설정은 그대로 읽는다', () => {
    expect(parseDeviceRoleConfig('{"role":"KDS_PICKUP","country":"ID","storeName":"Toko"}')).toEqual({
      role: 'KDS_PICKUP',
      country: 'ID',
      storeName: 'Toko',
    });
  });

  it('role 이 없거나 모르는 값이거나 JSON 이 깨졌으면 null — 깨진 설정으로 창 없이 멈추지 않는다', () => {
    expect(parseDeviceRoleConfig('{"country":"KR"}')).toBeNull();
    expect(parseDeviceRoleConfig('{"role":"EXPO"}')).toBeNull();
    expect(parseDeviceRoleConfig('{"role":123}')).toBeNull();
    expect(parseDeviceRoleConfig('{not json')).toBeNull();
    expect(parseDeviceRoleConfig('null')).toBeNull();
  });
});

describe('POS_LITE_PORT 해석', () => {
  it('유효한 포트만 쓰고, 빈 값·문자·범위 밖은 기본 포트로 돌아간다', () => {
    expect(parsePortSetting('4119', 4110)).toBe(4119);
    expect(parsePortSetting(undefined, 4110)).toBe(4110);
    expect(parsePortSetting('', 4110)).toBe(4110);
    expect(parsePortSetting('abc', 4110)).toBe(4110);
    expect(parsePortSetting('0', 4110)).toBe(4110);
    expect(parsePortSetting('70000', 4110)).toBe(4110);
    expect(parsePortSetting('41.5', 4110)).toBe(4110);
  });
});
