// POSCraft Lite — 매장 하루 시뮬레이터 (손님 N팀 · 사람 속도의 SPEED 배속)
//
// 실제 기기들이 보내는 것과 같은 HTTP 요청으로 허브를 하루 동안 돌려 보고, 끝에 금액을 1단위까지 대사한다.
// 화면(React)을 누르는 것은 아니다 — 계산대·테이블오더·KDS·사장님앱·관리자 웹이 "허브에 보내는 요청"을 흉내 낸다.
// 합계는 화면과 같은 계산 함수(core 의 calculateBill · quotePartialRefund)로 구해 보내므로, 화면 합계와 서버 합계가
// 어긋나면 결제가 거절되어 바로 드러난다.
//
//   기기 역할: 메인 계산대(캐셔 · 권한 적음) · 보조 계산대(매니저) · 테이블오더 태블릿(로그인 없음) ·
//              KDS 주방(PREP) · 서빙(SERVE) · 픽업(PICKUP) · 전체모니터(MONITOR) · 사장님앱(점주) · 관리자 웹
//   흐름: 첫 실행(기본 PIN 변경 · 관리자 웹 계정) → 출근 · 개점 → 후불(테이블) 영업 → 선불(호출번호) 영업 → 대사 → 마감
//   현실 조건 (2026-12-05): 테이블 10개 · 손님이 나가면 3~5분 정리 뒤 비움(빈 테이블 없으면 대기) · 매장 식사 약 20% 1/N 더치페이 ·
//   테이블 주문 안의 포장 품목 · 골라서 먼저 결제(quote) · 같은 날 반품 약 4% · 결제는 수기(직원이 단말기 승인번호를 넣음).
//   더치페이 부분 반품의 현금 배분은 원본 POS 규칙(refundPayments)과 비교만 해 보고서에 따로 적는다.
//
// 실행 (전체 빌드 후):
//   node tools/simulate-store-day.mjs --country=KR --customers=500 --speed=25
// 옵션: --country=KR|ID  --customers=500  --speed=25  --seed=1128  --port=4119  --out=TEMP/<폴더>
//
// 실기기 매장 모드 (이미 떠 있는 허브에 붙어 실제 태블릿·휴대폰이 보는 매장을 돌린다 — 반드시 DB 사본으로 띄운 허브에):
//   node tools/simulate-store-day.mjs --hub=http://127.0.0.1:4110 --db=<사본 DB 경로> --rig=<설정 JSON>
//   설정 JSON: { pins: {사번: PIN}, ownerEmpNo, admin: {loginId, password}, reservedTables: ["T01"], devices: {...} }
// 결과: <out>/report.md · report.json · sim.sqlite (임시 DB — 실제 매장 DB 는 건드리지 않는다)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { KrStorePaymentOptionsSchema, calculateBill, parseSaleTaxSnapshot, planRefundTenders, quotePartialRefund, ratioRefundTaxParts, refundPointShare, refundTaxParts, splitDutchShares } from '../packages/core/dist/index.js';
import { initializeStoreIfEmpty, openLiteDb } from '../packages/db/dist/index.js';
import { startLiteHubServer } from '../packages/hub-server/dist/index.js';
import { DeviceUi } from './lib/device-ui.mjs';

// ------------------------------------------------------------------ 설정
const argv = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const COUNTRY = argv.country === 'ID' ? 'ID' : 'KR';
const CUSTOMERS = Math.max(10, Number(argv.customers ?? 500));
const SPEED = Math.max(1, Number(argv.speed ?? 25));
const SEED = Number(argv.seed ?? 1128);
const PORT = Number(argv.port ?? 4119);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const today = new Date();
const stamp = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`;
const OUT = path.resolve(ROOT, argv.out ?? `TEMP/${stamp}-sim-${COUNTRY}`);
const EXTERNAL_HUB = argv.hub ?? null;
const RIG = argv.rig ? JSON.parse(fs.readFileSync(path.resolve(ROOT, argv.rig), 'utf8')) : null;
const BASE = EXTERNAL_HUB ?? `http://127.0.0.1:${PORT}`;
// --two-pc: 2-PC 분리 설치로 돈다 — 메인 계산대 허브(PORT) + 관리자+DB 허브(PORT+1), 관리자 웹 요청은 관리자 PC 로 (docs/03-two-pc-sync.md)
const TWO_PC = process.argv.includes('--two-pc') && !EXTERNAL_HUB;
const ADMIN_BASE = `http://127.0.0.1:${PORT + 1}`;
let adminHub = null;
const IS_KR = COUNTRY === 'KR';
// 시뮬레이션 전용 PIN (임시 DB 에만 쓴다)
const PINS = { '0001': '482915', '1001': '905173', '1002': '730618', ...(RIG?.pins ?? {}) };
const OWNER_EMP_NO = RIG?.ownerEmpNo ?? '0001';
const RESERVED_TABLES = new Set(RIG?.reservedTables ?? []);
// 허브의 품절 거절 문구 (매장 언어마다 다르다 — db.productSoldOut)
const SOLD_OUT_RE = /^(품절된 상품입니다|Sold out|Stok habis|商品已售罄|品切れの商品です)/;
const DEFAULT_PINS = { '0001': '000000', '1001': '111111', '1002': '222222' };

// ------------------------------------------------------------------ 손님 페르소나 (정의는 이 표 한 곳)
// mode: DINE(테이블 식사) · TAKEOUT(카운터 포장) · HOLD(미리 주문해 두고 찾으러 옴) · RETURN(반품 · 교환하러 옴)
// party 인원 · items 품목 수 · qtyMax 품목당 최대 수량 · staySec 식사(체류) 시간 · tabletP 테이블오더로 주문할 확률 ·
// addOrderP 추가 주문 확률(addRounds 최대 회차) · callStaffP 직원 호출 · takeoutLineP 테이블 주문 안 포장 품목 ·
// dutchP 1/N 더치페이(인원 2명 이상일 때만, 최대 dutchMax 명) · splitFirstP 골라서 먼저 결제 · memberP 회원 ·
// pay 결제 수단 선호(KR · ID) · changes 식사 중 변화(이동 · 합석 · 줄 취소 · 손님이 그냥 나감)
const PAY_KR_DEFAULT = [['CARD', 55], ['CASH', 15], ['EASYPAY', 14], ['TRANSFER', 4], ['SPLIT', 7], ['VOUCHER', 5]];
const PAY_ID_DEFAULT = [['QR', 45], ['CARD', 22], ['CASH', 26], ['SPLIT', 7]];
const PERSONAS = {
  SOLO_WORKER: { name: '혼밥 직장인', mode: 'DINE', party: [1, 1], items: [1, 2], qtyMax: 1, staySec: [600, 1200], tabletP: 0.5, addOrderP: 0.05, addRounds: 1, callStaffP: 0.05, takeoutLineP: 0.03, dutchP: 0, dutchMax: 1, splitFirstP: 0, memberP: 0.2, pay: { KR: [['CARD', 70], ['EASYPAY', 20], ['CASH', 5], ['TRANSFER', 5]], ID: [['QR', 65], ['CARD', 25], ['CASH', 10]] }, changes: [['NONE', 96], ['MOVE', 2], ['VOID_LINE', 1], ['DISCARD', 1]] },
  COUPLE: { name: '커플', mode: 'DINE', party: [2, 2], items: [2, 3], qtyMax: 2, staySec: [1200, 2400], tabletP: 0.5, addOrderP: 0.25, addRounds: 1, callStaffP: 0.1, takeoutLineP: 0.08, dutchP: 0.3, dutchMax: 2, splitFirstP: 0.03, memberP: 0.25, pay: { KR: PAY_KR_DEFAULT, ID: PAY_ID_DEFAULT }, changes: [['NONE', 90], ['MOVE', 5], ['VOID_LINE', 4], ['DISCARD', 1]] },
  FAMILY: { name: '가족 3~4인', mode: 'DINE', party: [3, 4], items: [3, 5], qtyMax: 2, staySec: [1800, 3000], tabletP: 0.4, addOrderP: 0.35, addRounds: 2, callStaffP: 0.35, takeoutLineP: 0.2, dutchP: 0.02, dutchMax: 2, splitFirstP: 0.05, memberP: 0.4, pay: { KR: [['CARD', 70], ['CASH', 10], ['EASYPAY', 8], ['SPLIT', 5], ['VOUCHER', 7]], ID: [['QR', 40], ['CARD', 25], ['CASH', 35]] }, changes: [['NONE', 88], ['MOVE', 5], ['VOID_LINE', 6], ['VOID_LAST', 1]] },
  GROUP: { name: '회식 단체(두 테이블 합석)', mode: 'DINE', party: [5, 8], items: [4, 6], qtyMax: 3, staySec: [3600, 5400], tabletP: 0.2, addOrderP: 0.75, addRounds: 3, callStaffP: 0.6, takeoutLineP: 0.1, dutchP: 0.65, dutchMax: 8, splitFirstP: 0.15, memberP: 0.15, twoTables: true, reservedP: 0.6, pay: { KR: [['CARD', 75], ['CASH', 10], ['TRANSFER', 5], ['SPLIT', 10]], ID: [['CARD', 40], ['QR', 30], ['CASH', 30]] }, changes: [['NONE', 92], ['VOID_LINE', 8]] },
  LATE_ADDER: { name: '늦게 와서 추가 주문이 많은 손님', mode: 'DINE', party: [2, 4], items: [1, 3], qtyMax: 2, staySec: [2400, 4200], tabletP: 0.7, addOrderP: 0.95, addRounds: 3, callStaffP: 0.3, takeoutLineP: 0.05, dutchP: 0.35, dutchMax: 4, splitFirstP: 0.05, memberP: 0.2, pay: { KR: PAY_KR_DEFAULT, ID: PAY_ID_DEFAULT }, changes: [['NONE', 92], ['MOVE', 4], ['VOID_LINE', 4]] },
  TABLE_PACK: { name: '테이블에서 먹고 일부 포장해 가는 손님', mode: 'DINE', party: [2, 4], items: [2, 4], qtyMax: 2, staySec: [1500, 2700], tabletP: 0.5, addOrderP: 0.2, addRounds: 1, callStaffP: 0.15, takeoutLineP: 1, dutchP: 0.2, dutchMax: 3, splitFirstP: 0.45, memberP: 0.3, pay: { KR: PAY_KR_DEFAULT, ID: PAY_ID_DEFAULT }, changes: [['NONE', 95], ['VOID_LINE', 5]] },
  REGULAR: { name: '단골 회원', mode: 'DINE', party: [1, 2], items: [1, 3], qtyMax: 2, staySec: [900, 1800], tabletP: 0.3, addOrderP: 0.15, addRounds: 1, callStaffP: 0.05, takeoutLineP: 0.1, dutchP: 0.15, dutchMax: 2, splitFirstP: 0, memberP: 1, pay: { KR: [['CARD', 50], ['CASH', 25], ['EASYPAY', 25]], ID: [['QR', 40], ['CASH', 40], ['CARD', 20]] }, changes: [['NONE', 98], ['MOVE', 2]] },
  TAKEOUT_ONLY: { name: '포장만 하는 손님', mode: 'TAKEOUT', party: [1, 2], items: [1, 4], qtyMax: 3, memberP: 0.2, pay: { KR: [['CARD', 60], ['CASH', 15], ['EASYPAY', 20], ['VOUCHER', 5]], ID: [['QR', 55], ['CASH', 35], ['CARD', 10]] } },
  PHONE_HOLD: { name: '미리 주문해 두고 찾으러 오는 손님', mode: 'HOLD', party: [1, 1], items: [2, 4], qtyMax: 3, memberP: 0.15, pay: { KR: PAY_KR_DEFAULT, ID: PAY_ID_DEFAULT } },
  RETURNER: { name: '반품 · 교환하러 오는 손님', mode: 'RETURN', party: [1, 1], exchangeP: 0.3, cardReceiptP: 0.35, dutchReceiptP: 0.35, mixedCashReceiptP: 0.6, partialP: 0.5, partialMultiP: 0.8 },
};
// 시간대별 도착 구성: meanSec 평균 도착 간격(가상 초) · mix 페르소나 비율. 시각은 그 영업 모드의 하루 시작부터 흐른다
const DAY_SLOTS = {
  POSTPAID: [
    { name: '개점 직후', until: '11:30', meanSec: 120, mix: { SOLO_WORKER: 25, COUPLE: 10, TAKEOUT_ONLY: 45, REGULAR: 10, PHONE_HOLD: 10 } },
    { name: '점심 몰림', until: '13:30', meanSec: 45, mix: { SOLO_WORKER: 30, COUPLE: 8, TAKEOUT_ONLY: 40, REGULAR: 8, PHONE_HOLD: 7, TABLE_PACK: 3, RETURNER: 4 } },
    { name: '한가한 때', until: '17:00', meanSec: 100, mix: { COUPLE: 18, TAKEOUT_ONLY: 40, REGULAR: 10, TABLE_PACK: 10, LATE_ADDER: 3, PHONE_HOLD: 8, SOLO_WORKER: 5, RETURNER: 6 } },
    { name: '저녁', until: '21:00', meanSec: 60, mix: { FAMILY: 10, GROUP: 3, COUPLE: 10, LATE_ADDER: 4, TABLE_PACK: 5, TAKEOUT_ONLY: 50, REGULAR: 4, PHONE_HOLD: 10, RETURNER: 4 } },
    { name: '늦은 밤', until: '24:00', meanSec: 90, mix: { GROUP: 4, COUPLE: 16, LATE_ADDER: 8, TAKEOUT_ONLY: 55, SOLO_WORKER: 13, RETURNER: 4 } },
  ],
  PREPAID: [
    { name: '아침', until: '11:00', meanSec: 80, mix: { TAKEOUT_ONLY: 60, SOLO_WORKER: 20, REGULAR: 12, PHONE_HOLD: 6, RETURNER: 2 } },
    { name: '점심 몰림', until: '13:30', meanSec: 40, mix: { SOLO_WORKER: 25, COUPLE: 7, TAKEOUT_ONLY: 45, REGULAR: 8, PHONE_HOLD: 10, RETURNER: 5 } },
    { name: '한가한 때', until: '17:00', meanSec: 90, mix: { COUPLE: 15, TAKEOUT_ONLY: 50, REGULAR: 10, FAMILY: 5, RETURNER: 5, PHONE_HOLD: 10, SOLO_WORKER: 5 } },
    { name: '저녁', until: '24:00', meanSec: 80, mix: { FAMILY: 12, COUPLE: 15, TAKEOUT_ONLY: 50, SOLO_WORKER: 8, REGULAR: 5, PHONE_HOLD: 6, RETURNER: 4 } },
  ],
};
const DAY_START = { POSTPAID: '11:00', PREPAID: '08:30' };
// 매장이 문을 여는 시각 (시간표를 한 바퀴 돈 뒤 다음 날은 여기서 다시 시작 — --start 와 상관없이)
const DAY_OPEN = { ...DAY_START };
for (const [k, p] of Object.entries(PERSONAS)) p.key = k;
// 교환 손님이 반품 뒤 새로 하는 주문 (포장 손님처럼 사지만 표에서는 따로 센다)
const EXCHANGE_ORDER = { ...PERSONAS.TAKEOUT_ONLY, key: 'EXCHANGE_ORDER', name: '교환 손님의 새 주문(반품 뒤)' };
// --start=17:00 : 짧은 시험 실행에서 저녁 시간대(가족 · 단체)부터 보고 싶을 때 후불 영업 시작 시각을 바꾼다
if (argv.start) DAY_START.POSTPAID = argv.start;
// 페르소나와 자가 개선 기록: 짧은 실행 결과를 보고 고친 값 (보고서에 그대로 싣는다)
const TUNING_LOG = [
  { round: 0, what: '후불 도착 간격', before: '평균 55초 고정', after: '시간대별(DAY_SLOTS)', why: '테이블 10개 · 한 팀 약 20분이면 55초 간격의 매장 식사 손님은 수용량의 약 2배 — 대기 줄이 몇 시간씩 쌓인다(80팀 시험에서 이미 20팀 대기, 최대 16분)' },
  { round: 0, what: '줄이 길 때', before: '끝없이 기다림', after: '앞에 3팀 이상이면 포장으로 바꿈(단체는 돌아감)', why: '실제 손님은 오래 줄 서지 않는다' },
  { round: 0, what: '반품', before: '결제 직후 7% 무작위', after: '반품하러 오는 손님(RETURNER) 페르소나가 그날 영수증을 들고 옴', why: '반품은 따로 찾아오는 손님이다 · 비율 3~5% 목표' },
  { round: 0, what: '후불 매장의 보류', before: '후불 영업에서도 보류 후 결제(8%)', after: '미리 주문 손님은 후불 때 도착해서 바로 결제 · 보류는 선불 때만', why: 'CLAUDE.md 7절: 후불 매장의 테이블 없는 포장은 보류 없이 결제만 — 화면에 없는 동작' },
  { round: 1, what: '품절 문구 인식', before: "'품절된 상품' (한국어만)", after: '5개 언어 db.productSoldOut 문구', why: 'ID 100팀: 결제 직전 품절(Stok habis)을 BUG 로 셈 — 시뮬레이터 탓' },
  { round: 1, what: '저녁 도착 구성', before: '평균 75초 · 매장 식사 약 75%', after: '평균 60초 · 포장 50% · 단체 3%', why: 'ID 저녁 60팀: 포장으로 바꾼 손님 25팀 · 단체 6팀 중 4팀 돌아감 — 테이블 10개(저녁 체류 40~90분)로 감당 못 하는 구성' },
  { round: 1, what: '점심 · 한가한 때 구성', before: '점심 50초 · 한가 160초 · 포장 25%', after: '점심 45초 · 한가 100초 · 포장 40%', why: 'KR 점심: 매장 식사의 약 30%가 줄 때문에 포장으로 바꿈 · 1000팀이 하루(11:00~23:00 안팎)에 들어오게' },
  { round: 1, what: '반품하러 오는 손님 비율', before: '시간대별 0~10 (평균 약 3)', after: '시간대마다 0~6 (9개 시간대 단순 평균 약 3.8 · 본실행 도착 비율 KR 4.4% · ID 3.9%)', why: '반품 영수증 KR 1.98% · ID 1.04% — 목표 3~5%보다 낮음' },
  { round: 1, what: '더치페이 확률', before: '커플 0.2 · 단체 0.55 · 늦은 추가 0.25 · 일부 포장 0.1 · 단골 0.05', after: '0.3 · 0.65 · 0.35 · 0.2 · 0.15', why: '매장 식사 결제 중 더치페이 KR 3% · ID 6% — 함께 온 2명 이상에서 나눠 내는 실제 빈도보다 낮음' },
  { round: 2, what: '(값 유지) 2차 확인', before: '-', after: '-', why: 'KR 저녁 100팀: 대기 0 · 포장 전환 0 · 더치페이 매장 식사의 약 17% · 반품 3% / ID 점심 100팀: 대기 9팀(평균 8분 · 최대 21분) · 포장 전환 4팀 · 반품 2%(개점 직후는 20분 지난 영수증이 적음) — 시뮬레이터 탓 0건, 더 고치지 않고 본실행' },
  { round: 3, what: '결제 수단 횟수', before: '결제 줄을 만들 때 셈(잠긴 태블릿 선결제 시도 포함)', after: '결제가 200 으로 성공한 뒤에만 셈', why: 'CONTROL 검수: KR "QR 8" 은 DB 에 QR 0건, ID "QRIS 520" 은 실제 487 — 잠긴 태블릿 선결제 시도(KR 45 · ID 54)가 섞임' },
  { round: 3, what: '결제 직전 품절 응답', before: '품절 400 이면 확인 없이 정상', after: '그 상품이 지금 품절(soldOutNow)일 때만 정상 · 아니면 BUG · 품절 표시는 허브에 보내기 전에 넣음', why: 'CONTROL 검수: 품절이 아닌 상품을 품절이라며 거절해도 드러나지 않았다' },
  { round: 3, what: '반품 표본(원본 규칙 비교)', before: '더치페이 영수증 35% · 부분 반품 50% · 결제 순서 무작위', after: '현금이 섞인 여러 수단 영수증 60% 우선 · 그 부분 반품 80% · 더치페이 일부는 카드 → 현금 → 카드(3명 이상 35%) / 현금 → 카드(2명 25%)', why: '본실행: 현금 섞인 여러 수단 영수증의 부분 반품이 KR 0 · ID 3건이라 원본 규칙과의 차이를 볼 수 없었다(NEXT-RUN.md 1항)' },
  { round: 3, what: '교환 손님의 새 주문', before: '포장만 하는 손님 줄에 섞어 셈', after: '교환 손님의 새 주문(반품 뒤) 줄로 따로 셈', why: 'CONTROL 검수: 포장 손님의 결제 수가 도착 수보다 많아 보였다' },
  { round: 4, what: '하루 시간표', before: '마지막 시간대(늦은 밤 · 저녁)가 끝없이 이어짐', after: '시간표가 끝나면 다음 날 시간표로 다시(영업일은 그대로)', why: '5000팀 실행: 후불 3000팀이면 가상 약 60시간 — 늦은 밤 구성만 계속 들어온다(NEXT-RUN.md 5항)' },
  { round: 4, what: '단체 손님 대기', before: '앞에 2팀 이상이면 늘 돌아감', after: '예약 단체(60%)는 자리가 날 때까지 기다림', why: '1000팀 실행 KR 12팀 중 4팀 · ID 16팀 중 11팀이 돌아감 — 실제 단체는 예약하고 기다린다(NEXT-RUN.md 2항)' },
  { round: 4, what: 'DB 검사', before: '모든 영수증에 매출 항등식 · 반품 누계 · 주문 상태 · 나눠 결제 검사', after: '카드 차액 영수증은 빼고, 차액 영수증 · 카드 취소 · 재결제 전용 검사 6개를 더함', why: 'ID 120팀: 카드 차액 영수증(세금 줄 없음)을 매출 항등식 위반 BUG 로 셈 — 시뮬레이터 탓' },
  { round: 4, what: '같은 영수증 동시 반품', before: '반품 손님 두 명이 같은 영수증을 동시에 고를 수 있음', after: '반품 중인 영수증은 다른 반품 손님이 고르지 않음', why: 'ID 저녁 150팀: 앞 손님이 전액 반품한 영수증을 뒤 손님이 부분 반품하려다 400(이미 전액 반품) — 허브는 맞게 거절, 현실에 없는 겹침이라 시뮬레이터 탓' },
  { round: 4, what: '차액 영수증 직접 반품 기대값', before: '누가 하든 409', after: '반품 권한이 있으면 409 · 없으면 403(권한 먼저)', why: 'KR 5000팀: 캐셔가 차액 영수증을 반품하려다 403 — 허브는 권한부터 보는 게 맞고 시뮬레이터 기대값이 틀림' },
  { round: 4, what: '계산대 0원 결제', before: '합계 0원이어도 결제 수단 0원 줄을 만듦', after: '0원이면 결제 줄 없이 종결(테이블 결제와 같은 규칙)', why: 'ID 1000팀: 한 줄 주문을 통째로 무상 증정한 선불 매장 식사에서 QR 0원 줄로 400 — 허브가 맞게 막음, 시뮬레이터 탓' },
  { round: 4, what: '시간표 다음 날', before: '--start 시각으로 돌아감', after: '원래 개점 시각(후불 11:00 · 선불 08:30)으로', why: 'KR 저녁 시작 1000팀: 17:00~24:00 만 두 번 돌아 저녁 손님 487팀이 3.6시간에 몰림(포장 전환 177팀) — 시뮬레이터 탓' },
  { round: 4, what: '반품 영수증 고르기', before: '현금 섞인 여러 수단 60% · 더치페이 35% · 그 밖 무작위', after: '현금 섞인 여러 수단 60% · 카드가 든 영수증 35% · 더치페이 35% · 그 밖 무작위', why: '🔒 카드 취소 후 재결제(2026-12-06) — 카드만 낸 영수증의 부분 반품도 충분히 보려고' },
];

