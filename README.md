<h1 align="center">POSCraft Lite</h1>

<p align="center">
  <b>월세는 못 깎아 드려도, POS 이용료는 0원으로.</b><br>
  설치 파일 하나로 계산대 · 주방 화면 · 테이블오더 · 사장님앱까지.
</p>

<p align="center">
  <a href="https://github.com/injaechoi76/poscraft-lite/releases/latest"><img alt="최신 버전" src="https://img.shields.io/github/v/release/injaechoi76/poscraft-lite?label=%EC%B5%9C%EC%8B%A0%20%EB%B2%84%EC%A0%84"></a>
  <a href="https://github.com/injaechoi76/poscraft-lite/releases"><img alt="다운로드" src="https://img.shields.io/github/downloads/injaechoi76/poscraft-lite/total?label=%EB%8B%A4%EC%9A%B4%EB%A1%9C%EB%93%9C"></a>
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/github/license/injaechoi76/poscraft-lite"></a>
  <img alt="Windows 10/11 · Android 7+" src="https://img.shields.io/badge/Windows%2010%2F11%20%C2%B7%20Android%207%2B-blue">
</p>

<p align="center">
  <b>한국어</b> · <a href="#english">English</a> · <a href="#bahasa-indonesia">Bahasa Indonesia</a>
</p>

<p align="center">
  <a href="https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe"><b>Windows 설치 파일 받기</b></a>
  &nbsp;·&nbsp;
  <a href="#3-태블릿휴대폰-앱-설치">태블릿 · 휴대폰 앱 설치 방법</a>
  &nbsp;·&nbsp;
  <a href="https://www.injaechoi.me/">개발자 홈페이지</a>
</p>

<p align="center">
  <img src="docs/images/demo.gif" alt="테이블오더에서 주문 → 주방 화면에 바로 뜸 → 계산대 테이블 화면" width="860">
</p>

---

## POSCraft Lite 가 뭔가요?

**작은 식당 · 카페 · 분식집을 위한 무료 POS 한 세트**입니다. 매장 PC 한 대에 설치하면 그 PC 가 매장의 중심이 되고, 같은 공유기(와이파이)에 붙은 태블릿 · 휴대폰 · 다른 PC 가 **알아서 계산대를 찾아 연결**됩니다.

- **월 구독료 없음** — MIT 라이선스 오픈소스입니다. 프로그램 이용료는 0원입니다.
- **인터넷이 끊겨도 영업** — 모든 자료는 매장 PC 안(SQLite)에 있습니다. 클라우드 서버가 없습니다.
- **설정 없이 연결** — 태블릿은 계산대 화면의 QR 을 찍어 설치하고, 켜면 계산대를 스스로 찾습니다. 공유기를 바꿔도 다시 찾아 붙습니다.
- **한국 · 인도네시아 기본 탑재** — 한국 부가세(과세 · 면세), 인도네시아 PBJT · 봉사료 · Rp100 끝전 처리. 화면 언어 5개(한국어 · English · Bahasa Indonesia · 中文 · 日本語).

> 카드 단말기 · VAN 수수료 · 프린터 같은 하드웨어 비용은 따로입니다. "0원"은 프로그램 이용료 이야기입니다.

| 계산대 | 주방 화면 (KDS) | 테이블오더 |
|---|---|---|
| <img src="docs/images/pos.png" width="300" alt="계산대 주문 화면"> | <img src="docs/images/kds.png" width="300" alt="주방 화면"> | <img src="docs/images/table-order.png" width="300" alt="테이블오더 화면"> |

<sub>화면은 설치할 때 고를 수 있는 샘플 매장(떡볶이집)입니다.</sub>

---

## 이런 매장에 맞아요

> 구독료 낼 돈으로 떡볶이 한 판 더.

- 계산대 1~3대, 테이블 수십 개 이하의 **단독 매장**(식당 후불 · 카페/분식 선불 모두)
- 주방 화면 · 픽업 호출 화면 · 테이블 주문 태블릿을 **비싼 월 구독 없이** 쓰고 싶은 곳
- 매장 자료를 **내 PC 에 직접** 두고 싶은 곳

## 이런 매장에는 아직 일러요

