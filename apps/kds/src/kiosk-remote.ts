// 키오스크 3단계 — 관리자 웹 · 사장님앱이 이 태블릿에 내린 잠그기 · 풀기 · 기기 소유자 해제를 받아 실행한다.
// 하트비트에 지금 잠금 상태를 싣고, 응답에 명령이 있으면 실행한 뒤 결과(kioskAck)를 다음 하트비트로 돌려준다.
// 허브는 실시간 방송(device.kiosk_command)으로 "이 기기를 깨워라"만 알린다 — 명령 내용은 하트비트 응답으로만 받는다.
// (apps/table-order/src/kiosk-remote.ts 와 같은 파일)
import { kioskAction, kioskStatus, type KioskStatus } from './kiosk-native';
import { appVersionLabel, hardwareIdLabel } from './app-update';

export type KioskRemoteAction = 'lock' | 'unlock' | 'releaseDeviceOwner' | 'update';

/** 관리자 웹 · 사장님앱의 [업데이트] 명령을 받으면 부르는 함수 (화면이 등록 — 계산대 주소를 알고 있다) */
let updateHandler: (() => Promise<void>) | null = null;
export function setRemoteUpdateHandler(fn: (() => Promise<void>) | null): void {
  updateHandler = fn;
}

export interface KioskHeartbeatReply {
  kioskCommand?: { commandId: string; action: KioskRemoteAction };
}

export interface KioskHeartbeatExtra {
  kiosk: KioskStatus;
  /** 이 앱의 버전 (관리자 웹 기기 목록에 보인다) */
  appVersion?: string;
  /** 안드로이드 기기 고유값 (같은 태블릿을 다시 깔아도 한 줄로) */
  hardwareId?: string;
  kioskAck?: { commandId: string; ok: boolean; error?: string };
}

/** 허브가 기기를 깨우는 실시간 이벤트 이름 */
export const KIOSK_WAKE_EVENT = 'device.kiosk_command';

/**
 * 기다림마다 시간 제한 — 하나라도 영영 안 끝나면(네이티브 호출 · 계산대 요청 · 업데이트 설치) running 이 풀리지 않아
 * 그 태블릿의 하트비트가 끝까지 멈춘다 (2026-11-30 KDS PREP: 주문판은 받는데 하트비트만 1시간 넘게 끊김).
 */
export const HEARTBEAT_LIMITS = { nativeMs: 8_000, sendMs: 15_000, actionMs: 30_000, updateMs: 5 * 60_000 };

function withTimeout<T>(p: Promise<T>, ms: number, code = 'TIMEOUT'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error(code), { code })), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

let running = false;
let queued: ((extra: KioskHeartbeatExtra) => Promise<KioskHeartbeatReply | null>) | null = null;

/** 잠금 상태를 실어 하트비트를 보내고, 받은 명령을 실행해 결과까지 보고한다 (동시에 두 번 돌지 않는다) */
export async function heartbeatWithKiosk(send: (extra: KioskHeartbeatExtra) => Promise<KioskHeartbeatReply | null>): Promise<void> {
  if (running) {
    queued = send;
    return;
  }
  running = true;
  try {
    let ack: KioskHeartbeatExtra['kioskAck'];
    for (let round = 0; round < 3; round += 1) {
      const appVersion = await withTimeout(appVersionLabel(), HEARTBEAT_LIMITS.nativeMs).catch(() => undefined);
      const hardwareId = await withTimeout(hardwareIdLabel(), HEARTBEAT_LIMITS.nativeMs).catch(() => undefined);
      const kiosk = await withTimeout(kioskStatus(), HEARTBEAT_LIMITS.nativeMs).catch((): KioskStatus => ({ available: false, isDeviceOwner: false, locked: false, wantsLock: false }));
      const reply = await withTimeout(
        send({
          kiosk,
          ...(appVersion ? { appVersion } : {}),
          ...(hardwareId ? { hardwareId } : {}),
          ...(ack ? { kioskAck: ack } : {}),
        }),
        HEARTBEAT_LIMITS.sendMs,
      ).catch(() => null);
      const cmd = reply?.kioskCommand;
      if (!cmd || cmd.commandId === ack?.commandId) break;
      try {
        if (cmd.action === 'update') {
          if (!updateHandler) throw new Error('UNSUPPORTED');
          await withTimeout(updateHandler(), HEARTBEAT_LIMITS.updateMs);
        } else {
          await withTimeout(kioskAction(cmd.action), HEARTBEAT_LIMITS.actionMs);
        }
        ack = { commandId: cmd.commandId, ok: true };
      } catch (err) {
        const e = err as { code?: string; message?: string };
        ack = { commandId: cmd.commandId, ok: false, error: String(e.code ?? e.message ?? err).slice(0, 200) };
      }
    }
  } finally {
    running = false;
    const next = queued;
    queued = null;
    if (next) void heartbeatWithKiosk(next);
  }
}
