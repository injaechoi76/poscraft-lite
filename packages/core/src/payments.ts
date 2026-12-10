import { z } from 'zod';

function randomHex8(): string {
  const bytes = new Uint8Array(4);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 4; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export const PaymentTestModeSchema = z.enum(['OFF', 'SIMULATED', 'SANDBOX']);
export type PaymentTestMode = z.infer<typeof PaymentTestModeSchema>;

export const TenderKindSchema = z.enum(['CASH', 'CARD', 'QR', 'EASYPAY', 'POINT', 'STAMP', 'CREDIT', 'TRANSFER', 'VOUCHER', 'CHANNEL_PREPAID']);
export type TenderKind = z.infer<typeof TenderKindSchema>;

// ============================================================================
// 1. 한국 (KR) VAN · 간편결제(QR/바코드/NFC) · PG · 카드사 · 은행 공동코드
// ============================================================================

export type KrVanConnectionType = 'AGENT_HTTP_WS' | 'AGENT_TCP' | 'CAT_LAN' | 'CAT_SERIAL' | 'DLL_BRIDGE' | 'MANUAL';

export interface KrVanProviderDef {
  code: string;
  name: string;
  agentHint: string;
  defaultLocalPort?: number;
  duplicateGuardSec?: number;
  supportsCashReceiptCard?: boolean;
}

// i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel)
/** 한국 13대 전 VAN사 + 단말기 단독승인(수기) 카탈로그 (docs/02-kr-payments-deep-dive.md 반영) */
export const KR_VAN_PROVIDERS: readonly KrVanProviderDef[] = [
  { code: 'KICC', name: '한국정보통신 (KICC · 이지체크)', agentHint: 'EzCat / ReqServer (8090 · WS 52187) · ED-721 CAT', defaultLocalPort: 8090 },
  { code: 'NICE', name: 'NICE정보통신 (나이스체크)', agentHint: 'NvCat / NicePosAgent (9188)', defaultLocalPort: 9188, supportsCashReceiptCard: true },
  { code: 'KSNET', name: '케이에스넷 (KSNET)', agentHint: 'KSCAT 에이전트 (27015)', defaultLocalPort: 27015, duplicateGuardSec: 150 },
  { code: 'SMARTRO', name: '스마트로 (Smartro)', agentHint: 'SmtAgent / SmartroVCat · 프리패스 CAT' },
  { code: 'KIS', name: 'KIS정보통신', agentHint: 'KIS_Agent (1515/1516) · KIS-1421 LAN CAT', defaultLocalPort: 1516, supportsCashReceiptCard: true },
  { code: 'KOCES', name: '한국신용카드결제 (KOCES)', agentHint: 'KocesICPos 로컬 에이전트' },
  { code: 'KOVAN', name: '코밴 (KOVAN)', agentHint: 'KOVAN VCat 에이전트' },
  { code: 'SPC_SECTANINE', name: '섹타나인 (구 SPC네트웍스)', agentHint: 'SPC IC VAN Agent / 해피포인트 연계' },
  { code: 'FISERV', name: '파이서브코리아 (구 FDK)', agentHint: 'Finpay V-Cat 에이전트 · CAT' },
  { code: 'KCP', name: 'NHN KCP (오프라인 VAN)', agentHint: 'KCPPOS / KCP_SECU 에이전트 · CAT' },
  { code: 'DAOU_KIWOOM', name: '다우데이타 (키움페이 · 페이조아)', agentHint: 'KiwoomPOS 에이전트 · CAT' },
  { code: 'JTNET', name: '제이티넷 (JTNet)', agentHint: 'tPayDaemon / JTPos 에이전트 · CAT' },
  { code: 'TOSS_VAN', name: '토스페이먼츠 POS / 토스플레이스', agentHint: 'TossPaymentsPOS 모듈 · Toss Front LAN/Serial 브릿지' },
  { code: 'KR_MANUAL', name: '단말기 단독승인 (수기 기록 모드)', agentHint: '무선단말기·비연동 CAT 승인 후 POS에 금액·승인번호만 기록' },
];

/** 한국 VAN 단말기 세부 설정 옵션 스키마 */
export const KrVanConfigSchema = z.object({
  provider: z.string().default('KR_MANUAL'),
  /**
   * 수기 기록 카드 결제에 단말기 전표의 승인번호를 꼭 넣어야 하는가 (기본 필수 — 원본 POS VAN 수기 기록의 require_approval_no).
   * 끄면 빈칸은 null 로 저장한다(지어내지 않는다). 인니 EDC 의 은행별 requireApprovalNo 와 같은 뜻.
   */
  requireApprovalNo: z.boolean().default(true),
  connectionType: z.enum(['AGENT_HTTP_WS', 'AGENT_TCP', 'CAT_LAN', 'CAT_SERIAL', 'DLL_BRIDGE', 'MANUAL']).default('MANUAL'),
  tid: z.string().default(''),
  bizNo: z.string().default(''),
  merchantNo: z.string().default(''),
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(8090),
  comPort: z.string().default('COM3'),
  baudRate: z.enum(['9600', '19200', '38400', '57600', '115200']).default('115200'),
  noSignLimitKrw: z.number().int().min(0).default(50_000),
  minInstallmentKrw: z.number().int().min(0).default(50_000),
  maxInstallmentMonths: z.number().int().min(0).max(36).default(12),
  taxCalcMode: z.enum(['AUTO_BY_PRODUCT', 'ALL_TAXABLE']).default('AUTO_BY_PRODUCT'),
  serviceFeeYn: z.boolean().default(false),
  applePayNfcYn: z.boolean().default(true),
  multiPadQrYn: z.boolean().default(false),
  partialCancelYn: z.boolean().default(true),
  dupGuardSec: z.number().int().min(0).max(600).default(0),
  cardWaitSec: z.number().int().min(5).max(180).default(30),
  approveTimeoutSec: z.number().int().min(10).max(180).default(60),
  netCancelRetries: z.number().int().min(0).max(5).default(3),
  cardSlipOutput: z.enum(['POS', 'TERMINAL', 'NONE']).default('POS'),
  merchantSlipMode: z.enum(['NONE', 'OVER_LIMIT', 'ALWAYS']).default('NONE'),
  cashReceiptMandatoryYn: z.boolean().default(true),
  cashReceiptMandatoryMinKrw: z.number().int().min(0).default(100_000),
  cashReceiptSelfIssuePhone: z.string().default('0100001234'),
  cashReceiptInputDevice: z.enum(['SIGNPAD_OR_POS', 'POS_ONLY']).default('SIGNPAD_OR_POS'),
});
export type KrVanConfig = z.infer<typeof KrVanConfigSchema>;

/** 한국 오프라인 QR · 바코드 · NFC 간편결제 수단 */
export interface KrEasyPayDef {
  code: string;
  name: string;
  mode: 'NFC_CARD' | 'CPM_BARCODE' | 'MPM_OR_CPM';
  requiresCancelBarcode?: boolean;
  note: string;
}

export const KR_EASYPAY_WALLETS: readonly KrEasyPayDef[] = [
  { code: 'NFC_TAP', name: '삼성페이 · 애플페이 · 컨택리스', mode: 'NFC_CARD', note: '일반 신용카드(EMV/MST) 단말 터치와 동일 전문' },
  { code: 'KAKAOPAY', name: '카카오페이', mode: 'MPM_OR_CPM', requiresCancelBarcode: true, note: '바코드 스캔(CPM) 및 소호결제 QR' },
  { code: 'NAVERPAY', name: '네이버페이 현장결제', mode: 'CPM_BARCODE', note: '고객 앱 QR/바코드 스캔' },
  { code: 'ZEROPAY', name: '제로페이 · 지역사랑상품권', mode: 'MPM_OR_CPM', note: '서울페이+·동백전·인천e음·경기지역화폐 등 지자체 상품권 통합' },
  { code: 'TOSSPAY', name: '토스페이', mode: 'CPM_BARCODE', requiresCancelBarcode: true, note: '고객 앱 바코드/QR 스캔' },
  { code: 'PAYCO', name: '페이코 (PAYCO · 식권 포함)', mode: 'CPM_BARCODE', note: '페이코 포인트·카드·기업식권 바코드' },
  { code: 'KR_APPCARD', name: '국내 카드사 공통 앱카드', mode: 'CPM_BARCODE', requiresCancelBarcode: true, note: 'KB Pay·신한 SOL페이·현대·삼성 앱카드 바코드' },
  { code: 'ALIPAY_PLUS', name: '알리페이+ (Alipay+ 글로벌)', mode: 'MPM_OR_CPM', note: '중국 Alipay · 홍콩 · 동남아(GCash·Touch’n Go·TrueMoney) 통합' },
  { code: 'WECHAT_PAY', name: '위챗페이 (WeChat Pay)', mode: 'MPM_OR_CPM', note: '중화권 관광객 QR 결제' },
  { code: 'UNIONPAY_QR', name: '유니온페이 QR (은련)', mode: 'MPM_OR_CPM', note: '은련 앱 QR/바코드 결제' },
];

/** 한국 주요 PG사 (테이블오더 선불 · 동적 QR오더 연동용) 및 PG사별 가변 입력 항목 메타데이터 */
export interface KrPgFieldSpec {
  key: 'mid' | 'primaryKey' | 'secondaryKey' | 'cancelPass' | 'webhookSecret';
  label: string;
  placeholder: string;
  secret?: boolean;
}

export interface KrPgProviderDef {
  code: string;
  name: string;
  guide: string;
  fields: readonly KrPgFieldSpec[];
}

export const KR_PG_PROVIDERS: readonly KrPgProviderDef[] = [
  {
    code: 'TOSS_PAYMENTS',
    name: '토스페이먼츠',
    guide: '토스페이먼츠 개발자센터 API 개별 연동키 (Client / Secret Key)',
    fields: [
      { key: 'mid', label: '상점 아이디 (MID)', placeholder: 'tvivarepublica' },
      { key: 'primaryKey', label: '클라이언트 키 (Client Key)', placeholder: 'live_ck_...' },
      { key: 'secondaryKey', label: '시크릿 키 (Secret Key)', placeholder: 'live_sk_...', secret: true },
      { key: 'webhookSecret', label: '웹훅 보안키 (Webhook Secret)', placeholder: 'whsec_...', secret: true },
    ],
  },
  {
    code: 'NHN_KCP',
    name: 'NHN KCP',
    guide: 'NHN KCP 파트너 사이트 발급 5자리 사이트코드(Site CD) 및 사이트키',
    fields: [
      { key: 'mid', label: '사이트 코드 (Site CD · 5자리)', placeholder: 'T0000' },
      { key: 'primaryKey', label: '사이트 키 (Site Key)', placeholder: '3grptw1.zW0GSo4PQdaGvsF__', secret: true },
      { key: 'cancelPass', label: '취소/매입 비밀번호 (선택)', placeholder: '취소용 인증 비밀번호', secret: true },
    ],
  },
  {
    code: 'KG_INICIS',
    name: 'KG이니시스',
    guide: 'KG이니시스 상점관리자 10자리 MID 및 웹표준 사인키 / INIAPI 키',
    fields: [
      { key: 'mid', label: '상점 아이디 (MID · 10자리)', placeholder: 'INIpayTest' },
      { key: 'primaryKey', label: '웹표준 사인키 (SignKey)', placeholder: 'SU5JTElURV9UUklQTEVERVNfS0VZU1RS', secret: true },
      { key: 'secondaryKey', label: 'INIAPI 대칭키 (취소·조회용 Key)', placeholder: 'ItEQKi3rY7uvDS8l', secret: true },
    ],
  },
  {
    code: 'NICE_PAYMENTS',
    name: '나이스페이먼츠',
    guide: '나이스페이먼츠 가맹점 관리자 MID 및 88자리 상점키(Merchant Key)',
    fields: [
      { key: 'mid', label: '상점 아이디 (MID)', placeholder: 'nicepay00m' },
      { key: 'primaryKey', label: '상점 암호화키 (Merchant Key)', placeholder: 'EYzu8jGGMfqaDEp76gSckuvnaHHu+bC4opsSN6lHv3b2lurNYkVXrZ7Z1AoqQnXI3eLuaUFyoRNC6FkrzVjceg==', secret: true },
      { key: 'cancelPass', label: '취소 비밀번호', placeholder: '망취소·환불 비밀번호', secret: true },
    ],
  },
  {
    code: 'SMARTRO_PG',
    name: '스마트로 PG',
    guide: '스마트로 온라인 PG 가맹점 MID 및 상점키(Merchant Key)',
    fields: [
      { key: 'mid', label: '스마트로 MID', placeholder: 't_2000000m' },
      { key: 'primaryKey', label: '상점 연동키 (Merchant Key)', placeholder: '스마트로 발급 상점키', secret: true },
      { key: 'cancelPass', label: '취소 비밀번호', placeholder: '거래취소 비밀번호', secret: true },
    ],
  },
  {
    code: 'KSNET_PG',
    name: 'KSNET PG',
    guide: 'KSNET 페이게이트 상점아이디(Store ID) 및 암호화 인증키',
    fields: [
      { key: 'mid', label: 'KSNET 상점 아이디 (Store ID)', placeholder: '2999199999' },
      { key: 'primaryKey', label: '연동 암호화키 (Auth Key)', placeholder: 'KSNET 발급 연동키', secret: true },
    ],
  },
  {
    code: 'KICC_EASYPAY',
    name: 'KICC 이지페이',
    guide: 'KICC EasyPay 8.0 몰 아이디(Mall ID) 및 암호화 인증키',
    fields: [
      { key: 'mid', label: '이지페이 몰 아이디 (Mall ID · 8자리)', placeholder: 'T0001997' },
      { key: 'primaryKey', label: '이지페이 비밀키 (Secret Key)', placeholder: 'easypay!KICCTest', secret: true },
    ],
  },
  {
    code: 'KIS_PG',
    name: 'KIS정보통신 PG',
    guide: 'KIS PG 온라인 상점 MID 및 API 인증키',
    fields: [
      { key: 'mid', label: 'KIS 상점 아이디 (MID)', placeholder: 'kispg0001m' },
      { key: 'primaryKey', label: 'API 인증키 (Merchant Key)', placeholder: 'KIS 발급 인증키', secret: true },
    ],
  },
  {
    code: 'DAOU_KIWOOM_PG',
    name: '키움페이 (다우데이타)',
    guide: '키움페이 가맹점 CPID 및 암호화 통신키',
    fields: [
      { key: 'mid', label: '키움페이 가맹점 코드 (CPID)', placeholder: 'CTS10001' },
      { key: 'primaryKey', label: '암호화 통신키 (Auth Key)', placeholder: '키움페이 암호화키', secret: true },
    ],
  },
  {
    code: 'DANAL',
    name: '다날',
    guide: '다날 상점 관리자 CPID 및 CPPWD / CryptoKey 설정',
    fields: [
      { key: 'mid', label: '다날 가맹점 코드 (CPID)', placeholder: 'A010002002' },
      { key: 'primaryKey', label: '암호화 키 (CPPWD / CryptoKey)', placeholder: '다날 발급 암호화 키', secret: true },
    ],
  },
  {
    code: 'HECTO',
    name: '헥토파이낸셜 (내통장결제)',
    guide: '헥토파이낸셜(구 세틀뱅크) 가맹점 코드 및 라이선스 인증키',
    fields: [
      { key: 'mid', label: '가맹점 코드 (MID)', placeholder: 'nxca_jt_il' },
      { key: 'primaryKey', label: '라이선스 인증키 (License Key)', placeholder: '헥토파이낸셜 인증키', secret: true },
      { key: 'secondaryKey', label: '암호화 키 (AES Key)', placeholder: '헥토파이낸셜 AES 키', secret: true },
    ],
  },
  {
    code: 'PORTONE',
    name: '포트원 (PortOne V2 통합 중계)',
    guide: '포트원 V2 콘솔 Store ID · Channel Key · API Secret 기반 복수 PG 라우팅',
    fields: [
      { key: 'mid', label: '상점 ID (Store ID)', placeholder: 'store-4ff4af41-...' },
      { key: 'primaryKey', label: '채널 키 (Channel Key)', placeholder: 'channel-key-...' },
      { key: 'secondaryKey', label: 'V2 API Secret', placeholder: 'PortOne V2 API Secret', secret: true },
      { key: 'webhookSecret', label: '웹훅 시크릿 (Webhook Secret)', placeholder: 'whsec_...', secret: true },
    ],
  },
];

/** 한국 PG 상세 설정 스키마 */
export const KrPgConfigSchema = z.object({
  provider: z.string().default('TOSS_PAYMENTS'),
  mid: z.string().default(''),
  primaryKey: z.string().default(''),
  secondaryKey: z.string().default(''),
  cancelPass: z.string().default(''),
  webhookSecret: z.string().default(''),
  readerVanProvider: z.string().default('KICC'),
  readerTid: z.string().default(''),
  readerTimeoutSec: z.number().int().min(10).max(180).default(60),
});
export type KrPgConfig = z.infer<typeof KrPgConfigSchema>;

/** 한국 간편결제 수단별 활성/세부 설정 스키마 */
export const KrEasyPayConfigSchema = z.object({
  enabledWallets: z
    .array(z.string())
    .default(['NFC_TAP', 'KAKAOPAY', 'NAVERPAY', 'ZEROPAY', 'TOSSPAY', 'PAYCO', 'KR_APPCARD']),
  zeropayMpmCode: z.string().default(''),
  globalSubMerchantId: z.string().default(''),
  transferBankCode: z.string().default('004'),
  transferAccountNo: z.string().default(''),
  transferAccountHolder: z.string().default(''),
});
export type KrEasyPayConfig = z.infer<typeof KrEasyPayConfigSchema>;

/** 한국 카드사 (전업 8개사 + 은행계 + 해외 브랜드) */
export const KR_CARD_ISSUERS = [
  { code: 'SHINHAN', name: '신한카드' },
  { code: 'SAMSUNG', name: '삼성카드' },
  { code: 'HYUNDAI', name: '현대카드' },
  { code: 'KB', name: 'KB국민카드' },
  { code: 'LOTTE', name: '롯데카드' },
  { code: 'WOORI', name: '우리카드' },
  { code: 'HANA', name: '하나카드' },
  { code: 'BC', name: 'BC카드' },
  { code: 'NH', name: 'NH농협카드' },
  { code: 'IBK', name: 'IBK기업은행카드' },
  { code: 'SUHYUP', name: 'Sh수협카드' },
  { code: 'CITI', name: '한국씨티카드' },
  { code: 'KJ', name: '광주카드' },
  { code: 'JB', name: '전북카드' },
  { code: 'JEJU', name: '제주카드' },
  { code: 'POST', name: '우체국체크' },
  { code: 'MG', name: '새마을금고체크' },
  { code: 'CU', name: '신협체크' },
  { code: 'SB', name: '저축은행체크' },
  { code: 'KAKAOBANK', name: '카카오뱅크카드' },
  { code: 'KBANK', name: '케이뱅크카드' },
  { code: 'TOSSBANK', name: '토스뱅크카드' },
  { code: 'VISA', name: 'VISA' },
  { code: 'MASTERCARD', name: 'Mastercard' },
  { code: 'JCB', name: 'JCB' },
  { code: 'AMEX', name: 'AMEX' },
  { code: 'UNIONPAY', name: 'UnionPay(은련)' },
] as const;

/** 금융결제원 표준 3자리 은행 코드 (계좌이체 송금 안내·환불계좌·정산계좌용) */
export const KR_BANKS = [
  { code: '004', name: 'KB국민은행' },
  { code: '088', name: '신한은행' },
  { code: '020', name: '우리은행' },
  { code: '081', name: '하나은행' },
  { code: '011', name: 'NH농협은행' },
  { code: '012', name: '지역농·축협' },
  { code: '003', name: 'IBK기업은행' },
  { code: '002', name: 'KDB산업은행' },
  { code: '007', name: 'Sh수협은행' },
  { code: '023', name: 'SC제일은행' },
  { code: '027', name: '한국씨티은행' },
  { code: '090', name: '카카오뱅크' },
  { code: '089', name: '케이뱅크' },
  { code: '092', name: '토스뱅크' },
  { code: '031', name: 'iM뱅크(대구)' },
  { code: '032', name: '부산은행' },
  { code: '039', name: '경남은행' },
  { code: '034', name: '광주은행' },
  { code: '037', name: '전북은행' },
  { code: '035', name: '제주은행' },
  { code: '045', name: '새마을금고' },
  { code: '048', name: '신협' },
  { code: '050', name: '저축은행' },
  { code: '071', name: '우체국' },
] as const;

/** 한국 배달앱 · 예약앱 외부 선결제 매출 통합 기록용 기본 채널 */
export const KR_EXTERNAL_PREPAID_CHANNELS = [
  { code: 'BAEMIN', name: '배달의민족 선결제' },
  { code: 'COUPANG_EATS', name: '쿠팡이츠 선결제' },
  { code: 'YOGIYO', name: '요기요 선결제' },
  { code: 'DDANGYO', name: '땡겨요 선결제' },
  { code: 'NAVER_BOOKING', name: '네이버예약 선결제' },
  { code: 'CATCHTABLE', name: '캐치테이블 선결제' },
] as const;

/**
 * 한국 매장 실무 결제·세무·간편결제·상품권·테이블오더 심층 옵션 스키마 (21종 확장, docs/02-kr-payments-deep-dive.md)
 */
export const KrStorePaymentOptionsSchema = z.object({
  // 세금 · 봉사료 (4종) — 한국 부가세 원단위 처리 기본값은 원단위 절사(FLOOR)
  vatRoundingMode: z.enum(['FLOOR', 'ROUND_HALF_UP']).default('FLOOR'),
  discountProrationMode: z.enum(['PROPORTIONAL']).default('PROPORTIONAL'),
  serviceFeeRatePct: z.number().min(0).max(50).default(0),
  serviceFeeTaxExempt: z.boolean().default(true),
  // VAN 안전 · 복구 (3종)
  dllBridgeArch: z.enum(['NONE', 'X86_ISOLATED', 'X64_ISOLATED']).default('NONE'),
  partialCancelFallback: z.enum(['REBILL_WIZARD', 'BLOCK_ONLY']).default('REBILL_WIZARD'),
  uncertainTxLockPos: z.boolean().default(true),
  // 오프라인 간편결제 (4종)
  qrScanRoutingMode: z.enum(['AUTO_PREFIX', 'MANUAL_SELECT']).default('AUTO_PREFIX'),
  cancelBarcodePolicy: z.enum(['AUTO_FALLBACK', 'ALWAYS_PROMPT']).default('AUTO_FALLBACK'),
  zeropayMode: z.enum(['OFF', 'MPM_MANUAL', 'VAN_CPM', 'BOTH']).default('BOTH'),
  mealVoucherSplitYn: z.boolean().default(true),
  // 현금영수증 (3종)
  cashReceiptMandatoryMinKrw: z.number().int().min(0).default(100_000),
  cashReceiptAutoSelfIssue: z.enum(['PROMPT_FOCUS', 'AUTO_ISSUE', 'MANUAL']).default('PROMPT_FOCUS'),
  cashReceiptDefaultCancelReason: z.enum(['1_TRADE_CANCEL', '2_ERROR_FIX', '3_OTHER']).default('1_TRADE_CANCEL'),
  // 계좌이체 · 온누리상품권 · 테이블오더 PG · 외부채널 (7종)
  bankTransferQrType: z.enum(['NONE', 'CUSTOM_IMAGE', 'TOSS_DEEPLINK']).default('NONE'),
  bankTransferPromptCashReceipt: z.boolean().default(true),
  onnuriPaperMinUsagePct: z.number().int().min(0).max(100).default(60),
  onnuriQrEnabled: z.boolean().default(true),
  tableOrderPrepaidMode: z.enum(['OFF', 'VAN_READER', 'PG_DYNAMIC_QR']).default('OFF'),
  pgStatusPollIntervalMs: z.number().int().min(500).max(10_000).default(1500),
  externalPrepaidChannels: z.array(z.string()).default(['BAEMIN', 'COUPANG_EATS', 'YOGIYO', 'NAVER_BOOKING', 'CATCHTABLE']),
});
export type KrStorePaymentOptions = z.infer<typeof KrStorePaymentOptionsSchema>;

// ============================================================================
// 2. 인도네시아 (ID) 은행 EDC · QRIS PG/SNAP 카탈로그 (원본 POS 계승 + 현지 은행 확장)
// ============================================================================

export type IdEdcConnectionType = 'MANUAL' | 'ECR_LAN' | 'ECR_SERIAL';

/**
 * 은행 EDC 카탈로그 (원본 POS 와 같은 은행 · 순서 · 묶음). code 는 결제 기록의 acquirerCode · 은행별 매출이므로 바꾸지 않는다.
 * group: NATIONAL 전국 은행 · REGIONAL 지역 은행(BPD) · OTHER 그 밖
 */
export const ID_EDC_BANKS = [
  { code: 'BCA', name: 'BCA', group: 'NATIONAL' },
  { code: 'MANDIRI', name: 'Bank Mandiri', group: 'NATIONAL' },
  { code: 'BRI', name: 'BRI', group: 'NATIONAL' },
  { code: 'BNI', name: 'BNI', group: 'NATIONAL' },
  { code: 'CIMB', name: 'CIMB Niaga', group: 'NATIONAL' },
  { code: 'BSI', name: 'BSI (Bank Syariah Indonesia)', group: 'NATIONAL' },
  { code: 'BTN', name: 'BTN', group: 'NATIONAL' },
  { code: 'PERMATA', name: 'PermataBank', group: 'NATIONAL' },
  { code: 'DANAMON', name: 'Bank Danamon', group: 'NATIONAL' },
  { code: 'MAYBANK', name: 'Maybank Indonesia', group: 'NATIONAL' },
  { code: 'OCBC', name: 'OCBC Indonesia', group: 'NATIONAL' },
  { code: 'PANIN', name: 'Panin Bank', group: 'NATIONAL' },
  { code: 'MEGA', name: 'Bank Mega', group: 'NATIONAL' },
  { code: 'SINARMAS', name: 'Bank Sinarmas', group: 'NATIONAL' },
  { code: 'BJB', name: 'Bank BJB', group: 'REGIONAL' },
  { code: 'JATENG', name: 'Bank Jateng', group: 'REGIONAL' },
  { code: 'DKI', name: 'Bank DKI', group: 'REGIONAL' },
  { code: 'JATIM', name: 'Bank Jatim', group: 'REGIONAL' },
  { code: 'BPD_BALI', name: 'BPD Bali', group: 'REGIONAL' },
  { code: 'OTHER_BANK', name: '기타 은행 EDC (Lainnya)', group: 'OTHER' },
] as const;
export type IdEdcBankGroup = (typeof ID_EDC_BANKS)[number]['group'];

export const ID_QRIS_MAX_AMOUNT = 10_000_000;

/** QRIS 수기 확인의 참조번호(RRN): 영문 · 숫자 12자까지 (원본 POS 와 같다 — 계산대 입력과 허브 검사가 같이 쓴다) */
export const QRIS_REF_MAX = 12;
export const QRIS_REF_PATTERN = /^[A-Za-z0-9]{1,12}$/;
/** 입력 칸에서 영문 · 숫자만 남기고 12자로 자른다 */
export function cleanQrisRef(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, '').slice(0, QRIS_REF_MAX);
}

