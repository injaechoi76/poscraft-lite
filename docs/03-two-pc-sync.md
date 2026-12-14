# 2-PC 분리 동기화 설계 (메인 계산대 ↔ 관리자+DB)

작성 2026-11-29 · 갱신 2026-12-11 · 상태: 확정 v1.3 (v1.2 관리자 PC 허브는 기기를 받지 않음 · v1.3 매장 밖 관리자 PC 는 VPN 만, 공인 IP 거절, 메인 주소 바꾸기)

## 1. 목표

- 2-PC 분리 설치에서는 **메인 계산대 PC**(`MAIN_POS_ONLY`, 포트 4110)와 **관리자+DB PC**(`ADMIN_DB_ONLY`, 포트 4120)가 각자 SQLite를 갖고 LAN으로 맞춘다.
- 어느 한쪽이 꺼져 있어도 다른 쪽은 멈추지 않는다. 다시 켜지면 밀린 것을 빠짐없이 이어 보낸다.
- 1-PC 올인원(`ALL_IN_ONE`)은 이 기능을 쓰지 않는다(아무것도 바뀌지 않음).

## 2. 원본 분담 (사용자 결정)

| 원본 | 테이블 |
|---|---|
| **관리자 PC** | `store_settings` · `categories` · `option_groups` · `products` · `dining_tables` · `printers` · `print_templates` · `kitchen_stations` · `roles` · `employees` |
| **메인 계산대** | `order_tickets` · `order_lines` · `sale_receipts` · `payments` · `refund_records` · `kds_tickets` · `members` · `member_point_logs` · `attendance_logs` · `business_days` · `cash_io_logs` |
| **양쪽 (합치기)** | `audit_logs` (ID가 겹치지 않으므로 서로 없는 것만 더한다) |
| **각 PC 따로 (보내지 않음)** | `connected_devices` · `admin_web_accounts` · `external_*` · `sync_*` · `sync_outbox` |

관리자 PC 원본 테이블 안에 섞여 있는 **운영 값**은 메인이 원본이다(열 단위).

- `products.sold_out_yn` · `sold_out_info_json`: 품절은 계산대·KDS·사장님앱에서 언제나 켜고 끈다.
- `option_groups.items_json` 안의 각 항목 `soldOutYn`: 항목 ID별로 합친다. 메인 쪽 품절 표시와 관리자 PC 쪽 항목 내용을 함께 살린다.
- `employees.pin_hash`: 메인 PC에서 PIN을 바꿀 수 있다(기본 PIN 변경 규칙). 그래서 새 열 `pin_changed_at`로 **나중에 바꾼 쪽**이 이긴다.
- `store_settings.remote_viewer_url`: 사장님앱 목표 매출 등 사장님앱 설정이다.
- 각 PC 따로: `store_settings.config_version` · `updated_at` · `backup_dir`, `employees.last_login_at` · `ui_lang`.
- `store_settings.payment_config_json` 안의 `hubUid`(이 허브의 식별값)와 `customNet`(이 PC의 네트워크 구성)도 각 PC 것을 남긴다. 나머지 결제 설정은 관리자 PC가 원본이다.
  - `hubUid`까지 따라가면 태블릿·KDS가 관리자 PC를 메인 계산대로 착각할 수 있다.
- 백업 폴더(`backup_dir`)는 PC마다 다르다. 연결된 메인에서도 자기 백업 폴더는 바꿀 수 있다(쓰기 막기 대상이 아님).
- 네트워크 구성(`customNet`)은 `PUT /api/store/network-config`로 따로 저장한다. 변경 기록을 남기지 않고 쓰기 막기도 받지 않으므로 연결된 메인에서도 바꿀 수 있다(관리자 웹 > 설정 > 네트워크 카드의 [이 PC 네트워크 구성만 저장]).

## 3. 연결된 동안의 쓰기 규칙 (사용자 결정: 메인은 읽기 전용 + 연결 해제)

- **메인 PC**: 관리자 PC 원본(운영 값 열 제외)에 쓰려 하면 DB 트리거가 막는다. 허브는 409 `SYNC_READONLY_MAIN`("관리자 PC에서 수정하세요")을 돌려준다.
  - 관리자 PC가 고장 나면 메인 PC에서 점주 PIN으로 **연결 해제**를 한다. 그러면 트리거를 지우고 1-PC처럼 쓴다.
