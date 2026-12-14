import dgram from 'node:dgram';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, safeStorage } from 'electron';
import { loadRelayIdentity } from './relay-identity.js';
import {
  DiscoveryBeaconSchema,
  LITE_NETWORK_DEFAULTS,
  buildPinnedIdentityFromBeacon,
  discoverMainPosHub,
  doesBeaconMatchPinnedIdentity,
  normalizeMacAddress,
  serverText,
  storeBaseLang,
  type DiscoveryBeacon,
  type PinnedHubIdentity,
} from '@poscraft-lite/core';
import { applyPendingRestore, initializeStoreIfEmpty, openLiteDb } from '@poscraft-lite/db';
import { startLiteHubServer, type RunningHubServer } from '@poscraft-lite/hub-server';
import type { UsbPrintHandler } from '@poscraft-lite/print';
import {
  parseDeviceRoleConfig,
  parsePortSetting,
  type DeviceRoleConfig,
  type InstalledExecutableRole,
} from './device-role.js';
import { CustomerDisplayController } from './customer-display.js';
import { prepareDatabaseBeforeOpen } from './restore-startup.js';
import { isCustomerDisplayRole } from './customer-display-rules.js';
import { resolveRendererIndexHtml } from './renderer-entry.js';
import { quitAfterHubClosed } from './shutdown.js';
import { syncRoleFileCountry } from './role-country.js';

// 원본 POS(%APPDATA%\POS)와 절대 섞이지 않도록 POSCraft-Lite 전용 데이터 폴더 사용
app.setName('POSCraft-Lite');

export type { InstalledExecutableRole } from './device-role.js';

let hub: RunningHubServer | null = null;

/**
 * 매장 DB 를 가진 역할(허브가 있는 통합 · 2-PC 메인 · 2-PC 관리자+DB)에서 역할 파일 국가를 DB 국가로 맞춘다 (role-country.ts).
 * 관리자 웹에서 국가를 바꿔도 허브가 이 프로그램에 알리는 길이 없어, 허브를 켤 때와 모든 창이 닫혀 끝나기 전에 맞춘다
 * — 설치 파일은 계산대를 끈 뒤에 실행하므로 끝나기 전에 맞추면 다음 설치가 바뀐 국가를 본다.
 */
function syncRoleCountryWithDb(): void {
  if (!hub) return;
  try {
    const r = syncRoleFileCountry(path.join(app.getPath('userData'), 'device-role.json'), hub.domain.getSettings().country);
    if (r === 'updated' || r === 'failed') console.log(`[device-role] country ${r}`);
  } catch (e) {
    console.error('[device-role] country sync failed', e);
  }
}

/**
 * Windows USB 드라이버 프린터 무음(Silent) 인쇄 브릿지:
 * 숨김 BrowserWindow를 이용해 지정된 드라이버 이름(deviceName)으로 영수증·주방전표를 즉시 출력한다.
 */
const electronUsbPrintHandler: UsbPrintHandler = async ({ deviceName, paperWidth, copies, textContent }) => {
  const printWin = new BrowserWindow({
    show: false,
    width: paperWidth === 58 ? 240 : 320,
    height: 600,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  try {
    const escaped = textContent
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const html = `<!doctype html><html><head><meta charset="utf-8"/><style>@page{margin:2mm;}body{margin:0;font-family:'Consolas','Malgun Gothic',monospace;font-size:${
      paperWidth === 58 ? '10px' : '11px'
    };line-height:1.35;white-space:pre-wrap;color:#000;}</style></head><body>${escaped}</body></html>`;
    await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    const printers = await printWin.webContents.getPrintersAsync();
    const matched = deviceName
      ? printers.find((p) => p.name.toLowerCase().includes(deviceName.toLowerCase()))
      : undefined;

    return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      printWin.webContents.print(
        {
          silent: true,
          printBackground: false,
          copies: Math.max(1, Math.min(5, copies || 1)),
          ...(matched ? { deviceName: matched.name } : {}),
        },
        (success, failureReason) => {
          resolve(
            success
              ? { ok: true }
              : { ok: false, error: failureReason || `Windows 스풀러 인쇄 실패 (${deviceName || '기본 프린터'})` },
          );
        },
      );
    });
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  } finally {
    printWin.destroy();
  }
};

