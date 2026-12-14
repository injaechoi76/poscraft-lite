/**
 * 설치 프로그램이 만드는 시작 메뉴 바로가기 이름 — 설치 때 고른 국가(역할 파일 country)를 따른다(KR 한국어 · ID 인도네시아어 · 그 밖 영어).
 * 관리자 웹에서 매장 국가를 바꿔도 바로가기는 설치 국가 그대로다(2026-12-14 사용자 결정).
 * 설치 스크립트 installer/poscraft-lite-setup.iss [Code] ShortcutName 과 같은 표여야 한다(core test/shortcut-names.test.ts 가 비교).
 * 화면 안내는 화면 언어로 쓰되 바로가기 이름은 이 실제 이름을 넣는다 — KR 로 설치한 PC 의 영어 화면에서도 바로가기는 한국어 이름이다.
 */
export const STARTMENU_SHORTCUT_NAMES = {
  rebind: { KR: '네트워크 공유기 교체 시 고정 IP 자동 재설정', ID: 'Atur ulang IP tetap saat ganti router', other: 'Reset fixed IP after router change' },
  vpn: { KR: '매장 밖 관리자 PC 허용(VPN)', ID: 'Izinkan PC admin di luar toko (VPN)', other: 'Allow admin PC outside the shop (VPN)' },
} as const;

export type StartMenuShortcut = keyof typeof STARTMENU_SHORTCUT_NAMES;

/** 설치 국가 → 그 PC 의 시작 메뉴 바로가기 실제 이름 */
export function startMenuShortcutName(kind: StartMenuShortcut, country: string): string {
  const names = STARTMENU_SHORTCUT_NAMES[kind];
  return country === 'KR' ? names.KR : country === 'ID' ? names.ID : names.other;
}
