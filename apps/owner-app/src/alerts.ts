// 사장님앱 알림 배지("아직 안 본 알림 수")와 시각 표시.
// 배지: 매장·알림 탭을 열어 본 알림은 빼고, 내용이 바뀌면(반품 1건 → 2건) 다시 센다. 본 기록은 이 휴대폰에만 둔다.

/** 허브가 알림마다 붙이는 종류(code)와 내용 표시(changeKey — 화면 언어와 무관) */
export interface AlertIdentity {
  code: string;
  changeKey: string;
}

export const alertKey = (a: AlertIdentity): string => `${a.code}|${a.changeKey}`;

export function unseenAlertCount(alerts: AlertIdentity[], seenKeys: string[]): number {
  const seen = new Set(seenKeys);
  return alerts.filter((a) => !seen.has(alertKey(a))).length;
}

/** 상황이 끝난 알림의 본 기록은 지운다 — 같은 내용으로 다시 생기면 새 알림이다 */
export function pruneSeenAlerts(seenKeys: string[], alerts: AlertIdentity[]): string[] {
  const current = new Set(alerts.map(alertKey));
  return seenKeys.filter((k) => current.has(k));
}

const SEEN_STORAGE_KEY = 'poscraft.owner.seenAlerts';

export function loadSeenAlerts(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SEEN_STORAGE_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((k): k is string => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

export function saveSeenAlerts(keys: string[]): void {
  try {
    localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // 저장소를 못 쓰면 배지가 다음 실행 때 다시 뜰 뿐이다
  }
}

const two = (n: number): string => String(n).padStart(2, '0');

/** 휴대폰 시간대의 시:분 (24시간). 휴대폰 언어의 시각 글자를 자르지 않는다 — 한국어에서 "오후 6:" 로 잘렸다 */
export function clockTime(at: Date | string): string {
  const d = typeof at === 'string' ? new Date(at) : at;
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 오늘 일이면 시:분, 다른 날이면 월-일 시:분 */
export function shortDateTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? clockTime(d) : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${clockTime(d)}`;
}
