// 고객용 화면(CDP)을 보조 모니터에 자동으로 띄운다.
//
//   - 매장 설정에서 고객화면이 켜져 있고 주 모니터가 아닌 모니터가 있으면, 그 모니터에 테두리 없는 전체 화면 창을 연다.
//     보조 모니터가 없는 계산대에서는 아무 창도 열지 않으므로 매장 단위로 켜 두어도 된다.
//   - 창은 포커스를 받지 않는다 — 계산대의 키보드·바코드 입력을 빼앗지 않기 위해서다. 터치는 받는다.
//   - 모니터를 꽂거나 뽑으면 다시 맞춘다. 계산대 창이 닫히면 같이 닫는다(고객 화면만 남아 앱이 끝나지 않는 일을 막는다).
//   - 화면 내용은 계산대 창이 보내 주고, 손님이 누른 회원 조회·가입은 계산대 창이 로그인 세션으로 대신 처리한다.
import { BrowserWindow, ipcMain, screen } from 'electron';
import { parseCustomerMemberAction, pickCustomerDisplay } from './customer-display-rules.js';

export interface CustomerDisplayOptions {
  preloadPath: string;
  /** 계산대 창 (고객 화면의 내용을 보내고, 회원 동작을 처리하는 쪽) */
  mainWindow(): BrowserWindow | null;
  /** 고객 화면 창에 렌더러(`?cdp=1`)를 싣는다 */
  load(win: BrowserWindow): Promise<void>;
}

const CH = {
  configure: 'pos-lite:cdp:configure',
  update: 'pos-lite:cdp:update',
  view: 'pos-lite:cdp:view',
  changed: 'pos-lite:cdp:changed',
  status: 'pos-lite:cdp:status',
  memberAction: 'pos-lite:cdp:member-action',
  memberResult: 'pos-lite:cdp:member-result',
} as const;

const MEMBER_ACTION_TIMEOUT_MS = 15_000;

export class CustomerDisplayController {
  private win: BrowserWindow | null = null;
  private displayId: number | null = null;
  private enabled = false;
  private lastView: unknown = null;
  private detail = '';
  private actionSeq = 0;
  private readonly pendingActions = new Map<number, (result: unknown) => void>();

  constructor(private readonly o: CustomerDisplayOptions) {
    const fromMain = (sender: Electron.WebContents) => sender === this.o.mainWindow()?.webContents;
    const fromCustomer = (sender: Electron.WebContents) => this.win !== null && sender === this.win.webContents;

    ipcMain.on(CH.configure, (event, cfg: { enabled?: unknown }) => {
      if (!fromMain(event.sender)) return;
      this.enabled = cfg?.enabled === true;
      this.sync();
    });
    ipcMain.on(CH.update, (event, view: unknown) => {
      if (!fromMain(event.sender)) return;
      this.lastView = view;
      if (this.win && !this.win.isDestroyed()) this.win.webContents.send(CH.changed, view);
    });
    ipcMain.handle(CH.view, () => this.lastView);
    ipcMain.handle(CH.status, () => this.status());
    ipcMain.handle(CH.memberAction, (event, raw: unknown) => {
      const action = fromCustomer(event.sender) ? parseCustomerMemberAction(raw) : null;
      const main = this.o.mainWindow();
      if (!action || !main || main.isDestroyed()) return { ok: false };
      const id = ++this.actionSeq;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.pendingActions.delete(id);
          resolve({ ok: false });
        }, MEMBER_ACTION_TIMEOUT_MS);
        this.pendingActions.set(id, (result) => {
          clearTimeout(timer);
          resolve(result);
        });
        main.webContents.send(CH.memberAction, id, action);
      });
    });
    ipcMain.on(CH.memberResult, (event, id: number, result: unknown) => {
      if (!fromMain(event.sender)) return;
      this.pendingActions.get(id)?.(result);
      this.pendingActions.delete(id);
    });

    screen.on('display-added', () => this.sync());
    screen.on('display-removed', () => this.sync());
  }

  status(): { enabled: boolean; open: boolean; detail: string } {
    return { enabled: this.enabled, open: this.win !== null && !this.win.isDestroyed(), detail: this.detail };
  }

  /** 설정과 모니터 구성에 맞춰 창을 열거나, 옮기거나, 닫는다 */
  sync(): void {
    const display = this.enabled ? pickCustomerDisplay(screen.getAllDisplays(), screen.getPrimaryDisplay().id, process.env.POS_LITE_CDP_DISPLAY) : null;
    // 개발용: 모니터가 하나뿐이어도 일반 창으로 띄워 본다
    const devWindow = this.enabled && !display && process.env.POS_LITE_CDP_WINDOW === '1';
    if (!display && !devWindow) {
      this.detail = this.enabled ? '보조 모니터가 없습니다' : '고객화면 꺼짐';
      this.close();
      return;
    }
    const wantId = display?.id ?? -1;
    if (this.win && !this.win.isDestroyed() && this.displayId === wantId) return;
    this.close();

    const b = display?.bounds;
    const win = new BrowserWindow({
      ...(b ? { x: b.x, y: b.y, width: b.width, height: b.height, fullscreen: true, frame: false } : { width: 1024, height: 600 }),
      focusable: !b,
      skipTaskbar: Boolean(b),
      autoHideMenuBar: true,
      show: false,
      backgroundColor: '#020617',
      title: 'POSCraft Lite — Customer Display',
      webPreferences: { preload: this.o.preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    this.win = win;
    this.displayId = wantId;
    this.detail = b ? `모니터 ${b.width}×${b.height}` : '개발용 창';
    win.once('ready-to-show', () => (b ? win.showInactive() : win.show()));
    win.on('closed', () => {
      if (this.win !== win) return;
      this.win = null;
      this.displayId = null;
      this.notifyStatus();
    });
    void this.o.load(win).catch(() => this.close());
    this.notifyStatus();
  }

  close(): void {
    const win = this.win;
    this.win = null;
    this.displayId = null;
    if (win && !win.isDestroyed()) win.destroy();
    this.notifyStatus();
  }

  private notifyStatus(): void {
    const main = this.o.mainWindow();
    if (main && !main.isDestroyed()) main.webContents.send(CH.status, this.status());
  }
}