// ------------------------------------------------------------------ 난수 · 시간
let rngState = SEED >>> 0;
const rnd = () => {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const randInt = (min, max) => Math.floor(rnd() * (max - min + 1)) + min;
const chance = (p) => rnd() < p;
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const weighted = (pairs) => {
  const total = pairs.reduce((a, [, w]) => a + w, 0);
  let x = rnd() * total;
  for (const [v, w] of pairs) {
    x -= w;
    if (x <= 0) return v;
  }
  return pairs[pairs.length - 1][0];
};
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 사람 기준 초 → 배속을 적용해 기다린다 */
const simSleep = (sec) => realSleep(Math.max(1, (sec * 1000) / SPEED));
const human = (minSec, maxSec) => simSleep(minSec + rnd() * (maxSec - minSec));
const expSec = (meanSec) => -Math.log(1 - rnd()) * meanSec;

// ------------------------------------------------------------------ 기록: 발견 항목 · 시나리오 실행 수 · API 통계
const findings = new Map();
function finding(kind, scenario, message, detail) {
  const key = `${kind}|${scenario}|${message}`;
  const cur = findings.get(key) ?? { kind, scenario, message, count: 0, samples: [] };
  // 새 종류의 발견은 진행 로그에 바로 남긴다 (긴 실행을 끝까지 기다리지 않고 볼 수 있게)
  if (cur.count === 0) console.log(`  [발견] ${kind} (${scenario}) ${message} ${detail !== undefined ? JSON.stringify(detail).slice(0, 300) : ''}`);
  cur.count += 1;
  if (cur.samples.length < 3 && detail !== undefined) cur.samples.push(detail);
  findings.set(key, cur);
}
const coverage = new Map();
const cover = (name, n = 1) => coverage.set(name, (coverage.get(name) ?? 0) + n);
const apiStats = new Map();
let apiCalls = 0;
const routeKey = (method, route) =>
  `${method} ${route
    .split('?')[0]
    .split('/')
    .map((s) => (/\d/.test(s) ? ':id' : s))
    .join('/')}`;

/** 기기가 허브에 보내는 요청 한 건. 직원 기기는 세션이 끊기면(401) 다시 로그인해 한 번 더 보낸다 */
async function call(actor, method, route, body, retried = false) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (actor?.token) headers.authorization = `Bearer ${actor.token}`;
  const t0 = performance.now();
  let status = 0;
  let data = null;
  try {
    const res = await fetch((TWO_PC && actor?.adminWeb ? ADMIN_BASE : BASE) + route, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    status = res.status;
    const text = await res.text();
    try {
      data = JSON.parse(text);
    } catch {
      data = text.slice(0, 200);
    }
  } catch (e) {
    finding('BUG', '통신', `요청 자체가 실패: ${method} ${routeKey(method, route)}`, String(e));
  }
  const ms = performance.now() - t0;
  apiCalls += 1;
  const key = routeKey(method, route);
  const st = apiStats.get(key) ?? { count: 0, maxMs: 0, totalMs: 0, errors5xx: 0 };
  st.count += 1;
  st.totalMs += ms;
  st.maxMs = Math.max(st.maxMs, ms);
  if (status >= 500) st.errors5xx += 1;
  apiStats.set(key, st);
  if (status >= 500) finding('BUG', '서버 오류', `${key} 가 ${status} 을 돌려줌`, { body, data });
  // 2-PC: 관리자 PC 에서 바꾼 설정·메뉴는 2.5초마다 메인으로 간다 — 시뮬레이션은 배속이라 바로 한 번 보낸다
  if (TWO_PC && actor?.adminWeb && method !== 'GET' && status === 200) await adminHub?.syncNow();
  if (status === 401 && data?.code === 'STAFF_LOGIN_REQUIRED' && actor?.relogin && actor.token && !retried) {
    await actor.relogin();
    cover('세션이 끊긴 뒤 재로그인해 이어서 처리');
    return call(actor, method, route, body, true);
  }
  return { status, data };
}
/** 기대한 상태 코드가 아니면 발견 항목으로 남긴다 */
function expectStatus(scenario, r, okList, what, detail) {
  if (okList.includes(r.status)) return true;
  finding('BUG', scenario, `${what}: 기대 ${okList.join('/')} 인데 ${r.status} (${r.data?.code ?? ''})`, {
    message: typeof r.data === 'object' ? r.data?.message : r.data,
    ...detail,
  });
  return false;
}

class Mutex {
  constructor() {
    this.tail = Promise.resolve();
    /** 지금 쓰는 사람 + 기다리는 사람 */
    this.load = 0;
  }
  async run(fn) {
    const prev = this.tail;
    let release;
    this.tail = new Promise((r) => (release = r));
    this.load += 1;
    await prev;
    try {
      return await fn();
    } finally {
      this.load -= 1;
      release();
    }
  }
}

// ------------------------------------------------------------------ 본 실행
async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const startedAt = Date.now();
  let openedDb;
  let hub = null;
  if (EXTERNAL_HUB) {
    // 실기기 매장 모드: 허브는 이미 떠 있다. 같은 DB 파일(사본)을 검사용으로만 따로 연다
    openedDb = openLiteDb(path.resolve(ROOT, argv.db));
  } else {
    openedDb = openLiteDb(path.join(OUT, 'sim.sqlite'));
    initializeStoreIfEmpty(openedDb, {
      storeName: IS_KR ? '시뮬레이션 분식점' : 'Simulasi K-Tteok',
      country: COUNTRY,
      seedSampleCatalog: true,
      memberEnabled: true,
      tableCount: 16,
    });
    // 실제 매장과 같은 규칙으로 돌린다 (기본 PIN 은 받지 않음 → 첫 실행 흐름부터 거친다)
    hub = await startLiteHubServer({ openedDb, host: '127.0.0.1', port: PORT, enableUdpBeacon: false, ...(TWO_PC ? { installRole: 'MAIN_POS_ONLY' } : {}) });
    if (TWO_PC) {
      const adminDb = openLiteDb(path.join(OUT, 'sim-admin.sqlite'));
      initializeStoreIfEmpty(adminDb, { storeName: 'Admin PC', country: COUNTRY, seedSampleCatalog: false });
      adminHub = await startLiteHubServer({ openedDb: adminDb, host: '127.0.0.1', port: PORT + 1, enableUdpBeacon: false, installRole: 'ADMIN_DB_ONLY' });
      adminHub.openedDb = adminDb;
    }
  }
  const sql = (q, ...p) => openedDb.sqlite.prepare(q).all(...p);

  // ---- 실시간 방송 수신 (기기들이 받는 알림 종류를 센다)
  const wsEvents = new Map();
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws`);
  ws.addEventListener('message', (ev) => {
    try {
      const type = JSON.parse(String(ev.data)).type;
      wsEvents.set(type, (wsEvents.get(type) ?? 0) + 1);
    } catch {
      // 무시
    }
  });

  // ---- 첫 실행: 기본 PIN 은 로그인되지 않고, 메인 계산대 PC 에서 새 PIN 을 정해야 한다
  for (const empNo of EXTERNAL_HUB ? [] : Object.keys(PINS)) {
    const blocked = await call(null, 'POST', '/api/auth/login', { empNo, pin: DEFAULT_PINS[empNo] });
    if (blocked.status === 403 && blocked.data?.code === 'PIN_CHANGE_REQUIRED') cover('기본 PIN 로그인 거절');
    else expectStatus('첫 실행', blocked, [403], `기본 PIN(${empNo}) 로그인`);
    const changed = await call(null, 'POST', '/api/auth/change-pin', { empNo, currentPin: DEFAULT_PINS[empNo], newPin: PINS[empNo] });
    if (expectStatus('첫 실행', changed, [200], `PIN 변경(${empNo})`)) cover('메인 PC 에서 새 PIN 정하기');
  }
  const mkStaff = (name, empNo, loginPath = '/api/auth/login') => {
    const actor = { name, empNo, pin: PINS[empNo], token: null, user: null };
    actor.relogin = async () => {
      const r = await call(null, 'POST', loginPath, { empNo, pin: actor.pin });
      if (r.status !== 200) throw new Error(`${name} 로그인 실패: ${r.status} ${JSON.stringify(r.data)}`);
      actor.token = r.data.sessionToken;
      actor.user = r.data.owner ?? r.data;
    };
    return actor;
  };
  const cashier = mkStaff('메인 계산대(캐셔)', '1002');
  const manager = mkStaff('보조 계산대(매니저)', '1001');
  // 사장님앱은 관리자 웹과 같은 계정 ID + 비밀번호로 들어온다 (PIN 로그인 없음) — 웹 계정을 만든 뒤 로그인한다
  const owner = { name: '사장님앱(점주)', empNo: OWNER_EMP_NO, token: null, user: null, web: null };
  owner.relogin = async () => {
    const r = await call(null, 'POST', '/api/owner/login', owner.web);
    if (r.status !== 200) throw new Error(`${owner.name} 로그인 실패: ${r.status} ${JSON.stringify(r.data)}`);
    owner.token = r.data.sessionToken;
    owner.user = r.data.owner;
  };
  await cashier.relogin();
  await manager.relogin();
  const admin = { name: '관리자 웹', token: null, adminWeb: TWO_PC };
  /** 2-PC: 메인 PC 의 관리자 화면 (읽기 전용 확인 · 메인 리포트) */
  const mainWebActor = { name: '메인 PC 관리자 화면', token: null };
  if (EXTERNAL_HUB) {
    const r = await call(null, 'POST', '/api/admin/login', RIG.admin);
    if (!expectStatus('준비', r, [200], '관리자 웹 로그인')) throw new Error('관리자 웹에 로그인하지 못했습니다.');
    admin.token = r.data.sessionToken;
  } else if (TWO_PC) {
    // 관리자 PC 설치 직후: 그 PC 에서 관리자 웹 계정을 만들고, 메인 계산대를 찾아 점주 PIN 으로 연결한다
    const r = await call(admin, 'POST', '/api/admin/auth/setup', { empNo: '0001', pin: DEFAULT_PINS['0001'], loginId: 'sim-owner', password: 'sim web pass 2026' });
    if (!expectStatus('2-PC', r, [200], '관리자 PC 의 관리자 웹 최초 계정')) throw new Error('관리자 PC 관리자 웹 계정을 만들지 못했습니다.');
    admin.token = r.data.sessionToken;
    const linked = await call(admin, 'POST', '/api/sync/connect', { mainUrl: BASE, empNo: '0001', pin: PINS['0001'] });
    if (!expectStatus('2-PC', linked, [200], '관리자 PC ↔ 메인 계산대 연결')) throw new Error('2-PC 연결에 실패했습니다.');
    cover('2-PC: 관리자 PC 가 점주 PIN 으로 메인 계산대에 연결');
    // 메인 PC 의 관리자 화면에서는 설정을 고칠 수 없다 (관리자 PC 에서 수정)
    const mainWeb = await call(null, 'POST', '/api/admin/auth/setup', { empNo: '0001', pin: PINS['0001'], loginId: 'main-owner', password: 'main web pass 2026' });
    mainWebActor.token = mainWeb.data?.sessionToken ?? null;
    const ro = await call(mainWebActor, 'PATCH', '/api/store/settings', { storeName: 'x' });
    if (ro.status === 409 && ro.data?.code === 'SYNC_READONLY_MAIN') cover('2-PC: 메인에서는 설정을 고칠 수 없음');
    else finding('BUG', '2-PC', '연결된 메인에서 설정 수정이 막히지 않음', { status: ro.status, code: ro.data?.code });
  } else {
    const r = await call(null, 'POST', '/api/admin/auth/setup', { empNo: '0001', pin: PINS['0001'], loginId: 'sim-owner', password: 'sim web pass 2026' });
    if (!expectStatus('첫 실행', r, [200], '관리자 웹 최초 계정')) throw new Error('관리자 웹 계정을 만들지 못했습니다.');
    admin.token = r.data.sessionToken;
    cover('관리자 웹 최초 계정 만들기');
  }
  owner.web = EXTERNAL_HUB
    ? RIG.admin
    : TWO_PC
      ? { loginId: 'main-owner', password: 'main web pass 2026' }
      : { loginId: 'sim-owner', password: 'sim web pass 2026' };
  await owner.relogin();
  cover('사장님앱: 관리자 웹 계정 ID + 비밀번호로 로그인');
  const hasPerm = (staff, code) => staff.user.isAdmin || staff.user.posPermissions.includes('*') || staff.user.posPermissions.includes(code);

  // ---- 매장 설정: 백업 폴더를 임시 폴더로, 회원 기능 켜기, 후불 모드
  expectStatus('설정', await call(admin, 'PATCH', '/api/store/settings', { backupDir: path.join(OUT, 'backup'), memberEnabled: true, operationMode: 'POSTPAID' }), [200], '매장 설정 저장');

  let boot = (await call(null, 'GET', '/api/store/bootstrap')).data;
  const preset = boot.activeTaxPreset;
  let krVatRoundingMode = 'FLOOR';
  try {
    krVatRoundingMode = KrStorePaymentOptionsSchema.parse(JSON.parse(boot.settings.paymentConfigJson || '{}').krOpts ?? {}).vatRoundingMode;
  } catch {
    // 기본값 유지
  }
  const products = boot.products.filter((p) => !p.soldOutYn && p.price > 0);
  const productById = new Map(products.map((p) => [p.productId, p]));
  // 실기기(테이블오더 태블릿)가 쓰는 테이블은 가상 손님에게 주지 않는다
  // 테이블은 10개만 쓴다 (샘플 매장에 더 있어도 번호 순으로 앞의 10개)
  const MAX_TABLES = 10;
  const tables = boot.tables
    .filter((t) => !RESERVED_TABLES.has(t.tableId))
    .map((t) => ({ tableId: t.tableId, label: t.label ?? t.tableId }))
    .sort((a, b) => (Number(a.label) || 0) - (Number(b.label) || 0))
    .slice(0, MAX_TABLES);
  const tableStats = { available: boot.tables.length, used: tables.length, cleanings: 0, waits: 0, waitSecTotal: 0, waitSecMax: 0, balked: 0 };
  const soldOutNow = new Set();

  // 실기기 원격 터치용 연결: 테이블오더 태블릿 · 주방 태블릿 · 서빙 태블릿 · 사장님앱 휴대폰
  let rigDevices = null;
  if (RIG?.devices) {
    const open = async (cfg) => {
      const ui = await new DeviceUi(cfg).connect();
      if (!(await ui.visible())) throw new Error(`${cfg.name}: 매장 화면이 앞에 떠 있지 않습니다 (화면이 꺼졌거나 다른 탭).`);
      return ui;
    };
    rigDevices = {
      tablet: await open(RIG.devices.tableOrder),
      prep: await open(RIG.devices.kdsPrep),
      serve: await open(RIG.devices.kdsServe),
      phone: RIG.devices.ownerPhone ? await open(RIG.devices.ownerPhone).catch((e) => (console.log(`[주의] ${e.message} — 휴대폰 승인은 건너뜁니다.`), null)) : null,
    };
    console.log(`[실기기] 연결됨: 테이블오더 · 주방 · 서빙${rigDevices.phone ? ' · 휴대폰' : ''}`);
  }

  /** 화면(계산대 · 테이블오더)이 합계를 구하는 방식 그대로 */
  const clientBill = (lines, serviceType, orderDiscount) =>
    calculateBill(
      lines.map((l, i) => ({
        lineId: l.lineId ?? `D${i}`,
        unitPrice: l.unitPrice,
        optionExtraPrice: l.optionExtraPrice ?? 0,
        qty: l.qty,
        lineDiscount: l.lineDiscount ?? 0,
        isComplimentary: l.complimentaryYn ?? l.isComplimentary ?? false,
        taxCategory: l.taxCategory,
        takeout: l.takeoutYn ?? l.takeout ?? false,
      })),
      preset,
      { serviceType, orderDiscounts: orderDiscount ? [orderDiscount] : [], krVatRoundingMode, takeoutServiceCharge: Boolean(boot.settings.takeoutServiceCharge) },
    );

  // ---- 장부: 시뮬레이터가 따로 적어 두는 기대값 (끝에 허브의 마감 요약 · 리포트와 맞춰 본다)
  const ledger = {
    openCash: IS_KR ? 200_000 : 1_000_000,
    receipts: new Map(),
    gross: 0,
    refunds: 0,
    cashSales: 0,
    cashRefunds: 0,
    cashIn: 0,
    cashOut: 0,
    voucherChange: 0,
    byTender: new Map(),
    /** 🔒 카드 취소 후 재결제 (2026-12-06): 통째로 취소한 카드 · 다시 결제한 카드 · 카드 차액 영수증 수 */
    cardCancel: 0,
    cardReapproval: 0,
    reapprovalReceipts: 0,
  };
  // 더치페이 · 골라서 결제 · 반품 배분 (원본 POS 규칙과 비교) 기록
  const extra = {
    dutch: 0,
    dutchPeople: 0,
    dutchByTender: new Map(),
    splitTickets: 0,
    splitTakeoutOnly: 0,
    splitReceipts: 0,
    tableTakeoutTickets: 0,
    refundReceipts: new Set(),
    /** 원본 refundPayments 규칙으로 배분했을 때 현금 반품액이 다른 반품 */
    policyDiff: { refunds: 0, mixedPartial: 0, diffCount: 0, diffAbs: 0, liteCash: 0, origCash: 0, byKind: new Map(), samples: [] },
    /** 카드가 걸린 반품: 반품 수 · 차액 재결제 수 · 카드만 취소 · 영수증 종류별 · 예시 */
    cardRefund: { refunds: 0, withReapproval: 0, cancelOnly: 0, byKind: new Map(), samples: [], originRejected: 0 },
  };
  const members = [];
  const consumedApprovals = [];
  let expireBudget = 2;
  let paidDeleteChecked = false;

  // ---- 자원: 테이블 · 계산대 2대
  /** 지금 영업 모드 (교환 손님의 새 주문 종류를 정할 때) */
  let MODE = 'POSTPAID';
  const freeTables = [...tables];
  const tableWaiters = [];
  /** 빈 테이블을 받는다. 비어 있는 테이블이 없으면(식사 중 · 정리 중) 손님은 기다린다 */
  const acquireTable = async () => {
    const t = freeTables.shift();
    if (t) return t;
    const t0 = Date.now();
    const got = await new Promise((resolve) => tableWaiters.push(resolve));
    const waitedSec = ((Date.now() - t0) * SPEED) / 1000;
    tableStats.waits += 1;
    tableStats.waitSecTotal += waitedSec;
    tableStats.waitSecMax = Math.max(tableStats.waitSecMax, waitedSec);
    cover('빈 테이블이 없어 손님이 기다림');
    return got;
  };
  const tryAcquireTable = () => freeTables.shift() ?? null;
  /** 정리가 끝난 테이블을 다음 손님에게 (기다리는 손님이 먼저) */
  const releaseTable = (t) => {
    const waiter = tableWaiters.shift();
    if (waiter) waiter(t);
    else freeTables.push(t);
  };
  /** 손님이 나간 테이블: 3~5분 정리한 뒤에 비운다 (정리 중에는 아무도 앉지 않는다) */
  const leaveTable = (t) => {
    tableStats.cleanings += 1;
    void track(
      (async () => {
        await human(180, 300);
        const left = await call(null, 'GET', `/api/orders/by-table/${t.tableId}`);
        if (left.data?.ticket) finding('BUG', '테이블 정리', '손님이 나가고 정리까지 끝났는데 테이블에 열린 주문이 남아 있음', { tableId: t.tableId, status: left.data.ticket.status });
        cover('테이블: 손님이 나간 뒤 3~5분 정리 후 비움');
        releaseTable(t);
      })(),
    );
  };
  const stations = [
    { staff: cashier, lock: new Mutex() },
    { staff: manager, lock: new Mutex() },
  ];
  // 손님은 줄이 짧은 계산대로 간다 (같으면 메인 계산대를 조금 더 자주)
  const pickStation = () => {
    const [main, sub] = stations;
    if (main.lock.load !== sub.lock.load) return main.lock.load < sub.lock.load ? main : sub;
    return chance(0.6) ? main : sub;
  };

  // ------------------------------------------------------------------ 공통 동작
  const pickLines = (persona = null) => {
    const count = persona?.items ? randInt(persona.items[0], persona.items[1]) : weighted([[1, 30], [2, 35], [3, 25], [4, 10]]);
    const qtyMax = persona?.qtyMax ?? 3;
    const chosen = new Set();
    const lines = [];
    for (let guard = 0; lines.length < count && guard < 40; guard++) {
      const p = pick(products);
      if (chosen.has(p.productId) || soldOutNow.has(p.productId)) continue;
      chosen.add(p.productId);
      const extra = chance(0.1) ? (IS_KR ? pick([500, 1000]) : pick([2000, 5000])) : 0;
      lines.push({
        productId: p.productId,
        qty: weighted([[1, 60], [2, qtyMax >= 2 ? 30 : 0], [3, qtyMax >= 3 ? 10 : 0]]),
        ...(extra ? { optionExtraPrice: extra, optionsSummary: '추가 옵션' } : {}),
        ...(chance(0.08) ? { memo: '덜 맵게' } : {}),
      });
    }
    return lines;
  };
  /** 주문 초안 줄 → 화면 계산용 줄 */
  const draftCalcLines = (lines) =>
    lines.map((l) => {
      const p = productById.get(l.productId);
      return { unitPrice: p.price, optionExtraPrice: l.optionExtraPrice ?? 0, qty: l.qty, isComplimentary: l.isComplimentary ?? false, taxCategory: p.taxCategory };
    });

  /** 권한 없는 사원이 승인을 받아 온다. 승인되면 { approvalId }, 거절·만료면 null */
  const remoteDecisions = new Map();
  let approvalSeq = 0;
  let phoneBudget = 30;
  const phoneLock = new Mutex();
  async function obtainApproval(staff, kind, amount, baseTitle) {
    const tag = `#A${++approvalSeq}`;
    const title = `${baseTitle} ${tag}`;
    const req = await call(staff, 'POST', '/api/approvals/request', { kind, title, detail: '시뮬레이션', amount, requestedBy: '화면이 보낸 이름(무시돼야 함)' });
    if (!expectStatus('원격 승인', req, [200], '승인 요청')) return null;
    if (req.data.requestedBy !== staff.user.name) finding('BUG', '원격 승인', '요청자 이름이 세션의 사원 이름이 아님', req.data.requestedBy);
    const id = req.data.approvalId;
    const route = weighted([
      ['ONSITE', 45],
      ['REMOTE_APPROVE', 35],
      ['REMOTE_REJECT', 12],
      ['EXPIRE', expireBudget > 0 ? 8 : 0],
      ['PHONE', rigDevices?.phone && phoneBudget > 0 && phoneLock.load === 0 ? 60 : 0],
    ]);
    if (route === 'PHONE') {
      // 실제 휴대폰의 사장님앱 승인 탭에서 그 요청 카드를 찾아 [즉시 승인] 또는 [거절]을 누른다
      phoneBudget -= 1;
      const approve = chance(0.8);
      const tapped = await phoneLock.run(async () => {
        const phone = rigDevices.phone;
        const shown = await phone.waitFor(`document.body.innerText.includes(${JSON.stringify(tag)})`, 6000);
        if (!shown) return false;
        await human(3, 10);
        return phone.tap(approve ? '즉시 승인' : '거절', { within: `${tag}(\\D|$)`, scope: '#A\\d+' });
      }).catch(() => false);
      if (!tapped) {
        finding('BUG', '실기기', '휴대폰 사장님앱에 승인 요청 카드가 보이지 않거나 눌리지 않음', { tag, kind });
        const r = await call(null, 'POST', `/api/approvals/${id}/decide`, { decision: 'APPROVED', approver: { empNo: manager.empNo, pin: manager.pin } });
        return r.status === 200 ? { approvalId: id } : null;
      }
      for (let i = 0; i < 40; i++) {
        const st = await call(staff, 'GET', `/api/approvals/${id}`);
        if (st.data?.status === 'APPROVED') {
          cover(`실기기: 휴대폰에서 승인 (${kind})`);
          return { approvalId: id };
        }
        if (st.data?.status === 'REJECTED') {
          cover('실기기: 휴대폰에서 거절');
          return null;
        }
        await realSleep(150);
      }
      finding('BUG', '실기기', '휴대폰에서 눌렀는데 승인 요청 상태가 바뀌지 않음', { tag, approve });
      return null;
    }
    if (route === 'ONSITE') {
      await human(8, 25);
      const r = await call(null, 'POST', `/api/approvals/${id}/decide`, { decision: 'APPROVED', approver: { empNo: manager.empNo, pin: manager.pin } });
      if (!expectStatus('원격 승인', r, [200], '현장 PIN 승인')) return null;
      cover(`승인: 현장 PIN (${kind})`);
      return { approvalId: id };
    }
    if (route === 'EXPIRE') {
      expireBudget -= 1;
      await realSleep(Math.max(0, Date.parse(req.data.expiresAt) - Date.now()) + 400); // 승인 대기 60초는 실제 시간이다
      const st = await call(staff, 'GET', `/api/approvals/${id}`);
      if (st.data?.status !== 'EXPIRED') finding('BUG', '원격 승인', '60초가 지났는데 만료 상태가 아님', st.data?.status);
      const late = await call(null, 'POST', `/api/approvals/${id}/decide`, { decision: 'APPROVED', approver: { empNo: manager.empNo, pin: manager.pin } });
      expectStatus('원격 승인', late, [409], '만료된 요청을 뒤늦게 승인');
      cover('승인: 60초 만료');
      return null;
    }
    remoteDecisions.set(id, route === 'REMOTE_APPROVE' ? 'APPROVED' : 'REJECTED');
    for (;;) {
      await simSleep(1.2); // 계산대의 승인 대기 창이 상태를 물어보는 주기
      const st = await call(staff, 'GET', `/api/approvals/${id}`);
      if (st.status !== 200) {
        expectStatus('원격 승인', st, [200], '승인 상태 조회');
        return null;
      }
      if (st.data.status === 'APPROVED') {
        cover(`승인: 사장님앱 원격 (${kind})`);
        return { approvalId: id };
      }
      if (st.data.status === 'REJECTED' || st.data.status === 'EXPIRED') {
        cover(st.data.status === 'REJECTED' ? '승인: 사장님앱 거절' : '승인: 60초 만료');
        return null;
      }
    }
  }

  /** 주문 전송. 품절로 막히면 그 상품을 빼고 다시 보낸다(직원이 손님에게 안내하는 상황) */
  async function submitOrder(actor, scenario, body) {
    let lines = body.lines;
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await call(actor, 'POST', '/api/orders/submit', { ...body, lines });
      if (r.status === 200) return r.data;
      const msg = String(r.data?.message ?? '');
      if (r.status === 400 && SOLD_OUT_RE.test(msg)) {
        if (products.some((p) => msg.includes(p.name) && soldOutNow.has(p.productId))) cover('품절 상품 주문 차단');
        else finding('BUG', scenario, '품절이 아닌 상품을 품절이라며 주문을 거절함', { message: msg });
        lines = lines.filter((l) => !msg.includes(productById.get(l.productId).name));
        if (lines.length === body.lines.length || lines.length === 0) lines = pickLines();
        continue;
      }
      expectStatus(scenario, r, [200], '주문 전송', { lines });
      return null;
    }
    finding('BUG', scenario, '품절 재시도 4번 안에 주문을 넣지 못함');
    return null;
  }

  /** 무상 증정 한 줄을 붙여 본다 (권한자는 바로, 캐셔는 승인 건) */
  async function maybeComplimentary(staff, lines) {
    if (lines.length < 2 || !chance(0.06)) return lines;
    const target = lines[0];
    const p = productById.get(target.productId);
    const value = (p.price + (target.optionExtraPrice ?? 0)) * target.qty;
    if (hasPerm(staff, 'SERVICE_LINE')) {
      cover('무상 증정: 권한자 직접');
      return [{ ...target, isComplimentary: true }, ...lines.slice(1)];
    }
    const ap = await obtainApproval(staff, 'COMPLIMENTARY', value, `무상 증정 ${p.name} × ${target.qty}`);
    if (!ap) return lines;
    consumedApprovals.push(ap.approvalId);
    return [{ ...target, isComplimentary: true, approvalId: ap.approvalId }, ...lines.slice(1)];
  }

  async function pickMember(staff, regular = false) {
    // 단골은 대부분 이미 가입한 회원이다
    if (members.length < 5 || chance(regular ? 0.1 : 0.35)) {
      const phone = `010-${String(randInt(2000, 9999))}-${String(members.length + 1000).padStart(4, '0')}`;
      const r = await call(staff, 'POST', '/api/members', { phone, name: `손님${members.length + 1}`, consentPrivacy: true, source: 'POS' });
      if (!expectStatus('회원', r, [200], '회원 등록')) return null;
      const m = { memberId: r.data.memberId, phone, points: r.data.points ?? 0, busy: true };
      members.push(m);
      cover('회원: 계산대에서 신규 등록');
      return m;
    }
    const free = members.filter((m) => !m.busy);
    if (free.length === 0) return null;
    const m = pick(free);
    m.busy = true;
    return m;
  }
  let dashedSearchChecked = false;
  async function serverMemberPoints(staff, m) {
    const r = await call(staff, 'GET', `/api/members?q=${encodeURIComponent(m.phone.replace(/\D/g, ''))}`);
    if (r.status !== 200 || !Array.isArray(r.data)) return null;
    const found = r.data.find((x) => x.memberId === m.memberId);
    if (!found) {
      finding('BUG', '회원', '방금 쓴 회원을 전화번호(숫자)로 찾지 못함', m.phone);
      return null;
    }
    if (!dashedSearchChecked) {
      dashedSearchChecked = true;
      const dashed = await call(staff, 'GET', `/api/members?q=${encodeURIComponent(m.phone)}`);
      if (Array.isArray(dashed.data) && !dashed.data.some((x) => x.memberId === m.memberId)) {
        finding('NOTE', '회원', '전화번호를 하이픈(-)과 함께 입력하면 회원 검색 결과가 나오지 않는다 (숫자만 넣으면 나옴)', { 입력: m.phone });
      }
    }
    return found.points;
  }

  const ceilTo = (n, unit) => Math.ceil(n / unit) * unit;
  /** 결제 수단 조합 만들기 (세션 없는 기기는 카드·QR·간편결제만) */
  function buildTenders(total, { sessionless, member, prefs }) {
    const tenders = [];
    // 결제 수단 횟수는 결제가 성공한 뒤에 센다 (잠긴 태블릿 선결제 · 거절된 결제는 세지 않는다)
    const labels = [];
    let rest = total;
    let usedPoints = 0;
    const pointUnit = IS_KR ? 100 : 1000;
    if (!sessionless && member && member.points >= pointUnit * 5 && total > pointUnit * 10 && chance(0.6)) {
      usedPoints = Math.floor(Math.min(member.points, total / 2) / pointUnit) * pointUnit;
      if (usedPoints > 0) {
        tenders.push({ tenderKind: 'POINT', amount: usedPoints });
        rest -= usedPoints;
        labels.push('결제: 포인트 사용');
      }
    }
    const cashTender = (amount) => {
      const received = chance(0.3) ? amount : ceilTo(amount, IS_KR ? pick([1000, 10000, 50000]) : pick([10000, 50000, 100000]));
      const withReceipt = IS_KR && chance(0.25);
      return { tenderKind: 'CASH', amount, cashReceived: received, ...(withReceipt ? { cashReceiptType: 'INCOME', cashReceiptIdNo: '01012345678', cashReceiptNo: String(randInt(100000000, 999999999)) } : {}) };
    };
    const kind = sessionless
      ? weighted(IS_KR ? [['CARD', 60], ['EASYPAY', 25], ['QR', 15]] : [['QR', 65], ['CARD', 35]])
      : weighted(
          prefs ??
            (IS_KR
              ? [['CARD', 48], ['CASH', 20], ['EASYPAY', 14], ['TRANSFER', 5], ['SPLIT', 8], ['VOUCHER', 5]]
              : [['QR', 42], ['CARD', 22], ['CASH', 28], ['SPLIT', 8]]),
        );
    if (kind === 'CASH') {
      tenders.push(cashTender(rest));
      labels.push('결제: 현금');
    } else if (kind === 'SPLIT' && rest >= (IS_KR ? 4000 : 40000)) {
      const cashPart = ceilTo(Math.floor(rest / 3), IS_KR ? 1000 : 10000);
      tenders.push({ tenderKind: 'CARD', amount: rest - cashPart, providerCode: IS_KR ? 'NICE' : 'BCA', acquirerCode: IS_KR ? 'SHINHAN' : null, approvalNo: String(randInt(10000000, 99999999)) });
      tenders.push(cashTender(cashPart));
      labels.push('결제: 카드 + 현금 분할');
    } else if (kind === 'VOUCHER') {
      const face = ceilTo(rest, 10000);
      if (rest * 100 >= face * 60) {
        tenders.push({ tenderKind: 'VOUCHER', amount: rest, voucherFaceTotal: face, providerCode: 'ONNURI' });
        labels.push('결제: 지류 상품권(60% 규칙)');
      } else {
        tenders.push({ tenderKind: 'CARD', amount: rest, providerCode: 'NICE', acquirerCode: 'KB', approvalNo: String(randInt(10000000, 99999999)) });
        labels.push('결제: 카드');
      }
    } else if (kind === 'CARD' || kind === 'SPLIT') {
      tenders.push({ tenderKind: 'CARD', amount: rest, providerCode: sessionless ? 'TABLE_READER' : IS_KR ? 'NICE' : 'BCA', approvalNo: String(randInt(10000000, 99999999)) });
      labels.push('결제: 카드');
    } else {
      tenders.push(manualTender(kind, rest));
      labels.push(`결제: ${kind === 'QR' ? (IS_KR ? 'QR' : 'QRIS') : kind === 'EASYPAY' ? '간편결제' : '계좌이체'}`);
    }
    return { tenders, usedPoints, labels };
  }
  /** 수기 결제 한 줄: 단말기 · QR 앱으로 받고, 직원이 단말기 영수증의 승인번호를 계산대에 넣는다 (계좌이체는 승인번호 없음) */
  function manualTender(kind, amount) {
    const approvalNo = kind === 'TRANSFER' ? null : String(randInt(10000000, 99999999));
    const providerCode = kind === 'CARD' ? (IS_KR ? 'NICE' : 'BCA') : kind === 'QR' ? (IS_KR ? 'TOSS_PAYMENTS' : 'MIDTRANS') : kind === 'EASYPAY' ? 'KAKAOPAY' : null;
    return { tenderKind: kind, amount, providerCode, ...(approvalNo ? { approvalNo } : {}) };
  }
  /** 1/N 더치페이: 결제창과 같은 splitDutchShares 로 나누고, 사람마다 자기 수단(카드 · 현금 · QR/간편결제)으로 낸다 */
  function buildDutchTenders(total, people, prefs) {
    const shares = splitDutchShares(total, people, preset.rounding);
    const sum = shares.reduce((a, b) => a + b, 0);
    if (sum !== total) finding('BUG', '더치페이', '나눈 몫의 합 ≠ 받을 금액', { total, people, shares });
    // 사람마다 자기 수단 하나 (분할 · 상품권은 한 사람 몫에 쓰지 않는다)
    const own = (prefs ?? []).filter(([k]) => ['CARD', 'CASH', 'EASYPAY', 'QR', 'TRANSFER'].includes(k));
    // 몇 명은 카드 · 현금이 섞인 순서로 낸다 (예: 3명 이상 중 일부는 카드 → 현금 → 카드, 2명 중 일부는 현금 → 카드) — 부분 반품의 현금 배분을 보려고
    const fixed = people >= 3 && chance(0.35) ? ['CARD', 'CASH', 'CARD'] : people === 2 && chance(0.25) ? ['CASH', 'CARD'] : [];
    const tenders = shares.map((amount, i) => {
      const kind = fixed[i] ?? weighted(own.length > 0 ? own : IS_KR ? [['CARD', 55], ['CASH', 20], ['EASYPAY', 15], ['QR', 10]] : [['QR', 45], ['CARD', 25], ['CASH', 30]]);
      if (kind === 'CASH') {
        const received = chance(0.4) ? amount : ceilTo(amount, IS_KR ? pick([1000, 10000]) : pick([10000, 50000]));
        return { tenderKind: 'CASH', amount, cashReceived: received };
      }
      return manualTender(kind, amount);
    });
    // 0원 몫(아주 작은 합계를 많이 나눈 경우)은 결제 줄로 넣지 않는다 — 결제창도 0원 줄은 받지 않는다
    return tenders.filter((t) => t.amount > 0);
  }

  /** 결제 확정 + 영수증 대사 + 장부 기록. 실패하면 null */
  async function checkout(actor, scenario, body, bill, ctx = {}) {
    const r = await call(actor, 'POST', '/api/checkout', body);
    // 결제 직전에 다른 기기(사장님앱 · 주방)가 품절로 바꾼 상품: 허브가 막는 것이 맞다 — 직원이 그 상품을 빼고 다시 결제한다
    if (r.status === 400 && SOLD_OUT_RE.test(String(r.data?.message ?? ''))) {
      // 그 상품이 정말 지금 품절일 때만 정상이다 (품절 표시는 허브에 보내기 전에 soldOutNow 에 넣는다)
      const msg = String(r.data.message);
      const named = products.filter((p) => msg.includes(p.name));
      if (named.some((p) => soldOutNow.has(p.productId))) {
        cover('품절 상품 결제 차단(결제 직전 품절)');
        return null;
      }
      finding('BUG', scenario, '품절이 아닌 상품을 품절이라며 결제를 거절함', { message: msg, 품절목록: [...soldOutNow].map((id) => productById.get(id)?.name) });
      return null;
    }
    if (!expectStatus(scenario, r, [200], '결제 확정', { clientTotal: bill.total, tenders: body.tenders.map((t) => `${t.tenderKind}:${t.amount}`).join(',') })) return null;
    const rc = r.data.receipt;
    const paid = r.data.payments.reduce((a, p) => a + p.amount, 0);
    if (rc.totalAmount !== bill.total) finding('BUG', '금액 대사', '영수증 합계 ≠ 화면에서 계산한 합계', { receipt: rc.totalAmount, screen: bill.total });
    if (paid !== rc.totalAmount) finding('BUG', '금액 대사', '영수증 합계 ≠ 결제 수단 합계', { receipt: rc.totalAmount, paid });
    if (rc.discountTotal !== bill.discountTotal) finding('BUG', '금액 대사', '영수증 할인액 ≠ 화면에서 계산한 할인액', { receipt: rc.discountTotal, screen: bill.discountTotal });
    if (rc.taxAmount !== bill.taxAmount) finding('BUG', '금액 대사', '영수증 세액 ≠ 화면에서 계산한 세액', { receipt: rc.taxAmount, screen: bill.taxAmount });
    if (!IS_KR && rc.totalAmount % 100 !== 0) finding('BUG', '금액 대사', '인도네시아 합계가 Rp 100 단위가 아님', rc.totalAmount);
    if (actor?.user && rc.cashierName.split(' (')[0] !== actor.user.name) finding('BUG', '기록', '영수증 계산원이 로그인한 사원이 아님', rc.cashierName);
    const cashPaid = r.data.payments.filter((p) => p.tenderKind === 'CASH').reduce((a, p) => a + p.amount, 0);
    for (const p of r.data.payments) {
      const cur = ledger.byTender.get(p.tenderKind) ?? { count: 0, amount: 0 };
      cur.count += 1;
      cur.amount += p.amount;
      ledger.byTender.set(p.tenderKind, cur);
      if (p.tenderKind === 'CASH' && p.cashReceived != null && p.cashChange != null && p.cashChange !== p.cashReceived - p.amount) {
        finding('BUG', '금액 대사', '현금 거스름돈 ≠ 받은 돈 − 결제액', { received: p.cashReceived, amount: p.amount, change: p.cashChange });
      }
    }
    ledger.gross += rc.totalAmount;
    ledger.cashSales += cashPaid;
    for (const t of body.tenders) if (t.tenderKind === 'VOUCHER' && t.voucherFaceTotal) ledger.voucherChange += t.voucherFaceTotal - t.amount;
    const payKind = ctx.dutch ? '더치페이' : r.data.payments.length > 1 ? '여러 수단(분할 · 포인트)' : '한 수단';
    ledger.receipts.set(rc.receiptId, {
      total: rc.totalAmount,
      cashPaid,
      refunded: 0,
      cashRefunded: 0,
      member: ctx.member ?? null,
      used: rc.usedPoints,
      earned: rc.earnedPoints,
      payKind,
      paidAt: Date.now(),
      // 원본 규칙 비교용: 낸 순서대로의 결제 줄과 원본 방식으로 돌려준 금액
      origPays: r.data.payments.map((p) => ({ tenderKind: p.tenderKind, amount: p.amount, refunded: 0 })),
      // 아직 취소되지 않은 카드 결제 (반품 때 카드 취소 후 재결제 규칙으로 따라간다)
      cards: r.data.payments.filter((p) => p.tenderKind === 'CARD').map((p) => ({ paymentId: p.paymentId, amount: p.amount })),
    });
    if (!paidDeleteChecked && ledger.receipts.size >= 5) {
      paidDeleteChecked = true;
      const del = await call(manager, 'DELETE', `/api/orders/${rc.ticketId}`);
      const after = sql('select status from order_tickets where ticket_id = ?', rc.ticketId)[0]?.status;
      if (del.status === 200 || after !== 'PAID') {
        finding('BUG', '주문 취소', '이미 결제된 주문을 "주문 삭제"로 지울 수 있음 (영수증은 남고 주문만 취소 상태가 됨)', { status: del.status, 주문상태: after, receiptId: rc.receiptId });
        openedDb.sqlite.prepare("update order_tickets set status = 'PAID' where ticket_id = ?").run(rc.ticketId); // 뒤 대사가 흐트러지지 않게 되돌린다
      } else {
        cover('보안: 결제된 주문 삭제 거절');
      }
    }
    if (ctx.wantCallNo && rc.callNo == null) finding('BUG', scenario, '선불·포장 주문인데 호출번호가 없음', rc.receiptId);
    // 회원 포인트: 결제 전 잔액 − 사용 + 적립 = 결제 후 잔액
    if (ctx.member) {
      const m = ctx.member;
      const expected = m.points - rc.usedPoints + rc.earnedPoints;
      const actual = await serverMemberPoints(actor, m);
      if (actual !== null && actual !== expected) finding('BUG', '회원 포인트', '결제 후 포인트 잔액이 맞지 않음', { before: m.points, used: rc.usedPoints, earned: rc.earnedPoints, actual });
      m.preSalePoints = m.points;
      if (actual !== null) m.points = actual;
      if (rc.earnedPoints > 0) cover('회원: 포인트 적립');
    }
    return r.data;
  }

  /** 🔒 카드 취소 후 재결제 확인: 반품 기록 · 취소된 카드 · 카드 차액 영수증이 계획(core)과 같은지, 장부에 반영 */
  async function checkCardRefund(staff, receiptId, entry, plan, rec, reapprovals, step) {
    if (rec.cashRefundAmount !== plan.cashRefund) finding('BUG', '반품 카드 재결제', '현금 반품액 ≠ 규칙(카드 먼저, 모자라면 현금)', { 영수증: receiptId, 계획: plan.cashRefund, 허브: rec.cashRefundAmount, step });
    if ((rec.cardCancelAmount ?? 0) !== plan.cardCancelTotal) finding('BUG', '반품 카드 재결제', '카드 취소액 ≠ 규칙', { 영수증: receiptId, 계획: plan.cardCancelTotal, 허브: rec.cardCancelAmount, step });
    if ((rec.cardReapprovalAmount ?? 0) !== plan.reapprovalTotal) finding('BUG', '반품 카드 재결제', '카드 재결제액 ≠ 규칙', { 영수증: receiptId, 계획: plan.reapprovalTotal, 허브: rec.cardReapprovalAmount, step });
    if (plan.cardCancels.length === 0) return;
    const cr = extra.cardRefund;
    cr.refunds += 1;
    const k = cr.byKind.get(entry.payKind) ?? { refunds: 0, cancel: 0, reapproval: 0 };
    k.refunds += 1;
    k.cancel += plan.cardCancelTotal;
    k.reapproval += plan.reapprovalTotal;
    cr.byKind.set(entry.payKind, k);
    ledger.cardCancel += plan.cardCancelTotal;
    const canceled = new Set(plan.cardCancels.map((c) => c.paymentId));
    entry.cards = entry.cards.filter((c) => !canceled.has(c.paymentId));
    const multiCard = plan.cardCancels.length > 1;
    cover(plan.reapprovals.length > 0 ? '반품: 카드 취소 후 차액 재결제' : '반품: 카드 취소만(재결제 없음)');
    if (entry.payKind === '더치페이') cover('반품: 더치페이 마지막 카드부터 취소');
    if (multiCard) cover('반품: 카드 두 장 이상 취소');
    if (plan.reapprovals.length === 0) {
      cr.cancelOnly += 1;
      if (rec.reapprovalReceiptId) finding('BUG', '반품 카드 재결제', '다시 결제할 금액이 없는데 카드 차액 영수증이 생김', { 영수증: receiptId, 차액영수증: rec.reapprovalReceiptId });
      return;
    }
    cr.withReapproval += 1;
    if (!rec.reapprovalReceiptId) {
      finding('BUG', '반품 카드 재결제', '카드 차액 영수증이 없음', { 영수증: receiptId, 재결제: plan.reapprovalTotal });
      return;
    }
    const ra = await call(staff, 'GET', `/api/receipts/${rec.reapprovalReceiptId}`);
    if (!expectStatus('반품 카드 재결제', ra, [200], '카드 차액 영수증 조회')) return;
    const rr = ra.data;
    if (rr.receipt.originReceiptId !== receiptId) finding('BUG', '반품 카드 재결제', '카드 차액 영수증의 원 영수증이 다름', { 영수증: receiptId, origin: rr.receipt.originReceiptId });
    if (rr.receipt.totalAmount !== plan.reapprovalTotal) finding('BUG', '반품 카드 재결제', '카드 차액 영수증 합계 ≠ 재결제액', { 계획: plan.reapprovalTotal, 영수증: rr.receipt.totalAmount });
    if (rr.lines.length !== 0) finding('BUG', '반품 카드 재결제', '카드 차액 영수증에 상품 줄이 있음', rr.lines.length);
    const sent = reapprovals.map((x) => x.approvalNo).join(',');
    const saved = rr.payments.map((p) => p.approvalNo).join(',');
    if (sent !== saved) finding('BUG', '반품 카드 재결제', '넣은 승인번호와 저장된 승인번호가 다름', { sent, saved });
    const amounts = rr.payments.map((p) => p.amount).join(',');
    if (amounts !== plan.reapprovals.map((x) => x.amount).join(',')) finding('BUG', '반품 카드 재결제', '다시 결제한 카드 금액이 규칙과 다름', { 계획: plan.reapprovals, 허브: amounts });
    for (const p of rr.payments) {
      if (p.tenderKind !== 'CARD') finding('BUG', '반품 카드 재결제', '카드 차액 영수증에 카드 아닌 결제', p.tenderKind);
      entry.cards.push({ paymentId: p.paymentId, amount: p.amount });
      const cur = ledger.byTender.get('CARD') ?? { count: 0, amount: 0 };
      cur.count += 1;
      cur.amount += p.amount;
      ledger.byTender.set('CARD', cur);
    }
    ledger.cardReapproval += rr.receipt.totalAmount;
    ledger.reapprovalReceipts += 1;
    if (cr.samples.length < 8) {
      cr.samples.push({ 영수증: receiptId, 종류: entry.payKind, 단계: step, 결제: entry.origPays.map((p) => `${p.tenderKind}:${p.amount}`).join(','), 반품액: rec.amount, 카드취소: rec.cardCancelAmount, 재결제: rec.cardReapprovalAmount, 현금반품: rec.cashRefundAmount, 차액영수증: rr.receipt.receiptNo });
    }
    // 직원이 목록에서 차액 영수증을 잘못 골라 반품하려 하면 막혀야 한다 (하루 몇 번만)
    if (cr.originRejected < 3 && chance(0.2)) {
      const wrong = await call(staff, 'POST', `/api/receipts/${rec.reapprovalReceiptId}/refund`, { reason: '시뮬레이션 반품(차액 영수증 잘못 고름)' });
      // 반품 권한이 없는 사원은 권한에서 먼저 막힌다(403) — 권한이 있으면 차액 영수증이라 409
      const want = hasPerm(staff, 'RCPT_REFUND') ? 409 : 403;
      if (wrong.status === want) {
        cr.originRejected += 1;
        cover(want === 409 ? '반품: 카드 차액 영수증 직접 반품 거절' : '반품: 카드 차액 영수증 직접 반품 — 권한 없는 사원 거절');
      } else expectStatus('반품 카드 재결제', wrong, [want], '카드 차액 영수증 직접 반품');
    }
  }

  /** 반품 (전액 또는 부분). 캐셔는 승인 건이 있어야 한다 */
  async function refundFlow(station, receiptId, member, partialP = 0.5) {
    await station.lock.run(async () => {
      await human(20, 60); // 영수증을 받아 찾고 사유를 듣는다
      const staff = station.staff;
      const det = await call(staff, 'GET', `/api/receipts/${receiptId}`);
      if (!expectStatus('반품', det, [200], '영수증 조회')) return;
      const rc = det.data.receipt;
      const partialLine = det.data.lines.find((l) => l.qty - l.refundedQty >= 1 && !l.complimentaryYn && (det.data.lines.length > 1 || l.qty > 1));
      const steps = partialLine && chance(partialP) ? (chance(0.5) ? ['PARTIAL', 'FULL'] : ['PARTIAL']) : ['FULL'];
      for (const step of steps) {
        const cur = (await call(staff, 'GET', `/api/receipts/${receiptId}`)).data;
        const remaining = cur.receipt.totalAmount - cur.receipt.refundedAmount;
        if (remaining <= 0) break;
        const selected = step === 'PARTIAL' ? { [partialLine.lineId]: 1 } : undefined;
        const amount =
          step === 'PARTIAL'
            ? quotePartialRefund({
                receiptTotal: cur.receipt.totalAmount,
                alreadyRefundedTotal: cur.receipt.refundedAmount,
                lines: cur.lines.map((l) => ({ lineId: l.lineId, totalQty: l.qty, refundedQty: l.refundedQty, lineNetAmount: l.lineNetAmount })),
                selectedQtyByLine: selected,
                rounding: preset.rounding,
              })
            : remaining;
        if (amount <= 0) {
          cover('반품: 부분 반품 금액 0 (건너뜀)');
          continue;
        }
        let approvalId;
        if (!hasPerm(staff, 'RCPT_REFUND')) {
          const denied = await call(staff, 'POST', `/api/receipts/${receiptId}/refund`, { reason: '시뮬레이션 반품', selectedQtyByLine: selected });
          if (denied.status === 403) cover('반품: 권한 없는 사원 거절');
          else expectStatus('반품', denied, [403], '권한 없는 사원의 반품');
          const ap = await obtainApproval(staff, 'REFUND', amount, `${step === 'PARTIAL' ? '부분' : '전액'} 반품`);
          if (!ap) return;
          approvalId = ap.approvalId;
        }
        // 🔒 카드가 있으면 늘 카드를 통째로 취소하고 차액을 다시 결제 (core planRefundTenders — 계산대 화면과 같은 계산)
        const entry0 = ledger.receipts.get(receiptId);
        // 돈 몫은 단수 단위로 반올림하고 차이는 포인트로 (core refundPointShare)
        const shareOf = (whole, refundedTotal) => refundPointShare({ usedPoints: whole, refundedTotal, receiptTotal: cur.receipt.totalAmount, roundingUnit: preset.rounding.unit });
        const plan = planRefundTenders({
          refundAmount: amount,
          returnedPoints: shareOf(entry0.used, cur.receipt.refundedAmount + amount) - shareOf(entry0.used, cur.receipt.refundedAmount),
          cashAvailable: entry0.cashPaid - entry0.cashRefunded,
          cards: entry0.cards,
        });
        // 직원이 단말기에서 카드를 취소하고 다시 결제한 뒤 새 승인번호를 넣는다
        if (plan.cardCancels.length > 0) await human(30, 70);
        const reapprovals = plan.reapprovals.map(() => ({ approvalNo: String(randInt(10000000, 99999999)) }));
        await human(10, 30);
        // 반품 창이 한 번 정해 보내는 요청 번호 (계산대 ReceiptsRefundView 와 같다) — 같은 번호를 다시 보내도 반품은 한 번
        const refundRequestId = `sim-rfd-${receiptId}-${step}-${Math.floor(rnd() * 1e9).toString(36)}`;
        const refundBody = { reason: '시뮬레이션 반품', selectedQtyByLine: selected, approvalId, employeeName: '화면이 보낸 이름', reapprovals, requestId: refundRequestId };
        const dup = chance(0.15);
        const [r, r2] = await Promise.all([
          call(staff, 'POST', `/api/receipts/${receiptId}/refund`, refundBody),
          dup ? call(staff, 'POST', `/api/receipts/${receiptId}/refund`, refundBody) : Promise.resolve(null),
        ]);
        if (!expectStatus('반품', r, [200], `${step === 'PARTIAL' ? '부분' : '전액'} 반품 실행`, { amount })) return;
        if (r2) {
          // 두 번 눌림 · 재전송: 같은 결과, 반품 기록 한 건
          if (r2.status !== 200 || r2.data.refunds.length !== r.data.refunds.length || r2.data.receipt.refundedAmount !== r.data.receipt.refundedAmount) {
            finding('BUG', '반품 요청 번호', '같은 요청 번호의 반품이 두 번 처리됨', { status: r2.status, a: r.data.receipt.refundedAmount, b: r2.data?.receipt?.refundedAmount });
          } else cover('반품: 같은 요청 번호 두 번 → 한 번만');
        }
        if (approvalId) consumedApprovals.push(approvalId);
        const refunded = r.data.receipt.refundedAmount - cur.receipt.refundedAmount;
        if (refunded !== amount) finding('BUG', '금액 대사', '실제 반품액 ≠ 화면에서 계산한 반품액', { screen: amount, server: refunded, step });
        const rec = r.data.refunds[0];
        // A2 반품 세금: 판매 때 규칙(영수증 스냅샷)으로 반품 줄에 판매와 같은 계산 — 시뮬레이터가 따로 계산한 몫 = 허브가 저장한 몫
        {
          const KEYS = ['taxAmount', 'serviceCharge', 'taxableSupply', 'taxFreeAmount', 'roundingDelta'];
          const prior = Object.fromEntries(KEYS.map((k) => [k, cur.refunds.reduce((a, x) => a + (x[k] ?? 0), 0)]));
          const qtyOf = selected ?? Object.fromEntries(cur.lines.map((l) => [l.lineId, l.qty - l.refundedQty]));
          const base = { receipt: cur.receipt, prior, priorAmount: cur.receipt.refundedAmount, refundAmount: refunded };
          const snap = parseSaleTaxSnapshot(cur.receipt.taxSnapshotJson);
          const expected = snap
            ? refundTaxParts({
                ...base,
                snapshot: snap,
                serviceType: cur.receipt.serviceType,
                lines: cur.lines
                  .map((l) => ({ l, add: Math.max(0, Math.min(l.qty - l.refundedQty, qtyOf[l.lineId] ?? 0)) }))
                  .filter((x) => x.add > 0 && x.l.qty > 0)
                  .map(({ l, add }) => ({ net: Math.floor((l.lineNetAmount * add) / l.qty), taxCategory: l.taxCategory, takeout: !!l.takeoutYn })),
              })
            : ratioRefundTaxParts(base);
          const diff = KEYS.filter((k) => expected[k] !== rec[k]);
          if (diff.length) finding('BUG', '반품 세금', '허브가 저장한 반품 세금 몫 ≠ 판매 때 규칙으로 다시 계산한 몫', { 영수증: receiptId, step, 칸: diff, expected, hub: Object.fromEntries(KEYS.map((k) => [k, rec[k]])) });
          else cover(step === 'PARTIAL' ? '반품 세금: 부분 반품 몫 = 다시 계산한 값' : '반품 세금: 전액(마지막) 반품 = 남은 몫');
        }
        if (rec.employeeName !== staff.user.name) finding('BUG', '기록', '반품 처리자가 로그인한 사원이 아님', rec.employeeName);
        const entry = ledger.receipts.get(receiptId);
        entry.refunded += refunded;
        entry.cashRefunded += rec.cashRefundAmount;
        await checkCardRefund(staff, receiptId, entry, plan, rec, reapprovals, step);
        ledger.refunds += refunded;
        ledger.cashRefunds += rec.cashRefundAmount;
        extra.refundReceipts.add(receiptId);
        cover(step === 'PARTIAL' ? '반품: 부분' : '반품: 전액(잔여 포함)');
        if (entry.payKind === '더치페이') cover(step === 'PARTIAL' ? '반품: 더치페이 영수증 부분' : '반품: 더치페이 영수증 전액(잔여 포함)');
        // 원본 POS 규칙(refundPayments): 남은 금액 전부면 낸 순서대로, 일부면 마지막에 낸 결제부터 — 결제 줄마다 배분
        if (entry.origPays) {
          const remainingBefore = cur.receipt.totalAmount - cur.receipt.refundedAmount;
          let left = refunded;
          let origCash = 0;
          for (const p of refunded === remainingBefore ? entry.origPays : [...entry.origPays].reverse()) {
            if (!left) break;
            const a = Math.min(left, p.amount - p.refunded);
            if (a > 0) {
              p.refunded += a;
              left -= a;
              if (p.tenderKind === 'CASH') origCash += a;
            }
          }
          const pd = extra.policyDiff;
          pd.refunds += 1;
          const mixedCash = entry.origPays.length > 1 && entry.origPays.some((p) => p.tenderKind === 'CASH') && entry.origPays.some((p) => p.tenderKind !== 'CASH');
          if (mixedCash && refunded < remainingBefore) pd.mixedPartial += 1;
          pd.liteCash += rec.cashRefundAmount;
          pd.origCash += origCash;
          if (origCash !== rec.cashRefundAmount) {
            pd.diffCount += 1;
            pd.diffAbs += Math.abs(origCash - rec.cashRefundAmount);
            const k = pd.byKind.get(entry.payKind) ?? { count: 0, abs: 0 };
            k.count += 1;
            k.abs += Math.abs(origCash - rec.cashRefundAmount);
            pd.byKind.set(entry.payKind, k);
            if (pd.samples.length < 10) {
              pd.samples.push({ 영수증: receiptId, 종류: entry.payKind, 단계: step, 결제: entry.origPays.map((p) => `${p.tenderKind}:${p.amount}`).join(','), 반품액: refunded, Lite현금: rec.cashRefundAmount, 원본현금: origCash });
            }
          }
        }
        if (r.data.receipt.refundedAmount === r.data.receipt.totalAmount) {
          if (r.data.receipt.status !== 'REFUNDED') finding('BUG', '반품', '전액 반품됐는데 상태가 REFUNDED 가 아님', r.data.receipt.status);
          if (entry.cashRefunded !== entry.cashPaid) finding('BUG', '금액 대사', '전액 반품의 현금 환불 합 ≠ 현금으로 받은 금액', { cashPaid: entry.cashPaid, cashRefunded: entry.cashRefunded });
        }
        if (member) {
          // 반품은 그 영수증에서 쓴 포인트를 반품 비율(누적)만큼 돌려주고 적립분을 같은 비율만큼 거둔다 — 반품 직전 잔액에서 따라간다
          // (반품하러 온 때는 그 회원이 그 뒤에 다른 결제를 했을 수 있어 "결제 전 잔액"과는 비교하지 않는다)
          const total = cur.receipt.totalAmount;
          const share = (whole, refundedTotal) => (refundedTotal >= total || total <= 0 ? whole : Math.floor((whole * refundedTotal) / total));
          const newRefunded = r.data.receipt.refundedAmount;
          const pts = (refundedTotal) => refundPointShare({ usedPoints: entry.used, refundedTotal, receiptTotal: total, roundingUnit: preset.rounding.unit });
          const dUsed = pts(newRefunded) - pts(cur.receipt.refundedAmount);
          const dEarned = share(entry.earned, newRefunded) - share(entry.earned, cur.receipt.refundedAmount);
          const expected = Math.max(0, member.points + dUsed - dEarned);
          const actual = await serverMemberPoints(staff, member);
          if (actual !== null && actual !== expected) {
            finding('BUG', '회원 포인트', '반품 뒤 포인트 잔액 ≠ 반품 전 잔액 + 돌려준 사용분 − 거둔 적립분', { before: member.points, dUsed, dEarned, expected, actual, step });
          }
          if (actual !== null) member.points = actual;
        }
      }
    });
  }

  /** 계산대에서 결제: 할인(권한·승인) · 회원 · 결제 수단 */
  async function payAtPos(station, scenario, base, calcLines, serviceType, opts = {}) {
    const staff = station.staff;
    let discount = null;
    // 골라서 먼저 결제 · 마지막 결제: 결제창은 허브가 정한 금액(quote)을 그대로 받는다 (할인은 이 흐름에서 넣지 않는다)
    let bill = opts.quoteBill ?? clientBill(calcLines, serviceType, null);
    let discountApprovalId = null;
    if (!opts.quoteBill && bill.total > (IS_KR ? 6000 : 60000) && chance(0.16)) {
      const want = chance(0.5)
        ? { type: 'AMOUNT', value: IS_KR ? pick([1000, 2000, 3000]) : pick([5000, 10000, 20000]) }
        : { type: 'PERCENT', value: pick([5, 10, 20]) * 100 };
      const withDiscount = clientBill(calcLines, serviceType, want);
      if (hasPerm(staff, 'DISCOUNT')) {
        discount = want;
        bill = withDiscount;
        cover(`할인: 권한자 직접 (${want.type === 'AMOUNT' ? '정액' : '정률'})`);
      } else {
        const denied = await call(staff, 'POST', '/api/checkout', { ...base, serviceType, orderDiscount: want, tenders: [{ tenderKind: 'CARD', amount: withDiscount.total, approvalNo: '30010001' }] });
        if (denied.status === 403) cover('할인: 권한 없는 사원 거절');
        else expectStatus(scenario, denied, [403], '권한 없는 사원의 할인 결제');
        const ap = await obtainApproval(staff, 'DISCOUNT', withDiscount.discountTotal, `결제 할인 -${withDiscount.discountTotal}`);
        if (ap) {
          discount = want;
          bill = withDiscount;
          discountApprovalId = ap.approvalId;
        }
      }
    }
    // 1/N 더치페이: 페르소나 확률대로, 함께 온 인원(2명 이상) 안에서만 나눈다 (회원 포인트 없이)
    const persona = opts.persona ?? null;
    const party = opts.party ?? 1;
    const dutchMax = Math.min(party, persona?.dutchMax ?? 4);
    const people = serviceType === 'DINE_IN' && !opts.noDutch && dutchMax >= 2 && bill.total >= (IS_KR ? 4000 : 40000) && chance(persona?.dutchP ?? 0) ? randInt(2, dutchMax) : 0;
    if (people > party) finding('SIM', '더치페이', '함께 온 인원보다 많은 사람으로 나눔 (시뮬레이터 오류)', { people, party });
    const member = !people && chance(persona?.memberP ?? 0.25) ? await pickMember(staff, persona?.memberP === 1) : null;
    const prefs = persona?.pay?.[COUNTRY] ?? null;
    await human(20, 50);
    let tenders;
    let labels;
    let freeSale = null;
    if (bill.total === 0) {
      // 전부 무상 증정이라 받을 돈이 0원: 계산대는 결제 줄 없이 종결한다 (0원 결제 줄은 허브가 받지 않는다)
      // 🔒 2026-12-10: 승인 · 사유 없는 0원 결제는 허브가 거절한다 → FREE_SALE 승인 + 사유로 무료 영수증
      const bare = await call(staff, 'POST', '/api/checkout', { ...base, serviceType, orderDiscount: discount, tenders: [], discountApprovalId });
      if (bare.status === 400 && bare.data?.code === 'FREE_SALE_APPROVAL_REQUIRED') cover('0원 주문: 승인 없는 결제 거절');
      else {
        finding('BUG', scenario, '승인 · 사유 없는 0원 결제를 허브가 거절하지 않음', { status: bare.status, code: bare.data?.code });
        return null;
      }
      // 승인 금액 = 주문 금액(grossSubtotal — 무상 증정 줄은 0), 계산대 결제창과 같다. 허브는 이 금액 이내인지 본다
      const ap = await obtainApproval(staff, 'FREE_SALE', bill.grossSubtotal, '0원 무료 영수증');
      if (!ap) {
        if (base.ticketId) await call(manager, 'DELETE', `/api/orders/${base.ticketId}`);
        cover('0원 주문: 승인을 못 받아 주문 삭제');
        return null;
      }
      freeSale = { reason: '시뮬레이션 무료 제공', approvalId: ap.approvalId };
      tenders = [];
      labels = ['결제: 0원(전부 무상 증정)', '0원 주문: 승인 + 사유로 무료 영수증'];
    } else if (people) {
      tenders = buildDutchTenders(bill.total, people, prefs);
      await human(15 * people, 40 * people); // 사람마다 카드를 꽂거나 현금을 낸다
      labels = [`결제: 1/N 더치페이 (${people}명)`];
    } else {
      ({ tenders, labels } = buildTenders(bill.total, { sessionless: false, member, prefs }));
    }
    const body = { ...base, serviceType, orderDiscount: discount, tenders, memberId: member?.memberId ?? null, discountApprovalId, cashierName: '화면이 보낸 이름', ...(freeSale ? { freeSale } : {}) };
    const done = await checkout(staff, scenario, body, bill, { member, wantCallNo: opts.wantCallNo, dutch: people > 0 });
    if (done) for (const l of labels) cover(l);
    if (done && people) {
      personaStat(persona, 'dutch');
      if (tenders.map((t) => t.tenderKind).join('>').includes('CARD>CASH>CARD')) cover('더치페이: 결제 순서 CARD → CASH → CARD');
      extra.dutch += 1;
      extra.dutchPeople += people;
      for (const t of tenders) extra.dutchByTender.set(t.tenderKind, (extra.dutchByTender.get(t.tenderKind) ?? 0) + 1);
      if (done.payments.length !== tenders.length) finding('BUG', '더치페이', '사람 수만큼 넣은 결제 줄 수 ≠ 영수증의 결제 줄 수', { sent: tenders.length, saved: done.payments.length });
    }
    if (done && discountApprovalId && !freeSale) consumedApprovals.push(discountApprovalId);
    if (done && freeSale) consumedApprovals.push(freeSale.approvalId);
    if (!done && member) member.busy = false;
    return done ? { ...done, member } : null;
  }

  // 결제가 끝나면 회원을 놓아 준다 (반품은 RETURNER 페르소나가 따로 찾아와서 한다)
  const afterSale = async (station, sale) => {
    if (sale?.member) sale.member.busy = false;
    // 한국: 결제 뒤 손님이 현금영수증을 요청 → 직원이 단말기에서 발급하고 승인번호만 계산대에 기록 (2026-12-10, 번호는 단말기 값)
    const cash = IS_KR ? sale?.payments?.find((p) => p.tenderKind === 'CASH' && !p.cashReceiptNo) : null;
    if (!cash || !chance(0.08)) return;
    await human(20, 60);
    const path = `/api/receipts/${sale.receipt.receiptId}/payments/${cash.paymentId}/cash-receipt`;
    const no = String(randInt(100000000, 999999999));
    const r = await call(station.staff, 'POST', path, { cashReceiptType: chance(0.8) ? 'INCOME' : 'EXPENSE', cashReceiptNo: no });
    if (r.status === 409 && r.data?.code === 'CASH_RECEIPT_REFUNDED') return; // 그사이 전액 반품된 영수증
    if (!expectStatus('현금영수증 사후 기록', r, [200], '현금영수증 기록')) return;
    const saved = r.data.payments.find((p) => p.paymentId === cash.paymentId);
    if (saved?.cashReceiptNo !== no) finding('BUG', '현금영수증 사후 기록', '기록한 승인번호가 그 결제 행에 남지 않음', { sent: no, saved: saved?.cashReceiptNo });
    else cover('현금영수증: 결제 뒤 단말기 승인번호 기록');
    const again = await call(station.staff, 'POST', path, { cashReceiptType: 'INCOME', cashReceiptNo: '1' });
    if (again.status === 409) cover('현금영수증: 이미 기록된 결제는 다시 쓰지 않음');
    else finding('BUG', '현금영수증 사후 기록', '이미 번호가 있는 결제에 다시 기록됨', { status: again.status });
  };

  // 페르소나별 통계 (자가 개선 판단용)
  const personaStats = new Map();
  function personaStat(persona, key, n = 1) {
    if (!persona) return;
    const s = personaStats.get(persona.key) ?? { name: persona.name, arrived: 0, sales: 0, dutch: 0, split: 0, waits: 0, balked: 0, turnedAway: 0, occupancyMin: 0, seated: 0, addOrders: 0, refunds: 0, exchanges: 0 };
    s[key] += n;
    personaStats.set(persona.key, s);
  }

  /** 반품 · 교환하러 온 손님: 그날 결제한 영수증(20분 이상 지난 것)을 들고 온다. 교환이면 반품 뒤 새로 포장 주문 */
  async function returnVisit(persona) {
    const now = Date.now();
    const cands = [...ledger.receipts.entries()].filter(([, e]) => e.refunded < e.total && e.total > 0 && (now - e.paidAt) * SPEED >= 20 * 60_000 && !(e.member?.busy) && !e.refundBusy);
    if (cands.length === 0) return false;
    const dutch = cands.filter(([, e]) => e.payKind === '더치페이');
    // 현금이 섞인 여러 수단 영수증 (더치페이 · 카드+현금 분할 · 포인트+현금)
    const mixedCash = cands.filter(([, e]) => e.origPays.length > 1 && e.origPays.some((p) => p.tenderKind === 'CASH') && e.origPays.some((p) => p.tenderKind !== 'CASH'));
    // 카드가 든 영수증 (카드 취소 후 재결제 — 카드만 · 카드+현금 · 더치페이)
    const withCard = cands.filter(([, e]) => e.cards.length > 0);
    const [receiptId, entry] =
      mixedCash.length > 0 && chance(persona.mixedCashReceiptP)
        ? pick(mixedCash)
        : withCard.length > 0 && chance(persona.cardReceiptP)
          ? pick(withCard)
          : dutch.length > 0 && chance(persona.dutchReceiptP)
            ? pick(dutch)
            : pick(cands);
    if (entry.member) entry.member.busy = true;
    // 영수증 한 장은 손님 한 명이 들고 온다 — 반품하는 동안 다른 반품 손님이 같은 영수증을 고르지 않게
    entry.refundBusy = true;
    try {
      // 여러 수단으로 낸 영수증은 대개 한 사람 몫(일부)만 반품한다
      await refundFlow(pickStation(), receiptId, entry.member, entry.origPays.length > 1 ? persona.partialMultiP : persona.partialP);
    } finally {
      if (entry.member) entry.member.busy = false;
      entry.refundBusy = false;
    }
    personaStat(persona, 'refunds');
    if (chance(persona.exchangeP)) {
      personaStat(persona, 'exchanges');
      cover('교환: 반품 뒤 새로 주문');
      await counterOrder(MODE === 'PREPAID' ? 'PREPAID_TAKEOUT' : 'TAKEOUT_POSTPAID', EXCHANGE_ORDER);
    }
    return true;
  }

  // ------------------------------------------------------------------ 손님 흐름: 후불(테이블)
  /** 테이블 주문의 일부 품목을 포장으로 (손님이 남은 음식 · 집에 가져갈 것을 포장해 달라고 함) */
  const withTakeout = (lines, p) => {
    if (lines.length < 2 || !chance(p)) return lines;
    // 포장 품목은 한두 개 — 전부 포장이면 테이블 식사가 아니다
    const k = randInt(1, Math.min(2, lines.length - 1));
    const idx = new Set([...lines.keys()].sort(() => rnd() - 0.5).slice(0, k));
    return lines.map((l, i) => (idx.has(i) ? { ...l, takeout: true } : l));
  };
  /** 포장 품목이 든 테이블 주문은 픽업 모니터에 뜨지 않아야 한다 (테이블로 가져다준다) */
  async function checkTakeoutNotOnPickup(ticketId) {
    const board = await call(null, 'GET', '/api/kds/board');
    const cards = Array.isArray(board.data) ? board.data.filter((t) => t.ticketId === ticketId) : [];
    if (cards.some((t) => t.isPickupTarget)) finding('BUG', '테이블 포장', '포장 품목이 든 테이블 주문이 픽업 모니터 대상으로 뜸', { ticketId, cards: cards.map((t) => t.stationCode) });
    else if (cards.length > 0) cover('테이블 포장: 픽업 모니터에 뜨지 않음');
  }

  /** 후불 테이블 식사 한 팀 (페르소나가 인원 · 주문 · 체류 · 결제를 정한다). 테이블은 도착 루프에서 이미 받아 왔다 */
  async function dineInPostpaid(persona, seated) {
    const party = randInt(persona.party[0], persona.party[1]);
    let table = seated[0];
    let second = seated[1] ?? null; // 단체: 두 테이블을 붙여 앉는다
    const scenario = '후불 테이블';
    const since = Date.now();
    personaStat(persona, 'seated');
    try {
      // 정리가 끝나 비운 테이블에는 열린 주문이 없어야 한다
      for (const t of seated) {
        const prev = await call(null, 'GET', `/api/orders/by-table/${t.tableId}`);
        if (prev.data?.ticket) finding('BUG', '테이블 정리', '새 손님이 앉은 테이블에 앞 손님의 주문이 남아 있음', { tableId: t.tableId, status: prev.data.ticket.status });
      }
      // 1차 주문: 계산대 직원이 받거나, 손님이 테이블오더 태블릿으로 넣는다
      const viaTablet = chance(persona.tabletP);
      let order;
      let firstLines = withTakeout(pickLines(persona), persona.takeoutLineP);
      if (viaTablet) {
        await human(40, 120);
        order = await submitOrder(null, scenario, { tableId: table.tableId, serviceType: 'DINE_IN', channel: 'TABLE_ORDER', lines: firstLines });
        cover('주문: 테이블오더 태블릿');
        if (firstLines.some((l) => l.takeout)) cover('테이블 포장: 손님이 태블릿 장바구니에서 포장 표시');
      } else {
        const st = pickStation();
        order = await st.lock.run(async () => {
          await human(15, 40);
          firstLines = await maybeComplimentary(st.staff, firstLines);
          const res = await submitOrder(st.staff, scenario, { tableId: table.tableId, guestCount: party, channel: st.staff === cashier ? 'MAIN_POS' : 'SUB_POS', lines: firstLines });
          if (res) cover(`주문: ${st.staff === cashier ? '메인 계산대' : '보조 계산대'}`);
          if (res && firstLines.some((l) => l.takeout)) cover('테이블 포장: 직원이 계산대 주문 줄에 포장 표시');
          return res;
        });
      }
      if (!order) return;
      let ticketId = order.ticket.ticketId;

      // 단체: 붙인 둘째 테이블에서도 주문하고, 계산을 하나로 하려고 직원이 첫 테이블로 합석 처리한다 (둘째 테이블은 나갈 때까지 쓴다)
      if (second) {
        await human(30, 90);
        const more = await submitOrder(chance(0.5) ? null : manager, scenario, { tableId: second.tableId, serviceType: 'DINE_IN', channel: 'TABLE_ORDER', lines: pickLines(persona) });
        if (more) {
          const r = await call(manager, 'POST', '/api/tables/move-merge', { fromTableId: second.tableId, toTableId: table.tableId });
          if (expectStatus(scenario, r, [200], '단체 합석')) {
            if (r.data.action !== 'MERGED') finding('BUG', scenario, '식사 중인 테이블로 옮겼는데 MERGED 가 아님', r.data.action);
            ticketId = r.data.ticketId ?? ticketId;
            cover('합석: 단체가 두 테이블을 붙여 한 계산으로');
          }
        }
      }
      if ((await call(manager, 'GET', `/api/orders/${ticketId}`)).data?.lines?.some((l) => l.status === 'ACTIVE' && l.takeoutYn)) {
        extra.tableTakeoutTickets += 1;
        await simSleep(2);
        await checkTakeoutNotOnPickup(ticketId);
      }

      const stay = persona.staySec[0] + rnd() * (persona.staySec[1] - persona.staySec[0]);
      if (chance(persona.callStaffP)) {
        await human(60, 300);
        const r = await call(null, 'POST', '/api/table-order/call-staff', { tableId: table.tableId, tableLabel: table.label, requestKind: pick(['물', '앞접시', '직원 호출']) });
        if (expectStatus(scenario, r, [200], '직원 호출')) cover('테이블오더: 직원 호출');
      }
      // 추가 주문: 식사 중에 몇 번 (늦게 와서 많이 시키는 손님 · 단체는 여러 회차)
      let spent = 0;
      for (let round = 0; round < persona.addRounds && chance(persona.addOrderP); round++) {
        const gap = Math.min(stay * 0.25, 120 + rnd() * 600);
        await simSleep(gap);
        spent += gap;
        const more = await submitOrder(chance(persona.tabletP) ? null : manager, scenario, { tableId: table.tableId, serviceType: 'DINE_IN', channel: 'TABLE_ORDER', lines: pickLines(persona).slice(0, 2) });
        if (more) {
          if (more.ticket.ticketId !== ticketId) finding('BUG', scenario, '같은 테이블의 추가 주문이 다른 주문서로 들어감', { first: ticketId, second: more.ticket.ticketId });
          cover(`주문: 추가 주문(${round + 2}회차)`);
          personaStat(persona, 'addOrders');
        }
      }
      if (chance(0.04)) {
        // 손님이 먹다가 "이건 포장해 주세요" — 직원이 계산대 주문 줄에서 포장으로 바꾼다
        const st = pickStation();
        const det = await call(st.staff, 'GET', `/api/orders/${ticketId}`);
        const cand = det.data?.lines?.filter((l) => l.status === 'ACTIVE' && !l.takeoutYn && !l.paidReceiptId) ?? [];
        if (cand.length >= 2) {
          const r = await call(st.staff, 'POST', `/api/orders/${ticketId}/lines/${pick(cand).lineId}/takeout`, { takeout: true });
          if (expectStatus(scenario, r, [200], '주문 줄 포장으로 바꾸기')) cover('테이블 포장: 식사 중 직원이 줄을 포장으로 바꿈');
        }
      }

      const change = weighted(persona.changes);
      if (change === 'VOID_LINE' || change === 'VOID_LAST') {
        const det = await call(manager, 'GET', `/api/orders/${ticketId}`);
        const active = det.data?.lines?.filter((l) => l.status === 'ACTIVE') ?? [];
        if (change === 'VOID_LINE' && active.length >= 2) {
          const denied = await call(cashier, 'POST', `/api/orders/${ticketId}/lines/${active[0].lineId}/void`, {});
          if (denied.status === 403) cover('줄 취소: 권한 없는 사원 거절');
          else expectStatus(scenario, denied, [403], '권한 없는 사원의 줄 취소');
          const ok = await call(manager, 'POST', `/api/orders/${ticketId}/lines/${active[0].lineId}/void`, { reason: '손님 변심' });
          if (expectStatus(scenario, ok, [200], '줄 취소')) cover('줄 취소: 권한자');
        } else if (change === 'VOID_LAST' && active.length >= 1) {
          // 음식이 너무 늦어 손님이 전부 취소하고 나간다
          for (const l of active) await call(manager, 'POST', `/api/orders/${ticketId}/lines/${l.lineId}/void`, { reason: '전부 취소' });
          const left = await call(null, 'GET', `/api/orders/by-table/${table.tableId}`);
          if (left.data) finding('BUG', scenario, '모든 줄을 취소했는데 테이블에 주문서가 남아 있음', { ticketId, status: left.data.ticket?.status, lines: left.data.lines?.length });
          cover('줄 취소: 마지막 줄까지 취소 → 주문 종결');
          await checkKdsAfterCancel(ticketId, '모든 줄 취소');
          return;
        }
      } else if (change === 'MOVE' && !second) {
        // 창가 · 넓은 자리로 옮겨 달라고 함 (빈 테이블이 있을 때만)
        const to = tryAcquireTable();
        if (to) {
          const r = await call(manager, 'POST', '/api/tables/move-merge', { fromTableId: table.tableId, toTableId: to.tableId });
          if (expectStatus(scenario, r, [200], '테이블 이동') && r.data.action !== 'MOVED') finding('BUG', scenario, '빈 테이블로 옮겼는데 MOVED 가 아님', r.data.action);
          cover('테이블 이동');
          leaveTable(table);
          table = to;
        }
      } else if (change === 'DISCARD') {
        // 주문만 하고 급한 일로 바로 나감 (아직 조리 전)
        const r = await call(manager, 'DELETE', `/api/orders/${ticketId}`);
        if (expectStatus(scenario, r, [200], '주문 통째 취소')) {
          const left = await call(null, 'GET', `/api/orders/by-table/${table.tableId}`);
          if (left.data) finding('BUG', scenario, '주문을 취소했는데 테이블에 주문서가 남아 있음', ticketId);
          cover('주문 통째 취소(손님이 나감)');
          await checkKdsAfterCancel(ticketId, '주문 통째 취소');
        }
        return;
      }

      // 식사 중 일부 손님이 자기 품목(또는 포장 품목만)을 골라 먼저 결제한다
      const left = Math.max(300, stay - spent);
      let split = null;
      if (chance(persona.splitFirstP)) {
        await simSleep(left * 0.5);
        split = await splitPayFirst(ticketId, scenario, persona, party);
        if (split) personaStat(persona, 'split');
        await simSleep(left * 0.5);
      } else {
        await simSleep(left); // 식사
      }

      // 결제: 계산대
      const station = pickStation();
      const sale = await station.lock.run(async () => {
        if (split) return payRestAfterSplit(station, ticketId, scenario, split, persona, party);
        const det = await call(station.staff, 'GET', `/api/orders/${ticketId}`);
        if (!expectStatus(scenario, det, [200], '결제 전 주문 조회')) return null;
        const active = det.data.lines.filter((l) => l.status === 'ACTIVE');
        const screen = clientBill(active, 'DINE_IN', null);
        if (screen.total !== det.data.bill.total) finding('BUG', '금액 대사', '주문 화면 합계 ≠ 서버가 계산한 받을 금액', { screen: screen.total, server: det.data.bill.total });
        const viaTable = await call(null, 'GET', `/api/orders/by-table/${table.tableId}`);
        if (viaTable.data?.bill && viaTable.data.bill.total !== det.data.bill.total) {
          finding('BUG', '금액 대사', '테이블오더에 보이는 합계 ≠ 계산대에 보이는 합계', { tablet: viaTable.data.bill.total, pos: det.data.bill.total });
        }
        if (screen.total === 0) {
          // 전부 무상 증정인 주문: 받을 돈이 0원이다 — 🔒 승인 + 사유로 무료 영수증
          await closeZeroOrder(station, ticketId, scenario);
          return null;
        }
        return payAtPos(station, scenario, { ticketId }, active, 'DINE_IN', { persona, party });
      });
      if (sale) {
        cover('후불 테이블: 식사 후 계산대 결제');
        personaStat(persona, 'sales');
      }
      void track(afterSale(station, sale));
    } finally {
      personaStat(persona, 'occupancyMin', ((Date.now() - since) * SPEED) / 60_000);
      leaveTable(table);
      if (second) leaveTable(second);
    }
  }

  /** 골라서 먼저 결제: 고른 품목(또는 포장 품목만)의 금액을 허브에서 받아(quote) 그 금액으로 결제한다. 주문은 테이블에 열린 채 남는다 */
  let paidLineGuardChecks = 0;
  async function splitPayFirst(ticketId, scenario, persona, party) {
    const station = pickStation();
    const res = await station.lock.run(async () => {
      const det = await call(station.staff, 'GET', `/api/orders/${ticketId}`);
      if (!expectStatus(scenario, det, [200], '골라서 결제 전 주문 조회')) return null;
      const all = det.data.lines.filter((l) => l.status === 'ACTIVE');
      const unpaid = all.filter((l) => !l.paidReceiptId && !l.complimentaryYn);
      if (unpaid.length < 2) return null;
      const fullTotal = det.data.bill.total;
      const screen = clientBill(all, 'DINE_IN', null);
      if (screen.total !== fullTotal) finding('BUG', '금액 대사', '주문 화면 합계 ≠ 서버가 계산한 받을 금액', { screen: screen.total, server: fullTotal });
      const takeoutIds = unpaid.filter((l) => l.takeoutYn).map((l) => l.lineId);
      let lineIds;
      const takeoutOnly = takeoutIds.length > 0 && takeoutIds.length < unpaid.length && chance(0.6);
      if (takeoutOnly) lineIds = takeoutIds;
      else {
        const k = randInt(1, unpaid.length - 1);
        lineIds = [...unpaid].sort(() => rnd() - 0.5).slice(0, k).map((l) => l.lineId);
      }
      await human(10, 30);
      const q = await call(station.staff, 'POST', `/api/orders/${ticketId}/quote`, { lineIds, serviceType: 'DINE_IN' });
      if (!expectStatus('골라서 결제', q, [200], '고른 품목 금액 받기(quote)')) return null;
      if (q.data.isFinal) finding('BUG', '골라서 결제', '일부만 골랐는데 마지막 결제(isFinal)로 나옴', { lineIds, unpaid: unpaid.length });
      if (takeoutOnly && !boot.settings.takeoutServiceCharge && q.data.bill.serviceCharge !== 0) {
        finding('BUG', '테이블 포장', '포장 품목만 골라 결제했는데 봉사료가 붙음', { serviceCharge: q.data.bill.serviceCharge });
      }
      if (q.data.bill.total <= 0) return null;
      const sale = await payAtPos(station, '골라서 먼저 결제', { ticketId, lineIds }, null, 'DINE_IN', { quoteBill: q.data.bill, noDutch: true, persona, party: 1 });
      if (!sale) return null;
      const got = sale.lines?.map((l) => l.lineId).sort() ?? null;
      if (got && JSON.stringify(got) !== JSON.stringify([...lineIds].sort())) finding('BUG', '골라서 결제', '영수증 품목 ≠ 고른 품목', { lineIds, got });
      const after = (await call(station.staff, 'GET', `/api/orders/${ticketId}`)).data;
      if (after?.ticket?.status !== 'OPEN') finding('BUG', '골라서 결제', '일부만 결제했는데 주문이 테이블에 열린 채 남지 않음', after?.ticket?.status);
      if (after && after.remainingAmount !== fullTotal - sale.receipt.totalAmount) {
        finding('BUG', '골라서 결제', '남은 금액 ≠ 전체 합계 − 먼저 낸 금액', { fullTotal, paid: sale.receipt.totalAmount, remaining: after.remainingAmount });
      }
      // 직원이 결제한 품목을 실수로 취소 · 포장 변경하려 하면 거절돼야 한다 (몇 번만 본다)
      if (paidLineGuardChecks < 8) {
        paidLineGuardChecks += 1;
        const v = await call(manager, 'POST', `/api/orders/${ticketId}/lines/${lineIds[0]}/void`, { reason: '실수' });
        if (v.status === 409) cover('골라서 결제: 결제한 품목 취소 거절');
        else finding('BUG', '골라서 결제', '이미 결제한 품목을 취소할 수 있음', { status: v.status, code: v.data?.code });
        const tk = await call(manager, 'POST', `/api/orders/${ticketId}/lines/${lineIds[0]}/takeout`, { takeout: !after?.lines?.find((l) => l.lineId === lineIds[0])?.takeoutYn });
        if (tk.status === 409) cover('골라서 결제: 결제한 품목 포장 변경 거절');
        else finding('BUG', '골라서 결제', '이미 결제한 품목의 포장 표시를 바꿀 수 있음', { status: tk.status });
      }
      extra.splitTickets += 1;
      extra.splitReceipts += 1;
      if (takeoutOnly) extra.splitTakeoutOnly += 1;
      cover(takeoutOnly ? '골라서 결제: 포장만 먼저 결제' : '골라서 결제: 고른 품목 먼저 결제');
      return { fullTotal, firstTotal: sale.receipt.totalAmount, station, sale };
    });
    if (res) void track(afterSale(res.station, res.sale));
    return res;
  }

  /**
   * 🔒 받을 돈이 0원인 주문 (2026-12-10 사용자 결정 — 원본 POS BUG-0052): 승인 · 사유 없는 결제는 허브가 거절하고,
   * FREE_SALE 승인(현장 PIN · 사장님앱)과 사유를 받아 결제 행 없는 무료 영수증으로 끝낸다. 승인을 못 받으면 주문을 지운다.
   */
  async function closeZeroOrder(station, ticketId, scenario) {
    const bare = await call(station.staff, 'POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [] });
    if (bare.status === 400 && bare.data?.code === 'FREE_SALE_APPROVAL_REQUIRED') cover('0원 주문: 승인 없는 결제 거절');
    else finding('BUG', scenario, '승인 · 사유 없는 0원 결제를 허브가 거절하지 않음', { status: bare.status, code: bare.data?.code });
    if (bare.status === 200) return;
    // 승인 금액 = 허브 견적의 주문 금액(grossSubtotal), 계산대 결제창과 같다
    const q = await call(station.staff, 'POST', `/api/orders/${ticketId}/quote`, { serviceType: 'DINE_IN' });
    if (!expectStatus(scenario, q, [200], '0원 주문 견적')) return;
    const ap = await obtainApproval(station.staff, 'FREE_SALE', q.data.bill.grossSubtotal, '0원 무료 영수증');
    if (!ap) {
      await call(manager, 'DELETE', `/api/orders/${ticketId}`);
      cover('0원 주문: 승인을 못 받아 주문 삭제');
      return;
    }
    const zero = await call(station.staff, 'POST', '/api/checkout', {
      ticketId,
      serviceType: 'DINE_IN',
      tenders: [],
      freeSale: { reason: '시뮬레이션 무료 제공', approvalId: ap.approvalId },
    });
    if (!expectStatus(scenario, zero, [200], '0원 무료 영수증')) {
      await call(manager, 'DELETE', `/api/orders/${ticketId}`);
      return;
    }
    consumedApprovals.push(ap.approvalId);
    if (zero.data.payments.length !== 0 || zero.data.receipt.totalAmount !== 0) finding('BUG', scenario, '무료 영수증에 결제 행이 있거나 합계가 0 이 아님', zero.data.payments);
    if (zero.data.receipt.freeSaleReason !== '시뮬레이션 무료 제공' || !zero.data.receipt.freeSaleApprovedBy) finding('BUG', scenario, '무료 영수증에 사유 · 승인자가 남지 않음', zero.data.receipt);
    cover('0원 주문: 승인 + 사유로 무료 영수증');
  }

  /** 골라서 먼저 낸 테이블의 마지막 결제: 남은 금액(quote) 그대로. 영수증 합계의 합 = 한 번에 계산한 합계 */
  async function payRestAfterSplit(station, ticketId, scenario, split, persona, party) {
    const det = await call(station.staff, 'GET', `/api/orders/${ticketId}`);
    if (!expectStatus(scenario, det, [200], '마지막 결제 전 주문 조회')) return null;
    if (det.data.bill.total !== split.fullTotal) finding('BUG', '골라서 결제', '먼저 결제한 뒤 주문 전체 합계가 바뀜', { before: split.fullTotal, now: det.data.bill.total });
    const q = await call(station.staff, 'POST', `/api/orders/${ticketId}/quote`, { serviceType: 'DINE_IN' });
    if (!expectStatus('골라서 결제', q, [200], '남은 금액 받기(quote)')) return null;
    if (!q.data.isFinal) finding('BUG', '골라서 결제', '남은 품목 전부인데 마지막 결제(isFinal)가 아님', q.data.lineIds);
    if (q.data.bill.total !== det.data.remainingAmount) finding('BUG', '골라서 결제', '마지막 결제 금액 ≠ 주문 화면의 남은 금액', { quote: q.data.bill.total, remaining: det.data.remainingAmount });
    let sale;
    if (q.data.bill.total === 0) {
      await closeZeroOrder(station, ticketId, '골라서 결제');
      return null;
    } else {
      sale = await payAtPos(station, scenario, { ticketId }, null, 'DINE_IN', { quoteBill: q.data.bill, persona, party });
    }
    if (!sale) return null;
    extra.splitReceipts += 1;
    const sum = split.firstTotal + sale.receipt.totalAmount;
    if (sum !== split.fullTotal) finding('BUG', '금액 대사', '골라서 결제: 영수증 합계의 합 ≠ 한 번에 계산한 합계', { first: split.firstTotal, last: sale.receipt.totalAmount, full: split.fullTotal });
    else cover('골라서 결제: 영수증 합계의 합 = 한 번에 계산한 합계');
    if ((await call(station.staff, 'GET', `/api/orders/${ticketId}`)).data?.ticket?.status !== 'PAID') finding('BUG', '골라서 결제', '마지막 결제 뒤 주문이 PAID 가 아님', ticketId);
    return sale;
  }

  // ------------------------------------------------------------------ 손님 흐름: 포장 · 선불
  async function counterOrder(kind, persona = PERSONAS.TAKEOUT_ONLY, opts = {}) {
    // kind: 'TAKEOUT_POSTPAID' | 'HOLD_THEN_PAY' | 'PREPAID_DINE' | 'PREPAID_TAKEOUT'
    const scenario = { TAKEOUT_POSTPAID: '포장(후불 모드)', HOLD_THEN_PAY: '주문 보류 후 결제', PREPAID_DINE: '선불 매장 식사', PREPAID_TAKEOUT: '선불 포장' }[kind];
    const serviceType = kind === 'PREPAID_DINE' ? 'DINE_IN' : 'TAKEOUT';
    const payOpts = { wantCallNo: true, persona, party: opts.party ?? 1 };
    if (kind === 'HOLD_THEN_PAY') {
      // 선불 매장: 전화로 미리 주문 → 직원이 보류로 저장 → 손님이 10~25분 뒤 와서 결제 (그동안 계산대는 다른 손님을 받는다)
      const st0 = pickStation();
      const held = await st0.lock.run(async () => {
        await human(30, 60);
        return submitOrder(st0.staff, scenario, { tableId: null, serviceType, holdOnly: true, lines: pickLines(persona) });
      });
      if (!held) return;
      if (held.ticket.status !== 'HELD') finding('BUG', scenario, '보류로 저장했는데 상태가 HELD 가 아님', held.ticket.status);
      if (chance(0.08)) {
        await human(120, 600);
        const r = await call(manager, 'DELETE', `/api/orders/${held.ticket.ticketId}`);
        if (expectStatus(scenario, r, [200], '보류 주문 삭제')) cover('주문 보류 → 손님이 전화로 취소해 삭제');
        return;
      }
      await human(600, 1500);
      const station = pickStation();
      const sale = await station.lock.run(async () => {
        const det = await call(station.staff, 'GET', `/api/orders/${held.ticket.ticketId}`);
        if (!expectStatus(scenario, det, [200], '보류 주문 조회')) return null;
        cover('주문 보류 → 다시 불러와 결제');
        return payAtPos(station, scenario, { ticketId: held.ticket.ticketId }, det.data.lines.filter((l) => l.status === 'ACTIVE'), serviceType, payOpts);
      });
      if (sale) {
        cover(scenario);
        personaStat(persona, 'sales');
      }
      void track(afterSale(station, sale));
      return;
    }
    const station = pickStation();
    const sale = await station.lock.run(async () => {
      await human(15, 40);
      let lines = await maybeComplimentary(station.staff, pickLines(persona));
      // 품절이 끼어들면 줄을 바꿔 다시 계산해야 하므로, 결제 직전의 줄로 합계를 구한다
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await payAtPos(station, scenario, { tableId: null, draftLines: lines }, draftCalcLines(lines), serviceType, payOpts);
        if (res) return res;
        const stillOk = lines.filter((l) => !soldOutNow.has(l.productId));
        if (stillOk.length === lines.length) return null;
        cover('품절 상품 주문 차단');
        lines = stillOk.length > 0 ? stillOk : pickLines(persona);
      }
      return null;
    });
    if (sale) {
      cover(scenario);
      personaStat(persona, 'sales');
    }
    void track(afterSale(station, sale));
  }

  /** 한 줄 포장 주문을 통째로 무상 증정 → 받을 돈 0원: payAtPos 가 승인 없는 결제 거절 · FREE_SALE 승인 · 무료 영수증을 확인한다 */
  async function zeroOrderScene() {
    const station = pickStation();
    const sale = await station.lock.run(async () => {
      const p = products.find((x) => x.price > 0 && !soldOutNow.has(x.productId));
      if (!p) return null;
      let line = { productId: p.productId, qty: 1, isComplimentary: true };
      if (!hasPerm(station.staff, 'SERVICE_LINE')) {
        const ap = await obtainApproval(station.staff, 'COMPLIMENTARY', p.price, `무상 증정 ${p.name} × 1`);
        if (!ap) return null;
        consumedApprovals.push(ap.approvalId);
        line = { ...line, approvalId: ap.approvalId };
      }
      return payAtPos(station, '0원 주문(전부 무상 증정)', { tableId: null, draftLines: [line] }, draftCalcLines([line]), 'TAKEOUT', { noDutch: true });
    });
    if (sale) cover('0원 주문: 무료 영수증 종결');
    void track(afterSale(station, sale));
  }

  /** 선불 매장 식사: 자리를 잡고(테이블오더로 결제하려다 잠겨 있으면) 계산대에서 먼저 결제한 뒤 먹고 나간다. 나간 테이블은 정리한다 */
  async function prepaidDine(persona, seated) {
    const party = randInt(persona.party[0], persona.party[1]);
    const since = Date.now();
    personaStat(persona, 'seated');
    try {
      if (chance(persona.tabletP) && (await tabletPrepayTry(seated[0], persona)) === 'LOCKED') {
        cover('테이블오더 선결제 잠금 → 손님이 계산대에서 결제');
      }
      await counterOrder('PREPAID_DINE', persona, { party });
      await simSleep(persona.staySec[0] + rnd() * (persona.staySec[1] - persona.staySec[0]));
    } finally {
      personaStat(persona, 'occupancyMin', ((Date.now() - since) * SPEED) / 60_000);
      for (const t of seated) leaveTable(t);
    }
  }

  /** 테이블오더 태블릿 선결제 시도: 실매장 모드에서는 잠겨 있다(403 TABLE_PAY_NOT_READY) — 손님은 계산대에서 결제한다 */
  async function tabletPrepayTry(table, persona) {
    const scenario = '테이블오더 선결제';
    await human(40, 120);
    const lines = pickLines(persona);
    const bill = clientBill(draftCalcLines(lines), 'DINE_IN', null);
    const { tenders } = buildTenders(bill.total, { sessionless: true, member: null });
    const r = await call(null, 'POST', '/api/checkout', { tableId: table.tableId, serviceType: 'DINE_IN', draftLines: lines, tenders, cashierName: '테이블오더 선결제' });
    if (r.status === 403 && r.data?.code === 'TABLE_PAY_NOT_READY') {
      cover('테이블오더 선결제 잠금 (실매장 모드)');
      return 'LOCKED';
    }
    if (r.status === 400 && SOLD_OUT_RE.test(String(r.data?.message ?? ''))) {
      cover('품절 상품 주문 차단');
      return 'LOCKED'; // 계산대에서 다시 고른다
    }
    // 실매장 모드에서 태블릿 결제가 통과하면 안 된다 (결제 연동이 없는데 돈을 받은 것처럼 됨)
    finding('BUG', scenario, '실매장 모드인데 테이블오더 선결제가 잠겨 있지 않음', { status: r.status, code: r.data?.code });
    return 'UNEXPECTED';
  }

  // ------------------------------------------------------------------ 주방 · 서빙 · 픽업 (KDS 화면이 보드를 읽고 상태를 넘긴다)
  const kdsBusy = new Set();
  const cancelledTickets = new Set();
  let kdsStop = false;
  const transition = (kdsTicketId, toState, actorRole) => call(null, 'POST', `/api/kds/tickets/${kdsTicketId}/transition`, { toState, actorRole });
  async function kdsStep(t, toState, role) {
    const r = await transition(t.kdsTicketId, toState, role);
    if (r.status === 200) return true;
    // 그 사이 주문이 취소됐으면 넘기지 못하는 것이 맞다
    if (cancelledTickets.has(t.ticketId)) return false;
    const board = await call(null, 'GET', '/api/kds/board');
    const now = Array.isArray(board.data) ? board.data.find((x) => x.kdsTicketId === t.kdsTicketId) : null;
    if (!now || now.state === 'CANCELLED') return false;
    expectStatus('KDS', r, [200], `${role} 가 ${t.state} → ${toState}`, { now: now.state });
    return false;
  }
  async function handleKdsTicket(t) {
    try {
      if (t.state === 'RECEIVED') {
        if (chance(0.03)) {
          const r = await transition(t.kdsTicketId, 'COOKING', 'MONITOR');
          if (r.status === 403) cover('KDS: 전체모니터는 읽기 전용(403)');
          else expectStatus('KDS', r, [403], '전체모니터의 상태 변경');
        }
        await human(5, 30);
        if (!(await kdsStep(t, 'COOKING', 'PREP'))) return;
        await human(120, 420);
        if (await kdsStep({ ...t, state: 'COOKING' }, 'DONE', 'PREP')) cover('KDS: 주방 조리 시작 → 완료');
      } else if (t.state === 'COOKING') {
        await human(60, 240);
        await kdsStep(t, 'DONE', 'PREP');
      } else if (t.state === 'DONE' || t.state === 'CALLED') {
        if (t.isPickupTarget) {
          if (t.state === 'DONE') {
            await human(3, 12);
            if (!(await kdsStep(t, 'CALLED', 'PICKUP'))) return;
          }
          await human(10, 70);
          if (await kdsStep({ ...t, state: 'CALLED' }, 'PICKED', 'PICKUP')) cover('KDS: 픽업 호출 → 수령');
        } else {
          await human(10, 45);
          if (await kdsStep(t, 'PICKED', 'SERVE')) {
            cover('KDS: 테이블 서빙 완료');
            if (chance(0.02)) {
              // 잘못 눌렀을 때 되돌리기
              if ((await kdsStep({ ...t, state: 'PICKED' }, 'DONE', 'SERVE')) && (await kdsStep({ ...t, state: 'DONE' }, 'PICKED', 'SERVE'))) cover('KDS: 서빙 완료 되돌리기 → 다시 완료');
            }
          }
        }
      }
    } finally {
      kdsBusy.delete(t.kdsTicketId);
    }
  }
  async function kdsLoop() {
    while (!kdsStop) {
      const board = await call(null, 'GET', '/api/kds/board');
      if (Array.isArray(board.data)) {
        for (const t of board.data) {
          if (t.state === 'PICKED' || t.state === 'CANCELLED' || kdsBusy.has(t.kdsTicketId)) continue;
          if (t.tableId && RESERVED_TABLES.has(t.tableId)) continue; // 실제 태블릿에서 누른다
          kdsBusy.add(t.kdsTicketId);
          void handleKdsTicket(t);
        }
      }
      await simSleep(4);
    }
  }
  /** 취소된 주문의 주방 표시가 정리되는지 */
  async function checkKdsAfterCancel(ticketId, how) {
    cancelledTickets.add(ticketId);
    await simSleep(2);
    const board = await call(null, 'GET', '/api/kds/board');
    const left = Array.isArray(board.data) ? board.data.filter((t) => t.ticketId === ticketId && ['RECEIVED', 'COOKING', 'DONE', 'CALLED'].includes(t.state)) : [];
    if (left.length > 0) finding('BUG', 'KDS', `${how} 뒤에도 주방 화면에 조리 대상으로 남아 있음`, { ticketId, states: left.map((t) => `${t.stationCode}:${t.state}`).join(',') });
  }

  // ------------------------------------------------------------------ 실기기 원격 터치: 테이블 한 곳을 실제 태블릿·휴대폰으로 끝까지
  /** 옵션 창에서 k 번째 "필수" 묶음의 첫 옵션 버튼 위치 (없으면 null) */
  const requiredOptionPoint = (k) => `(() => {
    const add = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '장바구니 담기');
    if (!add) return null;
    let modal = add.parentElement;
    for (let i = 0; i < 8 && modal && !/\\((필수|선택)\\)/.test(modal.innerText); i++) modal = modal.parentElement;
    if (!modal) return null;
    const heads = [...modal.querySelectorAll('*')].filter((el) => el.children.length === 0 && /\\(필수\\)/.test(el.textContent));
    const head = heads[${k}];
    if (!head) return null;
    let btn = null;
    for (let node = head.parentElement, up = 0; node && up < 4 && !btn; node = node.parentElement, up++) {
      btn = [...node.querySelectorAll('button')].find((b) => /\\(\\+/.test(b.innerText)) ?? null;
    }
    if (!btn) return null;
    btn.scrollIntoView({ block: 'center' });
    const r = btn.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`;

  async function rigTableCycle() {
    const scenario = '실기기 테이블';
    const { tablet, prep, serve } = rigDevices;
    const tableId = RIG.devices.tableOrder.tableId;
    const label = boot.tables.find((t) => t.tableId === tableId)?.label ?? tableId;
    const card = `테이블 ${label}(\\D|$)`;
    // 카드 이름표: 이것이 둘 이상 든 묶음(여러 카드의 목록)으로는 올라가지 않는다 — 가상 손님 테이블의 버튼을 누르지 않게
    const KDS_CARD_LABEL = '테이블 \\d+번|호출 #\\d+';

    // 1) 손님이 테이블오더 태블릿에서 직접 주문
    // 한동안 안 쓰면 대기 화면(광고)이 덮는다 — 화면을 한 번 눌러 메뉴판을 연다
    if (await tablet.eval("document.body.innerText.includes('화면을 터치하면 메뉴판이 열립니다')")) {
      await tablet.touch(Math.round((await tablet.eval('innerWidth')) / 2), Math.round((await tablet.eval('innerHeight')) / 2));
      await realSleep(800);
      cover('실기기: 테이블오더 대기 화면 터치로 열기');
    }
    const wanted = randInt(1, 3);
    for (let i = 0; i < wanted; i++) {
      if (!(await tablet.tap('\\+ 담기$', { random: true }))) {
        finding('BUG', scenario, '테이블오더 태블릿에서 상품 버튼을 찾지 못함');
        return false;
      }
      await realSleep(600);
      if (await tablet.eval("[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === '장바구니 담기')")) {
        for (let k = 0; k < 5; k++) {
          const pt = await tablet.eval(requiredOptionPoint(k));
          if (!pt) break;
          await realSleep(150);
          await tablet.touch(pt.x, pt.y);
          await realSleep(250);
        }
        if (!(await tablet.tap('^장바구니 담기$'))) finding('BUG', scenario, '옵션 창에서 [장바구니 담기]를 누르지 못함');
        await realSleep(500);
        // 필수 옵션이 빠지면 창이 그대로 남는다 — 닫고 다음 상품으로
        if (await tablet.eval("[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === '장바구니 담기')")) await tablet.tap('^닫기$');
      }
      await human(3, 12);
    }
    // 화면 배치(L2 · L3 등)에 따라 "장바구니 (2)" 또는 "장바구니 (2개)" 로 보인다
    const inCart = await tablet.eval("Number((document.body.innerText.match(/장바구니 \\((\\d+)/) || [])[1] || 0)");
    if (inCart === 0) {
      finding('BUG', scenario, '태블릿에서 상품을 눌렀는데 장바구니가 비어 있음');
      return false;
    }
    const before = (await call(null, 'GET', `/api/orders/by-table/${tableId}`)).data;
    if (!(await tablet.tap('주문하기 →|^주문 하기$'))) {
      finding('BUG', scenario, '태블릿에서 [주문하기]를 누르지 못함');
      return false;
    }
    // 배치에 따라 확인 창이 한 번 더 뜬다
    if (await tablet.waitFor("[...document.querySelectorAll('button')].some((b) => b.innerText.trim() === '주문 확정하기')", 1500)) {
      await human(2, 6);
      await tablet.tap('^주문 확정하기$');
    }
    if (!(await tablet.waitFor("document.body.innerText.includes('접수되었습니다')", 8000))) finding('BUG', scenario, '태블릿에 주문 접수 안내가 뜨지 않음');
    const placed = (await call(null, 'GET', `/api/orders/by-table/${tableId}`)).data;
    const newLines = (placed?.lines?.length ?? 0) - (before?.lines?.length ?? 0);
    if (!placed || newLines < 1) {
      finding('BUG', scenario, '태블릿에서 주문했는데 허브에 주문이 들어오지 않음', { inCart });
      return false;
    }
    cover('실기기: 테이블오더 태블릿에서 주문', 1);
    const ticketId = placed.ticket.ticketId;
    const boardFor = async () => ((await call(null, 'GET', '/api/kds/board')).data ?? []).filter((t) => t.ticketId === ticketId);

    // 2) 주방 태블릿에서 조리 시작 → 조리 완료
    if (!(await prep.waitFor(`new RegExp(${JSON.stringify(card)}).test(document.body.innerText)`, 8000))) {
      finding('BUG', scenario, '주방 태블릿에 그 테이블의 주문 카드가 뜨지 않음', { ticketId });
    }
    for (let guard = 0; guard < 14; guard++) {
      const tapped = await prep.tap('조리 시작|조리 완료', { within: card, scope: KDS_CARD_LABEL });
      if (!tapped) break;
      const started = String(tapped).includes('시작');
      cover(started ? '실기기: 주방 태블릿 [조리 시작]' : '실기기: 주방 태블릿 [조리 완료]');
      if (started) await human(60, 200);
      else await realSleep(700);
    }
    await realSleep(600);
    const stillCooking = (await boardFor()).filter((t) => t.state === 'RECEIVED' || t.state === 'COOKING');
    if (stillCooking.length > 0) finding('BUG', scenario, '주방 태블릿에서 눌렀는데 조리 완료로 넘어가지 않은 표가 있음', stillCooking.map((t) => `${t.stationCode}:${t.state}`).join(','));

    // 3) 서빙 태블릿에서 테이블 서빙 완료
    await serve.waitFor(`new RegExp(${JSON.stringify(card)}).test(document.body.innerText)`, 8000);
    for (let guard = 0; guard < 8; guard++) {
      await human(8, 25);
      if (!(await serve.tap('테이블 서빙 완료', { within: card, scope: KDS_CARD_LABEL }))) break;
      cover('실기기: 서빙 태블릿 [테이블 서빙 완료]');
      await realSleep(700);
    }
    const notServed = (await boardFor()).filter((t) => t.state !== 'PICKED' && t.state !== 'CANCELLED');
    if (notServed.length > 0) finding('BUG', scenario, '서빙 태블릿에서 눌렀는데 서빙 완료가 되지 않은 표가 있음', notServed.map((t) => `${t.stationCode}:${t.state}`).join(','));

    // 4) 식사 후 계산대에서 결제 (계산은 가상 계산원이 한다 — 할인 승인이 걸리면 휴대폰에서 실제로 누른다)
    await human(240, 480);
    const station = pickStation();
    const sale = await station.lock.run(async () => {
      const det = await call(station.staff, 'GET', `/api/orders/${ticketId}`);
      if (!expectStatus(scenario, det, [200], '결제 전 주문 조회')) return null;
      const active = det.data.lines.filter((l) => l.status === 'ACTIVE');
      const screen = clientBill(active, 'DINE_IN', null);
      if (screen.total !== det.data.bill.total) finding('BUG', '금액 대사', '주문 화면 합계 ≠ 서버가 계산한 받을 금액', { screen: screen.total, server: det.data.bill.total });
      const onTablet = await tablet.eval("document.body.innerText");
      void onTablet;
      return payAtPos(station, scenario, { ticketId }, active, 'DINE_IN');
    });
    if (!sale) return false;
    cover('실기기: 테이블 한 바퀴(주문 → 조리 → 서빙 → 결제) 완료');
    void track(afterSale(station, sale));
    return true;
  }

  let rigStop = false;
  async function rigLoop() {
    while (!rigStop) {
      const ok = await rigTableCycle().catch((e) => {
        finding('BUG', '실기기', `실기기 흐름이 예외로 중단됨: ${e.message}`);
        return false;
      });
      await human(ok ? 60 : 200, ok ? 180 : 400);
    }
  }

  // ------------------------------------------------------------------ 배경 동작: 사장님앱 승인 · 품절 · 시재 · 무단 요청
  let backgroundStop = false;
  async function ownerLoop() {
    while (!backgroundStop) {
      if (remoteDecisions.size > 0) {
        const list = await call(owner, 'GET', '/api/approvals');
        if (Array.isArray(list.data)) {
          for (const ap of list.data) {
            const decision = remoteDecisions.get(ap.approvalId);
            if (!decision || ap.status !== 'PENDING') continue;
            remoteDecisions.delete(ap.approvalId);
            await human(4, 15);
            const r = await call(owner, 'POST', `/api/approvals/${ap.approvalId}/decide`, { decision, decidedBy: '화면이 보낸 이름' });
            if (expectStatus('원격 승인', r, [200, 409], '사장님앱 결정') && r.status === 200 && !String(r.data.decidedBy).includes(owner.user.name)) {
              finding('BUG', '원격 승인', '결정자 이름이 로그인한 점주가 아님', r.data.decidedBy);
            }
          }
        }
      }
      await simSleep(3);
    }
  }
  async function soldOutLoop() {
    while (!backgroundStop) {
      await simSleep(expSec(1200));
      if (backgroundStop) break;
      const p = pick(products);
      const source = pick(['OWNER_APP', 'KDS', 'POS']);
      const actor = source === 'OWNER_APP' ? owner : source === 'POS' ? manager : null;
      // 허브에 보내기 전에 표시해 둔다 — 응답을 받기 전에 다른 계산대의 결제가 품절로 거절될 수 있다
      const wasSoldOut = soldOutNow.has(p.productId);
      soldOutNow.add(p.productId);
      const on = await call(actor, 'PATCH', `/api/catalog/products/${p.productId}/sold-out`, { soldOutYn: true, source });
      if (!expectStatus('품절', on, [200], `품절 설정(${source})`)) {
        if (!wasSoldOut) soldOutNow.delete(p.productId);
        continue;
      }
      cover(`품절 설정: ${source === 'OWNER_APP' ? '사장님앱' : source === 'KDS' ? '주방 KDS' : '계산대'}`);
      await simSleep(300);
      const off = await call(actor, 'PATCH', `/api/catalog/products/${p.productId}/sold-out`, { soldOutYn: false, source });
      if (expectStatus('품절', off, [200], '판매 재개')) soldOutNow.delete(p.productId);
    }
  }
  async function probeLoop() {
    // 로그인 없는 기기가 직원 전용 일을 시도 — 전부 거절돼야 한다
    const anyReceipt = () => [...ledger.receipts.keys()][0];
    while (!backgroundStop) {
      await simSleep(expSec(400));
      if (backgroundStop) break;
      const rid = anyReceipt();
      const probes = [
        ['GET', '/api/receipts', undefined, [401]],
        ['GET', '/api/day/close-summary', undefined, [401]],
        ['POST', '/api/cash-io', { ioType: 'OUT', amount: 10000, reason: '무단' }, [401]],
        ['POST', '/api/checkout', { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: products[0].productId, qty: 1 }], tenders: [{ tenderKind: 'CASH', amount: 1, cashReceived: 1 }] }, [401, 403]], // 실매장 모드: 직원 세션 없는 결제는 테이블 결제 잠금(403 TABLE_PAY_NOT_READY)이 먼저 거절
        ['POST', '/api/orders/submit', { tableId: null, holdOnly: true, lines: [{ productId: products[0].productId, qty: 1, isComplimentary: true }] }, [401]],
        ['GET', '/api/owner/bootstrap', undefined, [401]],
        ...(rid ? [['POST', `/api/receipts/${rid}/refund`, { reason: '무단 반품' }, [401]]] : []),
      ];
      const [method, route, body, ok] = pick(probes);
      const r = await call(null, method, route, body);
      if (expectStatus('보안', r, ok, `로그인 없는 ${routeKey(method, route)}`)) cover('보안: 로그인 없는 직원 전용 요청 거절');
      if (consumedApprovals.length > 0 && chance(0.5)) {
        const used = pick(consumedApprovals);
        const again = await call(cashier, 'POST', '/api/orders/submit', { tableId: null, holdOnly: true, lines: [{ productId: products[0].productId, qty: 1, isComplimentary: true, approvalId: used }] });
        if (expectStatus('보안', again, [403], '이미 쓴 승인 건 재사용')) cover('보안: 이미 쓴 승인 건 재사용 거절');
      }
    }
  }
  async function cashIo(ioType, amount, reason) {
    const r = await call(manager, 'POST', '/api/cash-io', { ioType, amount, reason });
    if (!expectStatus('시재', r, [200], `시재 ${ioType}`)) return;
    if (ioType === 'IN') ledger.cashIn += amount;
    else ledger.cashOut += amount;
    cover(`시재 ${ioType === 'IN' ? '입금' : '출금'}`);
  }

  // ------------------------------------------------------------------ 영업 시작
  for (const staff of [manager, cashier]) {
    const r = await call(null, 'POST', '/api/attendance/clock', { empNo: staff.empNo, pin: staff.pin, action: 'IN' });
    // 실기기 매장에서는 이미 출근해 있을 수 있다 (그때는 400 "이미 출근 상태")
    if (r.status === 400 && EXTERNAL_HUB && String(r.data?.message ?? '').includes('이미 출근')) cover('출근 기록: 이미 출근 상태 안내');
    else if (expectStatus('근태', r, [200], '출근')) cover('출근 기록');
  }
  if (boot.currentDay?.status === 'OPEN') {
    ledger.openCash = boot.currentDay.openCash; // 이미 열린 영업일(실기기 매장)을 그대로 쓴다
  } else {
    const r = await call(cashier, 'POST', '/api/day/open', { openCash: ledger.openCash, employeeName: '화면이 보낸 이름' });
    if (!expectStatus('개점', r, [200], '영업 개점')) throw new Error('개점하지 못했습니다.');
    if (r.data.openedBy !== cashier.user.name) finding('BUG', '기록', '개점 처리자가 로그인한 사원이 아님', r.data.openedBy);
    cover('영업 개점');
  }
  // 기준선: 시뮬레이션을 시작하기 전까지의 집계 (새 매장이면 전부 0)
  const baseline = (await call(manager, 'GET', '/api/day/close-summary')).data;
  const baseTender = (kind, field) => baseline.byTender.find((t) => t.tenderKind === kind)?.[field] ?? 0;

  const pending = new Set();
  function track(promise) {
    const p = promise.catch((e) => finding('BUG', '시뮬레이터', `흐름이 예외로 중단됨: ${e.message}`, String(e.stack).split('\n').slice(0, 4).join(' | ')));
    pending.add(p);
    void p.finally(() => pending.delete(p));
    return p;
  }
  const drain = async () => {
    while (pending.size > 0) await Promise.all([...pending]);
  };

  void kdsLoop();
  const rigRunning = rigDevices ? rigLoop() : null;
  void ownerLoop();
  void soldOutLoop();
  void probeLoop();

  const postpaidCount = Math.round(CUSTOMERS * 0.6);
  const prepaidCount = CUSTOMERS - postpaidCount;
  let served = 0;
  const progress = setInterval(() => {
    console.log(`  진행 ${served}/${CUSTOMERS}팀 도착 · 처리 중 ${pending.size} · 영수증 ${ledger.receipts.size} · 빈 테이블 ${freeTables.length} · 대기 ${tableWaiters.length}팀 · 요청 ${apiCalls}건 · 발견 ${findings.size}종`);
  }, 30_000);

  // ---- 시간대 · 페르소나 도착
  const hm = (s) => s.split(':').reduce((h, m) => Number(h) * 60 + Number(m)) * 60;
  const slotStats = new Map();
  const clockText = (sec) => `${String(Math.floor(sec / 3600) % 24).padStart(2, '0')}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}`;
  let clockSec = 0;
  const slotAt = (mode) => DAY_SLOTS[mode].find((s) => clockSec < hm(s.until)) ?? DAY_SLOTS[mode][DAY_SLOTS[mode].length - 1];
  const pickPersona = (slot, exclude = null) => PERSONAS[weighted(Object.entries(slot.mix).filter(([k]) => k !== exclude))];

  /** 손님 한 팀 도착: 페르소나에 따라 테이블 식사 · 포장 · 미리 주문 · 반품하러 옴 */
  async function arrive(mode, slot, persona) {
    if (persona.mode === 'RETURN') {
      personaStat(persona, 'arrived');
      if (await returnVisit(persona)) return;
      // 반품할 영수증이 아직 없다(개점 직후) — 그냥 포장 손님으로 센다
      persona = pickPersona(slot, 'RETURNER');
      if (persona.mode === 'RETURN') return;
    }
    personaStat(persona, 'arrived');
    if (persona.mode === 'TAKEOUT' || (persona.mode === 'HOLD' && mode === 'POSTPAID')) {
      // 후불 매장은 보류가 없다(CLAUDE.md 7절) — 미리 전화한 손님도 도착해서 바로 결제한다
      return counterOrder(mode === 'POSTPAID' ? 'TAKEOUT_POSTPAID' : 'PREPAID_TAKEOUT', persona);
    }
    if (persona.mode === 'HOLD') return counterOrder('HOLD_THEN_PAY', persona);
    // 테이블 식사: 빈 테이블이 모자라고 앞에 이미 줄이 있으면 포장으로 바꾸거나(단체는) 돌아간다
    const need = persona.twoTables ? 2 : 1;
    if (freeTables.length < need && tableWaiters.length >= (need === 2 ? 2 : 3)) {
      tableStats.balked += 1;
      personaStat(persona, 'balked');
      if (need === 2 && chance(persona.reservedP ?? 0)) {
        // 예약한 단체는 돌아가지 않고 자리가 날 때까지 기다린다
        cover('자리가 없어도 예약 단체는 기다림');
      } else if (need === 2) {
        personaStat(persona, 'turnedAway');
        cover('자리가 없어 단체 손님이 돌아감');
        return;
      } else {
        cover('자리가 없어 손님이 포장으로 바꿈');
        return counterOrder(mode === 'POSTPAID' ? 'TAKEOUT_POSTPAID' : 'PREPAID_TAKEOUT', persona);
      }
    }
    const seated = [];
    const waitsBefore = tableStats.waits;
    for (let k = 0; k < need; k++) seated.push(await acquireTable());
    if (tableStats.waits > waitsBefore) personaStat(persona, 'waits');
    return mode === 'POSTPAID' ? dineInPostpaid(persona, seated) : prepaidDine(persona, seated);
  }
  let dayRounds = 0;
  async function runPhase(mode, count, onIndex) {
    clockSec = hm(DAY_START[mode]);
    const dayEnd = hm(DAY_SLOTS[mode][DAY_SLOTS[mode].length - 1].until);
    for (let i = 0; i < count; i++) {
      const slot = slotAt(mode);
      const gap = expSec(slot.meanSec);
      await simSleep(gap);
      clockSec += gap;
      if (clockSec >= dayEnd) {
        // 시간표 한 바퀴 끝 — 다음 날 시간표로 (매장 영업일은 그대로, 시간대 구성만 다시 처음부터)
        clockSec = hm(DAY_OPEN[mode]) + (clockSec - dayEnd);
        dayRounds += 1;
        cover('시간표 한 바퀴 → 다음 날 시간대로');
      }
      const at = slotAt(mode);
      const persona = pickPersona(at);
      const ss = slotStats.get(`${mode} ${at.name}`) ?? { arrivals: 0, from: clockText(clockSec), to: clockText(clockSec) };
      ss.arrivals += 1;
      ss.to = clockText(clockSec);
      slotStats.set(`${mode} ${at.name}`, ss);
      served += 1;
      track(arrive(mode, at, persona));
      await onIndex?.(i);
    }
    return clockText(clockSec);
  }

  // ---- 1부: 후불(테이블) 영업
  console.log(`[1부] 후불(테이블) 영업 — ${postpaidCount}팀`);
  const postpaidEnd = await runPhase('POSTPAID', postpaidCount, async (i) => {
    if (i === Math.floor(postpaidCount * 0.3)) void track(cashIo('IN', IS_KR ? 50_000 : 500_000, '잔돈 보충'));
    if (i === Math.floor(postpaidCount * 0.5)) {
      // 허브가 계산대 세션을 끊은 상황(로그아웃 · 만료): 다음 요청에서 401 을 받고 다시 로그인해야 한다
      await call({ token: cashier.token }, 'POST', '/api/auth/logout', {});
    }
    if (i === Math.floor(postpaidCount * 0.7)) void track(cashIo('OUT', IS_KR ? 30_000 : 200_000, '식자재 구매'));
  });
  // 실기기 테이블은 후불 흐름으로 돈다 — 선불로 바꾸기 전에 지금 돌던 바퀴를 끝낸다
  rigStop = true;
  if (rigRunning) await rigRunning;
  await drain();

  // ---- 2부: 선불(호출번호) 영업으로 전환
  {
    const open = await call(manager, 'GET', '/api/orders/open');
    if (Array.isArray(open.data) && open.data.length > 0) finding('BUG', '모드 전환', '후불 영업이 끝났는데 열린 테이블 주문이 남아 있음', open.data.length);
    const r = await call(admin, 'PATCH', '/api/store/settings', { operationMode: 'PREPAID' });
    if (expectStatus('설정', r, [200], '선불 모드로 전환')) cover('운영 모드 전환: 후불 → 선불');
  }
  MODE = 'PREPAID';
  console.log(`[2부] 선불(호출번호) 영업 — ${prepaidCount}팀`);
  const prepaidEnd = await runPhase('PREPAID', prepaidCount, (i) => {
    if (i === Math.floor(prepaidCount * 0.5)) void track(cashIo('OUT', IS_KR ? 20_000 : 150_000, '얼음 구매'));
    // 🔒 0원 주문(전부 무상 증정)은 무작위로 거의 나오지 않는다 — 하루 두 번 일부러 넣는다 (승인 + 사유 → 무료 영수증)
    if (i === Math.floor(prepaidCount * 0.25) || i === Math.floor(prepaidCount * 0.75)) void track(zeroOrderScene());
  });
  await drain();
  backgroundStop = true;
  clearInterval(progress);

  // ---- 주방에 남은 표가 모두 끝날 때까지 기다린다
  for (let i = 0; i < 400; i++) {
    const active = sql("select count(*) as n from kds_tickets where state in ('RECEIVED','COOKING','DONE','CALLED')")[0].n;
    if (active === 0 && kdsBusy.size === 0) break;
    await realSleep(250);
  }
  kdsStop = true;

  // ------------------------------------------------------------------ 대사 (금액 1단위)
  console.log('[대사] 장부 · 마감 요약 · 리포트 · DB 맞춰 보기');
  const same = (scenario, what, expected, actual) => {
    if (expected !== actual) finding('BUG', scenario, `${what} 가 맞지 않음`, { 시뮬레이터장부: expected, 허브: actual, 차이: actual - expected });
  };
  const close = (await call(manager, 'GET', '/api/day/close-summary')).data;
  const expectedDrawer = ledger.openCash + ledger.cashSales - ledger.cashRefunds + ledger.cashIn - ledger.cashOut;
  same('마감 대사', '영수증 건수', ledger.receipts.size, close.receiptCount - baseline.receiptCount);
  same('마감 대사', '총매출', ledger.gross, close.grossSales - baseline.grossSales);
  same('마감 대사', '반품 합계', ledger.refunds, close.refundTotal - baseline.refundTotal);
  same('마감 대사', '순매출', ledger.gross - ledger.refunds, close.netSales - baseline.netSales);
  same('마감 대사', '현금 매출', ledger.cashSales, close.cashSalesTotal - baseline.cashSalesTotal);
  same('마감 대사', '예상 시재', expectedDrawer, close.expectedDrawerCash - (baseline.expectedDrawerCash - ledger.openCash));
  same('마감 대사', '반품 카드 취소 합계', ledger.cardCancel, (close.cardCancelTotal ?? 0) - (baseline.cardCancelTotal ?? 0));
  same('마감 대사', '카드 재결제 합계', ledger.cardReapproval, (close.cardReapprovalTotal ?? 0) - (baseline.cardReapprovalTotal ?? 0));
  same('마감 대사', '결제 수단 합 = 총매출 + 카드 재결제', close.grossSales + (close.cardReapprovalTotal ?? 0), close.byTender.reduce((a, t) => a + t.amount, 0));
  for (const [kind, v] of ledger.byTender) {
    const row = close.byTender.find((t) => t.tenderKind === kind);
    same('마감 대사', `결제 수단별 금액(${kind})`, v.amount, (row?.amount ?? 0) - baseTender(kind, 'amount'));
    same('마감 대사', `결제 수단별 건수(${kind})`, v.count, (row?.count ?? 0) - baseTender(kind, 'count'));
  }
  if (ledger.voucherChange > 0) {
    finding('NOTE', '마감 대사', '지류 상품권 거스름돈(현금으로 내준 돈)은 예상 시재에 반영되지 않는다 — 정책 확인 필요', { 상품권거스름돈합계: ledger.voucherChange, 허브예상시재: close.expectedDrawerCash });
  }
  if (TWO_PC) await adminHub.syncNow();
  const report = (await call(admin, 'GET', `/api/reports/sales?fromDate=${close.saleDate}&toDate=${close.saleDate}`)).data;
  same('리포트 대사', '관리자 리포트 총매출 vs 마감 요약', close.grossSales, report.summary.grossSales);
  same('리포트 대사', '관리자 리포트 반품 vs 마감 요약', close.refundTotal, report.summary.refundTotal);
  same('리포트 대사', '관리자 리포트 순매출 vs 마감 요약', close.netSales, report.summary.netSales);
  const receiptList = (await call(manager, 'GET', '/api/receipts')).data;
  // 영수증 목록에는 카드 차액 영수증도 보인다 (매출 건수에는 없다)
  same('리포트 대사', '영수증 목록 건수', ledger.receipts.size + ledger.reapprovalReceipts + baseline.receiptCount, receiptList.length);
  if (report?.byTender) same('리포트 대사', '관리자 리포트 결제수단 순액 합 vs 순매출', close.netSales, report.byTender.reduce((a, t) => a + t.netAmount, 0));
  const ownerBoot = (await call(owner, 'GET', '/api/owner/bootstrap')).data;
  if (ownerBoot?.today?.netSales !== undefined) same('리포트 대사', '사장님앱 오늘 순매출 vs 마감 요약', close.netSales, ownerBoot.today.netSales);

  // 회원 포인트: 시뮬레이터가 따라간 잔액과 DB
  for (const m of members) {
    const row = sql('select points from members where member_id = ?', m.memberId)[0];
    if (row && row.points !== m.points) finding('BUG', '회원 포인트', '끝난 뒤 포인트 잔액이 흐름에서 본 값과 다름', { expected: m.points, db: row.points });
    if (row && row.points < 0) finding('BUG', '회원 포인트', '포인트 잔액이 음수', row.points);
  }

  // 2-PC: 관리자 PC 가 받은 매출이 메인과 1단위까지 같은지 (리포트 · 테이블별 건수)
  if (TWO_PC) {
    await adminHub.syncNow();
    const mainReport = (await call(mainWebActor, 'GET', `/api/reports/sales?fromDate=${close.saleDate}&toDate=${close.saleDate}`)).data;
    const adminSummary = report?.summary ?? {};
    for (const k of ['grossSales', 'refundTotal', 'netSales', 'discountTotal', 'receiptCount', 'taxAmount']) {
      if (adminSummary[k] !== undefined && mainReport?.summary?.[k] !== undefined && adminSummary[k] !== mainReport.summary[k]) {
        finding('BUG', '2-PC 대사', `관리자 PC 리포트 ${k} ≠ 메인`, { admin: adminSummary[k], main: mainReport.summary[k] });
      }
    }
    if (mainReport?.summary) cover('2-PC: 관리자 PC 리포트 = 메인 리포트');
    const adminSql = (q) => adminHub.openedDb.sqlite.prepare(q).all();
    for (const t of ['sale_receipts', 'payments', 'refund_records', 'order_tickets', 'order_lines', 'members', 'member_point_logs', 'cash_io_logs', 'attendance_logs', 'kds_tickets']) {
      const a = adminSql(`select count(*) as n from ${t}`)[0].n;
      const m = sql(`select count(*) as n from ${t}`)[0].n;
      if (a !== m) finding('BUG', '2-PC 대사', `${t} 건수가 다름`, { admin: a, main: m });
    }
    const sums = (q) => [sql(q)[0].s, adminSql(q)[0].s];
    for (const q of [
      'select coalesce(sum(total_amount),0) as s from sale_receipts',
      'select coalesce(sum(refunded_amount),0) as s from sale_receipts',
      'select coalesce(sum(amount),0) as s from payments',
      'select coalesce(sum(points),0) as s from members',
      // A2: 반품 세금 몫 · 판매 세금 스냅샷도 관리자 PC 로 간다
      'select coalesce(sum(tax_amount),0) + coalesce(sum(service_charge),0) + coalesce(sum(taxable_supply),0) + coalesce(sum(tax_free_amount),0) + coalesce(sum(rounding_delta),0) as s from refund_records',
      'select count(tax_snapshot_json) as s from sale_receipts',
    ]) {
      const [m, a] = sums(q);
      if (m !== a) finding('BUG', '2-PC 대사', `합계가 다름: ${q}`, { admin: a, main: m });
    }
    const pending = (await call(null, 'GET', '/api/sync/status')).data;
    if (pending?.pending !== 0) finding('BUG', '2-PC', '다 받은 뒤에도 메인에 관리자 PC 가 안 받은 변경이 남음', pending);
    cover('2-PC: 테이블별 건수 · 합계 대사');
  }

  // DB 직접 검사
  const dbCheck = (what, rows) => {
    if (rows.length > 0) finding('BUG', 'DB 검사', what, { 건수: rows.length, 예: rows.slice(0, 3) });
  };
  dbCheck('영수증 합계 ≠ 결제 수단 합계', sql('select r.receipt_id, r.total_amount, (select coalesce(sum(amount),0) from payments p where p.receipt_id = r.receipt_id) as paid from sale_receipts r where r.total_amount != paid'));
  dbCheck('반품 누계 ≠ 반품 기록 합계', sql('select r.receipt_id, r.refunded_amount, (select coalesce(sum(amount),0) from refund_records f where f.receipt_id = r.receipt_id) as rec from sale_receipts r where r.origin_receipt_id is null and r.refunded_amount != rec'));
  dbCheck('반품 누계가 영수증 합계보다 큼', sql('select receipt_id, total_amount, refunded_amount from sale_receipts where refunded_amount > total_amount or refunded_amount < 0'));
  dbCheck('반품 상태와 금액이 어긋남', sql("select receipt_id, status, total_amount, refunded_amount from sale_receipts where (status = 'REFUNDED' and refunded_amount != total_amount) or (status = 'PAID' and refunded_amount != 0) or (status = 'PARTIAL_REFUNDED' and (refunded_amount <= 0 or refunded_amount >= total_amount))"));
  dbCheck('영수증 금액 항등식(공급가 + 면세 + 세금 + 단수 = 합계)이 깨짐', sql('select receipt_id, total_amount, taxable_supply, tax_free_amount, tax_amount, service_charge, rounding_delta from sale_receipts where origin_receipt_id is null and taxable_supply + tax_free_amount + tax_amount + rounding_delta != total_amount'));
  // 🔒 카드 취소 후 재결제 (2026-12-06): 카드 차액 영수증은 매출이 아니라 위 매출 항등식에서 빼고 따로 본다
  dbCheck('카드 차액 영수증: 원 영수증이 없음', sql('select r.receipt_id, r.origin_receipt_id from sale_receipts r left join sale_receipts o on o.receipt_id = r.origin_receipt_id where r.origin_receipt_id is not null and o.receipt_id is null'));
  dbCheck('카드 차액 영수증: 카드 아닌 결제가 있음', sql("select p.payment_id, p.tender_kind from payments p join sale_receipts r on r.receipt_id = p.receipt_id where r.origin_receipt_id is not null and p.tender_kind != 'CARD'"));
  dbCheck('카드 차액 영수증: 취소됨 표시와 카드 취소가 어긋남', sql("select r.receipt_id, r.status, (select count(*) from payments p where p.receipt_id = r.receipt_id and p.canceled_refund_id is null) as live from sale_receipts r where r.origin_receipt_id is not null and ((r.status = 'REFUNDED') != (live = 0))"));
  dbCheck('반품 기록의 카드 취소액 ≠ 그 반품으로 취소된 카드 결제 합', sql('select f.refund_id, f.card_cancel_amount, (select coalesce(sum(amount),0) from payments p where p.canceled_refund_id = f.refund_id) as canceled from refund_records f where f.card_cancel_amount is not null and f.card_cancel_amount != canceled'));
  dbCheck('반품 기록의 카드 재결제액 ≠ 카드 차액 영수증 합계', sql('select f.refund_id, f.card_reapproval_amount, coalesce(r.total_amount, 0) as receipt from refund_records f left join sale_receipts r on r.receipt_id = f.reapproval_receipt_id where f.card_reapproval_amount != coalesce(r.total_amount, 0)'));
  dbCheck('전액 반품된 영수증에 취소되지 않은 카드가 남음', sql("select o.receipt_id, p.payment_id, p.amount from sale_receipts o join payments p on p.receipt_id = o.receipt_id or p.receipt_id in (select receipt_id from sale_receipts x where x.origin_receipt_id = o.receipt_id) where o.origin_receipt_id is null and o.status = 'REFUNDED' and p.tender_kind = 'CARD' and p.canceled_refund_id is null and exists (select 1 from refund_records f where f.receipt_id = o.receipt_id and f.card_cancel_amount is not null)"));
  dbCheck('영수증 번호 중복', sql('select sale_date, pos_no, receipt_no, count(*) as n from sale_receipts group by 1,2,3 having n > 1'));
  dbCheck('같은 날 호출번호 중복', sql('select sale_date, call_no, count(*) as n from order_tickets where call_no is not null group by 1,2 having n > 1'));
  dbCheck('영업이 끝났는데 열린 주문이 남음', sql("select ticket_id, table_id, status from order_tickets where status in ('OPEN','HELD')"));
  dbCheck('결제된 주문에 주방 표가 조리 대상으로 남음', sql("select k.kds_ticket_id, k.state, t.status from kds_tickets k join order_tickets t on t.ticket_id = k.ticket_id where k.state in ('RECEIVED','COOKING','DONE','CALLED')"));
  dbCheck('영수증과 주문 상태가 어긋남(결제됐는데 주문이 PAID 아님)', sql("select r.receipt_id, t.status from sale_receipts r join order_tickets t on t.ticket_id = r.ticket_id where r.origin_receipt_id is null and t.status != 'PAID'"));
  // A2 반품 세금 (2026-12-10 사용자 결정 "세금 몫만 다시 계산"): 모든 판매에 세금 스냅샷, 모든 반품에 세금 몫, 전액 반품된 영수증은 칸별 합 = 원 판매
  dbCheck('판매 영수증에 세금 스냅샷이 없음', sql('select receipt_id from sale_receipts where origin_receipt_id is null and tax_snapshot_json is null'));
  dbCheck('반품 기록에 세금 몫이 비어 있음', sql('select refund_id from refund_records where tax_amount is null or service_charge is null or taxable_supply is null or tax_free_amount is null or rounding_delta is null'));
  for (const col of ['tax_amount', 'service_charge', 'taxable_supply', 'tax_free_amount', 'rounding_delta']) {
    dbCheck(`전액 반품된 영수증: 반품 ${col} 합 ≠ 원 판매`, sql(`select r.receipt_id, r.${col} as sale, (select coalesce(sum(f.${col}),0) from refund_records f where f.receipt_id = r.receipt_id) as refunded from sale_receipts r where r.origin_receipt_id is null and r.status = 'REFUNDED' and r.${col} != refunded`));
  }
  for (const col of ['tax_amount', 'service_charge', 'tax_free_amount']) {
    dbCheck(`부분 반품: 반품 ${col} 합이 0 ~ 원 판매 밖`, sql(`select r.receipt_id, r.${col} as sale, (select coalesce(sum(f.${col}),0) from refund_records f where f.receipt_id = r.receipt_id) as refunded from sale_receipts r where r.origin_receipt_id is null and (refunded < 0 or refunded > r.${col})`));
  }
  {
    const taxSales = sql("select coalesce(sum(tax_amount),0) as t, coalesce(sum(service_charge),0) as s from sale_receipts where origin_receipt_id is null and sale_date = ?", close.saleDate)[0];
    const taxRefunds = sql('select coalesce(sum(tax_amount),0) as t, coalesce(sum(service_charge),0) as s from refund_records where sale_date = ?', close.saleDate)[0];
    same('반품 세금 대사', '관리자 리포트 순세액 = 판매 세금 − 반품 세금(저장값)', taxSales.t - taxRefunds.t, report.summary.taxNet);
    same('반품 세금 대사', '관리자 리포트 순봉사료 = 판매 봉사료 − 반품 봉사료(저장값)', taxSales.s - taxRefunds.s, report.summary.serviceChargeNet);
    const monthRow = report.taxReport?.find((x) => x.yearMonth === close.saleDate.slice(0, 6));
    if (monthRow) same('반품 세금 대사', '세무 리포트 그 달 세금 = 판매 세금 − 반품 세금', taxSales.t - taxRefunds.t, monthRow.taxAmount);
    const ownerMonth = ownerBoot?.monthSalesSummary?.taxReport?.find((x) => x.yearMonth === close.saleDate.slice(0, 6));
    if (ownerMonth && monthRow) same('반품 세금 대사', '사장님앱 월 세무 세금 = 관리자 세무 리포트', monthRow.taxAmount, ownerMonth.taxAmount);
    if (taxRefunds.t > 0 || taxRefunds.s > 0) cover('반품 세금: 리포트 · 사장님앱이 저장값으로 대사됨');
  }
  if (!IS_KR) dbCheck('Rp 100 단위가 아닌 영수증', sql('select receipt_id, total_amount from sale_receipts where total_amount % 100 != 0'));
  // 포인트를 반품 비율대로 돌려주면 나머지 돈(현금 · 카드 몫)이 Rp 100 단위를 벗어날 수 있다 — 현금으로 줄 수 없는 금액
  if (!IS_KR) dbCheck('Rp 100 단위가 아닌 현금 반품액', sql('select f.refund_id, f.amount, f.cash_refund_amount, r.used_points, r.total_amount from refund_records f join sale_receipts r on r.receipt_id = f.receipt_id where f.cash_refund_amount % 100 != 0'));
  dbCheck('골라서 결제: 결제한 품목이 취소 상태가 됨', sql("select line_id, status, paid_receipt_id from order_lines where paid_receipt_id is not null and status != 'ACTIVE'"));
  dbCheck('골라서 결제: 품목이 가리키는 영수증이 없음', sql('select l.line_id, l.paid_receipt_id from order_lines l left join sale_receipts r on r.receipt_id = l.paid_receipt_id where l.paid_receipt_id is not null and r.receipt_id is null'));
  // 나눠 낸 테이블 주문: 영수증 합계의 합 = 주문을 한 번에 계산한 합계 (DB 로 다시)
  const splitTickets = sql('select ticket_id, count(*) as n, sum(total_amount) as s from sale_receipts where ticket_id is not null and origin_receipt_id is null group by ticket_id having n > 1');
  extra.dbSplitTickets = splitTickets.length;
  extra.dbTableTakeoutTickets = sql("select count(distinct l.ticket_id) as n from order_lines l join order_tickets t on t.ticket_id = l.ticket_id where l.takeout_yn = 1 and t.table_id is not null")[0].n;
  const integrity = sql('pragma integrity_check')[0];
  if (Object.values(integrity)[0] !== 'ok') finding('BUG', 'DB 검사', 'SQLite 무결성 검사 실패', integrity);

  // ------------------------------------------------------------------ 퇴근 · 마감
  for (const staff of [manager, cashier]) {
    const r = await call(null, 'POST', '/api/attendance/clock', { empNo: staff.empNo, pin: staff.pin, action: 'OUT' });
    if (expectStatus('근태', r, [200], '퇴근')) cover('퇴근 기록');
  }
  // --no-close: 마감하지 않고 끝낸다 (같은 매장에서 이어서 다시 돌릴 때)
  const NO_CLOSE = process.argv.includes('--no-close');
  const closed = NO_CLOSE ? { status: 0, data: null } : await call(manager, 'POST', '/api/day/close', { closeCash: close.expectedDrawerCash, employeeName: '화면이 보낸 이름' });
  if (!NO_CLOSE && expectStatus('마감', closed, [200], '영업 마감')) {
    if (closed.data.overShort !== 0) finding('BUG', '마감', '예상 시재와 같은 금액으로 마감했는데 과부족이 0 이 아님', closed.data.overShort);
    cover('영업 마감');
    const afterClose = await call(cashier, 'POST', '/api/checkout', { tableId: null, serviceType: 'TAKEOUT', draftLines: [{ productId: products[0].productId, qty: 1 }], tenders: [{ tenderKind: 'CARD', amount: 1, approvalNo: '30010001' }] });
    if (afterClose.status === 200) finding('BUG', '마감', '마감 뒤에도 결제가 됨');
    else cover('마감 뒤 결제 차단');
    await realSleep(1500);
    const backups = fs.existsSync(path.join(OUT, 'backup')) ? fs.readdirSync(path.join(OUT, 'backup')) : [];
    if (backups.length === 0) finding('BUG', '마감', '마감 후 자동 백업 파일이 만들어지지 않음', path.join(OUT, 'backup'));
    else cover('마감 후 자동 백업');
  }

  // ------------------------------------------------------------------ 보고서
  ws.close();
  if (TWO_PC && adminHub) {
    // 마감도 관리자 PC 로 간다
    await adminHub.syncNow();
    const a = adminHub.openedDb.sqlite.prepare('select status from business_days order by sale_date desc limit 1').get();
    const m = sql('select status from business_days order by sale_date desc limit 1')[0];
    if (a?.status !== m?.status) finding('BUG', '2-PC 대사', '마감 상태가 관리자 PC 에 전해지지 않음', { admin: a?.status, main: m?.status });
    else cover('2-PC: 마감 상태가 관리자 PC 로 전해짐');
    await adminHub.close();
    adminHub.openedDb.close();
  }
  if (hub) await hub.close();
  openedDb.close();
  const durationSec = Math.round((Date.now() - startedAt) / 1000);
  const kindOrder = { BUG: 0, SIM: 1, NOTE: 2 };
  const list = [...findings.values()].sort((a, b) => (a.kind === b.kind ? b.count - a.count : kindOrder[a.kind] - kindOrder[b.kind]));
  const personaRows = [...personaStats.entries()].map(([k, v]) => ({ key: k, ...v, avgOccupancyMin: v.seated ? Math.round(v.occupancyMin / v.seated) : null }));
  const stats = [...apiStats.entries()].map(([route, s]) => ({ route, count: s.count, avgMs: Math.round(s.totalMs / s.count), maxMs: Math.round(s.maxMs), errors5xx: s.errors5xx })).sort((a, b) => b.count - a.count);
  const result = {
    country: COUNTRY,
    customers: CUSTOMERS,
    speed: SPEED,
    seed: SEED,
    realSeconds: durationSec,
    simulatedHours: Number(((durationSec * SPEED) / 3600).toFixed(1)),
    apiCalls,
    receipts: ledger.receipts.size,
    grossSales: ledger.gross,
    refundTotal: ledger.refunds,
    netSales: ledger.gross - ledger.refunds,
    expectedDrawerCash: expectedDrawer,
    members: members.length,
    tables: tableStats,
    dutch: { receipts: extra.dutch, people: extra.dutchPeople, byTender: Object.fromEntries(extra.dutchByTender) },
    split: { tickets: extra.splitTickets, takeoutOnly: extra.splitTakeoutOnly, receipts: extra.splitReceipts, dbTicketsWithManyReceipts: extra.dbSplitTickets, tableTakeoutTickets: extra.dbTableTakeoutTickets },
    refundedReceipts: extra.refundReceipts.size,
    refundRatePct: Number(((extra.refundReceipts.size / Math.max(1, ledger.receipts.size)) * 100).toFixed(2)),
    policyDiff: { ...extra.policyDiff, byKind: Object.fromEntries(extra.policyDiff.byKind) },
    cardRefund: { ...extra.cardRefund, byKind: Object.fromEntries(extra.cardRefund.byKind), cardCancel: ledger.cardCancel, cardReapproval: ledger.cardReapproval, reapprovalReceipts: ledger.reapprovalReceipts },
    personas: personaRows,
    slots: Object.fromEntries(slotStats),
    dayClock: { postpaid: [DAY_START.POSTPAID, postpaidEnd], prepaid: [DAY_START.PREPAID, prepaidEnd] },
    tuningLog: TUNING_LOG,
    coverage: Object.fromEntries([...coverage.entries()].sort()),
    wsEvents: Object.fromEntries([...wsEvents.entries()].sort()),
    findings: list,
    apiStats: stats,
  };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(result, null, 2));
  const md = [
    `# 매장 하루 시뮬레이션 결과 — ${COUNTRY}`,
    '',
    `- 손님 ${CUSTOMERS}팀 · ${SPEED}배속 · 난수 씨앗 ${SEED} · 실제 ${durationSec}초(가상 ${result.simulatedHours}시간)`,
    `- 요청 ${apiCalls}건 · 영수증 ${ledger.receipts.size}건 · 총매출 ${ledger.gross.toLocaleString()} · 반품 ${ledger.refunds.toLocaleString()} · 순매출 ${(ledger.gross - ledger.refunds).toLocaleString()}`,
    `- 예상 시재 ${expectedDrawer.toLocaleString()} · 회원 ${members.length}명`,
    `- 테이블: 매장에 ${tableStats.available}개 중 ${tableStats.used}개 사용 · 정리(3~5분) ${tableStats.cleanings}회 · 빈 테이블이 없어 기다린 손님 ${tableStats.waits}팀 (평균 ${tableStats.waits ? Math.round(tableStats.waitSecTotal / tableStats.waits / 60) : 0}분 · 최대 ${Math.round(tableStats.waitSecMax / 60)}분, 가상 시간) · 줄이 길어 포장으로 바꾼 손님 ${tableStats.balked}팀`,
    `- 1/N 더치페이: 영수증 ${extra.dutch}건 · ${extra.dutchPeople}명 · 결제 수단 ${[...extra.dutchByTender].map(([k, v]) => `${k} ${v}`).join(' · ')}`,
    `- 테이블 포장: 포장 품목이 든 테이블 주문 ${extra.dbTableTakeoutTickets}건 · 골라서 먼저 결제 ${extra.splitTickets}테이블(포장만 ${extra.splitTakeoutOnly}) · 그 영수증 ${extra.splitReceipts}장 · DB 에서 영수증 2장 이상인 주문 ${extra.dbSplitTickets}건`,
    `- 반품: 영수증 ${extra.refundReceipts.size}건 (${result.refundRatePct}%) · 반품 실행 ${extra.policyDiff.refunds}회`,
    '',
    '## 카드 취소 후 재결제 반품 (🔒 2026-12-06 사용자 결정)',
    '',
    '카드가 들어간 영수증의 반품: 반품 몫이 걸린 카드는 통째로 취소하고 (카드 금액 − 걸린 몫)을 새 승인으로 다시 결제(카드 차액 영수증). 카드가 여러 장이면 마지막 카드부터, 카드로 모자라면 현금.',
    '',
    `- 카드가 걸린 반품 ${extra.cardRefund.refunds}회 · 차액 재결제 ${extra.cardRefund.withReapproval}회 · 카드 취소만 ${extra.cardRefund.cancelOnly}회 · 차액 영수증 직접 반품 거절 확인 ${extra.cardRefund.originRejected}회`,
    `- 카드 취소 합계 ${ledger.cardCancel.toLocaleString()} · 카드 재결제 합계 ${ledger.cardReapproval.toLocaleString()} · 카드 차액 영수증 ${ledger.reapprovalReceipts}장`,
    ...[...extra.cardRefund.byKind].map(([k, v]) => `- ${k}: ${v.refunds}회 · 취소 ${v.cancel.toLocaleString()} · 재결제 ${v.reapproval.toLocaleString()}`),
    ...extra.cardRefund.samples.map((x) => `  - 예: \`${JSON.stringify(x)}\``),
    '',
    '## 원본 POS 와 다름 (정책 확인 필요 — BUG 로 세지 않음)',
    '',
    '부분 반품의 현금 배분: Lite 는 "카드가 있으면 카드를 통째로 취소하고 차액 재결제, 카드로 모자라면 현금"(2026-12-06), 원본 `refundPayments` 는 남은 금액 전부면 낸 순서대로 · 일부면 마지막에 낸 결제부터 결제 줄마다 배분한다(단말기가 부분취소를 못 하면 "전액 반품 후 다시 결제" 안내).',
    '',
    `- 현금이 섞인 여러 수단 영수증의 부분 반품(비교 표본): ${extra.policyDiff.mixedPartial}회`,
    `- 반품 ${extra.policyDiff.refunds}회 중 원본 규칙과 현금 반품액이 다른 반품 ${extra.policyDiff.diffCount}회 · 차이 절댓값 합 ${extra.policyDiff.diffAbs.toLocaleString()}`,
    `- 현금 반품 합계: Lite ${extra.policyDiff.liteCash.toLocaleString()} · 원본 규칙이었다면 ${extra.policyDiff.origCash.toLocaleString()}`,
    ...[...extra.policyDiff.byKind].map(([k, v]) => `- ${k}: ${v.count}회 · 차이 ${v.abs.toLocaleString()}`),
    ...extra.policyDiff.samples.map((s) => `  - 예: \`${JSON.stringify(s)}\``),
    '',
    '## 페르소나와 자가 개선 기록',
    '',
    `- 가상 영업 시각: 후불 ${DAY_START.POSTPAID}~${postpaidEnd} (마지막 도착) · 선불 ${DAY_START.PREPAID}~${prepaidEnd} · 시간표를 다시 돈 횟수 ${dayRounds}`,
    '',
    '| 페르소나 | 도착 | 결제 | 앉음 | 평균 체류(분) | 테이블 대기 | 포장으로 바꿈 | 돌아감 | 추가 주문 | 더치페이 | 골라서 먼저 | 반품 | 교환 |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...personaRows.map((p) => `| ${p.name} | ${p.arrived} | ${p.sales} | ${p.seated} | ${p.avgOccupancyMin ?? '-'} | ${p.waits} | ${p.balked - p.turnedAway} | ${p.turnedAway} | ${p.addOrders} | ${p.dutch} | ${p.split} | ${p.refunds} | ${p.exchanges} |`),
    '',
    ...[...slotStats].map(([k, v]) => `- 시간대 ${k}: ${v.arrivals}팀 (${v.from}~${v.to})`),
    '',
    '고친 기록 (짧은 실행 → 값 조정):',
    '',
    ...TUNING_LOG.map((t) => `- [${t.round}차] ${t.what}: ${t.before} → ${t.after} — ${t.why}`),
    '',
    `## 발견 항목 (${list.filter((f) => f.kind === 'BUG').length}종 버그 의심 · ${list.filter((f) => f.kind === 'SIM').length}종 시뮬레이터 탓 · ${list.filter((f) => f.kind === 'NOTE').length}종 참고)`,
    '',
    ...(list.length === 0 ? ['없음'] : list.map((f) => `- [${f.kind}] (${f.scenario}) ${f.message} — ${f.count}회\n  - 예: \`${JSON.stringify(f.samples[0] ?? null).slice(0, 400)}\``)),
    '',
    '## 실행된 경우',
    '',
    ...[...coverage.entries()].sort().map(([k, v]) => `- ${k}: ${v}`),
    '',
    '## 실시간 방송 수신',
    '',
    ...[...wsEvents.entries()].sort().map(([k, v]) => `- ${k}: ${v}`),
    '',
    '## 요청 통계 (상위 15)',
    '',
    ...stats.slice(0, 15).map((s) => `- ${s.route}: ${s.count}건 · 평균 ${s.avgMs}ms · 최대 ${s.maxMs}ms${s.errors5xx ? ` · 5xx ${s.errors5xx}` : ''}`),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'report.md'), md);
  console.log(md);
  console.log(`\n결과 폴더: ${OUT}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
