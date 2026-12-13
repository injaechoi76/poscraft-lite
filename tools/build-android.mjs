// POSCraft Lite — Android APK 3종 만들기 (Capacitor 8): KDS · 테이블오더 · 사장님앱
//
// 순서: (앱 웹 빌드는 미리) → 없으면 `cap add android` → tools/android 원본(네이티브 자동 찾기 · 전체 화면)을 넣음
//       → 매니페스트 · 앱 이름(다국어) 보정 → `cap sync android` → Gradle assembleDebug → APK 를 TEMP/<날짜>-pack/apk 로
//
// 실행:  node tools/build-android.mjs [kds|table-order|owner-app …]   (인자 없으면 3종 모두)
// 필요:  JDK 21 (JAVA_HOME), Android SDK (%LOCALAPPDATA%\Android\Sdk)
// 서명:  배포용 키 설정 파일이 있으면 그 키로 release 빌드, 없으면 디버그 키(시험용)로 debug 빌드.
//        설정 파일: 환경 변수 POS_LITE_ANDROID_SIGNING, 없으면 %USERPROFILE%\.poscraft-lite-keys\android-signing.properties
//        (storeFile · storePassword · keyAlias · keyPassword). 키와 비밀번호는 저장소에 넣지 않는다.
//        주의: 디버그 키로 깐 앱 위에는 배포용 키 앱을 덮어 설치할 수 없다(서명이 달라 지우고 다시 설치해야 한다).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const now = new Date();
const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
const APK_OUT = path.join(ROOT, 'TEMP', `${stamp}-pack`, 'apk');
const SDK = process.env.ANDROID_HOME ?? path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk');
const SIGNING_PROPS = process.env.POS_LITE_ANDROID_SIGNING ?? path.join(os.homedir(), '.poscraft-lite-keys', 'android-signing.properties');
const RELEASE = fs.existsSync(SIGNING_PROPS);
// 앱 업데이트용 버전 번호: 빌드할 때마다 커진다 (2025-01-01 UTC 이후 분 — 안드로이드 최대 2,100,000,000 안에서 수천 년)
const VERSION_CODE = Math.floor((Date.now() - Date.UTC(2025, 0, 1)) / 60000);
const ROOT_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? '0.1.0';
const VERSION_NAME = `${ROOT_VERSION}+${stamp}.${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
const VERSIONS_FILE = path.join(APK_OUT, 'apk-versions.json');
console.log(RELEASE ? `[APK] 배포용 키로 서명합니다 (${SIGNING_PROPS})` : '[APK] 배포용 키 설정이 없어 디버그 키(시험용)로 서명합니다');

const APPS = {
  kds: {
    kiosk: true,
    // 주방 · 서빙 · 픽업 · 전체 모니터는 가로 화면만 있다
    landscape: true,
    apk: 'POSCraft-Lite-KDS.apk',
    names: { en: 'POSCraft KDS', ko: 'POSCraft KDS', id: 'POSCraft KDS', zh: 'POSCraft KDS', ja: 'POSCraft KDS' },
  },
  'table-order': {
    kiosk: true,
    apk: 'POSCraft-Lite-TableOrder.apk',
    names: { en: 'POSCraft Table Order', ko: 'POSCraft 테이블오더', id: 'POSCraft Pesan Meja', zh: 'POSCraft 桌边点餐', ja: 'POSCraft テーブルオーダー' },
  },
  'owner-app': {
    kiosk: false,
    // 사장님앱만: 지문 잠금 + 승인 요청 알림(백그라운드 연결) — tools/android/owner
    owner: true,
    apk: 'POSCraft-Lite-Owner.apk',
    names: { en: 'POSCraft Owner', ko: 'POSCraft 사장님', id: 'POSCraft Pemilik', zh: 'POSCraft 店主', ja: 'POSCraft オーナー' },
  },
};
const wanted = process.argv.slice(2).filter((a) => a in APPS);
const targets = wanted.length > 0 ? wanted : Object.keys(APPS);

const run = (cmd, args, cwd) => {
  console.log(`> (${path.relative(ROOT, cwd) || '.'}) ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: true, env: { ...process.env, ANDROID_HOME: SDK, ANDROID_SDK_ROOT: SDK } });
};
const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, "\\'");