/** 이 PC 에 설치된 Windows 프린터 이름 (계산대 [프린터 설정]에서 골라 등록한다) */
const electronListUsbPrinters = async (): Promise<{ name: string }[]> => {
  const probe = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  try {
    const printers = await probe.webContents.getPrintersAsync();
    return printers.map((p) => ({ name: p.name }));
  } finally {
    probe.destroy();
  }
};

function detectLocalIpv4List(): string[] {
  const nets = os.networkInterfaces();
  const out: string[] = [];
  for (const entries of Object.values(nets)) {
    for (const net of entries ?? []) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        out.push(net.address);
      }
    }
  }
  return out;
}

function resolveInstalledRole(userDataDir: string): DeviceRoleConfig {
  const cliRole = process.argv.find((a) => a.startsWith('--role='))?.split('=')[1] as InstalledExecutableRole | undefined;
  const envRole = process.env.POS_LITE_ROLE as InstalledExecutableRole | undefined;
  if (cliRole || envRole) {
    return {
      role: cliRole ?? envRole ?? 'ALL_IN_ONE',
      country: (process.env.POS_LITE_DEFAULT_COUNTRY as 'KR' | 'ID' | undefined) ?? 'KR',
    };
  }
  const cfgPath = path.join(userDataDir, 'device-role.json');
  if (existsSync(cfgPath)) {
    try {
      // role 이 없거나 모르는 값인 깨진 설정은 무시한다 (창 없이 프로세스만 남는 것 방지)
      const parsed = parseDeviceRoleConfig(readFileSync(cfgPath, 'utf8'));
      if (parsed) return parsed;
    } catch {
      // ignore unreadable config
    }
  }
  return { role: 'ALL_IN_ONE', country: 'KR' };
}

function getHubConnectionPaths(userDataDir: string): string[] {
  const progData = process.env.PROGRAMDATA
    ? path.join(process.env.PROGRAMDATA, 'POSCraft-Lite', 'hub-connection.json')
    : null;
  const userPath = path.join(userDataDir, 'hub-connection.json');
  return [userPath, ...(progData ? [progData] : [])];
}

function loadDiskPinnedHub(userDataDir: string): Partial<PinnedHubIdentity> | null {
  for (const p of getHubConnectionPaths(userDataDir)) {
    if (!existsSync(p)) continue;
    try {
      const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
      const macFromArr = Array.isArray(raw.macAddresses)
        ? raw.macAddresses.map((m) => normalizeMacAddress(String(m))).filter(Boolean)
        : [];
      const macFromCsv =
        typeof raw.macCsv === 'string'
          ? raw.macCsv
              .split(',')
              .map((m) => normalizeMacAddress(m))
              .filter(Boolean)
          : [];
      const macAddresses = [...new Set([...macFromArr, ...macFromCsv])];
      const fixedHubUrl = typeof raw.fixedHubUrl === 'string' && raw.fixedHubUrl ? raw.fixedHubUrl : undefined;
      if (fixedHubUrl || raw.hubUid || macAddresses.length > 0) {
        return {
          fixedHubUrl,
          hubUid: typeof raw.hubUid === 'string' ? raw.hubUid : '',
          macAddresses,
          mdnsHostname: typeof raw.mdnsHostname === 'string' ? raw.mdnsHostname : '',
          storeCode: typeof raw.storeCode === 'string' ? raw.storeCode : '',
          storeName: typeof raw.storeName === 'string' ? raw.storeName : '',
        };
      }
    } catch {
      // ignore malformed file
    }
  }
  return null;
}

function saveDiskPinnedHub(userDataDir: string, pin: PinnedHubIdentity): void {
  const text = JSON.stringify(pin, null, 2);
  for (const p of getHubConnectionPaths(userDataDir)) {
    try {
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, text, 'utf8');
    } catch {
      // ProgramData 쓰기 권한이 없는 일반 계정일 경우 userData에만 저장됨
    }
  }
}

/**
 * UDP 브로드캐스트 자동 탐색기 (기억된 hubUid 또는 하드웨어 MAC 지문이 있으면 일치하는 메인 서버만 채택!)
 */