export const ID_QRIS_PROVIDERS = [
  { code: 'MIDTRANS', name: 'Midtrans (GoPay / ShopeePay)', kind: 'API' as const },
  { code: 'XENDIT', name: 'Xendit QRIS', kind: 'API' as const },
  { code: 'DOKU', name: 'DOKU (SNAP BI 표준)', kind: 'SNAP' as const },
  { code: 'FASPAY', name: 'Faspay (SNAP BI 표준)', kind: 'SNAP' as const },
  { code: 'BCA_SNAP', name: 'BCA (SNAP 직접 연동)', kind: 'SNAP' as const },
  { code: 'MANDIRI_SNAP', name: 'Bank Mandiri (SNAP 직접 연동)', kind: 'SNAP' as const },
  { code: 'BRI_SNAP', name: 'BRI (SNAP 직접 연동)', kind: 'SNAP' as const },
  { code: 'BNI_SNAP', name: 'BNI (SNAP 직접 연동)', kind: 'SNAP' as const },
  { code: 'QRIS_MANUAL', name: '정적 아크릴 QRIS / EDC 인쇄 QR (수기 확인)', kind: 'MANUAL' as const },
] as const;
// i18n-ignore-end

/** 은행 EDC 단말 한 대 (원본 POS 와 같은 칸 — ECR 의 주소 · 포트 · 시리얼 칸은 은행 규격서가 들어와 ECR 을 열 때 더한다) */
export const IdEdcBankSchema = z.object({
  code: z.string(),
  enabled: z.boolean().default(true),
  /** 연결 방식 — 지금은 MANUAL(EDC 영수증을 보고 직원이 입력)만 된다 (PAYMENT_READY.idEdcConnection) */
  connection: z.enum(['MANUAL', 'ECR_LAN', 'ECR_SERIAL']).default('MANUAL'),
  mid: z.string().default(''),
  tid: z.string().default(''),
  /** 결제 기록에 EDC 영수증의 승인번호를 꼭 넣어야 하는가 (넣을 때는 4자리 이상) */
  requireApprovalNo: z.boolean().default(true),
  /** 이 EDC 를 쓰는 계산대 번호 (쉼표로, 비우면 모든 계산대 — 메인 01 · 보조 02) */
  posNos: z.string().default(''),
  /** 이 EDC 를 결제 창 첫 은행으로 둘 계산대 (* = 모든 계산대) */
  defaultPosNos: z.string().default(''),
});
export type IdEdcBank = z.infer<typeof IdEdcBankSchema>;

