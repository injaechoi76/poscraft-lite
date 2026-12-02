/** 계산대 로그인 · PIN 바꾸기용 숫자 키패드 — 키보드 없는 터치 계산대에서도 로그인한다 (원본 POS 로그인과 같은 1~9 · C · 0 · ⌫) */
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'] as const;
export type PinKey = (typeof KEYS)[number];

/** 키 하나를 눌렀을 때의 새 값 (C = 모두 지우기, ⌫ = 한 자 지우기, 숫자는 max 자리까지) */
export function applyPinKey(value: string, key: PinKey, max: number): string {
  if (key === '⌫') return value.slice(0, -1);
  if (key === 'C') return '';
  return (value + key).slice(0, max);
}

export function PinKeypad({ onKey }: { onKey: (key: PinKey) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {KEYS.map((k) => (
        <button
          key={k}
          type="button"
          // 누르는 동안 입력 칸의 포커스를 빼앗지 않는다 (어느 칸에 넣는지 표시가 유지되게)
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onKey(k)}
          className={`h-12 rounded-xl text-xl font-extrabold active:scale-95 ${
            k === 'C' || k === '⌫' ? 'bg-slate-800 text-slate-300' : 'bg-slate-800/70 text-slate-100 hover:bg-slate-700'
          }`}
        >
          {k}
        </button>
      ))}
    </div>
  );
}
