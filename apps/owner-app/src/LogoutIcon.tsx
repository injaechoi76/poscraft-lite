/**
 * 로그아웃 아이콘 — 열린 문과 밖으로 나가는 화살표 (2026-12-01 사용자 지정: 자물쇠 · 열쇠 대신 문밖으로 나가는 모양).
 * 이 프로젝트에서 직접 그린 선 그림이다 (외부 아이콘 묶음을 쓰지 않는다). 색은 글자색을 따른다.
 */
export function LogoutIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 4h10a1 1 0 0 1 1 1v3" />
      <path d="M15 16v2a1 1 0 0 1-1 1h-2.5" />
      <path d="M4 4l6.9 3a1 1 0 0 1 .6.9v12.6a.5.5 0 0 1-.7.46L4 18z" />
      <path d="M14.5 12H21" />
      <path d="M18.5 9.5 21 12l-2.5 2.5" />
    </svg>
  );
}
