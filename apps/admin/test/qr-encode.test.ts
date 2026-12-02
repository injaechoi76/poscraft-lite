import { describe, expect, it } from 'vitest';
import { QR_MAX_BYTES, encodeQrMatrix } from '../src/qr-encode';

const isFinder = (m: boolean[][], r0: number, c0: number) =>
  [0, 6].every((d) => m[r0 + d]!.slice(c0, c0 + 7).every(Boolean)) && m[r0 + 3]![c0 + 3] === true && m[r0 + 1]![c0 + 1] === false;

describe('QR 인코더 (Version 4-L / 5-L 자동 선택)', () => {
  it('78바이트 이하는 33x33(V4), 79~106바이트는 37x37(V5) 로 만든다', () => {
    const short = encodeQrMatrix('http://192.168.0.10:4110/install')!;
    expect(short.length).toBe(33);
    expect(encodeQrMatrix('x'.repeat(78))!.length).toBe(33);
    const long = encodeQrMatrix('x'.repeat(79))!;
    expect(long.length).toBe(37);
    expect(encodeQrMatrix('x'.repeat(QR_MAX_BYTES))!.length).toBe(37);
    for (const m of [short, long]) {
      const n = m.length;
      expect(isFinder(m, 0, 0) && isFinder(m, 0, n - 7) && isFinder(m, n - 7, 0)).toBe(true);
      expect(m.every((row) => row.length === n)).toBe(true);
    }
  });

  it('담을 수 없는 길이는 잘라서 틀린 QR 을 만들지 않고 null 을 돌려준다', () => {
    expect(encodeQrMatrix('x'.repeat(QR_MAX_BYTES + 1))).toBeNull();
    // 한글은 UTF-8 3바이트 — 글자 수가 아니라 바이트 수로 판단
    expect(encodeQrMatrix('가'.repeat(35))!.length).toBe(37);
    expect(encodeQrMatrix('가'.repeat(36))).toBeNull();
  });

  it('같은 입력은 같은 행렬을, 다른 입력은 다른 행렬을 만든다', () => {
    const a = JSON.stringify(encodeQrMatrix('https://a.example.com/p/AAAAAAAAAAAAAAAA'));
    expect(JSON.stringify(encodeQrMatrix('https://a.example.com/p/AAAAAAAAAAAAAAAA'))).toBe(a);
    expect(JSON.stringify(encodeQrMatrix('https://a.example.com/p/AAAAAAAAAAAAAAAB'))).not.toBe(a);
  });
});
