// 매장 알림음 — 음원 파일 없이 Web Audio 로 합성한다 (네트워크 · 설치 파일 불필요).
// 계산대와 KDS 서빙 모니터가 같은 소리를 쓰도록 여기 한곳에 둔다.

/** 이 모듈이 쓰는 Web Audio 의 최소 모양 (브라우저의 AudioContext 를 그대로 넘기면 된다) */
export interface SoundContextLike {
  readonly currentTime: number;
  readonly destination: unknown;
  createOscillator(): {
    type: string;
    frequency: { value: number };
    connect(node: never): unknown;
    start(when?: number): void;
    stop(when?: number): void;
  };
  createGain(): {
    gain: {
      setValueAtTime(value: number, time: number): unknown;
      exponentialRampToValueAtTime(value: number, time: number): unknown;
      setTargetAtTime(value: number, time: number, timeConstant: number): unknown;
    };
    connect(node: never): unknown;
  };
}

interface StruckNote {
  /** 주파수 (Hz) */
  freq: number;
  /** 시작 (초) */
  at: number;
  /** 사라지는 빠르기 — 클수록 오래 울린다 */
  tau: number;
  /** 기본음 대비 크기 */
  gain: number;
  /** 소리를 끊는 시점 (시작 후 초) */
  ring: number;
}

/** 쇠막대(차임 바)를 친 소리: 기본음은 길게 울리고, 비정수 배음(2.756배 · 5.404배)은 작게 섞여 금방 사라진다 */
const struckBar = (freq: number, at: number, tau: number): StruckNote[] => [
  { freq, at, tau, gain: 1, ring: tau * 6 },
  { freq: freq * 2.756, at, tau: tau * 0.18, gain: 0.32, ring: tau * 2 },
  { freq: freq * 5.404, at, tau: tau * 0.07, gain: 0.14, ring: tau },
];

/**
 * 직원 호출음 "띵~똥" (원본 확정 사양: 실제 초인종처럼 — 높은 미 E5 를 치고 0.7초 뒤 낮은 도 C5, 두 음 모두 2~3초 은은하게).
 */
const STAFF_CALL_BELL: readonly StruckNote[] = [...struckBar(659.25, 0, 0.55), ...struckBar(523.25, 0.7, 0.75)];

/**
 * 직원 호출 초인종 소리를 낸다. 소리를 냈으면 true.
 * 오디오 장치가 없거나 막혀 있으면 조용히 false 를 돌려준다 (화면은 계속 동작해야 한다).
 */
export function playStaffCallBell(ctx: SoundContextLike | null | undefined, volume = 0.3): boolean {
  if (!ctx) return false;
  try {
    const t0 = ctx.currentTime + 0.02;
    for (const note of STAFF_CALL_BELL) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = note.freq;
      const start = t0 + note.at;
      // 치는 순간 짧게 올라갔다가 지수로 길게 사라진다
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume * note.gain, start + 0.004);
      gain.gain.setTargetAtTime(0.0001, start + 0.004, note.tau);
      osc.connect(gain as never);
      gain.connect(ctx.destination as never);
      osc.start(start);
      osc.stop(start + note.ring);
    }
    return true;
  } catch {
    return false;
  }
}
