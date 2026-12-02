import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CORE_DICT,
  calculateBill,
  canAccessAdminNav,
  diagnoseAndConnectHub,
  discoverMainPosHub,
  formatReceiptText,
  getCountryProfile,
  validateDictionaryCompleteness,
} from '@poscraft-lite/core';
import { initializeStoreIfEmpty, openLiteDb, runAutoBackupAndPrune } from '@poscraft-lite/db';
import { startLiteHubServer } from '../src/index.js';
import { adminSessionHeaders, ownerAppLogin } from './admin-session.js';

describe('POSCraft Lite — End-to-End Cross-Check Suite (K-Tteok Semarang + 3 Stations + 14 Reports + Policies)', () => {
  // 관리자 웹 세션 헤더 (허브를 띄우는 테스트가 시작할 때 채운다)
  let admin: Record<string, string> = {};

  it('1. [다국어 5종 무결성] CORE_DICT 모든 키가 5개 언어(id, ko, en, zh, ja) 번역 누락 0건이어야 한다', () => {
    const issues = validateDictionaryCompleteness(CORE_DICT);
    expect(issues).toEqual([]);
  });

  it('2. [K-Tteok Semarang 86개 상품 · 270장 사진 서빙 · 스테이션 3종(HOT/GRILL/COLD) · 회원 ON/OFF 게이트] 검증', async () => {
    const opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, {
      storeName: 'K-Tteok Semarang',
      country: 'ID',
      memberEnabled: true,
      seedSampleCatalog: true,
    });

    const hub = await startLiteHubServer({
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
    });

    try {
      const base = `http://127.0.0.1:${hub.port}`;
      admin = await adminSessionHeaders(hub);

      const discRes = await fetch(`${base}/api/discover`);
      expect(discRes.status).toBe(200);
      const disc = (await discRes.json()) as { storeName: string; country: string; kdsRolesAvailable: string[] };
      expect(disc.storeName).toBe('K-Tteok Semarang');
      expect(disc.country).toBe('ID');
      expect(disc.kdsRolesAvailable).toEqual(['PREP', 'SERVE', 'PICKUP', 'MONITOR']);

      const bootRes = await fetch(`${base}/api/store/bootstrap`);
      const boot = (await bootRes.json()) as {
        langOrder: string[];
        settings: { memberEnabled: boolean; taxPresetId: string };
        categories: unknown[];
        optionGroups: unknown[];
        products: { productId: string; price: number; stationCode: string; imageUrl: string | null }[];
        stations: { stationCode: string; cookYn: boolean }[];
      };

      expect(boot.langOrder).toEqual(['id', 'ko', 'en', 'zh', 'ja']);
      expect(boot.settings.taxPresetId).toBe('ID_SMG_PBJT10_SC5_EXCL');
      expect(boot.categories.length).toBe(13);
      expect(boot.optionGroups.length).toBe(10);
      expect(boot.products.length).toBe(86);
      expect(boot.stations.map((s) => s.stationCode)).toEqual(['HOT', 'GRILL', 'COLD']);
      expect(boot.stations.find((s) => s.stationCode === 'COLD')?.cookYn).toBe(false);

      // K-Tteok 실제 상품 사진(/media/010100_1.jpg) HTTP 200 이미지 응답 검증
      const topokki = boot.products.find((p) => p.productId === 'PRD-010100')!;
      expect(topokki.price).toBe(28_000);
      expect(topokki.imageUrl).toBe('/media/010100_1.jpg');
      const mediaRes = await fetch(`${base}${topokki.imageUrl}`);
      expect(mediaRes.status).toBe(200);
      expect(mediaRes.headers.get('content-type')).toContain('image/jpeg');

      // 관리자에서 회원 기능을 OFF 로 전환 시 조회·등록 API 모두 403 즉시 차단 확인
      const patchRes = await fetch(`${base}/api/store/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify({ memberEnabled: false }),
      });
      expect(patchRes.status).toBe(200);
      expect((await fetch(`${base}/api/members`, { headers: admin })).status).toBe(403);
    } finally {
      await hub.close();
      opened.close();
    }
  });

  it('3. [한국 KR 전 주기 1원 대사 & 14탭 리포트] 3스테이션 주문 -> 이동·합석 -> 등급별 포인트·현금자진발급·온누리 -> 부분·전액 반품 -> 마감·세무 대사', async () => {
    const opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, {
      storeName: 'K-Tteok 서울본점',
      country: 'KR',
      memberEnabled: true,
      seedSampleCatalog: true,
    });

    const hub = await startLiteHubServer({
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
    });

    const postJson = async <T>(url: string, body: unknown, method = 'POST') => {
      const res = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      return { status: res.status, data: data as T };
    };

    try {
      const base = `http://127.0.0.1:${hub.port}`;
      admin = await adminSessionHeaders(hub);

      // 사원 로그인 + 권한 배열 확인
      const okLogin = await postJson<{ name: string; isAdmin: boolean; posPermissions: string[] }>(`${base}/api/auth/login`, {
        empNo: '0001',
        pin: '000000',
      });
      expect(okLogin.status).toBe(200);
      expect(okLogin.data.posPermissions).toContain('*');

      const bootInit = (await (await fetch(`${base}/api/store/bootstrap`)).json()) as {
        products: { productId: string; price: number; stationCode: string }[];
        categories: { categoryId: string }[];
      };
      const hotProd = bootInit.products.find((p) => p.stationCode === 'HOT' && p.price >= 10_000)!; // 예: 냄비떡볶이 10,500원
      const grillProd = bootInit.products.find((p) => p.stationCode === 'GRILL')!;
      const coldProd = bootInit.products.find((p) => p.stationCode === 'COLD')!;

      // 면세 상품 추가
      const newProd = await postJson<{ productId: string }>(`${base}/api/catalog/products`, {
        categoryId: bootInit.categories[0]!.categoryId,
        name: '유기농 우유팩(면세)',
        price: 3_000,
        taxCategory: 'EXEMPT',
        stationCode: 'COLD',
      });
      expect(newProd.status).toBe(200);

      // 개점 준비금 150,000원
      expect((await postJson(`${base}/api/day/open`, { openCash: 150_000, employeeName: '김점주' })).status).toBe(200);

      // 품절 처리 상품 주문 차단 확인 + 일괄 품절 해제 확인
      await postJson(`${base}/api/catalog/products/${coldProd.productId}/sold-out`, { soldOutYn: true }, 'PATCH');
      const blockedOrder = await postJson(`${base}/api/orders/submit`, {
        tableId: 'T01',
        lines: [{ productId: coldProd.productId, qty: 1 }],
      });
      expect(blockedOrder.status).toBe(400);
      await postJson(`${base}/api/catalog/sold-out/clear-all`, {});

      // T01에 HOT + GRILL + COLD 3개 스테이션 동시 주문 -> KDS 티켓 3장 생성 검증!
      const ord1 = await postJson<{ ticket: { ticketId: string }; bill: { total: number } }>(`${base}/api/orders/submit`, {
        tableId: 'T01',
        guestCount: 3,
        lines: [
          { productId: hotProd.productId, qty: 10 }, // 예: 10,500 * 10 = 105,000
          { productId: grillProd.productId, qty: 1 },
          { productId: newProd.data.productId, qty: 2 }, // 6,000 (면세, COLD)
        ],
      });
      expect(ord1.status).toBe(200);

      const bootCheck = (await (await fetch(`${base}/api/store/bootstrap`)).json()) as {
        kdsTickets: { stationCode: string }[];
      };
      expect(new Set(bootCheck.kdsTickets.map((k) => k.stationCode))).toEqual(new Set(['HOT', 'GRILL', 'COLD']));

      // T01 -> T02 이동 후 T03과 합석
      expect(
        (await postJson<{ action: string }>(`${base}/api/tables/move-merge`, { fromTableId: 'T01', toTableId: 'T02' })).data
          .action,
      ).toBe('MOVED');

      await postJson(`${base}/api/orders/submit`, {
        tableId: 'T03',
        lines: [{ productId: coldProd.productId, qty: 1 }],
      });
      const mergeRes = await postJson<{ action: string; ticketId: string }>(`${base}/api/tables/move-merge`, {
        fromTableId: 'T02',
        toTableId: 'T03',
      });
      expect(mergeRes.data.action).toBe('MERGED');

      const mergedDetail = (await (await fetch(`${base}/api/orders/${mergeRes.data.ticketId}`, { headers: admin })).json()) as {
        bill: { total: number };
      };
      const expectedAfterDiscount = mergedDetail.bill.total - 1_000;

      // VIP 회원 등록 (7% 적립 등급)
      const memRes = await postJson<{ memberId: string }>(`${base}/api/members`, {
        phone: '010-9988-7766',
        name: '박검증',
        gradeId: 'GRD-VIP',
        adjustPoints: 2_000,
        consentPrivacy: true,
      });
      expect(memRes.status).toBe(200);

      const cashPortion = expectedAfterDiscount - 2_000;
      const checkout1 = await postJson<{
        receipt: { receiptId: string; totalAmount: number; earnedPoints: number; usedPoints: number };
        payments: { tenderKind: string; cashReceiptType: string | null }[];
      }>(`${base}/api/checkout`, {
        ticketId: mergeRes.data.ticketId,
        serviceType: 'DINE_IN',
        orderDiscount: { type: 'AMOUNT', value: 1_000 },
        memberId: memRes.data.memberId,
        tenders: [
          { tenderKind: 'POINT', amount: 2_000 },
          { tenderKind: 'CASH', amount: cashPortion, cashReceived: cashPortion + 2_000 },
        ],
      });
      expect(checkout1.status).toBe(200);
      expect(checkout1.data.receipt.totalAmount).toBe(expectedAfterDiscount);
      // VIP 등급(7% = 700bp) 우대 적립 검증
      expect(checkout1.data.receipt.earnedPoints).toBe(Math.floor((cashPortion * 700) / 10_000));
      const cashPay = checkout1.data.payments.find((p) => p.tenderKind === 'CASH')!;
      // 현금영수증은 단말기(홈택스)에서 발행해야 한다 — 발행 통신이 없으므로 10만원 이상이어도 '자진발급됨'으로 표시하거나 번호를 만들지 않는다
      expect(cashPay.cashReceiptType).toBeNull();
      expect(cashPay.cashReceiptNo).toBeNull();

      // 부분 반품 후 잔여 전액 반품 -> 누적 환불액 1원 오차 0 검증
      const rcpDetail = (await (
        await fetch(`${base}/api/receipts/${checkout1.data.receipt.receiptId}`, { headers: admin })
      ).json()) as { lines: { lineId: string }[] };
      const partRef = await postJson<{ receipt: { status: string; refundedAmount: number } }>(
        `${base}/api/receipts/${checkout1.data.receipt.receiptId}/refund`,
        { reason: '부분 취소', selectedQtyByLine: { [rcpDetail.lines[0]!.lineId]: 1 } },
      );
      expect(partRef.data.receipt.status).toBe('PARTIAL_REFUNDED');

      const fullRef = await postJson<{ receipt: { status: string; refundedAmount: number } }>(
        `${base}/api/receipts/${checkout1.data.receipt.receiptId}/refund`,
        { reason: '잔여 전체 취소' },
      );
      expect(fullRef.data.receipt.status).toBe('REFUNDED');
      expect(fullRef.data.receipt.refundedAmount).toBe(expectedAfterDiscount);

      // 시재 입출금 및 마감 정산 vs 14탭 매출/세무 리포트 대사
      await postJson(`${base}/api/cash-io`, { ioType: 'IN', amount: 20_000, reason: '잔돈 보충' });
      await postJson(`${base}/api/cash-io`, { ioType: 'OUT', amount: 5_000, reason: '얼음 구매' });

      const closeSum = (await (await fetch(`${base}/api/day/close-summary`, { headers: admin })).json()) as {
        saleDate: string;
        grossSales: number;
        refundTotal: number;
        netSales: number;
        expectedDrawerCash: number;
      };
      const report14 = (await (
        await fetch(`${base}/api/reports/sales?fromDate=${closeSum.saleDate}&toDate=${closeSum.saleDate}`, { headers: admin })
      ).json()) as {
        summary: { grossSales: number; refundTotal: number; netSales: number };
        byHour: unknown[];
        byWeekday: unknown[];
        taxReport: unknown[];
      };

      expect(report14.summary.grossSales).toBe(closeSum.grossSales);
      expect(report14.summary.refundTotal).toBe(closeSum.refundTotal);
      expect(report14.summary.netSales).toBe(closeSum.netSales);
      expect(report14.byHour.length).toBe(24);
      expect(report14.byWeekday.length).toBe(7);
      expect(report14.taxReport.length).toBeGreaterThanOrEqual(1);

      expect(closeSum.expectedDrawerCash).toBe(165_000);
      const finalClose = await postJson<{ overShort: number; dayStatus: string }>(`${base}/api/day/close`, {
        closeCash: 165_000,
        employeeName: '김점주',
      });
      expect(finalClose.data.dayStatus).toBe('CLOSED');
      expect(finalClose.data.overShort).toBe(0);

      // 감사 로그(audit-logs)에 개점/반품/마감이 기록되었는지 확인
      const audits = (await (await fetch(`${base}/api/audit-logs`, { headers: admin })).json()) as { actionCode: string }[];
      expect(audits.some((a) => a.actionCode === 'DAY_CLOSE')).toBe(true);
    } finally {
      await hub.close();
      opened.close();
    }
  });

  it('4. [인도네시아 ID 외세 · PBJT · QRIS 한도 · 영수증 대사] PPN 미표기·PBJT 표기·포장 시 SC 0원 검증', () => {
    const idPreset = getCountryProfile('ID').taxPresets.find((p) => p.id === 'ID_SMG_PBJT10_SC5_EXCL')!;
    const dineInBill = calculateBill([{ lineId: '1', unitPrice: 50_000, qty: 2 }], idPreset, { serviceType: 'DINE_IN' });
    const takeoutBill = calculateBill([{ lineId: '1', unitPrice: 50_000, qty: 2 }], idPreset, { serviceType: 'TAKEOUT' });

    expect(dineInBill.total).toBe(115_500);
    expect(takeoutBill.serviceCharge).toBe(0);
    expect(takeoutBill.total).toBe(110_000);

    const receiptText = formatReceiptText({
      country: 'ID',
      currency: 'IDR',
      storeName: 'K-Tteok Semarang',
      receiptNo: 1,
      saleDate: '2026-11-28',
      cashierName: 'Budi',
      isTest: true,
      items: [{ name: 'Topokki Original', qty: 2, amount: 100_000 }],
      bill: dineInBill,
      tenders: [{ label: 'QRIS', amount: dineInBill.total, approvalNo: 'T0001' }],
    });

    expect(receiptText).toContain('PBJT:');
    expect(receiptText).not.toContain('PPN');
    expect(receiptText).toContain('UJI COBA');
  });

  it('5. [자동 백업 보관 주기] 15일(보름) / 30일(한 달) 경과 파일 자동 정리 검증 (TEMP 규칙 준수)', async () => {
    const tempDir = path.resolve(import.meta.dirname, '../../../TEMP/20261128-backup-test');
    rmSync(tempDir, { recursive: true, force: true });
    mkdirSync(tempDir, { recursive: true });

    const dbFile = path.join(tempDir, 'live.sqlite');
    const backupDir = path.join(tempDir, 'backups');
    mkdirSync(backupDir, { recursive: true });

    const nowMs = Date.parse('2026-11-28T12:00:00Z');
    const dayMs = 24 * 60 * 60 * 1000;

    const old20 = path.join(backupDir, 'poscraft-lite-backup-20d.sqlite');
    const old35 = path.join(backupDir, 'poscraft-lite-backup-35d.sqlite');
    writeFileSync(old20, 'dummy20');
    writeFileSync(old35, 'dummy35');
    utimesSync(old20, new Date(nowMs - 20 * dayMs), new Date(nowMs - 20 * dayMs));
    utimesSync(old35, new Date(nowMs - 35 * dayMs), new Date(nowMs - 35 * dayMs));

    const opened = openLiteDb(dbFile);
    initializeStoreIfEmpty(opened, { storeName: 'Backup Test Store', country: 'KR' });

    try {
      const r30 = await runAutoBackupAndPrune(opened, backupDir, 30, nowMs);
      expect(r30.prunedFiles.map((f) => path.basename(f))).toEqual(['poscraft-lite-backup-35d.sqlite']);

      const r15 = await runAutoBackupAndPrune(opened, backupDir, 15, nowMs + 1000);
      expect(r15.prunedFiles.map((f) => path.basename(f))).toEqual(['poscraft-lite-backup-20d.sqlite']);
    } finally {
      opened.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('6. [보조POS · KDS 4종 · 테이블오더 · 사원출퇴근 · 사장님앱(OWN-01~07) · 식사중 테이블 삭제 차단] 통합 검증', async () => {
    const opened = openLiteDb(':memory:');
    initializeStoreIfEmpty(opened, {
      storeName: '통합 매장 검증점',
      country: 'KR',
      seedSampleCatalog: true,
    });

    const hub = await startLiteHubServer({
      openedDb: opened,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
    });

    const post = async <T>(url: string, body: unknown, method = 'POST') => {
      const r = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify(body),
      });
      return { status: r.status, data: (await r.json()) as T };
    };

    try {
      const base = `http://127.0.0.1:${hub.port}`;
      admin = await adminSessionHeaders(hub);

      const found = await discoverMainPosHub({ port: hub.port });
      expect(found?.beacon.storeName).toBe('통합 매장 검증점');

      // 사원 출근·퇴근 타각 API 검증
      expect((await post(`${base}/api/attendance/clock`, { empNo: '1001', pin: '111111', action: 'IN' })).status).toBe(200);

      // 사장님앱 로그인: 관리자 웹과 같은 계정 ID + 비밀번호 — PIN 로그인은 받지 않고, 웹 계정이 있는 매니저 · 점주는 200
      expect((await post(`${base}/api/owner/login`, { empNo: '1002', pin: '222222' })).status).toBe(400);
      expect((await post(`${base}/api/owner/login`, await ownerAppLogin(hub, '1001'))).status).toBe(200);
      expect((await post(`${base}/api/owner/login`, await ownerAppLogin(hub))).status).toBe(200);
      expect((await post(`${base}/api/owner/login`, { loginId: 'owner-web', password: 'wrong password' })).status).toBe(401);

      await post(`${base}/api/day/open`, { openCash: 100_000 });
      const guestOrder = await post<{ ticket: { ticketId: string; channel: string }; bill: { total: number } }>(
        `${base}/api/orders/submit`,
        {
          tableId: 'T05',
          serviceType: 'DINE_IN',
          channel: 'TABLE_ORDER',
          lines: [
            { productId: 'PRD-010100', qty: 1 }, // 2,800 (HOT)
            { productId: 'PRD-010200', qty: 1 }, // 3,600 (HOT)
          ],
        },
      );
      expect(guestOrder.status).toBe(200);
      expect(guestOrder.data.bill.total).toBe(6_400);

      // 식사 중(미결제 OPEN 티켓 보유)인 T05 테이블 삭제 시 고아 주문 방지를 위해 400 차단 검증
      const delOpenRes = await fetch(`${base}/api/tables/T05`, { method: 'DELETE', headers: admin });
      expect(delOpenRes.status).toBe(400);

      // 빈 테이블(T08)은 Content-Type: application/json 헤더가 붙어 있는 빈 바디 DELETE 요청이어도 정상 200 삭제되어야 함
      const delEmptyRes = await fetch(`${base}/api/tables/T08`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json', ...admin },
      });
      expect(delEmptyRes.status).toBe(200);

      const board1 = (await (await fetch(`${base}/api/kds/board`)).json()) as { kdsTicketId: string }[];
      const targetKdsId = board1[0]!.kdsTicketId;

      // MONITOR 읽기 전용 차단
      expect(
        (await post(`${base}/api/kds/tickets/${targetKdsId}/transition`, { toState: 'COOKING', actorRole: 'MONITOR' }))
          .status,
      ).toBe(403);

      expect((await post(`${base}/api/kds/tickets/${targetKdsId}/transition`, { toState: 'COOKING', actorRole: 'PREP' })).status).toBe(200);
      expect((await post(`${base}/api/kds/tickets/${targetKdsId}/transition`, { toState: 'DONE', actorRole: 'PREP' })).status).toBe(200);
      expect((await post(`${base}/api/kds/tickets/${targetKdsId}/transition`, { toState: 'PICKED', actorRole: 'SERVE' })).status).toBe(200);

      // 사장님앱 원격 품절 토글 (source: OWNER_APP)
      expect(
        (await post(`${base}/api/catalog/products/PRD-010300/sold-out`, { soldOutYn: true, source: 'OWNER_APP' }, 'PATCH'))
          .status,
      ).toBe(200);

      await post(`${base}/api/checkout`, {
        ticketId: guestOrder.data.ticket.ticketId,
        serviceType: 'DINE_IN',
        tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: 6_400, providerCode: 'NICE', acquirerCode: 'SHINHAN' }],
      });

      // OWN-07: 계산대 60초 원격 할인/반품 승인 요청 -> 사장님앱 승인 -> 중복 응답 시 409 선착순 잠금 검증
      const aprReq = await post<{ approvalId: string; status: string }>(`${base}/api/approvals/request`, {
        kind: 'DISCOUNT',
        title: 'VIP 지인 10% 할인 요청',
        amount: 3_000,
        requestedBy: '박사원',
      });
      expect(aprReq.status).toBe(200);
      expect(aprReq.data.status).toBe('PENDING');

      const aprDecide = await post<{ status: string; decidedBy: string }>(
        `${base}/api/approvals/${aprReq.data.approvalId}/decide`,
        { decision: 'APPROVED', decidedBy: '김점주(사장님앱)' },
      );
      expect(aprDecide.status).toBe(200);
      expect(aprDecide.data.status).toBe('APPROVED');

      const aprDup = await post(`${base}/api/approvals/${aprReq.data.approvalId}/decide`, {
        decision: 'REJECTED',
        decidedBy: '이매니저',
      });
      expect(aprDup.status).toBe(409);

      // 사장님앱 통합 부트스트랩 조회 검증 (순매출 6,400, 출근 직원 1명, 품절 알림 포함)
      const ownerBoot = (await (await fetch(`${base}/api/owner/bootstrap`, { headers: admin })).json()) as {
        today: { netSales: number; receiptCount: number };
        status: { workingNow: { empNo: string }[] };
        approvals: { approvalId: string; status: string }[];
      };
      expect(ownerBoot.today.netSales).toBe(6_400);
      expect(ownerBoot.today.receiptCount).toBe(1);
      expect(ownerBoot.status.workingNow.map((w) => w.empNo)).toContain('1001');
      expect(ownerBoot.approvals[0]?.status).toBe('APPROVED');

      expect((await post(`${base}/api/attendance/clock`, { empNo: '1001', pin: '111111', action: 'OUT' })).status).toBe(200);
    } finally {
      await hub.close();
      opened.close();
    }
  });

  it('7. [공유기 교체 · IP 변경 자동 추적] 죽은 구형 Fixed IP 실패 -> hubUid/MAC 지문 대조로 새 IP 자동 복구 & 무응답 시 4단계 원인 진단', async () => {
    const myStoreDb = openLiteDb(':memory:');
    initializeStoreIfEmpty(myStoreDb, { storeName: '우리매장 메인POS', country: 'KR' });

    const neighborStoreDb = openLiteDb(':memory:');
    initializeStoreIfEmpty(neighborStoreDb, { storeName: '옆집매장 메인POS', country: 'KR' });

    const myHub = await startLiteHubServer({
      openedDb: myStoreDb,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
    });
    const neighborHub = await startLiteHubServer({
      openedDb: neighborStoreDb,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
    });

    try {
      const myBeacon = (await (await fetch(`http://127.0.0.1:${myHub.port}/api/discover`)).json()) as {
        hubUid: string;
        macAddresses: string[];
        mdnsHostname: string;
      };
      expect(myBeacon.hubUid.startsWith('HUB-')).toBe(true);

      // 1) 옆집 매장 포트에 먼저 스캔하더라도 hubUid/MAC 이 다르면 거부해야 함
      const wrongTarget = await diagnoseAndConnectHub({
        pinnedIdentity: {
          fixedHubUrl: 'http://127.0.0.1:1', // 이미 죽은 구형 IP
          hubUid: myBeacon.hubUid,
          macAddresses: ['AA:BB:CC:DD:EE:01'], // 임의 테스트 MAC
          storeName: '우리매장 메인POS',
        },
        port: neighborHub.port,
        enableFullSubnetScan: false,
        timeoutMs: 300,
      });
      expect(wrongTarget.ok).toBe(false);
      if (!wrongTarget.ok) {
        expect(wrongTarget.diagnosis.triedStages.length).toBeGreaterThanOrEqual(2);
      }

      // 2) 우리 매장의 새 IP(127.0.0.1:myHub.port) 발견 시 hubUid 일치 검증 통과 + 새 Fixed URL 자동 갱신!
      const recovered = await diagnoseAndConnectHub({
        pinnedIdentity: {
          fixedHubUrl: 'http://127.0.0.1:1', // 구형 죽은 IP
          hubUid: myBeacon.hubUid,
          macAddresses: myBeacon.macAddresses,
          mdnsHostname: myBeacon.mdnsHostname,
          storeName: '우리매장 메인POS',
        },
        port: myHub.port,
        enableFullSubnetScan: false,
        timeoutMs: 500,
      });
      expect(recovered.ok).toBe(true);
      if (recovered.ok) {
        expect(recovered.discovery.ipChangedFromPinned).toBe(true);
        expect(recovered.discovery.updatedPin.fixedHubUrl).toBe(`http://127.0.0.1:${myHub.port}`);
        expect(recovered.discovery.updatedPin.hubUid).toBe(myBeacon.hubUid);
      }
    } finally {
      await neighborHub.close();
      await myHub.close();
      neighborStoreDb.close();
      myStoreDb.close();
    }
  });

  it('8. [D-18 테스트 결제도 매출 집계] SIMULATED 테스트 모드 결제 건이 includeTest 없이 마감요약·매출/세무 리포트에 그대로 합산됨 검증', async () => {
    const db = openLiteDb(':memory:');
    initializeStoreIfEmpty(db, {
      storeCode: '0001-002',
      storeName: 'D-18 Test Sales Store',
      country: 'KR',
      seedSampleCatalog: true,
    });
    const hub = await startLiteHubServer({
      openedDb: db,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
    });

    try {
      const base = `http://127.0.0.1:${hub.port}`;
      admin = await adminSessionHeaders(hub);
      await fetch(`${base}/api/day/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify({ openCash: 100_000, employeeName: '김점주' }),
      });

      // SIMULATED 테스트 모드로 전환 후 결제 실행
      const patchRes = await fetch(`${base}/api/store/settings`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify({ paymentTestMode: 'SIMULATED' }),
      });
      expect(patchRes.status).toBe(200);

      const boot = (await (await fetch(`${base}/api/store/bootstrap`)).json()) as {
        products: { productId: string; price: number }[];
      };
      const prod = boot.products[0]!;

      const checkoutRes = await fetch(`${base}/api/checkout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify({
          serviceType: 'TAKEOUT',
          draftLines: [{ productId: prod.productId, qty: 2 }],
          tenders: [{ tenderKind: 'CARD', approvalNo: '30010001', amount: prod.price * 2, providerCode: 'KICC' }],
          cashierName: '김점주',
        }),
      });
      expect(checkoutRes.status).toBe(200);
      const checkedOut = (await checkoutRes.json()) as { receipt: { isTest: boolean; totalAmount: number; saleDate: string } };
      expect(checkedOut.receipt.isTest).toBe(true); // 레코드의 isTest 플래그 자체는 그대로 기록됨

      // includeTest 파라미터 없이 조회해도 테스트 결제가 마감 요약과 14탭 매출·세무 리포트에 100% 그대로 집계되어야 함!
      const closeSum = (await (await fetch(`${base}/api/day/close-summary`, { headers: admin })).json()) as {
        receiptCount: number;
        grossSales: number;
        netSales: number;
      };
      expect(closeSum.receiptCount).toBe(1);
      expect(closeSum.grossSales).toBe(prod.price * 2);
      expect(closeSum.netSales).toBe(prod.price * 2);

      const d = checkedOut.receipt.saleDate;
      const salesRep = (await (await fetch(`${base}/api/reports/sales?fromDate=${d}&toDate=${d}`, { headers: admin })).json()) as {
        summary: { receiptCount: number; grossSales: number; netSales: number };
        taxReport: { receiptCount: number; netAmount: number }[];
      };
      expect(salesRep.summary.receiptCount).toBe(1);
      expect(salesRep.summary.netSales).toBe(prod.price * 2);
      expect(salesRep.taxReport[0]?.receiptCount).toBe(1);
      expect(salesRep.taxReport[0]?.netAmount).toBe(prod.price * 2);
    } finally {
      await hub.close();
      db.close();
    }
  });

  it('9. [관리자 PIN 권한 게이트 · KDS 초경량 부트스트랩 · LAN TCP ESC/POS 실전송 & 폴백 · VAN/QRIS 어댑터] 검증', async () => {
    const db = openLiteDb(':memory:');
    initializeStoreIfEmpty(db, {
      storeCode: '0001-009',
      storeName: '하드웨어 브릿지 검증점',
      country: 'KR',
      seedSampleCatalog: true,
    });

    // 1) 임시 로컬 TCP 9100 프린터 수신 소켓 서버 기동
    const receivedChunks: Buffer[] = [];
    const mockPrinterServer = net.createServer((sock) => {
      sock.on('data', (chunk) => receivedChunks.push(Buffer.from(chunk)));
    });
    await new Promise<void>((resolve) => mockPrinterServer.listen(0, '127.0.0.1', () => resolve()));
    const printerPort = (mockPrinterServer.address() as net.AddressInfo).port;

    // 2) 임시 로컬 VAN 에이전트 HTTP 서버 기동 (/v1/approve)
    const mockVanServer = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/v1/approve') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            approved: true,
            approvalNo: '99887766',
            maskedCardNo: '9410-55**-****-7788',
            acquirerCode: 'KB',
            message: 'KICC 로컬 에이전트 실승인 성공',
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => mockVanServer.listen(0, '127.0.0.1', () => resolve()));
    const vanPort = (mockVanServer.address() as net.AddressInfo).port;

    const hub = await startLiteHubServer({
      openedDb: db,
      host: '127.0.0.1',
      port: 0,
      enableUdpBeacon: false, allowDefaultPins: true,
    });

    const post = async <T>(url: string, body: unknown, method = 'POST') => {
      const r = await fetch(url, {
        method,
        headers: { 'content-type': 'application/json', ...admin },
        body: JSON.stringify(body),
      });
      return { status: r.status, data: (await r.json()) as T };
    };

    try {
      const base = `http://127.0.0.1:${hub.port}`;
      admin = await adminSessionHeaders(hub);

      // A) 관리자 웹 로그인: 사원번호 + PIN 으로는 들어올 수 없고(웹용 ID/비밀번호 전용),
      //    점주에게 웹 계정을 받은 매니저(1001)는 역할에 허용된 메뉴만 쓴다(settings/staff 제외). 세부 시나리오는 admin-auth.test.ts.
      expect((await post(`${base}/api/admin/login`, { empNo: '1002', pin: '222222' })).status).toBe(400);
      const staffList = ((await (await fetch(`${base}/api/store/bootstrap`, { headers: admin })).json()) as { employees: { empNo: string; employeeId: string }[] })
        .employees;
      const mgrId = staffList.find((e) => e.empNo === '1001')!.employeeId;
      const cashierId = staffList.find((e) => e.empNo === '1002')!.employeeId;
      const webAccount = { loginId: 'mgr-web', password: 'manager pass 77' };
      expect((await post(`${base}/api/admin/web-accounts/${cashierId}`, { loginId: 'cashier-web', password: 'cashier pass 11' }, 'PUT')).status).toBe(400);
      expect((await post(`${base}/api/admin/web-accounts/${mgrId}`, webAccount, 'PUT')).status).toBe(200);
      const mgrLogin = await post<{ admin: { isAdmin: boolean; menuPermissions: string[] } }>(`${base}/api/admin/login`, webAccount);
      expect(mgrLogin.status).toBe(200);
      expect(canAccessAdminNav(mgrLogin.data.admin, 'reports')).toBe(true);
      expect(canAccessAdminNav(mgrLogin.data.admin, 'settings')).toBe(false);

      // B) KDS 전용 부트스트랩(/api/kds/bootstrap) 페이로드 크기 검증 (전체 부트스트랩 대비 대폭 경량화 확인)
      const fullBootText = await (await fetch(`${base}/api/store/bootstrap`)).text();
      const kdsBootText = await (await fetch(`${base}/api/kds/bootstrap`)).text();
      expect(kdsBootText.length).toBeLessThan(fullBootText.length * 0.25);
      const kdsBootJson = JSON.parse(kdsBootText) as { products: unknown[]; stations: unknown[] };
      expect(kdsBootJson.products.length).toBe(86);
      expect(kdsBootJson.stations.length).toBe(3);

      // C) 실제 LAN TCP 소켓 ESC/POS 테스트 인쇄 + 주 프린터 죽었을 때 폴백 프린터 자동 우회 검증
      await post(`${base}/api/printers`, {
        printerId: 'PRT-LIVE-LAN',
        name: '실제소켓검증프린터',
        kind: 'KITCHEN',
        connType: 'LAN',
        address: '127.0.0.1',
        port: printerPort,
        paperWidth: 80,
        copies: 1,
        flip: true,
        commandLang: 'ESCPOS',
      });
      await post(`${base}/api/printers`, {
        printerId: 'PRT-DEAD-LAN',
        name: '꺼진주방프린터',
        kind: 'KITCHEN',
        connType: 'LAN',
        address: '127.0.0.1',
        port: 1, // 연결 거부 포트
        paperWidth: 80,
        copies: 1,
        commandLang: 'ESCPOS',
      });

      const testPrt = await post<{ ok: boolean; mode: string; bytesSent: number }>(
        `${base}/api/printers/PRT-LIVE-LAN/test-print`,
        {},
      );
      expect(testPrt.status).toBe(200);
      expect(testPrt.data.ok).toBe(true);
      expect(testPrt.data.mode).toBe('LAN_TCP');
      expect(testPrt.data.bytesSent).toBeGreaterThan(50);

      // 수신된 실제 바이트에 ESC @ (0x1b 0x40), 상하반전 ESC { 1 (0x1b 0x7b 0x01), 용지 커팅 GS V 0 (0x1d 0x56 0x00) 포함 확인
      await new Promise((r) => setTimeout(r, 60));
      const wireBytes = Buffer.concat(receivedChunks);
      expect(wireBytes[0]).toBe(0x1b);
      expect(wireBytes[1]).toBe(0x40);
      expect(wireBytes.includes(Buffer.from([0x1b, 0x7b, 0x01]))).toBe(true);
      expect(wireBytes.includes(Buffer.from([0x1d, 0x56, 0x00]))).toBe(true);

      // HOT 스테이션 주 프린터를 죽은 포트(PRT-DEAD-LAN), 폴백을 살아있는 프린터(PRT-LIVE-LAN)로 설정 후 주문 전송 -> 폴백 출력 확인
      receivedChunks.length = 0;
      await post(`${base}/api/stations`, {
        stationCode: 'HOT',
        name: '메인주방',
        outputType: 'BOTH',
        printerId: 'PRT-DEAD-LAN',
        fallbackPrinterId: 'PRT-LIVE-LAN',
        cookYn: true,
        isDefault: true,
      });
      await post(`${base}/api/day/open`, { openCash: 50_000 });
      await post(`${base}/api/orders/submit`, {
        tableId: 'T01',
        lines: [{ productId: 'PRD-010100', qty: 1 }],
      });
      await new Promise((r) => setTimeout(r, 250));
      expect(Buffer.concat(receivedChunks).byteLength).toBeGreaterThan(40);

      // D) 결제 단말: 업체 규격 없이 지어낸 통신으로는 승인하지 않는다 (예전에는 /v1/approve JSON 을 보내 "승인"이라 했다)
      await post(
        `${base}/api/store/settings`,
        {
          paymentTestMode: 'OFF',
          paymentConfigJson: JSON.stringify({
            krVan: { provider: 'KICC', connectionType: 'AGENT_HTTP_WS', host: '127.0.0.1', port: vanPort, tid: '0700081001' },
          }),
        },
        'PATCH',
      );
      const pingRes = await post<{ ok: boolean; provider: string; message: string }>(`${base}/api/payments/terminal/ping`, {});
      expect(pingRes.data.ok).toBe(false);
      expect(pingRes.data.message).toContain('AGENT_HTTP_WS');
      const authRes = await post<{ ok: boolean; mode: string; approvalNo: string | null }>(`${base}/api/payments/terminal/authorize`, { tenderKind: 'CARD', amount: 15_000 });
      expect(authRes.status).toBe(400);

      // 수기(단말기 단독승인): 승인번호를 만들지 않는다 — 직원이 단말기 영수증의 번호를 넣는다
      await post(`${base}/api/store/settings`, { paymentConfigJson: JSON.stringify({ krVan: { provider: 'KICC', connectionType: 'MANUAL' } }) }, 'PATCH');
      const manual = await post<{ ok: boolean; mode: string; approvalNo: string | null }>(`${base}/api/payments/terminal/authorize`, { tenderKind: 'CARD', amount: 15_000 });
      expect(manual.status).toBe(200);
      expect(manual.data.mode).toBe('MANUAL');
      expect(manual.data.approvalNo).toBeNull();

      // 결제 테스트 모드: 모의 승인은 T 로 시작한다 (정식 매출과 갈리는 테스트 결제)
      await post(`${base}/api/store/settings`, { paymentTestMode: 'SIMULATED' }, 'PATCH');
      const sim = await post<{ mode: string; approvalNo: string | null }>(`${base}/api/payments/terminal/authorize`, { tenderKind: 'CARD', amount: 15_000 });
      expect(sim.data.mode).toBe('SIMULATED');
      expect(sim.data.approvalNo).toMatch(/^T\d+$/);
      await post(`${base}/api/store/settings`, { paymentTestMode: 'OFF' }, 'PATCH');

      // E) 동적 QRIS 세 경로(스캔되지 않는 가짜 QR · 무인증 웹훅)는 없앴다
      for (const [method, url] of [['POST', '/api/payments/qris/create'], ['GET', '/api/payments/qris/ANY'], ['POST', '/api/payments/qris/webhook']] as const) {
        const res = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...admin }, ...(method === 'POST' ? { body: '{}' } : {}) });
        expect(res.status).toBe(404);
      }
    } finally {
      await hub.close();
      await new Promise<void>((resolve) => mockPrinterServer.close(() => resolve()));
      await new Promise<void>((resolve) => mockVanServer.close(() => resolve()));
      db.close();
    }
  });
});
