// 렌더러에 내주는 최소 브리지 (계산대 창 ↔ 메인 프로세스 ↔ 고객 화면 창).
// preload 는 CommonJS 여야 하므로 .cts 로 둔다. 여기서 내주는 것 말고는 렌더러가 Electron·Node 에 닿지 못한다.
import { contextBridge, ipcRenderer } from 'electron';

type Unsubscribe = () => void;
const listen = (channel: string, handler: (...args: unknown[]) => void): Unsubscribe => {
  const wrapped = (_event: unknown, ...args: unknown[]) => handler(...args);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
};

contextBridge.exposeInMainWorld('posCraftBridge', {
  cdp: {
    /** 계산대 창: 매장 설정의 고객화면 사용 여부를 알린다 */
    configure: (cfg: { enabled: boolean }) => ipcRenderer.send('pos-lite:cdp:configure', cfg),
    /** 계산대 창: 고객 화면에 보여 줄 내용을 보낸다 */
    update: (view: unknown) => ipcRenderer.send('pos-lite:cdp:update', view),
    /** 계산대 창: 고객 화면 창이 열렸는지 */
    getStatus: () => ipcRenderer.invoke('pos-lite:cdp:status'),
    onStatus: (cb: (status: unknown) => void) => listen('pos-lite:cdp:status', cb),
    /** 계산대 창: 손님이 고객 화면에서 누른 회원 동작을 받아 처리하고 결과를 돌려준다 */
    onMemberAction: (cb: (id: number, action: unknown) => void) => listen('pos-lite:cdp:member-action', cb as (...args: unknown[]) => void),
    replyMemberAction: (id: number, result: unknown) => ipcRenderer.send('pos-lite:cdp:member-result', id, result),
    /** 고객 화면 창: 현재 내용과 이후 변경 */
    getView: () => ipcRenderer.invoke('pos-lite:cdp:view'),
    onView: (cb: (view: unknown) => void) => listen('pos-lite:cdp:changed', cb),
    /** 고객 화면 창: 회원 조회·가입·해제를 계산대 창에 부탁한다 */
    memberAction: (action: unknown) => ipcRenderer.invoke('pos-lite:cdp:member-action', action),
  },
});
