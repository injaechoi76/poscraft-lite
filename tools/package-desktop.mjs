// POSCraft Lite — Windows 설치 파일 만들기 (계산대 프로그램 1개 → 설치 파일 1개: 설치 중 역할을 고른다 — 통합 · 2-PC 메인 · 2-PC 관리자+DB · 보조 계산대 · KDS-PC)
//
// 순서: (전체 빌드는 미리) → 계산대 앱을 실행용 폴더로 펼침(pnpm deploy) → better-sqlite3 를 Electron 용으로 다시 빌드
//       → electron-builder 로 실행 폴더(win-unpacked) → 웹 화면 · 기본 사진 · APK 를 resources 에 넣음 → Inno Setup 으로 설치 파일 3종
//
// 실행:  node tools/package-desktop.mjs            (설치 파일까지)
//        node tools/package-desktop.mjs --no-installer   (실행 폴더까지만)
// 결과:  TEMP/<날짜>-pack/win-unpacked/ (작업 폴더)  ·  release/POSCraft-Lite-Setup-v<버전>.exe (2026-12-01 사용자 지정)
// APK:   TEMP/<날짜>-pack/apk/*.apk 가 있으면 resources/downloads 에 함께 넣는다 (tools/build-android.mjs 가 만든다)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 승인 알림 발신 주소 규칙 — 허브와 같은 함수 (먼저 corepack pnpm run build 로 core 가 빌드돼 있어야 한다)
import { normalizeApprovalSender } from '../packages/core/dist/index.js';
import { findUnlockedPackages, withInjectWorkspacePackages } from './lockfile-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const now = new Date();
const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
const WORK = path.join(ROOT, 'TEMP', `${stamp}-pack`);
const DEPLOY = path.join(WORK, 'deploy');
const UNPACKED = path.join(WORK, 'win-unpacked');
const INSTALLER_OUT = path.join(ROOT, 'release');
const APK_DIR = path.join(WORK, 'apk');
const noInstaller = process.argv.includes('--no-installer');

const posPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/pos/package.json'), 'utf8'));
const electronVersion = JSON.parse(
  fs.readFileSync(path.join(path.dirname(fs.realpathSync(path.join(ROOT, 'apps/pos/node_modules/electron/package.json'))), 'package.json'), 'utf8'),
).version;
const appVersion = posPkg.version;

const run = (cmd, args, opts = {}) => {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts });
};
const copyDir = (from, to) => {
  if (!fs.existsSync(from)) throw new Error(`빌드 산출물이 없습니다: ${from} — 먼저 corepack pnpm run build`);
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true });
};

