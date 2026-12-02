import { encodeQrMatrix } from './qr-encode';

/** URL 을 스캔 가능한 QR SVG 로 그린다. 내용이 너무 길어 QR 에 담을 수 없으면 틀린 QR 대신 안내 상자를 그린다. */
export function QrCodeSvg({
  value,
  size = 148,
  fallbackText,
}: {
  value: string;
  size?: number;
  /** 내용이 QR 한도를 넘을 때 보여 줄 안내 (화면 언어에 맞춰 호출부가 넘긴다) */
  fallbackText: string;
}) {
  const matrix = encodeQrMatrix(value);
  if (!matrix) {
    return (
      <div
        style={{ width: size, height: size }}
        className="rounded-xl bg-white border border-slate-200 flex items-center justify-center text-center text-[11px] font-bold text-slate-500 p-2"
      >
        {fallbackText}
      </div>
    );
  }
  const quiet = 3;
  const dim = matrix.length + quiet * 2;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${dim} ${dim}`} className="rounded-xl bg-white p-1 border border-slate-200 shadow-xs">
      <rect width={dim} height={dim} fill="#ffffff" />
      {matrix.map((row, r) =>
        row.map((cell, c) =>
          cell ? <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} fill="#0f172a" /> : null,
        ),
      )}
    </svg>
  );
}
