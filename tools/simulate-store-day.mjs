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
import { KrStorePaymentOptionsSchema, calculateBill, quotePartialRefund } from '../packages/core/dist/index.js';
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
const DEFAULT_PINS = { '0001': '000000', '1001': '111111', '1002': '222222' };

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
  const tables = boot.tables.filter((t) => !RESERVED_TABLES.has(t.tableId)).map((t) => ({ tableId: t.tableId, label: t.label ?? t.tableId }));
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
      })),
      preset,
      { serviceType, orderDiscounts: orderDiscount ? [orderDiscount] : [], krVatRoundingMode },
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
  };
  const members = [];
  const consumedApprovals = [];
  let expireBudget = 2;
  let partialRefundPointNoted = false;
  let paidDeleteChecked = false;

  // ---- 자원: 테이블 · 계산대 2대
  const freeTables = [...tables];
  const tableWaiters = [];
  const acquireTable = () =>
    new Promise((resolve) => {
      const t = freeTables.shift();
      if (t) resolve(t);
      else tableWaiters.push(resolve);
    });
  const tryAcquireTable = () => freeTables.shift() ?? null;
  const releaseTable = (t) => {
    const waiter = tableWaiters.shift();
    if (waiter) waiter(t);
    else freeTables.push(t);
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
  const pickLines = () => {
    const count = weighted([[1, 30], [2, 35], [3, 25], [4, 10]]);
    const chosen = new Set();
    const lines = [];
    for (let guard = 0; lines.length < count && guard < 40; guard++) {
      const p = pick(products);
      if (chosen.has(p.productId) || soldOutNow.has(p.productId)) continue;
      chosen.add(p.productId);
      const extra = chance(0.1) ? (IS_KR ? pick([500, 1000]) : pick([2000, 5000])) : 0;
      lines.push({
        productId: p.productId,
        qty: weighted([[1, 60], [2, 30], [3, 10]]),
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
      if (r.status === 400 && msg.includes('품절된 상품')) {
        cover('품절 상품 주문 차단');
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

  async function pickMember(staff) {
    if (members.length < 5 || chance(0.35)) {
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
  function buildTenders(total, { sessionless, member }) {
    const tenders = [];
    let rest = total;
    let usedPoints = 0;
    const pointUnit = IS_KR ? 100 : 1000;
    if (!sessionless && member && member.points >= pointUnit * 5 && total > pointUnit * 10 && chance(0.6)) {
      usedPoints = Math.floor(Math.min(member.points, total / 2) / pointUnit) * pointUnit;
      if (usedPoints > 0) {
        tenders.push({ tenderKind: 'POINT', amount: usedPoints });
        rest -= usedPoints;
        cover('결제: 포인트 사용');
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
          IS_KR
            ? [['CARD', 48], ['CASH', 20], ['EASYPAY', 14], ['TRANSFER', 5], ['SPLIT', 8], ['VOUCHER', 5]]
            : [['QR', 42], ['CARD', 22], ['CASH', 28], ['SPLIT', 8]],
        );
    if (kind === 'CASH') {
      tenders.push(cashTender(rest));
      cover('결제: 현금');
    } else if (kind === 'SPLIT' && rest >= (IS_KR ? 4000 : 40000)) {
      const cashPart = ceilTo(Math.floor(rest / 3), IS_KR ? 1000 : 10000);
      tenders.push({ tenderKind: 'CARD', amount: rest - cashPart, providerCode: IS_KR ? 'NICE' : 'BCA', acquirerCode: IS_KR ? 'SHINHAN' : null, approvalNo: String(randInt(10000000, 99999999)) });
      tenders.push(cashTender(cashPart));
      cover('결제: 카드 + 현금 분할');
    } else if (kind === 'VOUCHER') {
      const face = ceilTo(rest, 10000);
      if (rest * 100 >= face * 60) {
        tenders.push({ tenderKind: 'VOUCHER', amount: rest, voucherFaceTotal: face, providerCode: 'ONNURI' });
        ledger.voucherChange += face - rest;
        cover('결제: 지류 상품권(60% 규칙)');
      } else {
        tenders.push({ tenderKind: 'CARD', amount: rest, providerCode: 'NICE', acquirerCode: 'KB', approvalNo: String(randInt(10000000, 99999999)) });
        cover('결제: 카드');
      }
    } else if (kind === 'CARD' || kind === 'SPLIT') {
      tenders.push({ tenderKind: 'CARD', amount: rest, providerCode: sessionless ? 'TABLE_READER' : IS_KR ? 'NICE' : 'BCA', approvalNo: String(randInt(10000000, 99999999)) });
      cover('결제: 카드');
    } else {
      tenders.push({ tenderKind: kind, amount: rest, providerCode: kind === 'QR' ? (IS_KR ? 'TOSS_PAYMENTS' : 'MIDTRANS') : kind === 'EASYPAY' ? 'KAKAOPAY' : null });
      cover(`결제: ${kind === 'QR' ? (IS_KR ? 'QR' : 'QRIS') : kind === 'EASYPAY' ? '간편결제' : '계좌이체'}`);
    }
    return { tenders, usedPoints };
  }

  /** 결제 확정 + 영수증 대사 + 장부 기록. 실패하면 null */
  async function checkout(actor, scenario, body, bill, ctx = {}) {
    const r = await call(actor, 'POST', '/api/checkout', body);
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
    ledger.receipts.set(rc.receiptId, { total: rc.totalAmount, cashPaid, refunded: 0, cashRefunded: 0, member: ctx.member ?? null, used: rc.usedPoints, earned: rc.earnedPoints });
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

  /** 반품 (전액 또는 부분). 캐셔는 승인 건이 있어야 한다 */
  async function refundFlow(station, receiptId, member) {
    await human(60, 400);
    await station.lock.run(async () => {
      const staff = station.staff;
      const det = await call(staff, 'GET', `/api/receipts/${receiptId}`);
      if (!expectStatus('반품', det, [200], '영수증 조회')) return;
      const rc = det.data.receipt;
      const partialLine = det.data.lines.find((l) => l.qty - l.refundedQty >= 1 && !l.complimentaryYn && (det.data.lines.length > 1 || l.qty > 1));
      const steps = partialLine && chance(0.5) ? (chance(0.5) ? ['PARTIAL', 'FULL'] : ['PARTIAL']) : ['FULL'];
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
        await human(10, 30);
        const r = await call(staff, 'POST', `/api/receipts/${receiptId}/refund`, { reason: '시뮬레이션 반품', selectedQtyByLine: selected, approvalId, employeeName: '화면이 보낸 이름' });
        if (!expectStatus('반품', r, [200], `${step === 'PARTIAL' ? '부분' : '전액'} 반품 실행`, { amount })) return;
        if (approvalId) consumedApprovals.push(approvalId);
        const refunded = r.data.receipt.refundedAmount - cur.receipt.refundedAmount;
        if (refunded !== amount) finding('BUG', '금액 대사', '실제 반품액 ≠ 화면에서 계산한 반품액', { screen: amount, server: refunded, step });
        const rec = r.data.refunds[0];
        if (rec.employeeName !== staff.user.name) finding('BUG', '기록', '반품 처리자가 로그인한 사원이 아님', rec.employeeName);
        const entry = ledger.receipts.get(receiptId);
        entry.refunded += refunded;
        entry.cashRefunded += rec.cashRefundAmount;
        ledger.refunds += refunded;
        ledger.cashRefunds += rec.cashRefundAmount;
        cover(step === 'PARTIAL' ? '반품: 부분' : '반품: 전액(잔여 포함)');
        if (r.data.receipt.refundedAmount === r.data.receipt.totalAmount) {
          if (r.data.receipt.status !== 'REFUNDED') finding('BUG', '반품', '전액 반품됐는데 상태가 REFUNDED 가 아님', r.data.receipt.status);
          if (entry.cashRefunded !== entry.cashPaid) finding('BUG', '금액 대사', '전액 반품의 현금 환불 합 ≠ 현금으로 받은 금액', { cashPaid: entry.cashPaid, cashRefunded: entry.cashRefunded });
          if (member) {
            const actual = await serverMemberPoints(staff, member);
            if (actual !== null && actual !== member.preSalePoints) {
              finding('BUG', '회원 포인트', '전액 반품 후 포인트가 결제 전 잔액으로 돌아오지 않음', { beforeSale: member.preSalePoints, actual, used: entry.used, earned: entry.earned, steps: steps.join('→') });
            }
            if (actual !== null) member.points = actual;
          }
        } else if (member) {
          // 부분 반품은 쓴 포인트를 비율만큼 돌려주고 적립분을 비율만큼 거둔다 — 그 뒤 잔액을 매번 따라간다 (관찰 기록은 처음 한 번만)
          const actual = await serverMemberPoints(staff, member);
          if (!partialRefundPointNoted) {
            partialRefundPointNoted = true;
            finding('NOTE', '회원 포인트', '부분 반품 직후의 포인트 처리 방식(관찰값)', { afterSale: member.points, afterPartialRefund: actual, used: entry.used, earned: entry.earned });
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
    let bill = clientBill(calcLines, serviceType, null);
    let discountApprovalId = null;
    if (bill.total > (IS_KR ? 6000 : 60000) && chance(0.16)) {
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
    const member = chance(0.25) ? await pickMember(staff) : null;
    await human(20, 50);
    const { tenders } = buildTenders(bill.total, { sessionless: false, member });
    const body = { ...base, serviceType, orderDiscount: discount, tenders, memberId: member?.memberId ?? null, discountApprovalId, cashierName: '화면이 보낸 이름' };
    const done = await checkout(staff, scenario, body, bill, { member, wantCallNo: opts.wantCallNo });
    if (done && discountApprovalId) consumedApprovals.push(discountApprovalId);
    if (!done && member) member.busy = false;
    return done ? { ...done, member } : null;
  }

  const afterSale = (station, sale) => {
    // 일부 손님은 나중에 반품하러 온다
    if (sale && chance(0.07)) {
      return refundFlow(chance(0.5) ? stations[0] : stations[1], sale.receipt.receiptId, sale.member).finally(() => {
        if (sale.member) sale.member.busy = false;
      });
    }
    if (sale?.member) sale.member.busy = false;
    return Promise.resolve();
  };

  // ------------------------------------------------------------------ 손님 흐름: 후불(테이블)
  async function dineInPostpaid(no) {
    let table = await acquireTable();
    const scenario = '후불 테이블';
    try {
      // 1차 주문: 계산대 직원이 받거나, 손님이 테이블오더 태블릿으로 넣는다
      const viaTablet = chance(0.45);
      let order;
      if (viaTablet) {
        await human(40, 120);
        order = await submitOrder(null, scenario, { tableId: table.tableId, serviceType: 'DINE_IN', channel: 'TABLE_ORDER', lines: pickLines() });
        cover('주문: 테이블오더 태블릿');
      } else {
        const st = pickStation();
        order = await st.lock.run(async () => {
          await human(15, 40);
          const lines = await maybeComplimentary(st.staff, pickLines());
          const res = await submitOrder(st.staff, scenario, { tableId: table.tableId, guestCount: randInt(1, 4), channel: st.staff === cashier ? 'MAIN_POS' : 'SUB_POS', lines });
          if (res) cover(`주문: ${st.staff === cashier ? '메인 계산대' : '보조 계산대'}`);
          return res;
        });
      }
      if (!order) return;
      let ticketId = order.ticket.ticketId;

      if (chance(0.12)) {
        const r = await call(null, 'POST', '/api/table-order/call-staff', { tableId: table.tableId, tableLabel: table.label, requestKind: pick(['물', '앞접시', '직원 호출']) });
        if (expectStatus(scenario, r, [200], '직원 호출')) cover('테이블오더: 직원 호출');
      }
      if (chance(0.3)) {
        await human(120, 360);
        const more = await submitOrder(chance(0.5) ? null : manager, scenario, { tableId: table.tableId, serviceType: 'DINE_IN', channel: 'TABLE_ORDER', lines: pickLines().slice(0, 2) });
        if (more) {
          if (more.ticket.ticketId !== ticketId) finding('BUG', scenario, '같은 테이블의 추가 주문이 다른 주문서로 들어감', { first: ticketId, second: more.ticket.ticketId });
          cover('주문: 추가 주문(2회차)');
        }
      }

      const change = weighted([['NONE', 80], ['VOID_LINE', 8], ['MOVE', 6], ['MERGE', 3], ['DISCARD', 2], ['VOID_LAST', 1]]);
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
          for (const l of active) await call(manager, 'POST', `/api/orders/${ticketId}/lines/${l.lineId}/void`, { reason: '전부 취소' });
          const left = await call(null, 'GET', `/api/orders/by-table/${table.tableId}`);
          if (left.data) finding('BUG', scenario, '모든 줄을 취소했는데 테이블에 주문서가 남아 있음', { ticketId, status: left.data.ticket?.status, lines: left.data.lines?.length });
          cover('줄 취소: 마지막 줄까지 취소 → 주문 종결');
          await checkKdsAfterCancel(ticketId, '모든 줄 취소');
          return;
        }
      } else if (change === 'MOVE') {
        const to = tryAcquireTable();
        if (to) {
          const r = await call(manager, 'POST', '/api/tables/move-merge', { fromTableId: table.tableId, toTableId: to.tableId });
          if (expectStatus(scenario, r, [200], '테이블 이동') && r.data.action !== 'MOVED') finding('BUG', scenario, '빈 테이블로 옮겼는데 MOVED 가 아님', r.data.action);
          cover('테이블 이동');
          releaseTable(table);
          table = to;
        }
      } else if (change === 'MERGE') {
        const second = tryAcquireTable();
        if (second) {
          const extra = await submitOrder(manager, scenario, { tableId: second.tableId, guestCount: 2, channel: 'SUB_POS', lines: pickLines().slice(0, 2) });
          if (extra) {
            const r = await call(manager, 'POST', '/api/tables/move-merge', { fromTableId: second.tableId, toTableId: table.tableId });
            if (expectStatus(scenario, r, [200], '합석')) {
              if (r.data.action !== 'MERGED') finding('BUG', scenario, '식사 중인 테이블로 옮겼는데 MERGED 가 아님', r.data.action);
              ticketId = r.data.ticketId ?? ticketId;
              cover('합석');
            }
          }
          releaseTable(second);
        }
      } else if (change === 'DISCARD') {
        const r = await call(manager, 'DELETE', `/api/orders/${ticketId}`);
        if (expectStatus(scenario, r, [200], '주문 통째 취소')) {
          const left = await call(null, 'GET', `/api/orders/by-table/${table.tableId}`);
          if (left.data) finding('BUG', scenario, '주문을 취소했는데 테이블에 주문서가 남아 있음', ticketId);
          cover('주문 통째 취소(손님이 나감)');
          await checkKdsAfterCancel(ticketId, '주문 통째 취소');
        }
        return;
      }

      await human(480, 1080); // 식사

      // 결제: 대부분 계산대, 일부는 테이블오더 태블릿에서 시도
      const station = pickStation();
      const sale = await station.lock.run(async () => {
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
          // 전부 무상 증정인 주문: 받을 돈이 0원이다
          const zero = await call(station.staff, 'POST', '/api/checkout', { ticketId, serviceType: 'DINE_IN', tenders: [] });
          if (zero.status !== 200) {
            finding('BUG', scenario, '받을 금액이 0원인 주문(전부 무상 증정)을 결제로 종결할 수 없음', { status: zero.status, message: zero.data?.message });
            await call(manager, 'DELETE', `/api/orders/${ticketId}`);
          }
          return null;
        }
        return payAtPos(station, scenario, { ticketId }, active, 'DINE_IN');
      });
      if (sale) cover('후불 테이블: 식사 후 계산대 결제');
      void track(afterSale(station, sale));
    } finally {
      releaseTable(table);
    }
  }

  // ------------------------------------------------------------------ 손님 흐름: 포장 · 선불
  async function counterOrder(kind) {
    // kind: 'TAKEOUT_POSTPAID' | 'HOLD_THEN_PAY' | 'PREPAID_DINE' | 'PREPAID_TAKEOUT'
    const scenario = { TAKEOUT_POSTPAID: '포장(후불 모드)', HOLD_THEN_PAY: '주문 보류 후 결제', PREPAID_DINE: '선불 매장 식사', PREPAID_TAKEOUT: '선불 포장' }[kind];
    const serviceType = kind === 'PREPAID_DINE' ? 'DINE_IN' : 'TAKEOUT';
    const station = pickStation();
    const sale = await station.lock.run(async () => {
      await human(15, 40);
      let lines = await maybeComplimentary(station.staff, pickLines());
      if (kind === 'HOLD_THEN_PAY') {
        const held = await submitOrder(station.staff, scenario, { tableId: null, serviceType, holdOnly: true, lines });
        if (!held) return null;
        if (held.ticket.status !== 'HELD') finding('BUG', scenario, '보류로 저장했는데 상태가 HELD 가 아님', held.ticket.status);
        if (chance(0.25)) {
          const r = await call(manager, 'DELETE', `/api/orders/${held.ticket.ticketId}`);
          if (expectStatus(scenario, r, [200], '보류 주문 삭제')) cover('주문 보류 → 삭제');
          return null;
        }
        await human(30, 120);
        const det = await call(station.staff, 'GET', `/api/orders/${held.ticket.ticketId}`);
        if (!expectStatus(scenario, det, [200], '보류 주문 조회')) return null;
        cover('주문 보류 → 다시 불러와 결제');
        return payAtPos(station, scenario, { ticketId: held.ticket.ticketId }, det.data.lines.filter((l) => l.status === 'ACTIVE'), serviceType, { wantCallNo: true });
      }
      // 품절이 끼어들면 줄을 바꿔 다시 계산해야 하므로, 결제 직전의 줄로 합계를 구한다
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await payAtPos(station, scenario, { tableId: null, draftLines: lines }, draftCalcLines(lines), serviceType, { wantCallNo: true });
        if (res) return res;
        const stillOk = lines.filter((l) => !soldOutNow.has(l.productId));
        if (stillOk.length === lines.length) return null;
        cover('품절 상품 주문 차단');
        lines = stillOk.length > 0 ? stillOk : pickLines();
      }
      return null;
    });
    if (sale) cover(scenario);
    void track(afterSale(station, sale));
  }

  /** 테이블오더 태블릿 선결제: 직원 로그인 없이 카드·QR 로 바로 결제 */
  async function tabletPrepay() {
    const scenario = '테이블오더 선결제';
    const table = await acquireTable();
    try {
      await human(40, 120);
      let lines = pickLines();
      let sale = null;
      for (let attempt = 0; attempt < 3 && !sale; attempt++) {
        const bill = clientBill(draftCalcLines(lines), 'DINE_IN', null);
        const { tenders } = buildTenders(bill.total, { sessionless: true, member: null });
        const r = await call(null, 'POST', '/api/checkout', { tableId: table.tableId, serviceType: 'DINE_IN', draftLines: lines, tenders, cashierName: '테이블오더 선결제' });
        // 실매장 모드: 테이블 결제 연동(PG · 리더기)이 없으므로 돈을 받지 않고 결제 완료가 되지 않게 잠겨 있어야 한다 (손님은 계산대에서 결제)
        if (r.status === 403 && r.data?.code === 'TABLE_PAY_NOT_READY') {
          cover('테이블오더 선결제 잠금 (실매장 모드)');
          return;
        }
        if (r.status === 400 && String(r.data?.message ?? '').includes('품절된 상품')) {
          cover('품절 상품 주문 차단');
          lines = lines.filter((l) => !String(r.data.message).includes(productById.get(l.productId).name));
          if (lines.length === 0) lines = pickLines();
          continue;
        }
        if (!expectStatus(scenario, r, [200], '태블릿 선결제', { clientTotal: bill.total })) return;
        const rc = r.data.receipt;
        if (rc.totalAmount !== bill.total) finding('BUG', '금액 대사', '테이블오더 화면 합계 ≠ 영수증 합계', { screen: bill.total, receipt: rc.totalAmount });
        if (!IS_KR && rc.totalAmount % 100 !== 0) finding('BUG', '금액 대사', '인도네시아 합계가 Rp 100 단위가 아님', rc.totalAmount);
        for (const p of r.data.payments) {
          const cur = ledger.byTender.get(p.tenderKind) ?? { count: 0, amount: 0 };
          cur.count += 1;
          cur.amount += p.amount;
          ledger.byTender.set(p.tenderKind, cur);
        }
        ledger.gross += rc.totalAmount;
        ledger.receipts.set(rc.receiptId, { total: rc.totalAmount, cashPaid: 0, refunded: 0, cashRefunded: 0, member: null, used: 0, earned: 0 });
        sale = r.data;
        cover(scenario);
      }
      if (!sale) return;
      await human(400, 900); // 식사
      void track(afterSale(stations[1], { ...sale, member: null }));
    } finally {
      releaseTable(table);
    }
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
      const on = await call(actor, 'PATCH', `/api/catalog/products/${p.productId}/sold-out`, { soldOutYn: true, source });
      if (!expectStatus('품절', on, [200], `품절 설정(${source})`)) continue;
      soldOutNow.add(p.productId);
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
    console.log(`  진행 ${served}/${CUSTOMERS}팀 도착 · 처리 중 ${pending.size} · 영수증 ${ledger.receipts.size} · 요청 ${apiCalls}건 · 발견 ${findings.size}종`);
  }, 30_000);

  // ---- 1부: 후불(테이블) 영업
  console.log(`[1부] 후불(테이블) 영업 — ${postpaidCount}팀`);
  for (let i = 0; i < postpaidCount; i++) {
    await simSleep(expSec(55));
    served += 1;
    const kind = weighted([['DINE', 72], ['TAKEOUT_POSTPAID', 20], ['HOLD_THEN_PAY', 8]]);
    track(kind === 'DINE' ? dineInPostpaid(i) : counterOrder(kind));
    if (i === Math.floor(postpaidCount * 0.3)) void track(cashIo('IN', IS_KR ? 50_000 : 500_000, '잔돈 보충'));
    if (i === Math.floor(postpaidCount * 0.5)) {
      // 허브가 계산대 세션을 끊은 상황(로그아웃 · 만료): 다음 요청에서 401 을 받고 다시 로그인해야 한다
      await call({ token: cashier.token }, 'POST', '/api/auth/logout', {});
    }
    if (i === Math.floor(postpaidCount * 0.7)) void track(cashIo('OUT', IS_KR ? 30_000 : 200_000, '식자재 구매'));
  }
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
  console.log(`[2부] 선불(호출번호) 영업 — ${prepaidCount}팀`);
  for (let i = 0; i < prepaidCount; i++) {
    await simSleep(expSec(42));
    served += 1;
    const kind = weighted([['PREPAID_DINE', 42], ['PREPAID_TAKEOUT', 26], ['TABLET', 32]]);
    track(kind === 'TABLET' ? tabletPrepay() : counterOrder(kind));
    if (i === Math.floor(prepaidCount * 0.5)) void track(cashIo('OUT', IS_KR ? 20_000 : 150_000, '얼음 구매'));
  }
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
  same('리포트 대사', '영수증 목록 건수', ledger.receipts.size + baseline.receiptCount, receiptList.length);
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
    for (const q of ['select coalesce(sum(total_amount),0) as s from sale_receipts', 'select coalesce(sum(refunded_amount),0) as s from sale_receipts', 'select coalesce(sum(amount),0) as s from payments', 'select coalesce(sum(points),0) as s from members']) {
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
  dbCheck('반품 누계 ≠ 반품 기록 합계', sql('select r.receipt_id, r.refunded_amount, (select coalesce(sum(amount),0) from refund_records f where f.receipt_id = r.receipt_id) as rec from sale_receipts r where r.refunded_amount != rec'));
  dbCheck('반품 누계가 영수증 합계보다 큼', sql('select receipt_id, total_amount, refunded_amount from sale_receipts where refunded_amount > total_amount or refunded_amount < 0'));
  dbCheck('반품 상태와 금액이 어긋남', sql("select receipt_id, status, total_amount, refunded_amount from sale_receipts where (status = 'REFUNDED' and refunded_amount != total_amount) or (status = 'PAID' and refunded_amount != 0) or (status = 'PARTIAL_REFUNDED' and (refunded_amount <= 0 or refunded_amount >= total_amount))"));
  dbCheck('영수증 금액 항등식(공급가 + 면세 + 세금 + 단수 = 합계)이 깨짐', sql('select receipt_id, total_amount, taxable_supply, tax_free_amount, tax_amount, service_charge, rounding_delta from sale_receipts where taxable_supply + tax_free_amount + tax_amount + rounding_delta != total_amount'));
  dbCheck('영수증 번호 중복', sql('select sale_date, pos_no, receipt_no, count(*) as n from sale_receipts group by 1,2,3 having n > 1'));
  dbCheck('같은 날 호출번호 중복', sql('select sale_date, call_no, count(*) as n from order_tickets where call_no is not null group by 1,2 having n > 1'));
  dbCheck('영업이 끝났는데 열린 주문이 남음', sql("select ticket_id, table_id, status from order_tickets where status in ('OPEN','HELD')"));
  dbCheck('결제된 주문에 주방 표가 조리 대상으로 남음', sql("select k.kds_ticket_id, k.state, t.status from kds_tickets k join order_tickets t on t.ticket_id = k.ticket_id where k.state in ('RECEIVED','COOKING','DONE','CALLED')"));
  dbCheck('영수증과 주문 상태가 어긋남(결제됐는데 주문이 PAID 아님)', sql("select r.receipt_id, t.status from sale_receipts r join order_tickets t on t.ticket_id = r.ticket_id where t.status != 'PAID'"));
  if (!IS_KR) dbCheck('Rp 100 단위가 아닌 영수증', sql('select receipt_id, total_amount from sale_receipts where total_amount % 100 != 0'));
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
  const list = [...findings.values()].sort((a, b) => (a.kind === b.kind ? b.count - a.count : a.kind === 'BUG' ? -1 : 1));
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
    '',
    `## 발견 항목 (${list.filter((f) => f.kind === 'BUG').length}종 의심 · ${list.filter((f) => f.kind === 'NOTE').length}종 참고)`,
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