async function discoverMainPosViaUdp(
  pinned: Partial<PinnedHubIdentity> | null,
  timeoutMs = 1300,
): Promise<DiscoveryBeacon | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let settled = false;
    const finish = (res: DiscoveryBeacon | null) => {
      if (settled) return;
      settled = true;
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(res);
    };

    sock.on('message', (msg) => {
      try {
        const parsed = DiscoveryBeaconSchema.parse(JSON.parse(msg.toString('utf8')));
        if (doesBeaconMatchPinnedIdentity(parsed, pinned)) {
          finish(parsed);
        }
      } catch {
        // ignore unrelated packets
      }
    });
    sock.on('error', () => finish(null));

    sock.bind(0, () => {
      sock.setBroadcast(true);
      const probe = Buffer.from(LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC, 'utf8');
      sock.send(probe, LITE_NETWORK_DEFAULTS.DISCOVERY_UDP_PORT, '255.255.255.255');
    });

    setTimeout(() => finish(null), timeoutMs);
  });
}

async function createWindows() {
  const userDataDir = app.getPath('userData');
  const roleCfg = resolveInstalledRole(userDataDir);
  const role = roleCfg.role;

  // 허브 탐색(수 초)과 연결 정보 저장보다 먼저 확인해, 화면 파일이 없으면 곧바로 알린다
  const isKdsRole = role.startsWith('KDS_');
  // 설치본이면 웹 화면 · 기본 사진 · 태블릿용 APK 가 resources 폴더에 있다 (개발 실행은 모노레포 빌드 산출물을 쓴다)
  const resourcesDir = app.isPackaged ? process.resourcesPath : undefined;
  const rendererIndexHtml = resolveRendererIndexHtml(role, import.meta.dirname, existsSync, resourcesDir);
  if (!rendererIndexHtml) {
    dialog.showErrorBox(
      'POSCraft Lite KDS',
      'KDS 화면 파일을 찾을 수 없습니다. 프로그램을 다시 설치하거나 전체 빌드(corepack pnpm run build)를 실행하세요.',
    );
    app.quit();
    return;
  }

  let targetHubUrl = `http://127.0.0.1:${LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}`;
  let resolvedPin: PinnedHubIdentity | null = null;
  let disconnectFlag = false;

  // 1) 로컬 SQLite DB + 허브 서버를 직접 기동하는 역할 (1-PC 통합 / 2-PC 메인계산대 / 2-PC 관리자DB)
  if (role === 'ALL_IN_ONE' || role === 'MAIN_POS_ONLY' || role === 'ADMIN_DB_ONLY') {
    const dbFileName = role === 'ADMIN_DB_ONLY' ? 'poscraft-lite-admin.sqlite' : 'poscraft-lite.sqlite';
    const dbPath = process.env.POS_LITE_DB_PATH ?? path.join(userDataDir, dbFileName);
    // 관리자 웹 [복원]이 준비한 백업이 있으면 DB 를 열기 전에 바꾼다 (지금 DB · -wal · -shm 은 before-restore 폴더로 옮겨 보관).
    // 바꾸지 못하면 지금 DB 를 그대로 연다 — 결과는 허브가 켜질 때 감사 기록으로 남긴다.
    // 바꾸다 멈췄는데 DB 파일이 없으면 새 빈 DB 를 만들지 않고 알린 뒤 끈다 (restore-startup.ts)
    const prepared = prepareDatabaseBeforeOpen(dbPath, applyPendingRestore, existsSync);
    if (prepared.result) console.log(`[restore] ${prepared.result.applied ? 'applied' : `skipped (${prepared.result.reason})`} ${prepared.result.sourceFile ?? ''}`);
    if (prepared.error) console.error('[restore] failed before opening the database', prepared.error);
    if (!prepared.open) {
      dialog.showErrorBox('POSCraft Lite', serverText('restore.startupFailed', storeBaseLang(roleCfg.country ?? 'KR'), { dir: path.dirname(dbPath), reason: prepared.error ?? '' }));
      app.quit();
      return;
    }
    const openedDb = openLiteDb(dbPath);

    // 설치 파일의 [시작 데이터] 선택 (device-role.json 의 seedSample). 값이 없으면(예전 설치본 · 개발 실행) 샘플 매장으로 시작한다.
    // 빈 매장은 seedSample:false 를 명시로 고른 경우뿐이다. 이미 자료가 있는 DB 는 initializeStoreIfEmpty 가 건드리지 않는다.
    const seedSample = (roleCfg as DeviceRoleConfig & { seedSample?: unknown }).seedSample !== false;
    initializeStoreIfEmpty(openedDb, {
      storeName: roleCfg.storeName ?? 'POSCraft Lite Store',
      country: roleCfg.country ?? 'KR',
      seedSampleCatalog: seedSample,
      cleanStart: !seedSample,
    });

    const defaultPort =
      role === 'ADMIN_DB_ONLY' ? LITE_NETWORK_DEFAULTS.ADMIN_SERVER_PORT : LITE_NETWORK_DEFAULTS.MAIN_POS_PORT;

    const senderFile = resourcesDir && path.join(resourcesDir, 'approval-sender.txt');
    const relayIdentity = loadRelayIdentity(path.join(process.env.LOCALAPPDATA ?? app.getPath('appData'), 'POSCraft-Lite-Relay'), safeStorage);
    hub = await startLiteHubServer({
      relayInstallationId: relayIdentity?.installationId,
      relayApproval: relayIdentity?.approval,
      ...(senderFile && existsSync(senderFile) ? { approvalSender: readFileSync(senderFile, 'utf8').trim() } : {}),
      openedDb,
      host: '0.0.0.0',
      port: parsePortSetting(process.env.POS_LITE_PORT, defaultPort),
      enableUdpBeacon: role !== 'ADMIN_DB_ONLY',
      // /api/health · 찾기 신호에 알리는 버전 = 설치본 버전
      version: app.getVersion(),
      // 2-PC 분리면 메인 계산대 ↔ 관리자+DB 동기화가 켜진다 (docs/03-two-pc-sync.md)
      installRole: role,
      usbPrintHandler: electronUsbPrintHandler,
      listUsbPrinters: electronListUsbPrinters,
      // 관리자 웹 [복원]: 백업을 준비했으면 프로그램을 다시 켠다 — 켜질 때 바꾼다 (다시 켜기가 실패해도 DB 는 그대로, 다음에 켤 때 처리)
      onRestoreStaged: () => {
        app.relaunch();
        app.exit(0);
      },
      ...(resourcesDir
        ? {
            webAppDirs: {
              pos: path.join(resourcesDir, 'web', 'pos'),
              admin: path.join(resourcesDir, 'web', 'admin'),
              kds: path.join(resourcesDir, 'web', 'kds'),
              'table-order': path.join(resourcesDir, 'web', 'table-order'),
              owner: path.join(resourcesDir, 'web', 'owner'),
            },
            downloadsDir: path.join(resourcesDir, 'downloads'),
            builtinMediaDir: path.join(resourcesDir, 'media', 'k-tteok-photos'),
          }
        : {}),
    });
    targetHubUrl = `http://127.0.0.1:${hub.port}`;
    syncRoleCountryWithDb();
  } else {
    // 2) 보조 계산대(SUB_POS) 및 KDS PC 전용 설치본:
    //    [1단계 Fixed IP] -> [2단계 UDP 비콘 / mDNS] -> [3단계 현재 서브넷 1~254 스캔 + hubUid/MAC 대조] -> [4단계 연결 불가 화면]
    const diskPinned = loadDiskPinnedHub(userDataDir);
    const localIps = detectLocalIpv4List();

    // 먼저 1단계(기억된 Fixed IP) 빠른 확인 후, 실패 시 UDP 비콘과 2~3단계 서브넷 스캔 병행
    const stage1 = diskPinned?.fixedHubUrl
      ? await discoverMainPosHub({
          pinnedIdentity: diskPinned,
          clientLanIps: localIps,
          enableFullSubnetScan: false,
          timeoutMs: 800,
        })
      : null;

    if (stage1) {
      targetHubUrl = stage1.hubUrl;
      resolvedPin = stage1.updatedPin;
      saveDiskPinnedHub(userDataDir, resolvedPin);
    } else {
      const udpBeacon = await discoverMainPosViaUdp(diskPinned, 1200);
      if (udpBeacon?.mainPosUrl) {
        targetHubUrl = udpBeacon.mainPosUrl;
        resolvedPin = buildPinnedIdentityFromBeacon(udpBeacon.mainPosUrl, udpBeacon);
        saveDiskPinnedHub(userDataDir, resolvedPin);
      } else {
        const deepScan = await discoverMainPosHub({
          pinnedIdentity: diskPinned,
          clientLanIps: localIps,
          enableFullSubnetScan: true,
          timeoutMs: 800,
        });
        if (deepScan) {
          targetHubUrl = deepScan.hubUrl;
          resolvedPin = deepScan.updatedPin;
          saveDiskPinnedHub(userDataDir, resolvedPin);
        } else {
          // 1~3단계 모두 실패 -> 렌더러가 즉시 4단계 연결 불가 진단 화면을 띄우도록 전달
          targetHubUrl = diskPinned?.fixedHubUrl ?? targetHubUrl;
          disconnectFlag = true;
        }
      }
    }
  }

  // 렌더러에 내주는 최소 브리지 (고객 화면 창과의 전달용)
  const preloadPath = path.join(import.meta.dirname, 'preload.cjs');
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    fullscreen: isKdsRole,
    useContentSize: true,
    title: `POSCraft Lite (${role})`,
    // 창 · 작업 표시줄 아이콘 (tools/make-icons.mjs 가 만든 계산대 아이콘 — 렌더러 빌드에 들어 있다)
    icon: path.join(import.meta.dirname, '../renderer/icon.ico'),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const qParams = new URLSearchParams();
  qParams.set('hub', targetHubUrl);
  if (role === 'SUB_POS') qParams.set('device', 'SUB_POS');
  if (isKdsRole) qParams.set('role', role.replace('KDS_', ''));
  if (resolvedPin?.hubUid) qParams.set('hubUid', resolvedPin.hubUid);
  if (resolvedPin?.macAddresses.length) qParams.set('mac', resolvedPin.macAddresses.join(','));
  if (resolvedPin?.mdnsHostname) qParams.set('mdns', resolvedPin.mdnsHostname);
  if (disconnectFlag) qParams.set('unreachable', '1');
  const querySuffix = `?${qParams.toString()}`;

  // VITE_DEV_SERVER_URL 은 계산대(POS) 렌더러 개발 서버이므로 KDS 역할에는 쓰지 않는다
  const devUrl = isKdsRole ? undefined : process.env.VITE_DEV_SERVER_URL;

  // 고객용 화면: 계산대 역할이면, 매장 설정이 켜져 있고 보조 모니터가 있을 때 그 모니터에 자동으로 띄운다.
  // (켜짐 여부는 계산대 렌더러가 매장 설정을 읽어 알려 준다 — 렌더러를 싣기 전에 수신 준비를 해 둔다)
  if (isCustomerDisplayRole(role)) {
    const customerDisplay = new CustomerDisplayController({
      preloadPath,
      mainWindow: () => (win.isDestroyed() ? null : win),
      load: async (cdpWin) => {
        const cdpParams = new URLSearchParams(qParams);
        cdpParams.set('cdp', '1');
        if (devUrl) await cdpWin.loadURL(`${devUrl}?${cdpParams.toString()}`);
        else await cdpWin.loadFile(rendererIndexHtml, { search: `?${cdpParams.toString()}` });
      },
    });
    // 계산대 창이 닫히면 고객 화면도 닫는다 (고객 화면만 남아 앱이 끝나지 않는 일을 막는다)
    win.on('closed', () => customerDisplay.close());
  }

  if (role === 'ADMIN_DB_ONLY') {
    // 2-PC 관리자+DB PC: 주문·결제는 메인 계산대에서 하므로 이 PC 의 허브가 내주는 관리자 화면을 띄운다
    await win.loadURL(`${targetHubUrl}/admin/`);
  } else if (devUrl) {
    await win.loadURL(`${devUrl}${querySuffix}`);
  } else {
    await win.loadFile(rendererIndexHtml, {
      search: querySuffix,
    });
  }
}

app.whenReady().then(() => void createWindows());

app.on('window-all-closed', () => {
  syncRoleCountryWithDb();
  quitAfterHubClosed(hub, () => {
    if (process.platform !== 'darwin') app.quit();
  });
});
