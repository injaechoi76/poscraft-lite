import net from 'node:net';
import iconv from 'iconv-lite';
import { formatReceiptText, serverText, type ReceiptPrintInput, type UiLang } from '@poscraft-lite/core';

export { formatReceiptText, type ReceiptPrintInput };

export interface EscPosEncodeOptions {
  /** 벽걸이 주방 프린터용 180도 상하 반전 출력 (ESC { 1) */
  flip?: boolean;
  /** 출력 매수 (1~5) */
  copies?: number;
  /** 현금 결제 시 금전통 오픈 신호 동봉 (ESC p 0) */
  openDrawer?: boolean;
}

/** 영수증 프린터 연결형 금전통 열기(Kick) 명령 바이트 (핀 2번 기준) */
export const ESC_POS_DRAWER_KICK_PIN2 = new Uint8Array([0x1b, 0x70, 0x00, 0x19, 0xfa]);

/** ESC/POS 초기화 + 상하반전(선택) + 본문(CP949 인코딩) + 용지 커팅 + 금전통 열기(선택) 바이트 생성 */
export function encodeEscPosReceipt(textContent: string, opts: EscPosEncodeOptions = {}): Uint8Array {
  const copies = Math.max(1, Math.min(5, Math.trunc(opts.copies ?? 1)));
  const chunks: Buffer[] = [Buffer.from([0x1b, 0x40])]; // ESC @ (Initialize)

  if (opts.flip) {
    chunks.push(Buffer.from([0x1b, 0x7b, 0x01])); // ESC { 1 (Upside-down ON)
  }

  const singleCopyBody = iconv.encode(textContent + '\n\n\n\n', 'cp949');
  const fullCut = Buffer.from([0x1d, 0x56, 0x00]); // GS V 0 (Full cut)

  for (let i = 0; i < copies; i++) {
    chunks.push(singleCopyBody, fullCut);
  }

  if (opts.flip) {
    chunks.push(Buffer.from([0x1b, 0x7b, 0x00])); // ESC { 0 (Upside-down OFF)
  }

  if (opts.openDrawer) {
    chunks.push(Buffer.from(ESC_POS_DRAWER_KICK_PIN2));
  }

  return new Uint8Array(Buffer.concat(chunks));
}

/** ZPL 호환 음료·배달 라벨 프린터용 바이트 인코딩 (^CI28 UTF-8 지원) */
export function encodeZplLabel(textContent: string, copies = 1): Uint8Array {
  const safeCopies = Math.max(1, Math.min(5, Math.trunc(copies)));
  const lines = textContent
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0)
    .slice(0, 14);
  const zplLines = lines.map((line, idx) => {
    const escaped = line.replace(/\^/g, ' ').replace(/~/g, '-');
    return `^FO24,${28 + idx * 30}^A0N,24,24^FD${escaped}^FS`;
  });
  const zpl = ['^XA', '^CI28', ...zplLines, `^PQ${safeCopies}`, '^XZ\n'].join('\n');
  return new Uint8Array(Buffer.from(zpl, 'utf8'));
}

export interface LanPrintResult {
  ok: boolean;
  bytesSent: number;
  durationMs: number;
  error?: string;
}

/**
 * 네트워크 영수증·주방 프린터(기본 TCP 9100 RAW 소켓)로 실제 바이트 스트림 전송
 * 프린터 전원이 꺼져 있어도 주문·결제가 멈추지 않도록 짧은 타임아웃(기본 1800ms)을 강제한다.
 * `lang` 은 실패 문구(error)의 언어다 (기본 한국어).
 */
export function sendRawToLanPrinter(
  host: string,
  port: number,
  payload: Uint8Array,
  timeoutMs = 1800,
  lang: UiLang = 'ko',
): Promise<LanPrintResult> {
  const started = Date.now();
  const cleanHost = host.trim();
  const targetPort = port > 0 && port <= 65535 ? port : 9100;

  if (!cleanHost) {
    return Promise.resolve({
      ok: false,
      bytesSent: 0,
      durationMs: 0,
      error: serverText('print.lanNoIp', lang),
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const socket = new net.Socket();

    const finish = (res: LanPrintResult) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(res);
    };

    socket.setTimeout(timeoutMs);

    socket.once('timeout', () => {
      finish({
        ok: false,
        bytesSent: 0,
        durationMs: Date.now() - started,
        error: serverText('print.lanTimeout', lang, { host: cleanHost, port: targetPort, ms: timeoutMs }),
      });
    });

    socket.once('error', (err) => {
      finish({
        ok: false,
        bytesSent: 0,
        durationMs: Date.now() - started,
        error: serverText('print.lanConnectFailed', lang, { host: cleanHost, port: targetPort, detail: err.message }),
      });
    });

    socket.connect(targetPort, cleanHost, () => {
      const buf = Buffer.from(payload);
      socket.write(buf, (writeErr) => {
        if (writeErr) {
          finish({
            ok: false,
            bytesSent: 0,
            durationMs: Date.now() - started,
            error: serverText('print.lanWriteFailed', lang, { detail: writeErr.message }),
          });
          return;
        }
        socket.end(() => {
          finish({
            ok: true,
            bytesSent: buf.byteLength,
            durationMs: Date.now() - started,
          });
        });
      });
    });
  });
}