/** 인도네시아 QRIS · PG · 은행 EDC · 100 루피아 끝전 처리 설정 스키마 */
export const IdPaymentConfigSchema = z.object({
  // 인도네시아 최저 화폐단위: 100 루피아(Rp 100), 기본 처리: DOWN(100 루피아 미만 절사)
  idRoundingUnit: z.literal(100).default(100),
  idRoundingMode: z.enum(['DOWN', 'NEAREST', 'UP']).default('DOWN'),
  qrisProvider: z.string().default('QRIS_MANUAL'),
  /** 매장 QRIS 가맹점 번호(NMID) — QRIS 방식과 상관없이 결제 창 · 영수증에 찍는다 */
  nmid: z.string().default(''),
  /** 수기 확인 QRIS: 입금 알림의 참조번호(RRN)를 꼭 넣어야 하는가 (원본 POS require_ref, 기본 아니오) */
  qrisRequireRef: z.boolean().default(false),
  /**
   * 예전 설정의 "모든 은행 공용 연결 방식" — 지금은 은행마다 connection 을 둔다(읽기 호환용으로만 남김).
   * PG · SNAP 키 · ECR 주소 같은 예전 연동 칸은 지웠다: 실제 연동을 열 때 업체 규격대로 업체별 칸을 새로 둔다.
   */
  edcMode: z.enum(['MANUAL', 'ECR_LAN', 'ECR_SERIAL']).default('MANUAL'),
  enabledEdcBanks: z.array(z.string()).default(['BCA', 'MANDIRI', 'BRI', 'BNI', 'CIMB', 'BSI']),
  /**
   * 은행별 EDC 단말 (실제 매장은 BCA · Mandiri · BRI 단말을 따로 둔다 — 은행마다 MID · TID · 승인번호 필수 여부가 다르다).
   * 비어 있으면 enabledEdcBanks 에서 만든다(예전 설정 호환). 연결은 지금 수기뿐이다(ECR 은 은행 규격서가 들어오면).
   */
  edcBanks: z.array(IdEdcBankSchema).default([]),
});
export type IdPaymentConfig = z.infer<typeof IdPaymentConfigSchema>;


