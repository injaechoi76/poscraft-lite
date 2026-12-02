import { useEffect, useRef, useState } from 'react';
import { UI_LANG_META, type UiLang } from '@poscraft-lite/core';

function starPath(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.382;
    pts.push(`${(cx + rr * Math.cos(a)).toFixed(2)} ${(cy + rr * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}

export function FlagIcon({ code, height = 16 }: { code: UiLang; height?: number }) {
  return (
    <svg
      viewBox="0 0 36 24"
      width={(height * 3) / 2}
      height={height}
      aria-hidden="true"
      className="shrink-0 rounded-[2px] shadow-2xs"
      style={{ display: 'block' }}
    >
      {code === 'id' ? (
        <>
          <rect width="36" height="24" fill="#fff" />
          <rect width="36" height="12" fill="#CE1126" />
        </>
      ) : code === 'ko' ? (
        <>
          <rect width="36" height="24" fill="#fff" />
          <g transform="rotate(33.69 18 12)">
            <path d="M12 12a6 6 0 0 1 12 0z" fill="#CD2E3A" />
            <path d="M12 12a6 6 0 0 0 12 0z" fill="#0047A0" />
            <circle cx="15" cy="12" r="3" fill="#CD2E3A" />
            <circle cx="21" cy="12" r="3" fill="#0047A0" />
          </g>
          {(
            [
              [9.26, 6.18, 33.69],
              [26.74, 17.82, 33.69],
              [26.74, 6.18, -33.69],
              [9.26, 17.82, -33.69],
            ] as const
          ).map(([x, y, a]) => (
            <g key={`${x}-${y}`} transform={`translate(${x} ${y}) rotate(${a})`} fill="#000">
              <rect x="-1.9" y="-3" width="0.9" height="6" />
              <rect x="-0.45" y="-3" width="0.9" height="6" />
              <rect x="1" y="-3" width="0.9" height="6" />
            </g>
          ))}
        </>
      ) : code === 'en' ? (
        <>
          <rect width="36" height="24" fill="#fff" />
          {[0, 2, 4, 6, 8, 10, 12].map((i) => (
            <rect key={i} y={(i * 24) / 13} width="36" height={24 / 13} fill="#B22234" />
          ))}
          <rect width="15" height={(7 * 24) / 13} fill="#3C3B6E" />
        </>
      ) : code === 'ja' ? (
        <>
          <rect width="36" height="24" fill="#fff" />
          <circle cx="18" cy="12" r="7" fill="#BC002D" />
        </>
      ) : (
        <>
          <rect width="36" height="24" fill="#DE2910" />
          <path d={starPath(7.2, 6, 3.6)} fill="#FFDE00" />
          {(
            [
              [12, 2.4],
              [14.4, 4.8],
              [14.4, 8.4],
              [12, 10.8],
            ] as const
          ).map(([x, y]) => (
            <path key={`${x}-${y}`} d={starPath(x, y, 1.2)} fill="#FFDE00" />
          ))}
        </>
      )}
      <rect x="0.5" y="0.5" width="35" height="23" fill="none" stroke="rgba(0,0,0,.18)" />
    </svg>
  );
}

/**
 * 사장님앱 언어 선택 (국기 + 언어 이름). 다른 앱(KDS · 테이블오더 · 관리자 웹)과 같은 국기 그림을 쓴다.
 * - 로그인 화면: 국기 + 언어 이름
 * - 로그인 뒤 상단 바: 좁은 휴대폰 폭이라 국기만 (compact)
 * 구형 WebView(83)에서 flex gap 이 맨 글자에 안 먹으므로 글자는 모두 요소로 감쌌다.
 */
export function LangSelectBox({
  value,
  langOrder,
  onChange,
  compact = false,
  ariaLabel,
}: {
  value: UiLang;
  langOrder: readonly UiLang[];
  onChange: (next: UiLang) => void;
  compact?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: Event) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('touchstart', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('touchstart', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative inline-block text-left">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel ?? UI_LANG_META[value].nativeLabel}
        onClick={() => setOpen((o) => !o)}
        className={`h-10 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-bold transition ${
          compact ? 'w-12 px-0' : 'px-2.5'
        }`}
      >
        <FlagIcon code={value} height={16} />
        {!compact && <span className="whitespace-nowrap">{UI_LANG_META[value].nativeLabel}</span>}
        <span className="text-[10px] opacity-70">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <div role="listbox" className="absolute right-0 mt-1.5 w-44 rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl p-1 z-50 space-y-0.5">
          {langOrder.map((code) => {
            const active = code === value;
            return (
              <button
                key={code}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(code);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-sm font-bold transition ${
                  active ? 'bg-emerald-500/20 text-emerald-300' : 'hover:bg-slate-800 text-slate-200'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <FlagIcon code={code} height={16} />
                  <span>{UI_LANG_META[code].nativeLabel}</span>
                </span>
                {active && <span className="text-emerald-400 font-black">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