export interface PrinterTargetSpec {
  printerId: string;
  name: string;
  connType: 'LAN' | 'USB' | 'SIMULATED' | string;
  address: string;
  port: number;
  paperWidth: number;
  copies: number;
  flip: boolean;
  commandLang: 'ESCPOS' | 'ZPL' | string;
  openDrawerYn: boolean;
}

export type UsbPrintHandler = (params: {
  deviceName: string;
  paperWidth: number;
  copies: number;
  textContent: string;
  rawEscPos: Uint8Array;
}) => Promise<{ ok: boolean; error?: string }>;

export interface PrintDispatchResult {
  ok: boolean;
  printerId: string;
  printerName: string;
  mode: 'LAN_TCP' | 'USB_SPOOLER' | 'SIMULATED';
  target: string;
  bytesSent: number;
  durationMs: number;
  fallbackUsed?: boolean;
  error?: string;
  previewText: string;
}

export async function dispatchToPrinter(
  printer: PrinterTargetSpec,
  textContent: string,
  opts: {
    openDrawer?: boolean;
    timeoutMs?: number;
    usbPrintHandler?: UsbPrintHandler;
    /** 실패 문구(error) · 미리보기 대상 이름의 언어 (기본 한국어) */
    lang?: UiLang;
  } = {},
): Promise<PrintDispatchResult> {
  const started = Date.now();
  const lang = opts.lang ?? 'ko';
  const payload =
    printer.commandLang === 'ZPL'
      ? encodeZplLabel(textContent, printer.copies)
      : encodeEscPosReceipt(textContent, {
          flip: printer.flip,
          copies: printer.copies,
          openDrawer: Boolean(opts.openDrawer && printer.openDrawerYn),
        });

  if (printer.connType === 'SIMULATED') {
    return {
      ok: true,
      printerId: printer.printerId,
      printerName: printer.name,
      mode: 'SIMULATED',
      target: 'SIMULATED_PREVIEW',
      bytesSent: payload.byteLength,
      durationMs: Date.now() - started,
      previewText: textContent,
    };
  }

  if (printer.connType === 'LAN') {
    const lanRes = await sendRawToLanPrinter(
      printer.address,
      printer.port || 9100,
      payload,
      opts.timeoutMs ?? 1500,
      lang,
    );
    return {
      ok: lanRes.ok,
      printerId: printer.printerId,
      printerName: printer.name,
      mode: 'LAN_TCP',
      target: `${printer.address}:${printer.port || 9100}`,
      bytesSent: lanRes.bytesSent,
      durationMs: lanRes.durationMs,
      error: lanRes.error,
      previewText: textContent,
    };
  }

  // USB Windows 드라이버 스풀러 모드 (Electron 실행 시 실제 스풀러 전송, 단독 웹 서버일 때는 스풀러 대기 안내)
  if (opts.usbPrintHandler) {
    const usbRes = await opts.usbPrintHandler({
      deviceName: printer.address,
      paperWidth: printer.paperWidth,
      copies: printer.copies,
      textContent,
      rawEscPos: payload,
    });
    return {
      ok: usbRes.ok,
      printerId: printer.printerId,
      printerName: printer.name,
      mode: 'USB_SPOOLER',
      target: printer.address || 'DEFAULT_WINDOWS_PRINTER',
      bytesSent: usbRes.ok ? payload.byteLength : 0,
      durationMs: Date.now() - started,
      error: usbRes.error,
      previewText: textContent,
    };
  }

  // USB 프린터인데 이 실행 환경에 Windows 스풀러로 보낼 길이 없다(계산대 프로그램이 아닌 단독 허브) — 출력되지 않았으니 실패로 알린다
  return {
    ok: false,
    printerId: printer.printerId,
    printerName: printer.name,
    mode: 'USB_SPOOLER',
    target: serverText('print.usbPreviewTarget', lang, { device: printer.address || serverText('print.defaultPrinter', lang) }),
    bytesSent: 0,
    durationMs: Date.now() - started,
    error: serverText('print.usbUnavailable', lang),
    previewText: textContent,
  };
}