- **관리자 PC**: 메인 원본에 쓰려 하면 트리거가 막는다(409 `SYNC_READONLY_ADMIN`).
  - 관리자 웹이 메인 원본을 바꾸는 요청(회원 등록·조정·탈퇴, 품절 토글, 근태 타각)은 **메인으로 넘겨서** 처리한다. 메인이 꺼져 있으면 503 `SYNC_MAIN_OFFLINE`.
    - 넘길 때마다 고유 번호(`x-poscraft-forward-id`)를 붙인다. 응답이 안 오면 같은 번호로 최대 3번 보내고, 메인은 같은 번호면 처음 결과를 돌려준다(10분 기억). 그래서 회원 포인트 조정 같은 일이 두 번 들어가지 않는다.
    - 끝까지 응답을 못 받았고 그중 시간 초과가 있었으면 504 `SYNC_FORWARD_UNCERTAIN`("처리됐는지 확인 후 다시")로 알린다. 연결 자체가 안 되면 503 `SYNC_MAIN_OFFLINE`.
  - 관리자 PC의 상품 저장(`POST /api/catalog/products`)에 품절 값이 있으면, 상품 내용만 이 PC에 저장한다. 품절이 바뀌었으면 밀린 변경을 먼저 보낸 뒤(새 상품도 메인이 알게) 메인의 품절 경로로 넘긴다.
  - 외부 접속(사장님앱 중계) 설정은 메인 PC에서만 한다(409 `SYNC_MAIN_PC_ONLY`).

## 4. 방식

### 4.1 변경 기록 (DB 트리거)

- 연결되면 그 PC의 SQLite에 트리거를 설치한다.
- 자기가 원본인 테이블·열의 INSERT · UPDATE · DELETE는 `sync_changes(seq, tbl, pk, op)`에 적힌다.
- 동기화로 받아 쓰는 동안(`sync_state.applying = 1`)에는 기록도, 막기도 하지 않는다. 메아리와 거절을 막기 위해서다.
- 코드의 쓰기 경로가 몇 개든 모두 잡힌다. 받는 쪽은 그 행의 **지금 내용**을 받아 덮어쓴다(같은 것을 두 번 받아도 결과가 같다).

### 4.2 주고받기 (관리자 PC가 연결을 건다)

- 관리자 PC가 메인 계산대를 찾는다. 태블릿과 같은 방법으로 UDP 41234 비콘을 쓴다. 찾은 뒤에는 `hubUid`로 같은 매장인지 확인한다.
- 2.5초마다 아래 일을 한다.
  1. **보내기**: 관리자 PC의 `sync_changes`를 메인 `POST /api/sync/push`로 보낸다. 메인은 받은 마지막 순번을 기억해 같은 건을 두 번 반영하지 않는다. 응답을 받으면 관리자 PC가 보낸 기록을 지운다.
  2. **받기**: 메인 `GET /api/sync/changes?after=<커서>`로 받아 반영하고 커서를 옮긴다. 메인은 커서 이전 기록을 지운다.
- 메인은 관리자 PC 변경을 반영한 뒤 `config_version`을 올리고 기기들에 알린다. 태블릿·KDS가 새 메뉴·설정을 다시 읽는다.
- 메인 쪽 요청은 모두 **동기화 열쇠**(Bearer)가 필요하다. 메인은 열쇠의 해시만 저장한다.

### 4.3 페어링 (사용자 결정: 자동 찾기 + 점주 PIN 1회)

1. 관리자 PC의 관리자 웹 > 설정 > 2-PC 연결에서 [메인 계산대 찾기]를 누른다. 같은 공유기에서 찾은 계산대 목록이 나온다.
2. 계산대를 고르고 점주(또는 [설정] 메뉴 권한이 있는 사원) PIN을 넣는다. 메인 `POST /api/sync/pair`가 열쇠를 발급한다.
3. 관리자 PC는 메인 `GET /api/sync/snapshot`으로 전체 자료를 받는다. 기존 관리자 PC DB는 먼저 백업 폴더에 백업한다. 그 뒤 동기화 대상 테이블을 메인 내용으로 바꾼다. 커서는 스냅샷 시점의 순번이다.
4. 이미 연결된 메인에 새 관리자 PC가 페어링하면 열쇠가 바뀐다. 옛 관리자 PC는 더 이상 받지 못한다.

## 5. 화면

- 관리자 웹 설정에 **2-PC 연결** 카드를 둔다.
  - 관리자 PC: 찾기 · PIN · 연결 · 상태(연결됨/끊김, 메인 주소, 마지막 받기/보내기, 보낼 대기 건수) · 메인 주소 바꾸기 · 연결 해제. [메인 계산대 주소] 칸 근처에 "같은 공유기는 자동으로 찾음 · 매장 밖은 VPN 주소(100.x.x.x) 입력" 안내.
  - 메인 PC: 관리자 PC 마지막 연결 · 관리자 PC가 아직 받지 않은 건수 · 연결 해제(점주 PIN, 메인 PC에서만).
