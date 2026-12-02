# 2-PC 분리 동기화 설계 (메인 계산대 ↔ 관리자+DB)

작성 2026-11-29 · 갱신 2026-11-29 · 상태: 확정 v1.2 (관리자 PC 허브는 기기를 받지 않음)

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
  - 관리자 PC: 찾기 · PIN · 연결 · 상태(연결됨/끊김, 메인 주소, 마지막 받기/보내기, 보낼 대기 건수) · 연결 해제.
  - 메인 PC: 관리자 PC 마지막 연결 · 관리자 PC가 아직 받지 않은 건수 · 연결 해제(점주 PIN, 메인 PC에서만).
- 메인 PC의 관리자 웹 상단 안내: "관리자 PC와 연결됨 — 설정·메뉴·사원·테이블은 관리자 PC에서 수정합니다."
- 관리자 PC가 메인과 끊겼을 때 상단 안내: "메인 계산대와 연결이 끊겼습니다 — 매출 자료는 hh:mm 기준입니다."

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
