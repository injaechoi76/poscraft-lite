import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STARTMENU_SHORTCUT_NAMES, startMenuShortcutName, tr, type UiLang } from '../src/index.js';

// 시작 메뉴 바로가기 이름은 설치 프로그램이 설치 때 고른 국가(역할 파일 country)로 정한다 — 화면 언어 · 관리자 웹의 매장 국가와 상관없다.
// 화면 안내(공유기 교체 ④)는 화면 언어로 쓰되 바로가기 이름만 실제 이름을 넣는다. 이름 표는 설치 스크립트와 같아야 한다.
const iss = readFileSync(new URL('../../../installer/poscraft-lite-setup.iss', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const shortcutNameFn = iss.slice(iss.indexOf('function ShortcutName('), iss.indexOf('\nend;', iss.indexOf('function ShortcutName(')));
/** iss ShortcutName 의 한 갈래(Rebind · Vpn)에서 KR · ID · 그 밖 이름 */
const issNames = (param: string) => {
  const block = shortcutNameFn.slice(shortcutNameFn.indexOf(`if Param = '${param}' then`));
  const kr = /if C = 'KR' then Result := '([^']+)'/.exec(block)?.[1];
  const id = /else if C = 'ID' then Result := '([^']+)'/.exec(block)?.[1];
  const other = /else Result := '([^']+)'/.exec(block)?.[1];
  return { KR: kr, ID: id, other };
};

describe('시작 메뉴 바로가기 이름 — 설치 국가 기준', () => {
  it('KR 한국어 · ID 인도네시아어 · 그 밖 영어', () => {
    expect(startMenuShortcutName('rebind', 'KR')).toBe('네트워크 공유기 교체 시 고정 IP 자동 재설정');
    expect(startMenuShortcutName('rebind', 'ID')).toBe('Atur ulang IP tetap saat ganti router');
    expect(startMenuShortcutName('rebind', 'TH')).toBe('Reset fixed IP after router change');
    expect(startMenuShortcutName('vpn', 'KR')).toBe('매장 밖 관리자 PC 허용(VPN)');
    expect(startMenuShortcutName('vpn', 'ID')).toBe('Izinkan PC admin di luar toko (VPN)');
    expect(startMenuShortcutName('vpn', 'XX')).toBe('Allow admin PC outside the shop (VPN)');
  });

  it('설치 스크립트 [Code] ShortcutName 과 같은 이름 표', () => {
    expect(issNames('Rebind')).toEqual(STARTMENU_SHORTCUT_NAMES.rebind);
    expect(issNames('Vpn')).toEqual(STARTMENU_SHORTCUT_NAMES.vpn);
  });
});

describe('공유기 교체 안내 ④ — 화면 언어 문장 + 설치 국가의 실제 바로가기 이름', () => {
  const LANGS: UiLang[] = ['ko', 'en', 'id', 'zh', 'ja'];
  const allNames = Object.values(STARTMENU_SHORTCUT_NAMES.rebind);

  it('5개 언어 문장 모두 {shortcut} 자리를 쓰고 바로가기 이름을 직접 적지 않는다', () => {
    for (const lang of LANGS) {
      const raw = tr('net.change.step4', lang);
      expect(raw, lang).toContain('{shortcut}');
      for (const n of allNames) expect(raw, lang).not.toContain(n);
    }
  });

  it('KR 설치 영어 화면 → 한국어 이름, ID 설치 한국어 화면 → 인니어 이름, 그 밖 국가 → 영어 이름', () => {
    expect(tr('net.change.step4', 'en', { shortcut: startMenuShortcutName('rebind', 'KR') })).toContain('"네트워크 공유기 교체 시 고정 IP 자동 재설정"');
    expect(tr('net.change.step4', 'ko', { shortcut: startMenuShortcutName('rebind', 'ID') })).toContain('"Atur ulang IP tetap saat ganti router"');
    for (const lang of LANGS) {
      const text = tr('net.change.step4', lang, { shortcut: startMenuShortcutName('rebind', 'TH') });
      expect(text, lang).toContain('Reset fixed IP after router change');
      expect(text, lang).not.toContain('{shortcut}');
    }
  });
});
