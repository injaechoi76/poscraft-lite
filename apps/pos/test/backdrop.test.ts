import { describe, expect, it, vi } from 'vitest';
import { closeOnBackdrop } from '../src/renderer/backdrop.js';

// 창 바깥(어두운 부분)을 누르면 닫힌다 (2026-12-01 사용자 결정). 창 안을 누른 것, 안에서 끌다가 밖에서 뗀 것은 닫지 않는다.
const backdrop = { id: 'backdrop' };
const panel = { id: 'panel' };
const ev = (target: object) => ({ target, currentTarget: backdrop }) as never;

describe('창 바깥을 눌러 닫기', () => {
  it('바깥에서 누르고 바깥에서 떼면 닫는다', () => {
    const close = vi.fn();
    const h = closeOnBackdrop(close);
    h.onPointerDown(ev(backdrop));
    h.onClick(ev(backdrop));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('창 안을 누르면 닫지 않는다', () => {
    const close = vi.fn();
    const h = closeOnBackdrop(close);
    h.onPointerDown(ev(panel));
    h.onClick(ev(panel));
    expect(close).not.toHaveBeenCalled();
  });

  it('창 안에서 누르기 시작해 바깥에서 뗀 것(입력 칸 글자 끌기)은 닫지 않는다', () => {
    const close = vi.fn();
    const h = closeOnBackdrop(close);
    h.onPointerDown(ev(panel));
    h.onClick(ev(backdrop));
    expect(close).not.toHaveBeenCalled();
  });
});
