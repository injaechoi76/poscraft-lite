/**
 * 외부 라이브러리 없이 URL 을 표준 ISO/IEC 18004 QR Code(오류정정 L, 바이트 모드, 마스크 0)로 인코딩한다.
 *   - 78바이트 이하: Version 4-L (33x33)  — 로컬 LAN 설치 URL (예: http://192.168.0.10:4110/install)
 *   - 106바이트 이하: Version 5-L (37x37) — 사장님앱 외부 접속 등록 링크 (https://<매장ID>.<계정이름>.workers.dev/p/…)
 * 두 버전 모두 오류정정 블록이 1개라 인터리빙이 필요 없다.
 */

interface QrVersionSpec {
  size: number;
  dataCodewords: number;
  ecCodewords: number;
  /** 정렬 패턴 중심 좌표 (행 = 열) */
  alignCenter: number;
  /** 바이트 모드로 담을 수 있는 최대 바이트 수 */
  maxBytes: number;
}

const QR_V4_L: QrVersionSpec = { size: 33, dataCodewords: 80, ecCodewords: 20, alignCenter: 26, maxBytes: 78 };
const QR_V5_L: QrVersionSpec = { size: 37, dataCodewords: 108, ecCodewords: 26, alignCenter: 30, maxBytes: 106 };

/** QR 한 장에 담을 수 있는 최대 바이트 수 */
export const QR_MAX_BYTES = QR_V5_L.maxBytes;

function gfMul(a: number, b: number, exp: Uint8Array, log: Uint8Array): number {
  if (a === 0 || b === 0) return 0;
  return exp[(log[a]! + log[b]!) % 255]!;
}

function computeReedSolomon(data: number[], ecLen: number): number[] {
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255]!;

  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] = (next[j] ?? 0) ^ gen[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(gen[j]!, exp[i]!, exp, log);
    }
    gen = next;
  }

  const msg = [...data, ...new Array<number>(ecLen).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i]!;
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        msg[i + j] = (msg[i + j] ?? 0) ^ gfMul(gen[j]!, coef, exp, log);
      }
    }
  }
  return msg.slice(data.length);
}

/**
 * @returns QR 모듈 행렬(true = 검은 칸). 내용이 106바이트를 넘으면 잘라서 틀린 QR 을 만들지 않고 null 을 돌려준다.
 */
export function encodeQrMatrix(text: string): boolean[][] | null {
  const bytes = Array.from(new TextEncoder().encode(text));
  const spec = bytes.length <= QR_V4_L.maxBytes ? QR_V4_L : bytes.length <= QR_V5_L.maxBytes ? QR_V5_L : null;
  if (!spec) return null;
  const { size, dataCodewords: totalDataCodewords, ecCodewords, alignCenter } = spec;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode 0100 (Byte), length (8 bits for V1-9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < totalDataCodewords * 8; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | (bits[i + b] ?? 0);
    codewords.push(byte);
  }
  let padToggle = true;
  while (codewords.length < totalDataCodewords) {
    codewords.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }

  const ec = computeReedSolomon(codewords, ecCodewords);
  const allWords = [...codewords, ...ec];

  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        modules[r]![c] = inOuter && (onBorder || inInner);
        isFunc[r]![c] = true;
      }
    }
  };

  setFinder(0, 0);
  setFinder(0, size - 7);
  setFinder(size - 7, 0);

  // Alignment pattern (V4: 26,26 / V5: 30,30)
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = alignCenter + dr;
      const c = alignCenter + dc;
      modules[r]![c] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      isFunc[r]![c] = true;
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    modules[6]![i] = i % 2 === 0;
    isFunc[6]![i] = true;
    modules[i]![6] = i % 2 === 0;
    isFunc[i]![6] = true;
  }

  // Reserve format info & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      isFunc[8]![i] = true;
      isFunc[i]![8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8]![size - 1 - i] = true;
    isFunc[size - 1 - i]![8] = true;
  }
  modules[size - 8]![8] = true;
  isFunc[size - 8]![8] = true;

  // Zigzag placement + Mask 0: (r + c) % 2 === 0
  let bitIdx = 0;
  const totalBits = allWords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r]![c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const w = allWords[bitIdx >>> 3]!;
          dark = ((w >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        modules[r]![c] = dark;
      }
    }
  }

  // Format bits for ECC Level L (01) + Mask 000 => precomputed BCH masked = 0x77c4 (15 bits)
  const fmtBits = 0x77c4;
  const getFmt = (idx: number) => ((fmtBits >>> idx) & 1) === 1;
  for (let i = 0; i <= 5; i++) modules[8]![i] = getFmt(14 - i);
  modules[8]![7] = getFmt(8);
  modules[8]![8] = getFmt(7);
  modules[7]![8] = getFmt(6);
  for (let i = 0; i <= 5; i++) modules[5 - i]![8] = getFmt(5 - i);

  for (let i = 0; i < 8; i++) modules[8]![size - 1 - i] = getFmt(i);
  for (let i = 0; i < 7; i++) modules[size - 7 + i]![8] = getFmt(14 - i);

  return modules;
}
