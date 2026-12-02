// 창 바깥(어두운 부분)을 눌러 닫기 (2026-12-01 사용자 결정) — 테이블오더 · KDS · 계산대에 같은 파일.
// 창 안을 누른 것, 안에서 누르기 시작해 밖에서 뗀 것(입력 칸의 글자를 끌다가 밖에서 뗌)은 닫지 않는다.
// 쓰는 법: <div className="fixed inset-0 …" {...closeOnBackdrop(() => setOpen(false))}>

interface BackdropEvent {
  target: unknown;
  currentTarget: unknown;
}

// 누르기 시작한 곳 — 한 번에 한 손가락(마우스)만 다루므로 하나면 된다. 화면이 다시 그려져도 남아 있어야 해서 모듈에 둔다
let pressedBackdrop: unknown = null;

export function closeOnBackdrop(close: () => void): { onPointerDown(e: BackdropEvent): void; onClick(e: BackdropEvent): void } {
  return {
    onPointerDown: (e) => {
      pressedBackdrop = e.target === e.currentTarget ? e.currentTarget : null;
    },
    onClick: (e) => {
      const startedOutside = pressedBackdrop === e.currentTarget;
      pressedBackdrop = null;
      if (startedOutside && e.target === e.currentTarget) close();
    },
  };
}
