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

/**
 * Windows 브라우저에서도 이모지 깨짐("KR", "ID") 없이 선명하게 렌더링되는 벡터 국기 SVG
 */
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

export function LangSelectBox({
  value,
  langOrder,
  onChange,
  theme = 'light',
}: {
  value: UiLang;
  langOrder: readonly UiLang[];
  onChange: (next: UiLang) => void;
  theme?: 'light' | 'dark' | 'warm';
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const btnClass =
    theme === 'light'
      ? 'bg-white hover:bg-slate-50 text-slate-800 border-slate-300 shadow-2xs'
      : theme === 'warm'
        ? 'bg-stone-800 hover:bg-stone-700 text-stone-100 border-stone-600'
        : 'bg-slate-800 hover:bg-slate-700 text-slate-100 border-slate-700';

  const menuClass =
    theme === 'light'
      ? 'bg-white border-slate-200 text-slate-800 shadow-xl'
      : theme === 'warm'
        ? 'bg-stone-900 border-stone-700 text-stone-100 shadow-2xl'
        : 'bg-slate-900 border-slate-700 text-slate-100 shadow-2xl';

  return (
    <div ref={rootRef} className="relative inline-block text-left">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold transition ${btnClass}`}
      >
        <FlagIcon code={value} height={15} />
        <span>{UI_LANG_META[value].nativeLabel}</span>
        <span className="text-[10px] opacity-70 ml-0.5">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <div
          role="listbox"
          className={`absolute right-0 mt-1.5 w-44 rounded-xl border p-1 z-50 space-y-0.5 ${menuClass}`}
        >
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
                className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-xs font-bold transition ${
                  active
                    ? theme === 'light'
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-emerald-500/20 text-emerald-300'
                    : theme === 'light'
                      ? 'hover:bg-slate-100 text-slate-700'
                      : 'hover:bg-slate-800 text-slate-200'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <FlagIcon code={code} height={15} />
                  <span>{UI_LANG_META[code].nativeLabel}</span>
                </span>
                {active && <span className="text-emerald-500 font-black">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
