// POSCraft Lite — 실전 매장 허브 런처 (영구 DB + LAN 공개 + UDP 자동 찾기 비콘)
//
// preview-all.mjs(개발 미리보기: 127.0.0.1 · 매번 초기화되는 임시 DB · 샘플 매출 시딩)와 달리
// 실제 매장 데이터를 %APPDATA%\POSCraft-Lite\poscraft-lite.sqlite 에 계속 쌓으며,
// 같은 공유기의 태블릿·관리자 PC·스마트폰이 이 PC 하나(:4110)로 모두 접속한다.
//
// 실행 (전체 빌드 후):
//   node tools/start-store-hub.mjs
// 환경 변수 (Electron 메인 프로세스와 같은 이름):
//   POS_LITE_DB_PATH           DB 파일 경로 (기본 %APPDATA%\POSCraft-Lite\poscraft-lite.sqlite)
//   POS_LITE_PORT              허브 포트 (기본 4110)
//   POS_LITE_DEFAULT_COUNTRY   KR | ID — DB가 비어 있는 첫 실행에만 적용 (기본 KR)
//   POS_LITE_ROLE              ALL_IN_ONE | MAIN_POS_ONLY | ADMIN_DB_ONLY — 2-PC 분리 동기화 역할 (기본 ALL_IN_ONE, docs/03-two-pc-sync.md)
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPendingRestore, initializeStoreIfEmpty, openLiteDb } from '../packages/db/dist/index.js';
import { startLiteHubServer } from '../packages/hub-server/dist/index.js';

async function main() {
  const appDataDir = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  const dbPath = process.env.POS_LITE_DB_PATH ?? path.join(appDataDir, 'POSCraft-Lite', 'poscraft-lite.sqlite');
  const rawPort = Number(process.env.POS_LITE_PORT);
  const port = process.env.POS_LITE_PORT && Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 4110;
  if (process.env.POS_LITE_PORT !== undefined && port !== rawPort) {
    console.warn(`[주의] POS_LITE_PORT="${process.env.POS_LITE_PORT}" 는 올바른 포트가 아니어서 기본 포트 4110 을 씁니다.`);
  }
  const country = process.env.POS_LITE_DEFAULT_COUNTRY === 'ID' ? 'ID' : 'KR';

  // Windows 는 127.0.0.1:<port> 를 다른 프로그램(미리보기 등)이 잡고 있어도 0.0.0.0:<port> 바인드가 성공해
  // EADDRINUSE 가 나지 않는다. 그러면 이 PC 의 localhost 와 LAN 기기가 서로 다른 허브·DB 를 보게 되므로 먼저 확인한다.
  const portAlreadyServed = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) }).then(
    () => true,
    () => false,
  );
  if (portAlreadyServed) {
    console.error(`[실패] 포트 ${port} 를 이미 다른 프로그램이 쓰고 있습니다. 미리보기(preview-all)나 POS 앱을 먼저 종료하세요.`);
    process.exit(1);
  }

  // 관리자 웹 [복원]이 준비한 백업이 있으면 DB 를 열기 전에 바꾼다 (계산대 설치본 apps/pos/src/main/index.ts 와 같은 순서)
  try {
    const restored = applyPendingRestore(dbPath);
    if (restored) console.log(`[restore] ${restored.applied ? 'applied' : `skipped (${restored.reason})`} ${restored.sourceFile ?? ''}`);
  } catch (e) {
    if (!existsSync(dbPath)) {
      console.error(`[restore] failed and the database file is missing — not creating a new one: ${e instanceof Error ? e.message : e}`);
      process.exit(1);
    }
    console.error('[restore] failed before opening the database', e);
  }
  const openedDb = openLiteDb(dbPath);
  const createdNow = initializeStoreIfEmpty(openedDb, {
    storeName: 'POSCraft Lite Store',
    country,
    seedSampleCatalog: true,
  });

  let hub;
  try {
    const role = ['MAIN_POS_ONLY', 'ADMIN_DB_ONLY'].includes(process.env.POS_LITE_ROLE ?? '') ? process.env.POS_LITE_ROLE : 'ALL_IN_ONE';
    // 관리자+DB PC 는 자동 찾기 신호를 내지 않는다 (기기들은 메인 계산대에 붙는다)
    hub = await startLiteHubServer({ openedDb, host: '0.0.0.0', port, enableUdpBeacon: role !== 'ADMIN_DB_ONLY', installRole: role });
  } catch (err) {
    openedDb.close();
    if (err?.code === 'EADDRINUSE') {
      console.error(`[실패] 포트 ${port} 를 이미 다른 프로그램이 쓰고 있습니다. 미리보기(preview-all)나 POS 앱을 먼저 종료하세요.`);
      process.exit(1);
    }
    throw err;
  }

  const settings = hub.domain.getSettings();
  console.log(`[READY] POSCraft Lite 매장 허브 — ${settings.storeName} (${settings.country})`);
  console.log(`        DB: ${path.resolve(dbPath)}${createdNow ? '  (새로 만듦)' : ''}`);
  console.log(`        이 PC      -> http://localhost:${hub.port}/install`);
  // 허브가 실제 공유기 어댑터를 VPN·가상 어댑터보다 앞에 정렬해 준다 (맨 앞 = 다른 기기에 알려줄 주소)
  hub.listLanIps().forEach((ip, i) => {
    console.log(`        ${i === 0 ? '같은 공유기' : '그 외 어댑터'} -> http://${ip}:${hub.port}/install`);
  });
  console.log('        화면 주소: /pos 계산대 · /admin 관리자 · /kds KDS · /table-order 테이블오더 · /owner 사장님앱');
  if (!hub.udpBeaconActive) {
    console.warn('[주의] UDP 자동 찾기 비콘 포트(41234)를 다른 프로그램이 쓰고 있어 비콘이 꺼졌습니다.');
    console.warn('       다른 기기는 자동 찾기 대신 위 주소를 직접 입력하거나 /install QR 로 연결하세요.');
  }
  console.log('        종료: Ctrl+C');

  let closing = false;
  const shutdown = async () => {
    if (closing) process.exit(1); // 두 번째 신호: 기다리지 않고 즉시 종료
    closing = true;
    // 진행 중인 APK 다운로드·응답 없는 WebSocket 을 무한정 기다리지 않는다 (SQLite WAL 은 강제 종료에도 안전)
    setTimeout(() => process.exit(1), 5000).unref();
    let exitCode = 0;
    try {
      await hub.close();
    } catch (err) {
      console.error(err);
      exitCode = 1;
    } finally {
      openedDb.close();
    }
    process.exit(exitCode);
  };
  // SIGHUP = 콘솔 창 닫기, SIGBREAK = Ctrl+Break (Windows)
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    process.on(signal, shutdown);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