- 메인 PC의 관리자 웹 상단 안내: "관리자 PC와 연결됨 — 설정·메뉴·사원·테이블은 관리자 PC에서 수정합니다."
- 관리자 PC가 메인과 끊겼을 때 상단 안내: "메인 계산대와 연결이 끊겼습니다 — 매출 자료는 hh:mm 기준입니다."
- 관리자 PC 에는 "공유기 교체" 안내(`network-state.json`, 24시간 띠)를 띄우지 않는다 — 태블릿을 다시 붙이는 순서 안내라 맞지 않고, 노트북이면 집 · 매장을 오갈 때마다 뜬다.

## 5-1. 설치본

- 메인 설치 파일에서 고른 역할(`device-role.json`)이 허브의 `installRole`로 넘어간다(`apps/pos/src/main/index.ts`).
- 관리자+DB PC 설치본은 계산대 화면 대신 그 PC 허브의 관리자 화면(`/admin/`)을 띄운다. UDP 비콘은 내지 않는다.
- 관리자+DB PC 허브는 관리자 웹 전용이다. 모든 기기(계산대 · KDS · 테이블오더 · 사장님앱)는 메인 계산대에만 붙는다. 연결 전·해제 뒤에도 기기 화면(`/pos` · `/kds` · `/table-order` · `/owner` · `/install` · `/downloads`)과 기기용 API(주문 · 결제 · 주방 · 테이블오더 · 승인 · 계산대/사장님앱 로그인 · 시재 · 개점/마감 등)는 409 `ADMIN_PC_NO_DEVICES`로 거절한다(`ADMIN_PC_DEVICE_ONLY_PATHS`, 시험 `admin-pc-devices.test.ts`).
- 개발용 허브: `POS_LITE_ROLE=MAIN_POS_ONLY|ADMIN_DB_ONLY node tools/start-store-hub.mjs`.
- 시뮬레이터: `node tools/simulate-store-day.mjs --two-pc`. 메인은 `--port`, 관리자 PC는 `--port + 1`이다. 관리자 웹 요청은 관리자 PC로 보내고, 끝에 두 PC를 대사한다.

## 6. 검증

- 통합 테스트(`packages/hub-server/test/two-pc-sync.test.ts`): 허브 두 개(메모리 DB)로 아래를 확인한다.
  - 페어링, 스냅샷, 양방향 반영
  - 열 단위 운영 값과 PIN 나중 것 우선
  - 쓰기 막기, 넘겨 처리하기
  - 한쪽이 꺼졌다 켜졌을 때 이어 보내기, 연결 해제
  - 금액 1단위 대사: 메인 리포트 = 관리자 PC 리포트
- 이 PC 실연: 4110(`MAIN_POS_ONLY`) + 4120(`ADMIN_DB_ONLY`), TEMP DB 두 개.

## 7. 매장 밖 관리자 PC (VPN) — 2026-12-11 사용자 결정 "추천안대로"

### 7.1 지원 범위

- 2-PC 는 기본으로 **같은 공유기** 안에서 쓴다(자동 찾기 = UDP 41234 브로드캐스트, 방화벽 = 같은 대역(LocalSubnet)만).
- 관리자+DB PC 를 매장 밖(집 · 사무실)에 둘 때는 **VPN(Tailscale 등, `100.64.0.0/10`)만** 지원한다. VPN 주소는 잘 바뀌지 않고, 통신은 VPN 이 암호화한다 — 🔒 "LAN 구간 암호화(평문 HTTP)는 하지 않음" 결정의 전제("매장 하나의 로컬 네트워크")가 그대로 유지된다.
- **공유기 포트포워딩(공인 IP)은 지원하지 않고 프로그램이 막는다.** 이유:
  - 로그인 없이 쓰는 기기용 기능(주문 넣기 · 주방 화면 · 조리 상태 · 품절 · 직원 호출 · 기기 신호 · 태블릿 관리자 PIN 확인값)과 `/ws` 방송(주문 · 결제 · 반품 · 승인 요청 내용)이 인터넷에 열린다. KDS · 테이블오더가 쓰므로 LAN 전제로 일부러 열어 둔 것이다.
  - 동기화 열쇠 · 관리자 비밀번호 · PIN 이 평문 HTTP 로 인터넷을 지나간다.
  - 매장 공인 IP 가 바뀌면 끊기고, 자동 찾기 · 다시 찾기가 되지 않는다.
- 매장 밖에서 매출 · 상태를 보는 길은 지금처럼 사장님앱(Cloudflare 중계)이다.

### 7.2 순서

