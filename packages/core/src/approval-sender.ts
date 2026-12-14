/**
 * 사장님앱 승인 알림 발신 서버 주소 규칙 — 허브(packages/hub-server)와 설치 파일 만들기(tools/package-desktop.mjs)가 같이 쓴다.
 * https + 호스트 이름만 받는다(경로 · 쿼리 · 사용자 정보 · 포트 없음, 끝 / 하나는 떼어 맞춤). IP 주소 · localhost 는 받지 않는다.
 * 매장주가 정한 도메인(예: https://push.example.com)과 예전 workers.dev 주소를 모두 받는다. 맞지 않으면 null — 허브는 알림 기능만 끈다.
 * 허브는 돌려준 주소 뒤에 /send 를 붙여 보낸다.
 */
export function normalizeApprovalSender(value: string | null | undefined): string | null {
  const m = /^https:\/\/([^/?#@:\s]+)\/?$/i.exec((value ?? '').trim());
  if (!m) return null;
  const host = m[1]!.toLowerCase();
  const labels = host.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null;
  // 맨 끝 이름에 글자가 없으면 IPv4 주소다
  if (!/[a-z]/.test(labels[labels.length - 1]!)) return null;
  if (labels[labels.length - 1] === 'localhost') return null;
  return `https://${host}`;
}