fs.mkdirSync(APK_OUT, { recursive: true });
for (const name of targets) {
  const cfg = APPS[name];
  const appDir = path.join(ROOT, 'apps', name);
  if (!fs.existsSync(path.join(appDir, 'dist', 'index.html'))) throw new Error(`${name}: 웹 빌드가 없습니다 — corepack pnpm --filter ./apps/${name} run build`);
  const capCfg = JSON.parse(fs.readFileSync(path.join(appDir, 'capacitor.config.json'), 'utf8'));
  const pkg = capCfg.appId;
  const androidDir = path.join(appDir, 'android');
  if (!fs.existsSync(androidDir)) run('corepack', ['pnpm', 'exec', 'cap', 'add', 'android'], appDir);

  // 1) 네이티브 원본: 매장 허브 자동 찾기 + 시작 화면(전체 화면 · 꺼짐 방지)
  const javaDir = path.join(androidDir, 'app', 'src', 'main', 'java', ...pkg.split('.'));
  fs.mkdirSync(javaDir, { recursive: true });
  const javaFiles = [['PosCraftNativePlugin.java', ''], ['MainActivity.java', ''], ['UpdateRelaunchReceiver.java', '']];
  if (cfg.owner) javaFiles.push(['PosCraftOwnerPlugin.java', 'owner'], ['OwnerCredentialVault.java', 'owner'], ['OwnerWatchService.java', 'owner'], ['RemoteBridge.java', 'owner']);
  // 매장에 세워 두는 기기(KDS · 테이블오더): 키오스크 잠금(기기 소유자 · 앱 고정)
  if (cfg.kiosk) javaFiles.push(['PosCraftKioskPlugin.java', 'kiosk'], ['KioskAdminReceiver.java', 'kiosk']);
  for (const [file, sub] of javaFiles) {
    const src = fs
      .readFileSync(path.join(ROOT, 'tools', 'android', sub, file), 'utf8')
      .replace(/__PACKAGE__/g, pkg)
      .replace(/__KIOSK__/g, String(cfg.kiosk))
      .replace(/__EXTRA_PLUGINS__/g, cfg.owner ? 'registerPlugin(PosCraftOwnerPlugin.class);' : cfg.kiosk ? 'registerPlugin(PosCraftKioskPlugin.class);' : '')
      // 키오스크 앱: 켜지거나 돌아올 때마다 (기기 소유자이고 잠금을 원하면) 다시 잠근다
      .replace(/__ON_RESUME__/g, cfg.kiosk ? 'PosCraftKioskPlugin.ensureLocked(this);' : '')
      // 사장님앱: 매장 외부 주소(workers.dev) 화면에도 앱 기능을 붙인다
      .replace(/__AFTER_CREATE__/g, cfg.owner ? 'RemoteBridge.install(getBridge());' : '');
    fs.writeFileSync(path.join(javaDir, file), src);
  }

  // 2) 매니페스트: 평문 HTTP(매장 허브) 허용 · 사장님앱은 알림 · 지문 · 백그라운드 연결 서비스
  const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  if (!manifest.includes('android:usesCleartextTraffic')) {
    manifest = manifest.replace('<application\n', '<application\n        android:usesCleartextTraffic="true"\n');
  }
  if (cfg.owner && !manifest.includes('OwnerWatchService')) {
    const perms = ['POST_NOTIFICATIONS', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_REMOTE_MESSAGING', 'USE_BIOMETRIC', 'CAMERA']
      .map((p) => `    <uses-permission android:name="android.permission.${p}" />\n`)
      .join('');
    manifest = manifest.replace('</manifest>', `${perms}</manifest>`);
    manifest = manifest.replace(
      '</application>',
      '        <service android:name=".OwnerWatchService" android:exported="false" android:foregroundServiceType="remoteMessaging" />\n    </application>',
    );
  }
  // 사장님앱: 로그인 화면의 [QR 찍기] (관리자 웹 등록 QR) — 예전에 만든 매니페스트에도 넣는다
  if (cfg.owner && !manifest.includes('android.permission.CAMERA')) {
    manifest = manifest.replace('</manifest>', '    <uses-permission android:name="android.permission.CAMERA" />\n</manifest>');
  }
  // 사장님앱: 등록 링크(https://<매장>.<계정>.workers.dev/p/<코드>)를 받는다. workers.dev 는 소유 확인(assetlinks)을 받을 수 없어
  // 카메라가 바로 앱을 열지는 않지만, 등록 화면이 이 앱을 지정한 intent 링크로 넘기면 여기로 들어온다.
  if (cfg.owner && !manifest.includes('android:pathPrefix="/p/"')) {
    manifest = manifest.replace(
      /(<category android:name="android\.intent\.category\.LAUNCHER" \/>\s*<\/intent-filter>)/,
      '$1\n\n            <intent-filter>\n                <action android:name="android.intent.action.VIEW" />\n                <category android:name="android.intent.category.DEFAULT" />\n                <category android:name="android.intent.category.BROWSABLE" />\n                <data android:scheme="https" android:host="*.workers.dev" android:pathPrefix="/p/" />\n            </intent-filter>',
    );
  }
  // 매장에 세워 두는 기기(KDS · 테이블오더): 홈(런처) 앱 후보로 등록한다 — 태블릿을 켜면 이 앱이 바로 뜬다.
  // 안드로이드 10 이상은 부팅 직후 앱이 스스로 화면을 띄우는 것을 막으므로 홈 앱으로 두는 것이 가장 확실하다(원본 POS 와 같은 방식).
  // 기본 홈으로 고르는 것은 기기에서 한 번(홈 버튼 → 이 앱 → "항상") 또는 adb `cmd package set-home-activity <패키지>/.HomeAlias`.
  // 되돌리기: 안드로이드 설정 > 앱 > 기본 앱 > 홈 앱.
  if (cfg.kiosk && !manifest.includes('.HomeAlias')) {
    manifest = manifest.replace(
      /(android:name="\.MainActivity"[\s\S]*?<\/activity>)/,
      '$1\n\n        <activity-alias\n            android:name=".HomeAlias"\n            android:targetActivity=".MainActivity"\n            android:exported="true">\n            <intent-filter>\n                <action android:name="android.intent.action.MAIN" />\n                <category android:name="android.intent.category.HOME" />\n                <category android:name="android.intent.category.DEFAULT" />\n            </intent-filter>\n        </activity-alias>',
    );
  }
  // KDS 는 가로 화면으로 고정한다 (2026-12-01 사용자 결정). 테이블오더는 세로 배치(P1 · P2)도 있어 매니페스트에서 고정하지 않고,
  // 앱이 관리자 웹의 방향 설정(가로 · 세로 · 자동)대로 스스로 정한다(PosCraftNative.setOrientation). 사장님앱(휴대폰)은 고정하지 않는다.
  // 센서 부하(자동 회전이 켜진 rk3566 태블릿)는 방향 고정이 아니라 태블릿 설치 때 자동 회전을 꺼서 없앤다(tablet-setup.ts).
  const fixedLandscape = '\n            android:screenOrientation="landscape"';
  if (cfg.landscape && !manifest.includes('android:screenOrientation')) {
    manifest = manifest.replace('android:name=".MainActivity"', `android:name=".MainActivity"${fixedLandscape}`);
  }
  if (!cfg.landscape) manifest = manifest.replace(fixedLandscape, '');
  // 키오스크 앱: 기기 관리자 수신기 (adb shell dpm set-device-owner <패키지>/.KioskAdminReceiver)
  if (cfg.kiosk) {
    const xmlDir = path.join(androidDir, 'app', 'src', 'main', 'res', 'xml');
    fs.mkdirSync(xmlDir, { recursive: true });
    fs.writeFileSync(
      path.join(xmlDir, 'poscraft_device_admin.xml'),
      `<?xml version="1.0" encoding="utf-8"?>
<!-- 키오스크(기기 소유자)용 최소 정책 — 앱 고정 · 사용자 제한은 기기 소유자 권한으로 한다 -->
<device-admin xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-policies>
        <force-lock />
    </uses-policies>
</device-admin>
`,
    );
    if (!manifest.includes('.KioskAdminReceiver')) {
      manifest = manifest.replace(
        '</application>',
        `        <receiver
            android:name=".KioskAdminReceiver"
            android:exported="true"
            android:permission="android.permission.BIND_DEVICE_ADMIN">
            <meta-data
                android:name="android.app.device_admin"
                android:resource="@xml/poscraft_device_admin" />
            <intent-filter>
                <action android:name="android.app.action.DEVICE_ADMIN_ENABLED" />
            </intent-filter>
        </receiver>
    </application>`,
      );
    }
  }
  // 사장님앱: 매장주 본인 도메인용 전용 링크 형식(poscraftlite-owner)은 없앴다(내 도메인 기능 없앰, 2026-12-02) — 예전에 만든 매니페스트에서 걷어낸다
  manifest = manifest.replace(
    /\n\s*<intent-filter>\s*<action android:name="android\.intent\.action\.VIEW" \/>\s*<category android:name="android\.intent\.category\.DEFAULT" \/>\s*<category android:name="android\.intent\.category\.BROWSABLE" \/>\s*<data android:scheme="poscraftlite-owner" \/>\s*<\/intent-filter>/,
    '',
  );
  // 안드로이드 11+ 는 앱이 볼 수 있는 다른 앱을 적어야 한다 — 음성 엔진(TTS)을 붙이려면 TTS_SERVICE 를 적는다(픽업 호출 안내 음성)
  if (!manifest.includes('android.intent.action.TTS_SERVICE')) {
    manifest = manifest.replace(
      '</manifest>',
      [
        '    <queries>',
        '        <intent>',
        '            <action android:name="android.intent.action.TTS_SERVICE" />',
        '        </intent>',
        '    </queries>',
        '</manifest>',
      ].join('\n'),
    );
  }
  fs.writeFileSync(manifestPath, manifest);

  // 사장님앱 라이브러리: 지문(androidx.biometric) · 실시간 연결(OkHttp) · 외부 화면 앱 기능(androidx.webkit) — 모두 Apache-2.0
  if (cfg.owner) {
    const gradlePath = path.join(androidDir, 'app', 'build.gradle');
    let gradle = fs.readFileSync(gradlePath, 'utf8');
    const libs = [
      'androidx.biometric:biometric:1.1.0',
      'com.squareup.okhttp3:okhttp:4.12.0',
      // 버전은 Capacitor 가 쓰는 것과 같게 (variables.gradle)
      'androidx.webkit:webkit:$androidxWebkitVersion',
    ].filter((lib) => !gradle.includes(lib.split(':').slice(0, 2).join(':')));
    if (libs.length > 0) {
      gradle = gradle.replace(/dependencies \{\n/, `dependencies {\n${libs.map((lib) => `    implementation "${lib}"\n`).join('')}`);
      fs.writeFileSync(gradlePath, gradle);
    }
  }

  // 2-1) 배포용 서명: Gradle 이 키 설정 파일을 직접 읽는다 (build.gradle 에는 경로도 비밀번호도 넣지 않는다 — 환경 변수 POS_LITE_ANDROID_SIGNING 또는 사용자 홈 폴더에서 찾는다)
  if (RELEASE) {
    const gradlePath = path.join(androidDir, 'app', 'build.gradle');
    let gradle = fs.readFileSync(gradlePath, 'utf8');
    if (!gradle.includes('posLiteSigning')) {
      gradle = gradle.replace(
        /android \{\n/,
        `android {\n    // POSCraft Lite 배포용 서명 (tools/build-android.mjs 가 넣는다)\n    def posLiteSigning = new Properties()\n    def posLiteSigningFile = file(System.getenv("POS_LITE_ANDROID_SIGNING") ?: "\${System.getProperty("user.home")}/.poscraft-lite-keys/android-signing.properties")\n    if (posLiteSigningFile.exists()) { posLiteSigningFile.withInputStream { posLiteSigning.load(it) } }\n    signingConfigs {\n        posLiteRelease {\n            storeFile posLiteSigning['storeFile'] ? file(posLiteSigning['storeFile']) : null\n            storePassword posLiteSigning['storePassword']\n            keyAlias posLiteSigning['keyAlias']\n            keyPassword posLiteSigning['keyPassword']\n        }\n    }\n`,
      );
      gradle = gradle.replace(/buildTypes \{\n\s*release \{\n/, (m) => `${m}            signingConfig signingConfigs.posLiteRelease\n`);
      fs.writeFileSync(gradlePath, gradle);
    }
  }

  // 3) 앱 이름: 기기 언어에 맞춰 (기본값은 영어)
  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  const stringsXml = (label) =>
    `<?xml version='1.0' encoding='utf-8'?>\n<resources>\n    <string name="app_name">${xmlEscape(label)}</string>\n    <string name="title_activity_main">${xmlEscape(label)}</string>\n    <string name="package_name">${pkg}</string>\n    <string name="custom_url_scheme">${pkg}</string>\n</resources>\n`;
  fs.writeFileSync(path.join(resDir, 'values', 'strings.xml'), stringsXml(cfg.names.en));
  for (const [lang, folder] of [['ko', 'values-ko'], ['id', 'values-in'], ['zh', 'values-zh'], ['ja', 'values-ja']]) {
    fs.mkdirSync(path.join(resDir, folder), { recursive: true });
    fs.writeFileSync(path.join(resDir, folder, 'strings.xml'), stringsXml(cfg.names[lang]));
  }

  // 3-1) 앱 업데이트: 버전 번호를 올리고, 계산대에서 받은 새 APK 를 설치할 권한(기기 소유자가 아니면 사용자 확인)
  {
    const gradlePath = path.join(androidDir, 'app', 'build.gradle');
    let gradle = fs.readFileSync(gradlePath, 'utf8');
    gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${VERSION_CODE}`).replace(/versionName\s+"[^"]*"/, `versionName "${VERSION_NAME}"`);
    fs.writeFileSync(gradlePath, gradle);
    let mf = fs.readFileSync(manifestPath, 'utf8');
    if (!mf.includes('REQUEST_INSTALL_PACKAGES')) {
      mf = mf.replace('</manifest>', '    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n</manifest>');
    }
    // 업데이트가 끝나면 앱을 다시 켠다 (MY_PACKAGE_REPLACED 는 시스템만 보내는 보호된 방송이다)
    if (!mf.includes('UpdateRelaunchReceiver')) {
      mf = mf.replace(
        '</application>',
        '        <receiver android:name=".UpdateRelaunchReceiver" android:exported="true">\n            <intent-filter>\n                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />\n            </intent-filter>\n        </receiver>\n    </application>',
      );
    }
    fs.writeFileSync(manifestPath, mf);
  }

  // 4) SDK 위치 · 웹 파일 복사 · 빌드
  if (cfg.owner) fs.writeFileSync(manifestPath, fs.readFileSync(manifestPath,'utf8').replace('android:allowBackup="true"','android:allowBackup="false"'));
  fs.writeFileSync(path.join(androidDir, 'local.properties'), `sdk.dir=${SDK.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}\n`);
  run('corepack', ['pnpm', 'exec', 'cap', 'sync', 'android'], appDir);
  run(`"${path.join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')}"`, [RELEASE ? 'assembleRelease' : 'assembleDebug', '--no-daemon', '-q'], androidDir);
  const built = RELEASE
    ? path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk')
    : path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  fs.copyFileSync(built, path.join(APK_OUT, cfg.apk));
  console.log(`[APK] ${name} → ${path.join(APK_OUT, cfg.apk)} (${(fs.statSync(built).size / 1024 / 1024).toFixed(1)} MB)`);
  // 계산대가 태블릿 · 휴대폰에 알려 줄 최신 버전 (허브 GET /api/apk/latest 가 이 파일을 읽는다)
  const versions = fs.existsSync(VERSIONS_FILE) ? JSON.parse(fs.readFileSync(VERSIONS_FILE, 'utf8')) : {};
  const bytes = fs.readFileSync(built);
  versions[cfg.apk] = {
    packageName: pkg,
    versionCode: VERSION_CODE,
    versionName: VERSION_NAME,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(VERSIONS_FILE, JSON.stringify(versions, null, 2));
}