/** 은행 카탈로그 순서 (계산대 · 허브 검사 · 관리자 화면이 같은 순서를 쓴다) */
const bankOrder = (code: string): number => {
  const i = ID_EDC_BANKS.findIndex((b) => b.code === code);
  return i < 0 ? ID_EDC_BANKS.length : i;
};

/** 은행별 EDC 목록 — 카탈로그 순서로 (예전 설정의 enabledEdcBanks 만 있으면 그것으로 만든다) */
export function resolveIdEdcBanks(idPay: IdPaymentConfig): IdEdcBank[] {
  const banks = idPay.edcBanks.length > 0 ? idPay.edcBanks : idPay.enabledEdcBanks.map((code) => IdEdcBankSchema.parse({ code }));
  return [...banks].sort((a, b) => bankOrder(a.code) - bankOrder(b.code));
}

const posNoList = (raw: string): string[] =>
  raw
    .split(',')
    .map((v) => v.trim())
    .filter((v) => v.length > 0);

/**
 * 이 계산대가 쓸 은행 EDC 와 첫 은행 (원본 POS counterCards 와 같은 규칙 — 계산대 화면과 허브 검사가 같이 쓴다).
 * 켠 EDC 가운데 사용 계산대(posNos)가 비었거나 내 번호가 있는 것만. 첫 은행 = defaultPosNos 가 * 이거나 내 번호인 첫 EDC, 없으면 목록 첫 EDC.
 * 켠 EDC 가 없으면 빈 목록이다 (관리자가 은행 EDC 를 켜야 카드 결제를 받는다).
 */