- **카드 결제가 POS 와 자동으로 연동돼야 하는 곳** — 카드 결제 연동은 **현재 실제 단말기 · 업체와 시험하지 않았습니다.** 연동에 필요한 입력 항목(VAN사 · PG사 · 단말기 연결 방식 · 가맹점 정보 등)은 관리자 화면에 모두 들어 있고, 시험을 마칠 때까지 "준비 중"으로 잠가 두었습니다. 그동안은 단말기에서 결제하고 승인번호를 계산대에 넣습니다(아래 "지금 되는 것 · 아직 안 되는 것").
- **여러 지점을 한 화면에서 관리해야 하는 프랜차이즈** — POSCraft Lite 는 단독 매장용입니다. 여러 지점 관리는 [**POSCraft 메인 프로젝트**](https://www.poscraft.biz/)를 써 주세요.
- **iPhone · iPad** — 지금 앱은 안드로이드만 있습니다. iPhone · iPad 용은 개발을 계획하고 있습니다.

---

## 들어 있는 것

> 주문은 화면이, 호출은 목소리가. "몇 번 손님이었지?"는 이제 그만.
> 가게 밖에서도 오늘 매출은 내 손 안에. (가게 PC 는 켜 두세요)

| 구성 | 어디서 | 하는 일 |
|---|---|---|
| **계산대** (메인 · 보조) | Windows PC | 후불(테이블) · 선불(호출번호) 주문, 포장, 품목 골라 먼저 결제, 할인 · 반품(권한 · 승인), 시재 · 마감, 영수증 · 주방 전표 출력(ESC/POS), 보조 모니터가 있으면 손님용 화면 자동 표시 |
| **주방 화면 (KDS) 4종** | 안드로이드 태블릿 또는 PC 모니터 | ① 주방(조리 · 완료 · 품절) ② 서빙 ③ 픽업 모니터(호출번호 + 기기 음성으로 호출) ④ 전체 모니터(현황판) |
| **테이블오더** | 안드로이드 태블릿 | 손님이 테이블에서 주문 · 직원 호출 · 포장 표시. 가로 3종 · 세로 2종 배치, 키오스크 잠금 |
| **사장님앱** | 안드로이드 휴대폰 | 오늘 매출, 할인 · 반품 원격 승인, 품절 스위치, 반품 · 주방 지연 알림, 지문 잠금. 매장 밖에서는 **사장님 본인 Cloudflare 무료 계정**의 주소로 접속(선택, 기본 꺼짐) |
| **관리자 웹** | 매장 안 브라우저 | 오늘 현황, 매출 · 마감 · 세무 리포트(엑셀), 매장 설정, 상품 · 옵션, 스테이션 · 프린터, 테이블 배치, 광고(사진 · 동영상), 회원(포인트 · 스탬프, 끄기 가능), 사원 · 근태, 자동 백업(15일 / 30일 보관) |

**설치 구성**: PC 한 대에 모두(1-PC 통합, 권장) 또는 계산대 PC 와 관리자 PC 두 대로 나누기(2-PC). 설치 중에 고릅니다.

---

## 지금 되는 것 · 아직 안 되는 것

> 가짜 승인번호는 없습니다. 되는 것만 된다고 씁니다.

| 항목 | 상태 |
|---|---|
| 주문 · 테이블 · 포장 · 골라서 결제 · 반품 · 마감 | **됨** — 금액은 화면 · 결제창 · 영수증 · 마감 · 리포트가 1원(1루피아)까지 맞도록 자동 시험으로 확인 |
| 카드 · QRIS · 간편결제 (지금) | **수기 입력** — 단말기 · EDC · QRIS 앱에서 결제한 뒤 승인번호를 계산대에 입력. 프로그램이 승인번호를 지어내지 않습니다 |
| 카드 · QRIS · 간편결제 자동 연동 (VAN · PG · 동적 QRIS · 은행 ECR) | **개발 예정** — QRIS 자동 연동은 곧 개발합니다. 입력 항목은 관리자 화면에 모두 있음. 실제 단말기 · 업체 시험 전이라 "준비 중"으로 잠겨 있음 |
| 테이블오더에서 손님이 바로 결제 | **개발 예정** — 지금은 손님이 계산대에서 결제 |
| 태블릿 앱 자동 업데이트 | **됨** — 매장 와이파이 안에서 계산대가 새 버전을 내려줌(인터넷 · 스토어 불필요) |
| 2-PC 분리 설치 | **시험 중** — 시뮬레이터로만 검증, 실제 PC 두 대 현장 시험 전 |
| 사장님앱 매장 밖 접속 | **됨** — 매장 PC 가 켜져 있어야 함 |
| iPhone · iPad 앱 | **개발 계획 중** — 지금은 안드로이드만 |
| 여러 지점 관리 | Lite 범위 밖 — [**POSCraft 메인 프로젝트**](https://www.poscraft.biz/)를 써 주세요 |

---

## 설치

> PC 한 대, 공유기 하나, 사장님 한 분이면 충분합니다.

### 필요한 것

- **매장 PC**: Windows 10 / 11 (64비트)
- **공유기(와이파이)** 하나 — 모든 기기가 같은 공유기에 붙어야 합니다
- (선택) **안드로이드 7.0 이상** 태블릿 · 휴대폰 — 오래된 태블릿(WebView 83)에서도 화면이 깨지지 않게 만들었습니다
- (선택) **영수증 · 주방 프린터** — Windows 에 설치된 프린터 또는 네트워크(IP) 프린터, ESC/POS 방식

### 1. 매장 PC 에 설치

1. [**설치 파일 받기**](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe) (약 150MB · 태블릿 앱 3종이 안에 들어 있습니다)
2. 실행 → **[1-PC 통합]** → 국가(대한민국 / Indonesia) → **[샘플 매장으로 시작]** 그대로 다음
3. 설치가 끝나면 계산대가 켜집니다. 안내에 따라 **기본 PIN 을 바꿔야** 영업을 시작할 수 있습니다

샘플 매장(떡볶이집 메뉴 · 테이블 · 광고)은 등록 방법을 보며 따라 하라고 넣어 두었습니다. 관리자 웹 왼쪽 아래 **[처음 설정 다시 하기]** 에서 샘플을 지우거나, 영업 전에 시험 매출을 비울 수 있습니다.

### 2. "Windows에서 PC를 보호했습니다"가 뜨면

아직 코드 서명 인증서가 없어서 뜨는 경고입니다(무료 오픈소스 서명을 준비하고 있습니다). **[추가 정보] → [실행]** 을 누르면 설치됩니다.

- 받은 파일이 진짜인지 확인하려면: 릴리스 페이지의 `SHA256SUMS.txt` 값과 PowerShell `Get-FileHash .\POSCraft-Lite-Setup.exe` 결과를 비교하세요.
- 설치할 때 관리자 권한을 묻는 것은 매장 공유기 안에서만 열리는 방화벽 규칙(TCP 4110 · 4120, UDP 41234)을 만들기 위해서입니다. 프로그램을 지우면 규칙도 지워집니다.
- Windows 11 의 "스마트 앱 컨트롤"이 켜져 있으면 실행이 막힐 수 있습니다. 이 경우 [자주 묻는 질문](#자주-묻는-질문)을 보세요.

### 3. 태블릿 · 휴대폰 앱 설치

**APK 를 따로 받을 필요가 없습니다.** 계산대 PC 에 이미 들어 있습니다.

- **가장 쉬운 방법**: 태블릿 브라우저로 계산대 화면에 보이는 **설치 QR** 을 찍습니다(`http://<계산대 IP>:4110/install`). 인터넷 · 플레이스토어가 필요 없습니다.
- **여러 대를 한 번에**: 관리자 웹 > 매장 설정 > 서버 · 사장님앱 · 태블릿 > **태블릿 설치**. 같은 공유기의 태블릿에 앱 설치 · 자동 실행 · (선택) 키오스크 잠금까지 해 줍니다. 태블릿의 "무선 디버깅(ADB)"이 켜져 있어야 합니다.
- 앱을 켜면 계산대를 스스로 찾습니다. 그 뒤 업데이트도 계산대에서 자동으로 받습니다.

계산대 없이 APK 만 받고 싶다면:

| 앱 | 받기 |
|---|---|
| 주방 · 서빙 · 픽업 · 전체 화면 (KDS) | [POSCraft-Lite-KDS.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-KDS.apk) |
| 테이블오더 | [POSCraft-Lite-TableOrder.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-TableOrder.apk) |
| 사장님앱 | [POSCraft-Lite-Owner.apk](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Owner.apk) |

APK 서명 인증서 SHA-256: `49:7E:4C:F3:11:52:F7:FD:FF:F3:48:71:27:7A:17:DD:46:DB:BE:D8:F8:80:FA:5A:78:C8:45:97:19:56:1C:FA` (CN=POSCraft Lite, O=IJ Choi)

---

## 자주 묻는 질문

<details>
<summary><b>정말 무료인가요? 나중에 돈 받는 거 아니에요?</b></summary>

MIT 라이선스입니다. 누구나 무료로 쓰고, 고치고, 다시 나눌 수 있습니다. 매장 자료가 오가는 회사 서버가 없어서 받을 이용료도 없습니다. 매장 밖 접속을 켜면 사장님 **본인** Cloudflare 무료 계정을 씁니다(무료 한도 안에서).
</details>

<details>
<summary><b>인터넷이 끊기면요?</b></summary>

인터넷이 나가도, 공유기만 살아 있으면 오늘도 영업 중입니다. 매장 안 공유기만 살아 있으면 주문 · 주방 화면 · 테이블오더 · 결제(수기 입력)가 모두 됩니다. 인터넷은 사장님앱을 매장 밖에서 볼 때만 필요합니다.
</details>

<details>
<summary><b>카드 결제는 어떻게 하나요?</b></summary>

지금은 쓰시던 카드 단말기 · EDC · QRIS 앱으로 결제하고, 승인번호를 계산대 결제창에 넣습니다. 자동 연동에 필요한 입력 항목(VAN사 · PG사 · 단말기 연결 방식 · 가맹점 정보 등)은 관리자 화면에 모두 들어 있지만, 실제 단말기 · 업체와 시험하기 전이라 "준비 중"으로 잠가 두었습니다. QRIS 자동 연동은 곧 개발합니다. 시험을 마친 연동부터 하나씩 엽니다. 시험하지 않은 연동을 "된다"고 열지는 않습니다.
</details>

<details>
<summary><b>매장 자료는 어디에 있고, 백업은요?</b></summary>

매장 PC 의 `%APPDATA%\POSCraft-Lite` 안 SQLite 파일입니다. 관리자 웹에서 백업 폴더(USB · 동기화 폴더 등)를 정하면 자동으로 백업하고, 15일 또는 30일 지난 백업은 스스로 정리합니다.
</details>

<details>
<summary><b>업데이트는 어떻게 하나요?</b></summary>

새 설치 파일을 그대로 실행하면 매장 자료와 역할 설정은 남고 프로그램만 바뀝니다. 태블릿 앱은 계산대가 업데이트된 뒤 스스로 업데이트합니다.
</details>

<details>
<summary><b>Windows 11 에서 실행이 막혀요 (스마트 앱 컨트롤)</b></summary>

서명이 없는 새 프로그램을 막는 Windows 기능입니다. 코드 서명을 준비하고 있습니다. 그전까지는 Windows 보안 > 앱 및 브라우저 컨트롤에서 설정을 확인해야 합니다. 이 설정을 바꾸는 것은 PC 보안에 영향을 주므로, 잘 모르시면 [Discussions](https://github.com/injaechoi76/poscraft-lite/discussions)에 물어봐 주세요.
</details>

<details>
<summary><b>한국 · 인도네시아 말고 다른 나라도 되나요?</b></summary>

지금은 두 나라입니다. 개발자가 `CountryProfile` 모듈을 추가하면 다른 나라의 통화 · 세금 · 언어를 구성할 수 있게 만들어 두었습니다. 기여를 환영합니다.
</details>

---

## 개발자용

### 기술 스택

pnpm 모노레포 · TypeScript · Electron · React · Vite · Tailwind CSS v4 · Fastify + WebSocket · SQLite(better-sqlite3 · Drizzle ORM, WAL) · Capacitor 8 (Android) · Inno Setup 6

```text
apps/       pos(Electron 계산대) · admin · kds · table-order · owner-app(사장님앱)
packages/   core(도메인 · 세금 · 끝전 · 다국어) · db(스키마 · 백업 · 2-PC 동기화) · hub-server(Fastify 허브) · print(ESC/POS) · legacy-webview-css
tools/      build-android.mjs · package-desktop.mjs · simulate-store-day.mjs(매장 하루 시뮬레이터 + 금액 대사) …
docs/       설계 문서 (결제 명세, 2-PC 동기화 등)
```

### 빌드 · 검증

Node 22 이상, corepack(pnpm 10).

```powershell
corepack pnpm install
corepack pnpm run build        # packages → apps 순서로 전체 빌드
corepack pnpm run check        # 타입 검사 + 전체 테스트
corepack pnpm run preview:all  # 임시 DB 로 모든 화면 미리보기
node tools/simulate-store-day.mjs --country=KR --customers=300 --speed=25
```

설치 파일 · APK 만들기:

```powershell
corepack pnpm run build
node tools/build-android.mjs     # APK 3종 (JDK 21 · Android SDK). 배포 키가 없으면 디버그 키로 빌드됩니다
node tools/package-desktop.mjs   # release/POSCraft-Lite-Setup-v<버전>.exe (Inno Setup 6)
```

배포 키 설정 파일은 저장소 밖 `%USERPROFILE%\.poscraft-lite-keys\android-signing.properties` 에 둡니다. 키는 절대 저장소에 넣지 마세요.

### 이렇게 만들었습니다

- **금액은 1단위도 틀리면 안 된다** — 주문 화면 = 결제창 = 영수증 = 마감 = 리포트를 매장 하루 시뮬레이터로 반복 대사합니다(한국 · 인니, 1-PC · 2-PC).
- **가짜는 안 된다** — 실매장 모드에서는 승인번호 · 카드번호를 프로그램이 지어내지 않고, 계산대가 꺼지면 태블릿도 "성공"을 흉내 내지 않습니다.
- **오래된 태블릿도 손님 앞에 선다** — Tailwind v4 CSS 를 Chrome 83 WebView 에 맞게 낮추는 빌드 단계가 있습니다.

### 기여

- 버그 · 설치 문제: [Issues](https://github.com/injaechoi76/poscraft-lite/issues) / 질문: [Discussions](https://github.com/injaechoi76/poscraft-lite/discussions)
- 번역: 화면 문구는 5개 언어(ko · en · id · zh · ja) 사전으로 관리합니다. 어색한 번역 고치기가 가장 반가운 기여입니다.
- 보안 문제는 공개 이슈 대신 [비공개 신고](https://github.com/injaechoi76/poscraft-lite/security/advisories/new)로 알려 주세요.

---

## 만든 사람

**IJ Choi** ([@injaechoi76](https://github.com/injaechoi76)) — 소상공인을 위한 POS 를 만드는 개발자, POSCraft 를 만들고 있습니다.

- 개발자 홈페이지: [https://www.injaechoi.me/](https://www.injaechoi.me/)
- 여러 지점 · 프랜차이즈용: [POSCraft 메인 프로젝트](https://www.poscraft.biz/)

이 프로젝트가 도움이 됐다면 별(Star) 하나, 또는 주변 사장님께 소개 한 번이면 충분합니다.

## 라이선스

- 코드: [MIT License](LICENSE)
- 샘플 매장 메뉴 사진은 **MIT 가 아닙니다.** 사진마다 작성자와 라이선스(Pexels License · CC0 · CC BY · CC BY-SA 등)가 다르며 [assets/k-tteok-photos/PHOTO-CREDITS.md](assets/k-tteok-photos/PHOTO-CREDITS.md)에 적혀 있습니다.
- 다른 회사의 같은 이름 또는 비슷한 이름의 제품과는 관계가 없습니다.

---

<a id="english"></a>

## English

**POSCraft Lite — we can't lower your rent, but your POS can cost nothing.**

_Because the tteokbokki goes out even when the internet doesn't._

A free, MIT-licensed, offline-first POS for small restaurants, cafés and snack bars. Install it on one Windows PC and it becomes the shop's hub; tablets, phones and other PCs on the same Wi-Fi router find it automatically.

- **Register** (Windows): table service (pay later) and counter service (pay first, with call numbers), takeout, split payment by item, refunds, cash drawer and day close, ESC/POS receipts and kitchen tickets.
- **Kitchen display (KDS)**: kitchen, serving, pickup board (reads call numbers aloud with the device's TTS) and an overview screen — on Android tablets or a PC monitor.
- **Table-order tablets** (Android) with kiosk lock, and an **owner app** (Android) for live sales, remote approval of discounts/refunds and sold-out toggles. Remote access goes through the owner's **own** free Cloudflare account; no port forwarding.
- **Country profiles**: South Korea and Indonesia (PBJT, service charge, Rp100 rounding). UI in Korean, English, Indonesian, Chinese and Japanese.
- **Honest status**: card/QRIS payments are **manual entry for now** (pay on your terminal, type the approval number). Every setting needed for automatic terminal/gateway integration is already in the admin screen, but it has not been tested with real terminals or providers yet, so it stays locked as "coming soon" — we don't fake it. QRIS integration is coming soon. Paying directly from the table-order tablet is also coming. The two-PC setup has only been tested in a simulator.
- **Roadmap**: iPhone/iPad apps are planned. Running several branches from one screen is out of scope for Lite — use the [POSCraft main project](https://www.poscraft.biz/).
- **Developer**: [https://www.injaechoi.me/](https://www.injaechoi.me/)

**Download**: [Windows installer](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe) (the three Android apps are bundled inside and served to tablets from the register's `/install` QR page). The installer is not code-signed yet, so Windows SmartScreen will warn you: click **More info → Run anyway**, and check the file against `SHA256SUMS.txt`.

---

<a id="bahasa-indonesia"></a>

## Bahasa Indonesia

**POSCraft Lite — kasir gratis untuk warung, kafe & resto. Jalan tanpa internet, tanpa langganan.**

_Internet mati? Selama Wi-Fi toko nyala, warung tetap buka._

Aplikasi kasir (POS) open source berlisensi MIT. Cukup pasang di satu PC Windows; tablet, HP, dan PC lain yang tersambung ke router Wi-Fi yang sama akan menemukan kasir secara otomatis.

- **Kasir** (Windows): pesanan meja (bayar belakangan) dan bayar di depan dengan nomor panggilan, bungkus/takeaway, bayar sebagian per item, retur, kas & tutup harian, cetak struk dan tiket dapur ESC/POS.
- **Layar dapur (KDS)**: dapur, pelayan, layar pengambilan pesanan (nomor dipanggil dengan suara perangkat) dan layar ringkasan — di tablet Android atau monitor PC.
- **Tablet pesan di meja** (Android) dengan mode kios, dan **aplikasi pemilik** (Android) untuk omzet hari ini, persetujuan diskon/retur dari jauh, dan tombol stok habis. Akses dari luar toko memakai akun Cloudflare gratis **milik pemilik sendiri**.
- **Sudah siap untuk Indonesia**: PBJT, service charge, pembulatan Rp100. Tampilan dalam Bahasa Indonesia, Korea, Inggris, Mandarin, dan Jepang.
- **Jujur soal status**: pembayaran kartu/QRIS **untuk saat ini input manual** (bayar di mesin EDC atau aplikasi QRIS, lalu ketik nomor persetujuan di kasir). Semua isian untuk integrasi otomatis (bank/EDC/PG/QRIS dinamis) sudah ada di layar admin, tetapi belum diuji dengan mesin dan penyedia sungguhan, jadi masih dikunci "segera hadir" — kami tidak memalsukannya. Integrasi QRIS otomatis segera dikembangkan. Pembayaran langsung dari tablet meja juga segera hadir.
- **Rencana**: aplikasi iPhone/iPad sedang direncanakan. Untuk banyak cabang dalam satu layar, gunakan [proyek utama POSCraft](https://www.poscraft.biz/).
- **Pengembang**: [https://www.injaechoi.me/](https://www.injaechoi.me/)

**Unduh**: [Installer Windows](https://github.com/injaechoi76/poscraft-lite/releases/latest/download/POSCraft-Lite-Setup.exe) — tiga aplikasi Android sudah ada di dalamnya; tablet cukup memindai QR di layar kasir. Installer belum ditandatangani (code signing), jadi Windows SmartScreen akan memberi peringatan: klik **Info selengkapnya → Tetap jalankan**, lalu cocokkan file dengan `SHA256SUMS.txt`.