1. 메인 계산대 PC 와 관리자 PC 에 VPN(Tailscale 등)을 설치하고 같은 VPN 에 로그인한다.
2. 메인 계산대 PC 에서 시작 메뉴 → POSCraft Lite → **매장 밖 관리자 PC 허용(VPN)** 을 한 번 실행한다(바로가기 이름은 매장 국가를 따른다 — KR 이 이름, ID **Izinkan PC admin di luar toko (VPN)**, 그 밖 영어 · 설치기 `ShortcutName`. 2-PC 메인 설치에만 있는 바로가기 — 1-PC 통합 PC 에는 관리자 PC 가 붙지 못한다, 스스로 관리자 권한으로 다시 켜짐). `tools/setup-network.ps1 -AllowVpn -Apply` 가 방화벽 규칙 `POSCraft Lite Hub TCP VPN`(인바운드 TCP 4110, 원격 주소 `100.64.0.0/10`)을 만든다. 끄기는 `-RemoveVpn -Apply`, 프로그램을 지우면 규칙도 지운다.
   - 기본 규칙(LocalSubnet)만으로는 안 된다 — Tailscale 어댑터가 `/32` 라 상대 VPN 주소가 "같은 대역"에 들지 않는다(이 PC 에서 본 것, 다른 VPN 설정은 다를 수 있다).
3. 관리자 PC 의 관리자 웹 > 설정 > 2-PC 연결에서 [메인 계산대 주소]에 메인 PC 의 VPN 주소(`100.x.x.x`, 포트를 빼면 4110)를 넣고 점주 PIN 으로 연결한다. VPN 너머의 메인 계산대는 [메인 계산대 찾기]로는 찾을 수 없다.
4. 이미 매장 안에서 연결해 둔 관리자 PC 를 VPN 으로 옮길 때는 [메인 주소 바꾸기]를 쓴다(7.4).

### 7.3 공인 IP 요청 거절 (`packages/hub-server/src/network-guard.ts`)

- 허브(메인 · 관리자+DB · 통합 역할 모두)의 첫 `onRequest` 훅이 요청 출발지(`req.ip`, `::ffff:` 를 벗긴 뒤)가 아래가 아니면 403 `PUBLIC_NETWORK_BLOCKED`("매장 밖에서는 VPN 으로 연결하세요", 5개 언어)로 거절하고 로그 한 줄을 남긴다(같은 주소는 10분에 한 번).
  - loopback `127.0.0.0/8` · `::1`, 사설 `10/8` · `172.16/12` · `192.168/16`, 링크로컬 `169.254/16` · `fe80::/10`, CGNAT(VPN) `100.64/10`, IPv6 ULA `fc00::/7`.
- `onRequest` 라 `/ws` 업그레이드에도 걸린다. CORS 등록보다 먼저라 공인 IP 의 사전 요청(OPTIONS)에도 허용 헤더를 주지 않는다. `trustProxy` 가 없어 `X-Forwarded-For` 로 속일 수 없다.
- 사장님앱 중계는 허브 안에서 `inject` 로 넘겨 loopback 이라 영향이 없다. 허브가 Worker 로 거는 WebSocket 은 나가는 연결이다.
- UDP 41234 찾기 신호도 공인 출발지면 답하지 않는다(`shouldAnswerDiscovery`).
- 남는 경우: 사설이 아닌 대역을 매장 내부망으로 쓰는 드문 매장(잘못 설정한 공유기 등)은 계산대에 아무것도 붙지 않는다 — 오류 코드와 로그로 이유를 알 수 있다.

### 7.4 메인 주소 바꾸기 (`POST /api/sync/peer-url`, [설정] 권한)

- 연결된 관리자 PC 에서 메인 주소만 바꾼다. 다시 페어링하지 않는다(열쇠 · 커서 그대로).
- 새 주소의 계산대에 `GET /api/sync/hello?nonce=` 를 보내 열쇠 해시로 서명한 답이 맞을 때만 바꾼다(다시 찾기와 같은 확인, 열쇠는 보내지 않는다). 맞지 않거나 닿지 않으면 502 `SYNC_PEER_CHECK_FAILED` 이고 아무것도 바꾸지 않는다.
- 못 보낸 변경은 지우지 않고 바꾼 직후 새 주소로 보낸다([연결 해제] → 다시 연결은 못 보낸 변경을 지운다).
- 시험: `two-pc-sync.test.ts`(닿지 않는 주소 · 가짜 계산대 거절, 열쇠를 보내지 않음, 주소 교체 뒤 밀린 변경 전달), `public-network-guard.test.ts`(공인 IP 거절 — HTTP · `/ws` · UDP 판단, 사설 · VPN · loopback · 중계 통과), `network-change.test.ts`(관리자 PC 에는 공유기 교체 안내 없음).