export function idEdcBanksForPos(idPay: IdPaymentConfig, posNo: string): { list: IdEdcBank[]; def: IdEdcBank | null } {
  const list = resolveIdEdcBanks(idPay).filter((b) => {
    if (!b.enabled) return false;
    const nos = posNoList(b.posNos);
    return nos.length === 0 || nos.includes(posNo);
  });
  const def =
    list.find((b) => {
      const nos = posNoList(b.defaultPosNos);
      return nos.includes('*') || nos.includes(posNo);
    }) ??
    list[0] ??
    null;
  return { list, def };
}

/** 인니 카드 브랜드 (EDC 영수증에서 보고 고른다) */
export const ID_CARD_BRANDS = ['GPN', 'VISA', 'MASTERCARD', 'JCB', 'AMEX', 'UNIONPAY'] as const;

/**
 * 지금 실제로 동작하는 결제 연결 방식 (나머지는 업체 규격서 · 계약이 들어와 드라이버를 만들 때까지 "준비 중").
 * 관리자 설정은 이 목록 밖의 값을 고르지 못하게 하고, 허브는 이 목록 밖의 방식으로 승인하지 않는다 — 지어낸 통신으로 결제하지 않는다.
 */
export const PAYMENT_READY = {
  krVanConnection: ['MANUAL'] as readonly string[],
  idEdcConnection: ['MANUAL'] as readonly string[],
  idQrisProvider: ['QRIS_MANUAL'] as readonly string[],
  krTableOrderPrepaid: ['OFF'] as readonly string[],
} as const;

