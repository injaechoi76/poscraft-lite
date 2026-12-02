import { describe, expect, it } from 'vitest';
import {
  CORE_DICT,
  ID_EDC_BANKS,
  ID_QRIS_PROVIDERS,
  IdPaymentConfigSchema,
  KDS_ROLES,
  KR_BANKS,
  KR_EASYPAY_WALLETS,
  KR_EXTERNAL_PREPAID_CHANNELS,
  KR_PG_PROVIDERS,
  KR_VAN_PROVIDERS,
  KrStorePaymentOptionsSchema,
  assertNoPanLeak,
  buildPrimaryDiscoveryCandidates,
  calculateBill,
  calculatePaperVoucherChange,
  canTransitionKdsState,
  checkKrServiceFeeWithholding,
  doesBeaconMatchPinnedIdentity,
  evaluateTablePaymentModules,
  getCountryProfile,
  getLanguageOrderForCountry,
  isEmployeeAllowedInOwnerApp,
  isPickupTargetOrder,
  makePosTxnId,
  normalizeMacAddress,
  normalizeTableGridPos,
  parseTableOrderConfig,
  prefixLengthToSubnetMask,
  quotePartialRefund,
  roundAmount,
  registerCountryProfile,
  resolveFloorGridLayout,
  splitDutchShares,
  subnetMaskToPrefixLength,
  suggestStaticIp,
  validateDictionaryCompleteness,
} from '../src/index.js';

