import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoreDomainService, initializeStoreIfEmpty, openLiteDb, products } from '../packages/db/dist/index.js';
import { startLiteHubServer } from '../packages/hub-server/dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function startStaticAppServer(distDir, port, label) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://localhost:${port}`);
      const reqPath = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const safeRel = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
      let fullPath = path.join(distDir, safeRel);

      if (!existsSync(fullPath) || statSync(fullPath).isDirectory()) {
        fullPath = path.join(distDir, 'index.html');
      }
      if (!existsSync(fullPath)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }

      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'content-type': MIME_MAP[ext] ?? 'application/octet-stream' });
      res.end(readFileSync(fullPath));
    });

    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      console.log(`[READY] ${label.padEnd(28)} -> http://localhost:${port}`);
      resolve(server);
    });
  });
}

async function main() {
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const previewTempDir = path.join(rootDir, 'TEMP', `${dateTag}-live-preview`);
  rmSync(previewTempDir, { recursive: true, force: true });
  mkdirSync(previewTempDir, { recursive: true });

  const dbPath = path.join(previewTempDir, 'preview.sqlite');
  const openedDb = openLiteDb(dbPath);
  initializeStoreIfEmpty(openedDb, {
    storeCode: '0001-001',
    storeName: 'K-Tteok Semarang (HQ0001 · 0001-001)',
    country: 'KR',
    memberEnabled: true,
    cdpEnabled: true,
    seedSampleCatalog: true,
  });

  // 1) 메인 계산대 로컬 허브 서버 기동 (:4110, /media/* K-Tteok 270장 사진 서빙 + 사장님앱 API 포함)
  const hub = await startLiteHubServer({
    openedDb,
    host: '127.0.0.1',
    port: 4110,
    enableUdpBeacon: false,
    // 미리보기는 실행할 때마다 DB 를 새로 만든다 — 기본 계정으로 바로 들어갈 수 있게 한다 (127.0.0.1 전용)
    allowDefaultPins: true,
  });
  console.log(`[READY] 메인 허브 & 로컬설치(/install) -> http://localhost:${hub.port}/install`);

  // 3) K-Tteok Semarang 86개 상품 · 3스테이션(HOT/GRILL/COLD) · 회원 · 근태 · 14탭 매출 리포트 샘플 실데이터 시딩
  const domain = new StoreDomainService(openedDb);
  domain.openBusinessDay(150_000, '김점주');
  domain.clockAttendance({ empNo: '1001', action: 'IN', bypassPin: true, memo: '오전 오픈조 출근' });

  const vipMember = domain.registerOrUpdateMember({
    phone: '010-1234-5678',
    name: '김단골(VIP)',
    gradeId: 'GRD-VIP',
    adjustPoints: 5_000,
    memo: '단골 우대 적립',
  });
  domain.registerOrUpdateMember({
    phone: '010-8877-6655',
    name: '이신규',
    gradeId: 'GRD-NORMAL',
    adjustPoints: 1_000,
    memo: '신규 가입 축하 포인트',
  });

  const allProds = openedDb.db.select().from(products).all();
  const hot1 = allProds.find((p) => p.productId === 'PRD-010200') ?? allProds.find((p) => p.stationCode === 'HOT');
  const hot2 = allProds.find((p) => p.productId === 'PRD-010300') ?? allProds.find((p) => p.stationCode === 'HOT');
  const grill1 = allProds.find((p) => p.stationCode === 'GRILL') ?? hot1;
  const cold1 =
    allProds.find((p) => p.stationCode === 'COLD' && p.channelVisibilityJson.includes('TABLE_ORDER')) ??
    allProds.find((p) => p.stationCode === 'COLD') ??
    hot1;

  // (A) 완료된 홀 식사 결제 건 (14탭 매출·ABC·세무·회원적립에 즉시 표시)
  const doneDineIn = domain.submitOrderLines({
    tableId: 'T04',
    serviceType: 'DINE_IN',
    channel: 'TABLE_ORDER',
    guestCount: 3,
    lines: [
      { productId: hot1.productId, qty: 2, optionExtraPrice: 800, optionsSummary: '2단계 매움, 모차렐라 치즈(+800)' },
      { productId: grill1.productId, qty: 1 },
      { productId: cold1.productId, qty: 2 },
    ],
  });
  domain.checkout({
    ticketId: doneDineIn.ticket.ticketId,
    serviceType: 'DINE_IN',
    orderDiscount: { type: 'AMOUNT', value: 1_000 },
    memberId: vipMember.memberId,
    tenders: [{ tenderKind: 'CARD', amount: doneDineIn.bill.total - 1_000, providerCode: 'KICC', acquirerCode: 'SHINHAN', approvalNo: '30010001' }],
    cashierName: '김점주',
  });
  for (const kt of domain.getKdsBoard(false).filter((k) => k.ticketId === doneDineIn.ticket.ticketId)) {
    domain.transitionKdsTicket({ kdsTicketId: kt.kdsTicketId, toState: 'DONE', actorRole: 'PREP' });
    domain.transitionKdsTicket({ kdsTicketId: kt.kdsTicketId, toState: 'PICKED', actorRole: 'SERVE' });
  }

  // (B) 포장 선불 결제 건 -> 호출번호 자동 발번 & KDS 픽업 모니터 표시
  const paidTakeout = domain.checkout({
    serviceType: 'TAKEOUT',
    draftLines: [
      { productId: hot2.productId, qty: 2 },
      { productId: cold1.productId, qty: 2 },
    ],
    tenders: [{ tenderKind: 'EASYPAY', amount: (hot2.price + cold1.price) * 2, providerCode: 'KAKAOPAY', acquirerCode: 'KAKAOPAY' }],
    cashierName: '박매니저',
  });
  for (const kt of domain.getKdsBoard(false).filter((k) => k.ticketId === paidTakeout.receipt.ticketId)) {
    if (kt.stationCode === 'COLD') {
      domain.transitionKdsTicket({ kdsTicketId: kt.kdsTicketId, toState: 'DONE', actorRole: 'PREP' });
      domain.transitionKdsTicket({ kdsTicketId: kt.kdsTicketId, toState: 'CALLED', actorRole: 'SERVE' });
    } else {
      domain.transitionKdsTicket({ kdsTicketId: kt.kdsTicketId, toState: 'COOKING', actorRole: 'PREP' });
    }
  }

  // (C) 현재 식사 중 1번 테이블 주문 — HOT + GRILL + COLD 3스테이션 모두 KDS 주방 모니터에서 확인 가능!
  domain.submitOrderLines({
    tableId: 'T01',
    serviceType: 'DINE_IN',
    channel: 'TABLE_ORDER',
    guestCount: 4,
    lines: [
      { productId: hot1.productId, qty: 2, optionExtraPrice: 800, optionsSummary: '2단계 매움, 치즈(+800)', memo: '치즈 듬뿍' },
      { productId: grill1.productId, qty: 1, memo: '바삭하게' },
      { productId: cold1.productId, qty: 2 },
    ],
  });

  // (D) 2번 테이블 조리 완료 서빙 대기 주문
  const t2 = domain.submitOrderLines({
    tableId: 'T02',
    serviceType: 'DINE_IN',
    channel: 'MAIN_POS',
    guestCount: 2,
    lines: [{ productId: hot2.productId, qty: 1 }],
  });
  const t2Kds = domain.getKdsBoard(false).find((k) => k.ticketId === t2.ticket.ticketId);
  if (t2Kds) {
    domain.transitionKdsTicket({ kdsTicketId: t2Kds.kdsTicketId, toState: 'DONE', actorRole: 'PREP' });
  }

  // 시재 입금 1건 샘플 기록
  domain.recordCashIo({ ioType: 'IN', amount: 30_000, accountName: '잔돈 보충', reason: '오전 천원권 보충' });

  // 3) 5개 프론트엔드 웹 서버 동시 기동 (:5210, :5220, :5230, :5240, :5250)
  await startStaticAppServer(path.join(rootDir, 'apps/pos/dist/renderer'), 5210, '1. 메인·보조 계산대 POS');
  await startStaticAppServer(path.join(rootDir, 'apps/admin/dist'), 5220, '2. 매장 관리자 웹');
  await startStaticAppServer(path.join(rootDir, 'apps/kds/dist'), 5230, '3. POS KDS (3스테이션·4역할)');
  await startStaticAppServer(path.join(rootDir, 'apps/table-order/dist'), 5240, '4. 손님용 테이블오더 (5종배치)');
  await startStaticAppServer(path.join(rootDir, 'apps/owner-app/dist'), 5250, '5. POSCraft 사장님앱 (점주용)');

  console.log('\n[ALL SCREENS LIVE] 모든 업그레이드된 POSCraft Lite 화면이 실행 중입니다.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
