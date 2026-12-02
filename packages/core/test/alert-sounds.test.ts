import { describe, expect, it } from 'vitest';
import { playStaffCallBell } from '../src/index.js';

/** 가짜 오디오 장치 — 어떤 음을 언제, 어떤 감쇠로 쳤는지 적어 둔다 */
function fakeAudio(startTime = 10) {
  const notes: { freq: number; start: number; stop: number; tau: number | null; peak: number }[] = [];
  const ctx = {
    currentTime: startTime,
    destination: {},
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: { value: 0 },
        gainNode: null as null | { tau: number | null; peak: number },
        connect(node: unknown) {
          osc.gainNode = node as { tau: number | null; peak: number };
          return node;
        },
        start(when = 0) {
          notes.push({ freq: osc.frequency.value, start: when, stop: 0, tau: osc.gainNode?.tau ?? null, peak: osc.gainNode?.peak ?? 0 });
        },
        stop(when = 0) {
          notes[notes.length - 1]!.stop = when;
        },
      };
      return osc;
    },
    createGain() {
      const node = {
        tau: null as number | null,
        peak: 0,
        gain: {
          setValueAtTime: () => undefined,
          exponentialRampToValueAtTime: (value: number) => {
            node.peak = Math.max(node.peak, value);
          },
          setTargetAtTime: (_value: number, _time: number, tau: number) => {
            node.tau = tau;
          },
        },
        connect: (next: unknown) => next,
      };
      return node;
    },
  };
  return { ctx, notes };
}

describe('직원 호출음 — 초인종 "띵~똥" (원본 확정 사양)', () => {
  it('높은 미(E5)를 치고 0.7초 뒤 낮은 도(C5)를 친다', () => {
    const { ctx, notes } = fakeAudio();
    expect(playStaffCallBell(ctx)).toBe(true);
    const fundamentals = notes.filter((n) => n.freq === 659.25 || n.freq === 523.25);
    expect(fundamentals.map((n) => n.freq)).toEqual([659.25, 523.25]);
    expect(fundamentals[1]!.start - fundamentals[0]!.start).toBeCloseTo(0.7, 5);
    expect(fundamentals[0]!.start).toBeGreaterThanOrEqual(10); // 지금 시각 이후에 친다
  });

  it('두 음 모두 쇠막대를 친 소리다 — 기본음에 비정수 배음 2개가 얹히고, 배음이 먼저 사라진다', () => {
    const { ctx, notes } = fakeAudio();
    playStaffCallBell(ctx);
    expect(notes).toHaveLength(6);
    for (const base of [659.25, 523.25]) {
      const group = notes.filter((n) => Math.abs(n.freq / base - Math.round((n.freq / base) * 1000) / 1000) < 1e-9 && n.freq >= base && n.freq < base * 6);
      const [fundamental, second, third] = [base, base * 2.756, base * 5.404].map((f) => group.find((n) => Math.abs(n.freq - f) < 1e-6)!);
      expect(fundamental && second && third).toBeTruthy();
      // 친 직후부터 지수로 사라진다 (모든 음에 감쇠 시간이 있다)
      expect(fundamental.tau).toBeGreaterThan(0);
      expect(second.tau).toBeGreaterThan(0);
      expect(third.tau).toBeGreaterThan(0);
      expect(fundamental.tau!).toBeGreaterThan(second.tau!);
      expect(second.tau!).toBeGreaterThan(third.tau!);
      // 배음은 기본음보다 작게 섞인다
      expect(fundamental.peak).toBeGreaterThan(second.peak);
      expect(second.peak).toBeGreaterThan(third.peak);
    }
  });

  it('은은하게 2초 넘게 울린다', () => {
    const { ctx, notes } = fakeAudio();
    playStaffCallBell(ctx);
    const lastStop = Math.max(...notes.map((n) => n.stop));
    const firstStart = Math.min(...notes.map((n) => n.start));
    expect(lastStop - firstStart).toBeGreaterThan(2);
    expect(lastStop - firstStart).toBeLessThan(8);
  });

  it('소리 크기를 줄이면 그만큼 작게 친다', () => {
    const loud = fakeAudio();
    const quiet = fakeAudio();
    playStaffCallBell(loud.ctx, 0.4);
    playStaffCallBell(quiet.ctx, 0.1);
    expect(loud.notes[0]!.peak).toBeCloseTo(quiet.notes[0]!.peak * 4, 6);
  });

  it('오디오 장치가 없거나 막혀 있어도 화면이 멈추지 않는다', () => {
    expect(playStaffCallBell(null)).toBe(false);
    const broken = {
      currentTime: 0,
      destination: {},
      createOscillator: () => {
        throw new Error('blocked');
      },
      createGain: () => {
        throw new Error('blocked');
      },
    };
    expect(playStaffCallBell(broken as never)).toBe(false);
  });
});