describe('POSCraft Lite — Core Cross-Check Suite', () => {
  it('1. 국가별 언어 노출 순서 확정 검증 (인니 vs 한국 + 제3국 확장)', () => {
    expect(getLanguageOrderForCountry('ID')).toEqual(['id', 'ko', 'en', 'zh', 'ja']);
    expect(getLanguageOrderForCountry('KR')).toEqual(['ko', 'en', 'zh', 'ja', 'id']);

    // 제3국 확장 테스트
    registerCountryProfile({
      ...getCountryProfile('ID'),
      code: 'JP',
      currency: 'JPY',
      currencySymbol: '¥',
      defaultLang: 'ja',
      langOrder: ['ja', 'en', 'ko', 'zh', 'id'],
    });
    expect(getLanguageOrderForCountry('JP')[0]).toBe('ja');
  });

  it('2. 5개 국어 사전 누락 0건 크로스 체크', () => {
    const missing = validateDictionaryCompleteness(CORE_DICT);
    expect(missing).toEqual([]);
  });

  it('3. 한국(KR) 복합과세(과세+면세)·할인·1단위 대사 검증', () => {
    const krTax = getCountryProfile('KR').taxPresets[0]!;
    const bill = calculateBill(
      [
        { lineId: 'meat', unitPrice: 33_000, qty: 1, taxCategory: 'TAXABLE' },
        { lineId: 'raw-veg', unitPrice: 11_000, qty: 1, taxCategory: 'EXEMPT' },
      ],
      krTax,
      { orderDiscounts: [{ type: 'PERCENT', value: 1000 }] }, // 10% 할인
    );

    expect(bill.grossSubtotal).toBe(44_000);
    expect(bill.discountTotal).toBe(4_400);
    expect(bill.netSubtotal).toBe(39_600);
    // 라인별 안분 합계 === 순소계 === 최종 합계
    const lineSum = Object.values(bill.lineNetAmounts).reduce((a, b) => a + b, 0);
    expect(lineSum).toBe(bill.netSubtotal);
    expect(bill.taxableSupply + bill.taxAmount + bill.taxFreeAmount).toBe(bill.total);
    expect(bill.total).toBe(39_600);
  });

  it('4. 인도네시아(ID) PBJT 10% · 서비스차지 5% · 포장 제외 · Rp 100 내림(DOWN) 대사', () => {
    const smgDown = getCountryProfile('ID').taxPresets.find((p) => p.id === 'ID_SMG_PBJT10_SC5_EXCL')!;
    expect(smgDown.rounding.mode).toBe('DOWN');

    const dineIn = calculateBill([{ lineId: 'm1', unitPrice: 31_500, qty: 1 }], smgDown, {
      serviceType: 'DINE_IN',
    });
    // 31,500 + SC 5%(1,575) = DPP 33,075 -> PBJT 10%(3,307) -> raw 36,382 -> DOWN Rp100 = 36,300 (Pembulatan -82)
    expect(dineIn.serviceCharge).toBe(1_575);
    expect(dineIn.taxableSupply).toBe(33_075);
    expect(dineIn.taxAmount).toBe(3_307);
    expect(dineIn.roundingDelta).toBe(-82);
    expect(dineIn.total).toBe(36_300);

    // 포장(TAKEOUT)은 서비스차지 0
    const takeout = calculateBill([{ lineId: 'm1', unitPrice: 31_500, qty: 1 }], smgDown, {
      serviceType: 'TAKEOUT',
    });
    expect(takeout.serviceCharge).toBe(0);
  });

  it('4-1. 매장 식사 주문 안의 포장 품목: 봉사료는 포장분을 빼고(설정 켜면 포함), 세금은 그대로 · 대사 무오차', () => {
    const smg = getCountryProfile('ID').taxPresets.find((p) => p.id === 'ID_SMG_PBJT10_SC5_EXCL')!;
    const lines = [
      { lineId: 'eat', unitPrice: 31_500, qty: 1 },
      { lineId: 'pack', unitPrice: 20_000, qty: 1, takeout: true },
    ];
    const mixed = calculateBill(lines, smg, { serviceType: 'DINE_IN' });
    // 봉사료는 매장 식사분(31,500)에만 5% = 1,575
    expect(mixed.serviceCharge).toBe(1_575);
    // PBJT: 전체 51,500 + 봉사료 1,575 = 53,075 → 10% = 5,307
    expect(mixed.taxableSupply).toBe(53_075);
    expect(mixed.taxAmount).toBe(5_307);
    expect(mixed.total).toBe(roundAmount(51_500 + 1_575 + 5_307, 100, 'DOWN'));

    const withSc = calculateBill(lines, smg, { serviceType: 'DINE_IN', takeoutServiceCharge: true });
    expect(withSc.serviceCharge).toBe(2_575);
    // 포장 품목이 없으면 예전 계산과 같다
    const plain = calculateBill([lines[0]!], smg, { serviceType: 'DINE_IN' });
    const flagged = calculateBill([{ ...lines[0]!, takeout: false }], smg, { serviceType: 'DINE_IN' });
    expect(flagged).toEqual(plain);

    // 전체 할인 10% 를 금액 비율로 나눈 뒤 매장 식사분에만 봉사료
    const disc = calculateBill(lines, smg, { serviceType: 'DINE_IN', orderDiscounts: [{ type: 'PERCENT', value: 1000 }] });
    expect(disc.lineNetAmounts.eat! + disc.lineNetAmounts.pack!).toBe(disc.netSubtotal);
    expect(disc.serviceCharge).toBe(Math.floor((disc.lineNetAmounts.eat! * 500) / 10_000));
  });

  it('5. 1/N 더치페이 및 다회 부분반품 합계 1단위 무오차 검증', () => {
    const shares = splitDutchShares(100_000, 3, { unit: 100, mode: 'DOWN' });
    expect(shares).toEqual([33_300, 33_300, 33_400]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(100_000);

    const r1 = quotePartialRefund({
      receiptTotal: 36_300,
      alreadyRefundedTotal: 0,
      lines: [{ lineId: 'A', totalQty: 3, refundedQty: 0, lineNetAmount: 31_500 }],
      selectedQtyByLine: { A: 1 },
      rounding: { unit: 100, mode: 'DOWN' },
    });
    expect(r1).toBe(12_100);

    const r2 = quotePartialRefund({
      receiptTotal: 36_300,
      alreadyRefundedTotal: r1,
      lines: [{ lineId: 'A', totalQty: 3, refundedQty: 1, lineNetAmount: 31_500 }],
      selectedQtyByLine: { A: 2 },
      rounding: { unit: 100, mode: 'DOWN' },
    });
    expect(r1 + r2).toBe(36_300);
  });

  it('6. KDS 4종(EXPO 제외 · MONITOR 읽기전용 · SERVE/PICKUP 구분) 및 네트워크 고정 IP(.10/.20) 검증', () => {
    expect(KDS_ROLES).toEqual(['PREP', 'SERVE', 'PICKUP', 'MONITOR']);
    expect((KDS_ROLES as readonly string[]).includes('EXPO')).toBe(false);
    expect(canTransitionKdsState('RECEIVED', 'COOKING', 'MONITOR')).toBe(false);
    expect(canTransitionKdsState('DONE', 'PICKED', 'SERVE')).toBe(true);

    expect(isPickupTargetOrder({ serviceType: 'DINE_IN', tableId: 'T01', callNo: 25 })).toBe(false);
    expect(isPickupTargetOrder({ serviceType: 'DINE_IN', tableId: null, callNo: 25 })).toBe(true);
    expect(isPickupTargetOrder({ serviceType: 'TAKEOUT', tableId: null, callNo: 26 })).toBe(true);

    expect(suggestStaticIp('192.168.219.45', 'ALL_IN_ONE').suggestedIp).toBe('192.168.219.10');
    expect(suggestStaticIp('192.168.219.45', 'MAIN_POS_ONLY').suggestedIp).toBe('192.168.219.10');
    expect(suggestStaticIp('192.168.219.45', 'ADMIN_DB_ONLY').suggestedIp).toBe('192.168.219.20');

    // 비-192.168 대역(10.x.x.x / 172.16~31.x.x 등) 고정 IP 제안 및 서브넷 마스크 변환 검증
    expect(suggestStaticIp('10.20.30.88', 'MAIN_POS_ONLY')).toEqual({
      currentIp: '10.20.30.88',
      subnetPrefix: '10.20.30',
      suggestedIp: '10.20.30.10',
      suggestedGateway: '10.20.30.1',
    });
    expect(suggestStaticIp('172.30.1.55', 'ADMIN_DB_ONLY').suggestedIp).toBe('172.30.1.20');
    expect(subnetMaskToPrefixLength('255.255.255.0')).toBe(24);
    expect(subnetMaskToPrefixLength('255.255.0.0')).toBe(16);
    expect(prefixLengthToSubnetMask(24)).toBe('255.255.255.0');
    expect(buildPrimaryDiscoveryCandidates('10.50.60.77', 4110)).toContain('http://10.50.60.10:4110');
  });

  it('7. 한국·인니 결제 카탈로그 유일성 및 카드번호(PAN) 유출 차단 검증', () => {
    expect(KR_VAN_PROVIDERS.length).toBeGreaterThanOrEqual(14);
    expect(KR_EASYPAY_WALLETS.length).toBeGreaterThanOrEqual(10);
    expect(KR_PG_PROVIDERS.length).toBeGreaterThanOrEqual(12);
    expect(KR_BANKS.length).toBeGreaterThanOrEqual(24);
    expect(ID_EDC_BANKS.length).toBeGreaterThanOrEqual(13);
    expect(ID_QRIS_PROVIDERS.length).toBeGreaterThanOrEqual(9);

    const testTxn = makePosTxnId({ storeCode: 'S001', posNo: '01', testMode: 'SIMULATED' });
    expect(testTxn.startsWith('T:')).toBe(true);
    expect(() => assertNoPanLeak({ posTxnId: testTxn, masked: '9410-12**-****-3456' })).not.toThrow();
    expect(() => assertNoPanLeak({ leakedCard: '9410123456789012' })).toThrow(/PAN_DETECTED/);
  });

  it('8. 한국 부가세 원단위 절사(FLOOR) 기본 · 인니 100 루피아 최저단위 · 봉사료/온누리 검증', () => {
    const defaults = KrStorePaymentOptionsSchema.parse({});
    expect(defaults.vatRoundingMode).toBe('FLOOR');
    expect(defaults.cashReceiptMandatoryMinKrw).toBe(100_000);
    expect(defaults.pgStatusPollIntervalMs).toBe(1500);
    expect(KR_EXTERNAL_PREPAID_CHANNELS.length).toBeGreaterThanOrEqual(6);

    const idDefaults = IdPaymentConfigSchema.parse({});
    expect(idDefaults.idRoundingUnit).toBe(100);
    expect(idDefaults.idRoundingMode).toBe('DOWN');

    // 옵션 미지정 기본 호출 시에도 한국 부가세는 원단위 절사(FLOOR: 10,000 -> 세액 909, 공급가액 9,091) 적용
    const krTax = getCountryProfile('KR').taxPresets[0]!;
    const defaultKrBill = calculateBill([{ lineId: '1', unitPrice: 10_000, qty: 1 }], krTax);
    expect(defaultKrBill.taxAmount).toBe(909);
    expect(defaultKrBill.taxableSupply).toBe(9_091);
    expect(defaultKrBill.taxableSupply + defaultKrBill.taxAmount).toBe(defaultKrBill.total);

    // 봉사료 20% 이하 비과세 vs 20% 초과 5.5% 원천징수 판정
    expect(checkKrServiceFeeWithholding(100_000, 10_000)).toEqual({
      exceeds20Percent: false,
      withholdingTaxKrw: 0,
    });
    expect(checkKrServiceFeeWithholding(100_000, 25_000)).toEqual({
      exceeds20Percent: true,
      withholdingTaxKrw: 1_375,
    });

    // 지류 온누리상품권(10,000원권) 60% 최소 사용 검증 및 현금 거스름돈
    expect(calculatePaperVoucherChange({ voucherFaceTotal: 10_000, amountDue: 5_500 })).toEqual({
      allowed: false,
      cashChange: 0,
      minRequiredAmount: 6_000,
    });
    expect(calculatePaperVoucherChange({ voucherFaceTotal: 10_000, amountDue: 6_500 })).toEqual({
      allowed: true,
      cashChange: 3_500,
      minRequiredAmount: 6_000,
    });
  });

  it('9. 내 현재 IP 유지(preserveCurrentHost) 및 공유기 교체 시 서버 고유ID(hubUid)·MAC 신분 대조 검증', () => {
    // 설치 초기값: .10 강제 변경 없이 내 현재 할당 IP 그대로 반환
    expect(suggestStaticIp('10.109.38.225', 'MAIN_POS_ONLY', { preserveCurrentHost: true }).suggestedIp).toBe(
      '10.109.38.225',
    );
    expect(normalizeMacAddress('a8-a1-59-0b-cd-ef')).toBe('A8:A1:59:0B:CD:EF');

    const pinned = {
      fixedHubUrl: 'http://192.168.0.53:4110',
      hubUid: 'HUB-KTTEOK0001',
      macAddresses: ['A8:A1:59:0B:CD:EF'],
      mdnsHostname: 'poscraft-0001-001.local',
      storeCode: '0001-001',
      storeName: 'K-Tteok',
      lastVerifiedAt: '2026-11-28T00:00:00Z',
    };

    const baseBeacon = {
      magic: 'POSCRAFT_LITE_DISCOVER_V1' as const,
      storeCode: '0001-001',
      storeName: 'K-Tteok',
      country: 'KR',
      mainPosUrl: 'http://172.30.1.42:4110',
      adminUrl: null,
      version: '0.1.0',
      kdsRolesAvailable: ['PREP' as const],
      timestamp: '2026-11-28T01:00:00Z',
    };

    // 1) 공유기 교체 + 유선->무선 전환으로 IP와 MAC이 모두 바뀌어도 hubUid가 일치하면 동일 메인 서버로 통과
    expect(
      doesBeaconMatchPinnedIdentity(
        { ...baseBeacon, hubUid: 'HUB-KTTEOK0001', macAddresses: ['11:22:33:44:55:66'], mdnsHostname: 'poscraft-0001-001.local' },
        pinned,
      ),
    ).toBe(true);

    // 2) DB 재설치로 hubUid가 바뀌어도 메인 PC 하드웨어 MAC 주소가 일치하면 동일 메인 서버로 통과
    expect(
      doesBeaconMatchPinnedIdentity(
        { ...baseBeacon, hubUid: 'HUB-NEWDB9999', macAddresses: ['a8-a1-59-0b-cd-ef'], mdnsHostname: 'poscraft-0001-001.local' },
        pinned,
      ),
    ).toBe(true);

    // 3) 같은 건물 상가 Wi-Fi의 옆 매장 POS(hubUid도 다르고 MAC도 다름)는 자동 연결 거부!
    expect(
      doesBeaconMatchPinnedIdentity(
        { ...baseBeacon, hubUid: 'HUB-NEIGHBOR88', macAddresses: ['DE:AD:BE:EF:00:01'], mdnsHostname: 'poscraft-9999.local' },
        pinned,
      ),
    ).toBe(false);
  });

  it('10. 테이블오더 가로(L1~L3)·세로(P1~P2) 배치 · 격자 좌표 · 결제 모듈 연동 판정 검증', () => {
    const defTo = parseTableOrderConfig('{}');
    expect(defTo.layoutLandscape).toBe('L2');
    expect(defTo.layoutPortrait).toBe('P2');
    expect(normalizeTableGridPos(2, 3, 0, 6)).toEqual({ gridX: 2, gridY: 3 });

    // 한국: 단말기 단독승인(KR_MANUAL) + PG OFF 일 때는 테이블 카드/QR 모듈 모두 잠금(ready=false)
    const krLocked = evaluateTablePaymentModules(
      'KR',
      JSON.stringify({
        krVan: { provider: 'KR_MANUAL', connectionType: 'MANUAL' },
        krOpts: { tableOrderPrepaidMode: 'OFF' },
      }),
    );
    expect(krLocked.card.ready).toBe(false);
    expect(krLocked.qr.ready).toBe(false);

    // 공급사 · 연동 방식을 적어 넣어도 실제 결제 드라이버가 없으므로 테이블 결제는 열리지 않는다 (돈을 받지 않고 결제 완료가 되면 안 된다)
    const krConfigured = evaluateTablePaymentModules(
      'KR',
      JSON.stringify({
        krVan: { provider: 'KICC', connectionType: 'AGENT_HTTP_WS' },
        krOpts: { tableOrderPrepaidMode: 'PG_DYNAMIC_QR' },
      }),
    );
    expect(krConfigured.card.ready).toBe(false);
    expect(krConfigured.qr.ready).toBe(false);
    const idCaps = evaluateTablePaymentModules('ID', JSON.stringify({ idPay: { qrisProvider: 'MIDTRANS', edcMode: 'ECR_LAN' } }));
    expect(idCaps.qris.ready).toBe(false);
    expect(idCaps.qr.ready).toBe(false);
    expect(idCaps.card.ready).toBe(false);
  });

  it('11. 홀 격자 축소·충돌 시 테이블 증발 방지(resolveFloorGridLayout) 및 사장님앱 권한 판정 검증', () => {
    const resolved = resolveFloorGridLayout(
      [
        { tableId: 'T01', posX: 7, posY: 0 }, // 5열로 축소 시 (4, 0)으로 이동해야 하나 카운터 구조물 회피
        { tableId: 'T02', posX: 7, posY: 0 }, // 중복 좌표여도 사라지지 않고 다음 빈 칸 배정
        { tableId: 'T03', posX: 2, posY: 5 }, // 기본 4행을 넘어가면 rows가 6으로 자동 확장
      ],
      [{ id: 'FX-1', zoneName: '메인홀', kind: 'COUNTER', label: '카운터', gridX: 4, gridY: 0 }],
      5,
      4,
    );
    expect(resolved.cols).toBe(5);
    expect(resolved.rows).toBe(6);
    expect(resolved.placedTables.length).toBe(3);
    const coords = new Set(resolved.placedTables.map((t) => `${t.gridX},${t.gridY}`));
    expect(coords.size).toBe(3); // 중복 0건
    expect(coords.has('4,0')).toBe(false); // 구조물 칸 침범 0건

    expect(isEmployeeAllowedInOwnerApp({ isAdmin: true, menuPermissions: [] })).toBe(true);
    expect(isEmployeeAllowedInOwnerApp({ isAdmin: false, menuPermissions: ['REPORTS'] })).toBe(true);
    expect(isEmployeeAllowedInOwnerApp({ isAdmin: false, menuPermissions: [] })).toBe(false);
  });
});