/**
 * 🔒 받을 돈이 0원인 주문의 무료 영수증 사유 길이 (2026-12-10 사용자 결정 — 원본 POS BUG-0052 와 같은 1~100자).
 * 계산대 화면과 허브가 같은 값을 쓴다. 결제 행(현금 · 카드 등)은 만들지 않는다.
 */
export const FREE_SALE_REASON_MAX = 100;

/** 카드 끝 4자리로 영수증에 남길 가린 번호 (전체 카드번호는 받지도 저장하지도 않는다) */
export function maskedCardFromLast4(last4: string, brand?: string | null): string | null {
  const digits = last4.replace(/\D/g, '');
  if (digits.length !== 4) return null;
  return `${brand ? `${brand} ` : ''}****-****-****-${digits}`;
}

// ============================================================================
// 3. 공통 보안 가드 (카드번호 PAN 원천 차단 · 테스트 모드 격리 거래키)
// ============================================================================

const PAN_DIGIT_RUN = /\d{13,19}/;

/**
 * 여전법/PCI 안전 가드: 결제 요청·응답·로그 어디에도 13~19자리 연속 숫자(전체 카드번호 PAN 추정치)가 있으면 저장을 거부한다.
 * 타임스탬프(ms 13자리)와 혼동되지 않도록 거래키에는 ISO 문자열이나 짧은 UUID 조각만 사용한다.
 */
export function assertNoPanLeak(payload: unknown): void {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (PAN_DIGIT_RUN.test(serialized)) {
    // i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel)
    throw new Error('PAN_DETECTED: 13~19자리 연속 숫자열(카드번호 의심)은 저장할 수 없습니다.');
    // i18n-ignore-end
  }
}

/**
 * POS 거래 멱등키 생성기:
 * - 테스트 모드(SIMULATED / SANDBOX)이면 반드시 `T:` 접두어를 붙인다.
 * - 13자리 연속 숫자가 절대 생기지 않도록 UUID 앞 8자리 16진수만 사용한다.
 */
export function makePosTxnId(params: {
  storeCode: string;
  posNo: string;
  tag?: 'C' | 'Q' | 'R' | 'E';
  testMode: PaymentTestMode;
}): string {
  const prefix = params.testMode !== 'OFF' ? 'T:' : '';
  const tag = params.tag ?? 'C';
  const rand = randomHex8();
  return `${prefix}${params.storeCode}-${params.posNo}-${tag}${rand}`;
}