// 0) 빌드 산출물 확인
for (const p of ['apps/pos/dist/main/index.js', 'apps/pos/dist/main/preload.cjs', 'apps/pos/dist/renderer/index.html', 'apps/admin/dist/index.html', 'apps/kds/dist/index.html', 'apps/table-order/dist/index.html', 'apps/owner-app/dist/index.html']) {
  if (!fs.existsSync(path.join(ROOT, p))) throw new Error(`빌드 산출물이 없습니다: ${p} — 먼저 corepack pnpm run build`);
}
fs.rmSync(DEPLOY, { recursive: true, force: true });
fs.rmSync(UNPACKED, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

// 1) 계산대 앱을 실행용 폴더로 펼친다 (작업공간 패키지도 실제 파일로 복사된 node_modules)
// 평평한 구조 + 실제 복사: 기본(링크) 방식이면 펼친 폴더의 패키지가 작업공간 원본을 가리켜,
// 아래의 Electron 용 다시 빌드가 개발용 better-sqlite3 를 덮어쓴다 (2026-11-29 시험에서 실제로 그렇게 시도했다)
// 잠금 파일대로 펼친다: pnpm 10 의 --legacy deploy 는 node-linker=hoisted 이면 잠금 파일을 읽지 않고 그날 레지스트리에서 새로 고른다
// (v0.1.11 첫 포장에 fastq 1.20.4 — 잠금 파일은 1.20.3). 잠금 파일 deploy 는 inject-workspace-packages=true 를 요구하고, 펼친 폴더의
// frozen 설치가 그 값을 잠금 파일 settings 와 대조하므로 deploy 하는 동안만 settings 에 그 한 줄을 넣고 끝나면 원래 바이트로 되돌린다.
const LOCKFILE = path.join(ROOT, 'pnpm-lock.yaml');
const lockText = fs.readFileSync(LOCKFILE, 'utf8');
// Ctrl+C: 리스너가 없으면 Windows 에서 이 프로세스가 바로 죽어 finally 가 돌지 않는다(그 한 줄이 잠금 파일에 남는다).
// 붙잡아 두면 deploy(자식)만 멈추고 아래 finally 가 되돌린 뒤 오류로 끝난다. 창을 닫거나 강제 종료해 남았으면 다음 실행이 지우는 법을 알린다.
const holdSigint = () => {};
process.on('SIGINT', holdSigint);
fs.writeFileSync(LOCKFILE, withInjectWorkspacePackages(lockText));
try {
  run('corepack', ['pnpm', '--config.node-linker=hoisted', '--config.package-import-method=copy', '--config.inject-workspace-packages=true', '--filter', '@poscraft-lite/pos', 'deploy', '--prod', DEPLOY], { cwd: ROOT });
} finally {
  fs.writeFileSync(LOCKFILE, lockText);
  process.off('SIGINT', holdSigint);
}
if (fs.readFileSync(LOCKFILE, 'utf8') !== lockText) throw new Error('pnpm-lock.yaml 을 원래대로 되돌리지 못했습니다');
// 잠금 파일 deploy 는 펼친 폴더에 고친 package.json(작업공간 패키지를 이 PC 절대 경로의 file: 로) · pnpm-lock.yaml 을 쓴다 —
// 설치본(app.asar)에는 원래 package.json 을 넣고, 잠금 파일은 예전 deploy 처럼 두지 않는다
fs.copyFileSync(path.join(ROOT, 'apps/pos/package.json'), path.join(DEPLOY, 'package.json'));
fs.rmSync(path.join(DEPLOY, 'pnpm-lock.yaml'), { force: true });
// 가드: 펼친 외부 패키지가 하나라도 잠금 파일에 없는 버전이면 멈춘다
const workspaceNames = fs.readdirSync(path.join(ROOT, 'packages')).map((d) => `@poscraft-lite/${d}`);
const unlocked = findUnlockedPackages(path.join(DEPLOY, 'node_modules'), lockText, { workspace: workspaceNames });
if (unlocked.length) throw new Error(`잠금 파일(pnpm-lock.yaml)에 없는 패키지가 펼쳐졌습니다 — 포장을 멈춥니다:\n  ${unlocked.map((p) => `${p.id}  (${p.dir})`).join('\n  ')}`);
console.log('[잠금 파일] 펼친 외부 패키지가 모두 pnpm-lock.yaml 의 버전입니다');
const sqliteDir = path.join(DEPLOY, 'node_modules', 'better-sqlite3');
if (!fs.existsSync(sqliteDir) || !fs.realpathSync(sqliteDir).startsWith(fs.realpathSync(DEPLOY))) {
  throw new Error(`펼친 폴더의 better-sqlite3 가 펼친 폴더 밖을 가리킵니다 (${fs.existsSync(sqliteDir) ? fs.realpathSync(sqliteDir) : '없음'}) — 작업공간 원본을 덮어쓰지 않도록 중단합니다.`);
}
// deploy 는 package.json 의 files 가 없으면 소스까지 복사한다 — 실행에 필요한 dist 만 남긴다
for (const extra of ['src', 'test', 'index.html', 'vite.config.ts', 'tsconfig.main.json', 'tsconfig.renderer.json']) {
  fs.rmSync(path.join(DEPLOY, extra), { recursive: true, force: true });
}

// 2) better-sqlite3 를 이 Electron 의 Node 버전용으로 다시 빌드 (미리 빌드된 파일을 받거나, 없으면 컴파일)
//    @electron/rebuild 는 자기 위치 기준으로 모듈을 찾아 작업공간 원본을 고치려 하므로 쓰지 않는다 —
//    펼친 폴더의 better-sqlite3 안에서 Electron 용 미리 빌드된 파일을 직접 받는다 (없으면 그 자리에서 컴파일)
const sqliteNodeFile = path.join(sqliteDir, 'build', 'Release', 'better_sqlite3.node');
const before = fs.existsSync(sqliteNodeFile) ? fs.statSync(sqliteNodeFile).size : 0;
try {
  run('node', [path.join(DEPLOY, 'node_modules', 'prebuild-install', 'bin.js'), '--runtime', 'electron', '--target', electronVersion, '--arch', 'x64', '--force'], { cwd: sqliteDir });
} catch {
  run('npx', ['--yes', 'node-gyp', 'rebuild', `--target=${electronVersion}`, '--arch=x64', '--dist-url=https://electronjs.org/headers'], { cwd: sqliteDir });
}
console.log(`[better-sqlite3] Electron ${electronVersion} 용으로 교체 (${before} → ${fs.statSync(sqliteNodeFile).size} bytes)`);
// 펼친 폴더에는 더 이상 필요 없는 빌드 도구 · 원본 소스를 뺀다 (설치본 크기)
for (const extra of ['deps', 'src', 'build/Release/obj', 'build/Release/test_extension.node']) {
  fs.rmSync(path.join(sqliteDir, extra), { recursive: true, force: true });
}

// 3) electron-builder: 실행 폴더(win-unpacked)
const { build, Platform } = await import(path.join(ROOT, 'apps/pos/node_modules/electron-builder/out/index.js').replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:'));
await build({
  projectDir: DEPLOY,
  targets: Platform.WINDOWS.createTarget(['dir'], 1 /* x64 */),
  config: {
    appId: 'biz.poscraft.lite',
    productName: 'POSCraft-Lite',
    // 제작자 · 라이선스 (루트 LICENSE 와 같은 문구)
    copyright: 'Copyright (c) 2026 IJ Choi and POSCraft Lite Contributors · MIT License',
    executableName: 'POSCraft-Lite',
    electronVersion,
    // Electron 실행 파일 묶음은 내려받기 캐시(%LOCALAPPDATA%\electron\Cache)에서 가져온다
    npmRebuild: false,
    asar: true,
    directories: { output: path.join(WORK, 'builder-out'), app: DEPLOY },
    files: ['dist/**/*', 'package.json', 'node_modules/**/*'],
    // exe 아이콘 · 버전 정보는 넣고(assets/icons/pos.ico — tools/make-icons.mjs) 서명만 하지 않는다
    win: { icon: path.join(ROOT, 'assets/icons/pos.ico'), signExecutable: false },
    extraMetadata: { main: 'dist/main/index.js' },
  },
});
fs.renameSync(path.join(WORK, 'builder-out', 'win-unpacked'), UNPACKED);
fs.rmSync(path.join(WORK, 'builder-out'), { recursive: true, force: true });

// 4) resources: 허브가 기기들에 내주는 웹 화면 · 기본 사진 · 태블릿용 APK · 네트워크 설정 스크립트
const RES = path.join(UNPACKED, 'resources');
const senderFile = path.join(ROOT, 'TEMP/play/approval-sender.txt');
const sender = process.env.POS_LITE_APPROVAL_SENDER ?? (fs.existsSync(senderFile) ? fs.readFileSync(senderFile, 'utf8').trim() : '');
if (sender) {
  const origin = normalizeApprovalSender(sender);
  if (!origin) throw Error('Invalid approval sender');
  fs.writeFileSync(path.join(RES, 'approval-sender.txt'), origin);
}
copyDir(path.join(ROOT, 'apps/pos/dist/renderer'), path.join(RES, 'web/pos'));
copyDir(path.join(ROOT, 'apps/admin/dist'), path.join(RES, 'web/admin'));
copyDir(path.join(ROOT, 'apps/kds/dist'), path.join(RES, 'web/kds'));
copyDir(path.join(ROOT, 'apps/table-order/dist'), path.join(RES, 'web/table-order'));
copyDir(path.join(ROOT, 'apps/owner-app/dist'), path.join(RES, 'web/owner'));
copyDir(path.join(ROOT, 'assets/k-tteok-photos'), path.join(RES, 'media/k-tteok-photos'));
fs.mkdirSync(path.join(RES, 'downloads'), { recursive: true });
if (fs.existsSync(APK_DIR)) {
  // APK 와 버전 목록(apk-versions.json — 태블릿 · 휴대폰 앱 업데이트가 읽는다)을 함께 넣는다
  for (const f of fs.readdirSync(APK_DIR).filter((n) => n.endsWith('.apk') || n === 'apk-versions.json')) fs.copyFileSync(path.join(APK_DIR, f), path.join(RES, 'downloads', f));
}
fs.mkdirSync(path.join(RES, 'tools'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'tools/setup-network.ps1'), path.join(RES, 'tools/setup-network.ps1'));
// USB(ADB) 대량 설치 보조 — resources/tools 에서 실행하면 resources/downloads 의 APK 를 쓴다
fs.copyFileSync(path.join(ROOT, 'tools/install-apk-usb.ps1'), path.join(RES, 'tools/install-apk-usb.ps1'));
const apks = fs.readdirSync(path.join(RES, 'downloads'));
console.log(`[실행 폴더] ${UNPACKED}\n  APK: ${apks.length ? apks.join(', ') : '(없음)'}`);

// 5) Inno Setup: 설치 파일 3종
if (!noInstaller) {
  const iscc = [path.join(process.env.LOCALAPPDATA ?? '', 'Programs/Inno Setup 6/ISCC.exe'), 'C:/Program Files (x86)/Inno Setup 6/ISCC.exe'].find((p) => fs.existsSync(p));
  if (!iscc) throw new Error('Inno Setup 6 (ISCC.exe) 을 찾지 못했습니다.');
  fs.mkdirSync(INSTALLER_OUT, { recursive: true });
  run(`"${iscc}"`, ['/Qp', `/DAppSourceDir="${UNPACKED}"`, `/DAppVersion=${appVersion}`, `/O"${INSTALLER_OUT}"`, `"${path.join(ROOT, 'installer', 'poscraft-lite-setup.iss')}"`]);
  console.log(`[설치 파일] ${INSTALLER_OUT}\n  ${fs.readdirSync(INSTALLER_OUT).join('\n  ')}`);
}
void os;
