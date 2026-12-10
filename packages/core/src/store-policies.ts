import { z } from 'zod';
import type { UiLang } from './countries.js';
import { IdPaymentConfigSchema, KrStorePaymentOptionsSchema, KrVanConfigSchema } from './payments.js';

// ============================================================================
// 1. POS 기능 권한 9종 (원본 POS ADM-09 완벽 호환)
// ============================================================================
// i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel)
export const POS_PERMISSIONS = [
  { code: 'DISCOUNT', name: '할인 적용', desc: '결제 시 정액·정률 할인 적용' },
  { code: 'PRICE_CHANGE', name: '단가 변경', desc: '주문 라인 판매 단가 수동 변경' },
  { code: 'SERVICE_LINE', name: '서비스(무상)', desc: '주문 상품 무상 서비스 증정 처리' },
  { code: 'LINE_VOID', name: '주방 전송 취소', desc: '주방에 이미 전송된 주문 라인 취소' },
  { code: 'SALES_SUMMARY', name: '매출현황 상세', desc: '계산대 내 상세 매출 리포트 열람' },
  { code: 'CLOSE_CANCEL', name: '마감 취소', desc: '마감 완료된 영업일 재개점' },
  { code: 'RCPT_REFUND', name: '영수증 반품', desc: '영수증 전액·부분 반품 처리' },
  { code: 'PRINTER_SETUP', name: '프린터 설정', desc: '출력 센터 프린터 등록 및 변경' },
  { code: 'CASH_IO', name: '시재 입출금', desc: '금전통 시재 입금·출금 기록' },
] as const;
// i18n-ignore-end

export type PosPermissionCode = (typeof POS_PERMISSIONS)[number]['code'];

// ============================================================================
// 2. 상품 타일 색상 & K-Tteok Semarang 상품 라벨(배지) 카탈로그 (12종 + 호환 별칭)
// ============================================================================
// i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel)
export const PRODUCT_TILE_COLORS = [
  { code: 'slate', label: '기본(회색)', hex: '#334155' },
  { code: 'rose', label: '떡볶이/매운(빨강)', hex: '#e11d48' },
  { code: 'amber', label: '치킨/세트(호박)', hex: '#d97706' },
  { code: 'emerald', label: '김밥/밥(초록)', hex: '#059669' },
  { code: 'sky', label: '분식/디저트(하늘)', hex: '#0284c7' },
  { code: 'indigo', label: '커피/음료(남색)', hex: '#4f46e5' },
  { code: 'violet', label: '주류/에이드(보라)', hex: '#7c3aed' },
  { code: 'stone', label: '추가/사이드(스톤)', hex: '#57534e' },
] as const;
// i18n-ignore-end

export interface ProductLabelDef {
  code: string;
  name: string;
  color: string;
  nameI18n: Record<UiLang, string>;
}

// i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel — bare `name` entries reuse nameI18n)
export const DEFAULT_PRODUCT_LABELS: readonly ProductLabelDef[] = [
  { code: 'POPULAR', name: '인기', color: '#e11d48', nameI18n: { ko: '인기', id: 'Populer', en: 'Popular', zh: '人气', ja: '人気' } },
  { code: 'RECOMMENDED', name: '추천', color: '#d97706', nameI18n: { ko: '추천', id: 'Rekomendasi', en: 'Recommended', zh: '推荐', ja: 'おすすめ' } },
  { code: 'NEW', name: '신메뉴', color: '#059669', nameI18n: { ko: '신메뉴', id: 'Baru', en: 'New', zh: '新品', ja: '新メニュー' } },
  { code: 'PD', name: '매움', color: '#c92a2a', nameI18n: { ko: '매움', id: 'Pedas', en: 'Spicy', zh: '辣', ja: '辛い' } },
  { code: 'SP', name: '약간 매움', color: '#b35c00', nameI18n: { ko: '약간 매움', id: 'Sedikit Pedas', en: 'Mildly Spicy', zh: '微辣', ja: '少し辛い' } },
  { code: 'TP', name: '안 매움', color: '#2b8a3e', nameI18n: { ko: '안 매움', id: 'Tidak Pedas', en: 'Not Spicy', zh: '不辣', ja: '辛くない' } },
  { code: 'TL', name: '달걀 포함', color: '#6741d9', nameI18n: { ko: '달걀 포함', id: 'Mengandung Telur', en: 'Contains Egg', zh: '含鸡蛋', ja: '卵を含む' } },
  { code: 'SS', name: '유제품 포함', color: '#6741d9', nameI18n: { ko: '유제품 포함', id: 'Mengandung Susu', en: 'Contains Milk', zh: '含奶制品', ja: '乳製品を含む' } },
  { code: 'IK', name: '생선 포함', color: '#6741d9', nameI18n: { ko: '생선 포함', id: 'Mengandung Ikan', en: 'Contains Fish', zh: '含鱼类', ja: '魚を含む' } },
  { code: 'KC', name: '견과 포함', color: '#6741d9', nameI18n: { ko: '견과 포함', id: 'Mengandung Kacang', en: 'Contains Nuts', zh: '含坚果', ja: 'ナッツを含む' } },
  { code: 'BB', name: '돼지고기 포함', color: '#c92a2a', nameI18n: { ko: '돼지고기 포함', id: 'MENGANDUNG BABI', en: 'Contains Pork', zh: '含猪肉', ja: '豚肉を含む' } },
  { code: 'NH', name: '비할랄', color: '#c92a2a', nameI18n: { ko: '비할랄', id: 'NON HALAL', en: 'Non-Halal', zh: '非清真', ja: 'ノンハラール' } },
];
// i18n-ignore-end

export function resolveProductLabel(code: string, lang: UiLang): { text: string; color: string } {
  const hit = DEFAULT_PRODUCT_LABELS.find((l) => l.code === code);
  if (hit) {
    return { text: hit.nameI18n[lang] || hit.name, color: hit.color };
  }
  return { text: code, color: '#475569' };
}

// ============================================================================
// 3. 회원 적립정책 · 등급 · 5개 국어 개인정보 동의 문구 모델 (원본 POS ADM-23 계승)
// ============================================================================
export interface MemberGradePolicy {
  gradeId: string;
  name: string;
  /** 등급 전용 적립률 만분율 (예: 300 = 3%, 500 = 5%). 0이면 기본 적립률 사용 */
  pointRateBp: number;
  minTotalSpent: number;
}

export interface MembershipPolicy {
  point: {
    use: boolean;
    rateBp: number;
    useMin: number;
    useUnit: number;
    expiryDays: number | null;
  };
  stamp: {
    use: boolean;
    stampPerItem: number;
    goal: number;
    reward: number;
  };
  grades: MemberGradePolicy[];
  consentDefaultText: string;
  consentI18n: Record<UiLang, string>;
}

export const DEFAULT_MEMBERSHIP_POLICY: MembershipPolicy = {
  point: {
    use: true,
    rateBp: 300, // 3.0%
    useMin: 1000,
    useUnit: 100,
    expiryDays: 365,
  },
  stamp: {
    use: true,
    stampPerItem: 1,
    goal: 10,
    reward: 4000,
  },
  // i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel — consentDefaultText reuses consentI18n)
  grades: [
    { gradeId: 'GRD-NORMAL', name: '일반 회원', pointRateBp: 300, minTotalSpent: 0 },
    { gradeId: 'GRD-SILVER', name: '실버 단골', pointRateBp: 500, minTotalSpent: 200_000 },
    { gradeId: 'GRD-VIP', name: 'VIP 골드', pointRateBp: 700, minTotalSpent: 500_000 },
  ],
  consentDefaultText:
    '[필수] 회원 식별, 포인트·스탬프 적립 및 사용 안내를 위해 휴대전화번호·이름을 수집·이용하며 회원 탈퇴 시 즉시 파기합니다.',
  consentI18n: {
    ko: '[필수] 회원 식별, 포인트·스탬프 적립 및 사용 안내를 위해 휴대전화번호·이름을 수집·이용하며 회원 탈퇴 시 즉시 파기합니다.',
    id: '[Wajib] Kami mengumpulkan nomor telepon & nama untuk identifikasi member serta akumulasi poin/stempel, dan menghapusnya saat berhenti.',
    en: '[Required] We collect your phone number and name to manage membership points & stamps. Data is deleted upon withdrawal.',
    zh: '[必选] 为提供会员识别及积分/集点服务，我们将收集您的手机号与姓名，退会时立即销毁。',
    ja: '[必須] 会員識別およびポイント・スタンプ積立のため電話番号・氏名を収集・利用し、退会時に即時破棄します。',
  },
  // i18n-ignore-end
};

// ============================================================================
// 4. 광고 · 배너 3종 모델 (계산대 고객화면 CDP / 테이블오더 대기화면 / 테이블오더 메뉴배너)
// ============================================================================
export const AD_BG_PALETTE = [
  '#0f172a',
  '#065f46',
  '#9f1239',
  '#92400e',
  '#1e3a8a',
  '#581c87',
  '#155e75',
  '#27272a',
] as const;

export interface ScreenAdSlide {
  id: string;
  /** video = 동영상 한 편을 끝까지 틀고 다음 장으로 넘어간다(소리 없이). 광고가 동영상 한 장뿐이면 반복 재생 */
  type: 'text' | 'image' | 'video';
  text?: string;
  bg?: string;
  imageUrl?: string;
  /** type 'video' 의 파일 주소 (/media/upload-….mp4) */
  videoUrl?: string;
  caption?: string;
  durationSec?: number;
}

export interface MenuPromoBanner {
  id: string;
  kind: 'PAIRING' | 'SEASONAL';
  titleI18n: Partial<Record<UiLang, string>>;
  subtitleI18n: Partial<Record<UiLang, string>>;
  bg: string;
  imageUrl?: string;
  linkedProductIds: string[];
  startsOn?: string | null;
  endsOn?: string | null;
}

export interface StoreAdsConfig {
  cdpEnabled: boolean;
  cdpIntervalSec: number;
  cdpSlides: ScreenAdSlide[];
  toIdleEnabled: boolean;
  toIdleTimeoutSec: number;
  toIdleIntervalSec: number;
  toIdleSlides: ScreenAdSlide[];
  menuBannerEnabled: boolean;
  menuBannerIntervalSec: number;
  menuBanners: MenuPromoBanner[];
}

export const DEFAULT_ADS_CONFIG: StoreAdsConfig = {
  cdpEnabled: true,
  cdpIntervalSec: 6,
  // i18n-ignore-start (data: sample/demo ad slides and menu banners for the K-Tteok demo store — store-editable content, not UI labels)
  cdpSlides: [
    {
      id: 'CDP-AD-1',
      type: 'image',
      imageUrl: '/media/010200_1.jpg',
      text: 'K-Tteok 시그니처 치즈 떡볶이 · 로제 떡볶이',
      bg: '#9f1239',
      caption: '결제 시 화면에서 휴대폰 번호 입력으로 최대 7% 즉시 적립!',
    },
    {
      id: 'CDP-AD-2',
      type: 'text',
      text: '휴대폰 번호만 입력하면\n결제 금액의 최대 7% 즉시 적립!',
      bg: '#065f46',
      caption: '계산 시 화면에서 바로 회원 확인·신규 등록 가능',
    },
  ],
  toIdleEnabled: true,
  toIdleTimeoutSec: 60,
  toIdleIntervalSec: 6,
  toIdleSlides: [
    {
      id: 'TO-AD-1',
      type: 'image',
      imageUrl: '/media/020100_1.jpg',
      text: 'K-Tteok Semarang 인기 메뉴를 자리에서 바로 주문하세요!',
      bg: '#92400e',
      caption: '화면을 터치하면 5개 국어 메뉴판으로 이동합니다 (KR · ID · EN · ZH · JA)',
    },
    {
      id: 'TO-AD-2',
      type: 'image',
      imageUrl: '/media/010300_1.jpg',
      text: '부드럽고 매콤한 로제 떡볶이 & 바삭한 한국 치킨 꿀조합!',
      bg: '#1e3a8a',
      caption: '화면을 가볍게 터치하여 주문을 시작해 보세요',
    },
  ],
  menuBannerEnabled: true,
  menuBannerIntervalSec: 8,
  menuBanners: [
    {
      id: 'BNR-1',
      kind: 'PAIRING',
      titleI18n: {
        ko: '치즈·로제 떡볶이 + 모둠 분식 꿀조합 추천',
        id: 'Rekomendasi Topokki Keju & Rose Favorit #1',
        en: 'Signature Cheese & Rosé Tteokbokki Best Picks',
        zh: '招牌芝士·玫瑰炒年糕人气必点组合',
        ja: '特製チーズ・ロゼトッポギ人気No.1セット',
      },
      subtitleI18n: {
        ko: '배너를 터치하면 K-Tteok 대표 인기 메뉴를 바로 담을 수 있습니다!',
        id: 'Sentuh banner untuk langsung memesan menu favorit kami!',
        en: 'Tap banner to quick-order our #1 signature dishes!',
        zh: '点击横幅即可快速加购本店招牌菜！',
        ja: 'バナーをタッチして当店看板メニューをすぐ注文！',
      },
      bg: '#9f1239',
      imageUrl: '/media/010200_1.jpg',
      linkedProductIds: ['PRD-010200', 'PRD-010300', 'PRD-020100'],
      startsOn: null,
      endsOn: null,
    },
    {
      id: 'BNR-2',
      kind: 'SEASONAL',
      titleI18n: {
        ko: '직화 그릴 삼겹살 · 한국식 순살치킨 특선',
        id: 'Spesial Panggangan Korea & Ayam Crispy',
        en: 'Charcoal Grill & Korean Crispy Chicken Special',
        zh: '直火炭烤五花肉 & 韩式无骨炸鸡特选',
        ja: '直火グリルサムギョプサル＆韓国チキン特選',
      },
      subtitleI18n: {
        ko: '시원한 음료·주류와 가장 잘 어울리는 직화·치킨 베스트',
        id: 'Pasangan terbaik untuk makan bersama teman & keluarga',
        en: 'Perfect sharing dishes freshly prepared at our grill station',
        zh: '聚餐分享首选，现点现烤风味十足',
        ja: 'シェアにぴったり！焼きたて・揚げたてをお届け',
      },
      bg: '#065f46',
      imageUrl: '/media/020300_1.jpg',
      linkedProductIds: ['PRD-020300', 'PRD-010100'],
      startsOn: null,
      endsOn: null,
    },
  ],
  // i18n-ignore-end
};

// ============================================================================
// 5. 출력물 양식 4종 치환 코드 및 기본 양식 엔진 (원본 POS ADM-05 계승)
// ============================================================================
export type PrintTemplateKind = 'RECEIPT' | 'KITCHEN_SLIP' | 'INTERIM_BILL' | 'CLOSE_REPORT';

// i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel — `code` tokens like {매장명} are template identifiers and stay as-is)
export const PRINT_TEMPLATE_CODES = [
  { code: '{매장명}', desc: '매장 상호명' },
  { code: '{사업자번호}', desc: '사업자등록번호 / NPWPD' },
  { code: '{전화}', desc: '매장 전화번호' },
  { code: '{주소}', desc: '매장 주소' },
  { code: '{영수증번호}', desc: '영수증 일련번호' },
  { code: '{일시}', desc: '발행 시각' },
  { code: '{판매원}', desc: '담당 사원명' },
  { code: '{테이블}', desc: '테이블 번호 (있을 때만 출력)' },
  { code: '{호출번호}', desc: '호출번호 (있을 때만 출력)' },
  { code: '{구분선}', desc: '단일 실선 구분자 (----)' },
  { code: '{이중선}', desc: '이중선 구분자 (====)' },
  { code: '{품목목록}', desc: '주문 품목 · 수량 · 금액 블록', block: true },
  { code: '{세금합계}', desc: '국가별 소계 · 할인 · 세금 · 총액 블록', block: true },
  { code: '{결제수단}', desc: '결제 수단 · 승인번호 · 거스름돈 블록', block: true },
  { code: '{회원적립}', desc: '회원 포인트 적립·보유 안내 블록', block: true },
  { code: '{꼬리말}', desc: '하단 감사 인사말' },
] as const;

export const DEFAULT_PRINT_TEMPLATES: Record<PrintTemplateKind, { name: string; codeText: string }> = {
  RECEIPT: {
    name: '표준 고객 영수증 (80mm)',
    // i18n-ignore-end
    // i18n-ignore-start (data: default template body — Korean {tokens} must stay literal; store-editable)
    codeText: `{매장명}
사업자: {사업자번호} | TEL: {전화}
{주소}
{이중선}
영수증 #{영수증번호} | {일시} | 담당: {판매원}
테이블: {테이블}
호출번호: {호출번호}
{구분선}
{품목목록}
{구분선}
{세금합계}
{구분선}
{결제수단}
{회원적립}
{이중선}
{꼬리말}`,
    // i18n-ignore-end
  },
  KITCHEN_SLIP: {
    // i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel)
    name: '표준 주방 주문서 (80mm)',
    // i18n-ignore-end
    // i18n-ignore-start (data: default template body — Korean {tokens} must stay literal; store-editable)
    codeText: `[주방 주문서]
{이중선}
테이블: {테이블}  호출: {호출번호}
시각: {일시} / 담당: {판매원}
{구분선}
{품목목록}
{이중선}`,
    // i18n-ignore-end
  },
  INTERIM_BILL: {
    // i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel)
    name: '중간 계산서 (고객 확인용)',
    // i18n-ignore-end
    // i18n-ignore-start (data: default template body — Korean {tokens} must stay literal; store-editable)
    codeText: `[중간 계산서 - 영수증 아님]
{매장명}
테이블: {테이블} | 출력: {일시}
{구분선}
{품목목록}
{구분선}
{세금합계}
{이중선}
카운터에서 결제해 주시기 바랍니다.`,
    // i18n-ignore-end
  },
  CLOSE_REPORT: {
    // i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel)
    name: '일일 영업 마감 정산서',
    // i18n-ignore-end
    // i18n-ignore-start (data: default template body — Korean {tokens} must stay literal; store-editable)
    codeText: `[영업 마감 정산서]
{매장명} | 기준일: {일시}
담당자: {판매원}
{이중선}
{세금합계}
{구분선}
{결제수단}
{이중선}`,
    // i18n-ignore-end
  },
};

// i18n-ignore-start (data: sample preview values — Korean demo store items/amounts shown only for KR template previews)
export function renderTemplateSamplePreview(params: {
  codeText: string;
  paperWidth: 58 | 80;
  country: 'KR' | 'ID';
  storeName: string;
  bizNo: string;
  phone: string;
  address: string;
  footerText?: string;
}): string {
  const cols = params.paperWidth === 58 ? 32 : 42;
  const singleHr = '-'.repeat(cols);
  const doubleHr = '='.repeat(cols);
  const isId = params.country === 'ID';

  const itemsBlock = isId
    ? ['Topokki Keju Mozzarella x2    Rp 72.000', '  + Level 2 Pedas, Odeng(+7.000)', 'Es Teh Manis x2               Rp 16.000'].join('\n')
    : ['치즈 떡볶이 x2                  7,200원', '  + 2단계 매움, 어묵(+700)', '달콤한 아이스티 x2              1,600원'].join('\n');

  const taxBlock = isId
    ? [
        'Subtotal:                     Rp 95.000',
        'Service Charge (5%):           Rp 4.750',
        'DPP:                          Rp 99.750',
        'PBJT (10%):                    Rp 9.975',
        'Pembulatan:                     +Rp 25',
        'TOTAL:                       Rp 109.750',
      ].join('\n')
    : [
        '상품합계:                       9,500원',
        '할인금액:                      -1,000원',
        '과세공급가액:                   7,727원',
        '부가세(VAT 10%):                  773원',
        '받을금액(합계):                 8,500원',
      ].join('\n');

  const payBlock = isId
    ? 'QRIS (MIDTRANS):             Rp 109.750'
    : '신용카드 (KICC·신한):           8,500원 (승인 84920114)';

  const memberBlock = isId
    ? 'Member Budi | +3.292P (Saldo 12.400P)'
    : '회원 김*골 (VIP) | 적립 +595P (보유 6,050P)';

  const map: Record<string, string> = {
    '{매장명}': params.storeName || 'K-Tteok Semarang',
    '{사업자번호}': params.bizNo || (isId ? 'NPWPD-01.234.567' : '123-45-67890'),
    '{전화}': params.phone || '024-8899-1234',
    '{주소}': params.address || (isId ? 'Jl. Pemuda No. 18, Semarang' : '서울시 마포구 월드컵북로'),
    '{영수증번호}': '01-0042',
    '{일시}': '2026-11-28 13:25',
    '{판매원}': isId ? 'Kasir 1' : '김점주',
    '{테이블}': '1번',
    '{호출번호}': '#42',
    '{구분선}': singleHr,
    '{이중선}': doubleHr,
    '{품목목록}': itemsBlock,
    '{세금합계}': taxBlock,
    '{결제수단}': payBlock,
    '{회원적립}': memberBlock,
    '{꼬리말}': params.footerText || (isId ? 'Terima kasih atas kunjungan Anda!' : '방문해 주셔서 감사합니다!'),
  };

  let out = params.codeText;
  for (const [k, v] of Object.entries(map)) {
    out = out.split(k).join(v);
  }
  return out;
}
// i18n-ignore-end

// ============================================================================
// 6. 테이블오더 가로(L1~L3)·세로(P1~P2) 배치 · 테이블 결제 허용 · 2D 격자 평면도 모델
// ============================================================================
export const TableOrderLandscapeLayoutSchema = z.enum(['L1', 'L2', 'L3']);
export type TableOrderLandscapeLayout = z.infer<typeof TableOrderLandscapeLayoutSchema>;

export const TableOrderPortraitLayoutSchema = z.enum(['P1', 'P2']);
export type TableOrderPortraitLayout = z.infer<typeof TableOrderPortraitLayoutSchema>;

export const TableOrderOrientationModeSchema = z.enum(['AUTO', 'LANDSCAPE', 'PORTRAIT']);
export type TableOrderOrientationMode = z.infer<typeof TableOrderOrientationModeSchema>;

export const FloorFixtureKindSchema = z.enum(['COUNTER', 'ENTRANCE', 'KITCHEN', 'PILLAR', 'WINDOW', 'RESTROOM']);
export type FloorFixtureKind = z.infer<typeof FloorFixtureKindSchema>;

export const FloorFixtureSchema = z.object({
  id: z.string(),
  zoneName: z.string(),
  kind: FloorFixtureKindSchema,
  label: z.string(),
  gridX: z.number().int().min(0).max(15),
  gridY: z.number().int().min(0).max(15),
});
export type FloorFixture = z.infer<typeof FloorFixtureSchema>;

export const TableOrderConfigSchema = z.object({
  acceptingOrders: z.boolean().default(true),
  orientationMode: TableOrderOrientationModeSchema.default('AUTO'),
  /** 가로 배치: L1(분류 띠) | L2(장바구니 늘 보이기 · 기본) | L3(큰 사진) */
  layoutLandscape: TableOrderLandscapeLayoutSchema.default('L2'),
  /** 세로 배치: P1(아래 한 줄) | P2(큰 사진 · 기본) */
  layoutPortrait: TableOrderPortraitLayoutSchema.default('P2'),
  /** 테이블 직접 결제 허용 옵션 (결제 모듈 연동 시에만 실효 활성) */
  allowTablePayQris: z.boolean().default(false),
  allowTablePayQr: z.boolean().default(false),
  allowTablePayCard: z.boolean().default(false),
  allowPayAtCounter: z.boolean().default(true),
  /** 홀 테이블 배치 바둑판 격자 크기 및 매장 구조물(빈 복도와 함께 표현) */
  gridCols: z.number().int().min(4).max(12).default(6),
  gridRows: z.number().int().min(3).max(10).default(5),
  floorFixtures: z.array(FloorFixtureSchema).default([]),
  beforeOrderNoticeYn: z.boolean().default(false),
  beforeOrderNoticeTitle: z.string().default('NON HALAL'),
  beforeOrderNoticeBody: z.string().default(''),
  urgentBannerText: z.string().default(''),
});
export type TableOrderConfig = z.infer<typeof TableOrderConfigSchema>;

export function parseTableOrderConfig(rawJson: string | null | undefined): TableOrderConfig {
  try {
    return TableOrderConfigSchema.parse(JSON.parse(rawJson || '{}'));
  } catch {
    return TableOrderConfigSchema.parse({});
  }
}

/** 구형 픽셀 좌표(예: 220, 150)와 신형 격자 슬롯 좌표(0..11, 0..9)를 모두 0-기반 격자 좌표로 정규화 */
export function normalizeTableGridPos(
  posX: number | undefined | null,
  posY: number | undefined | null,
  fallbackIndex: number,
  gridCols = 6,
): { gridX: number; gridY: number } {
  if (typeof posX === 'number' && typeof posY === 'number' && posX >= 0 && posX < 20 && posY >= 0 && posY < 20) {
    return { gridX: Math.trunc(posX), gridY: Math.trunc(posY) };
  }
  if (typeof posX === 'number' && typeof posY === 'number' && (posX >= 20 || posY >= 20)) {
    const gx = Math.max(0, Math.min(gridCols - 1, Math.round((posX - 20) / 220)));
    const gy = Math.max(0, Math.round((posY - 20) / 150));
    return { gridX: gx, gridY: gy };
  }
  return {
    gridX: fallbackIndex % gridCols,
    gridY: Math.floor(fallbackIndex / gridCols),
  };
}

export const FIXTURE_ICON_MAP: Record<FloorFixtureKind, string> = {
  ENTRANCE: '🚪',
  COUNTER: '🖥️',
  KITCHEN: '🍳',
  PILLAR: '🧱',
  WINDOW: '🪟',
  RESTROOM: '🚻',
};

/**
 * 격자 칸 수를 줄이거나(예: 8x6 -> 5x4) 테이블을 일괄 추가했을 때도
 * 어떤 테이블도 화면 밖으로 사라지거나 다른 테이블·구조물과 겹치지 않도록 좌표를 자동 보정한다.
 */
export function resolveFloorGridLayout<
  T extends { tableId: string; posX?: number | null; posY?: number | null },
>(
  tables: readonly T[],
  fixtures: readonly FloorFixture[],
  gridCols: number,
  gridRows: number,
): {
  cols: number;
  rows: number;
  placedTables: (T & { gridX: number; gridY: number })[];
  placedFixtures: FloorFixture[];
} {
  const cols = Math.max(4, Math.min(12, Math.trunc(gridCols) || 6));
  const baseRows = Math.max(3, Math.min(16, Math.trunc(gridRows) || 5));
  const occupied = new Set<string>();
  let maxRowUsed = baseRows - 1;

  const placedFixtures: FloorFixture[] = [];
  for (const fx of fixtures) {
    const gx = Math.max(0, Math.min(cols - 1, Math.trunc(fx.gridX)));
    const gy = Math.max(0, Math.min(15, Math.trunc(fx.gridY)));
    const key = `${gx},${gy}`;
    if (occupied.has(key)) continue;
    occupied.add(key);
    if (gy > maxRowUsed) maxRowUsed = gy;
    placedFixtures.push({ ...fx, gridX: gx, gridY: gy });
  }

  const findNearestFreeSlot = (prefX: number, prefY: number): { gridX: number; gridY: number } => {
    const clampedX = Math.max(0, Math.min(cols - 1, prefX));
    const clampedY = Math.max(0, prefY);
    if (!occupied.has(`${clampedX},${clampedY}`)) {
      return { gridX: clampedX, gridY: clampedY };
    }
    for (let r = 0; r < 24; r++) {
      for (let c = 0; c < cols; c++) {
        if (!occupied.has(`${c},${r}`)) {
          return { gridX: c, gridY: r };
        }
      }
    }
    return { gridX: clampedX, gridY: clampedY };
  };

  const placedTables = tables.map((tb, idx) => {
    const norm = normalizeTableGridPos(tb.posX, tb.posY, idx, cols);
    const slot = findNearestFreeSlot(norm.gridX, norm.gridY);
    occupied.add(`${slot.gridX},${slot.gridY}`);
    if (slot.gridY > maxRowUsed) maxRowUsed = slot.gridY;
    return {
      ...tb,
      gridX: slot.gridX,
      gridY: slot.gridY,
    };
  });

  return {
    cols,
    rows: Math.max(baseRows, maxRowUsed + 1),
    placedTables,
    placedFixtures,
  };
}

// ============================================================================
// 8. 사장님앱 (Owner App: OWN-01 ~ OWN-11) & 60초 원격 승인 계약 모델
// ============================================================================
/** FREE_SALE: 🔒 받을 돈이 0원인 주문을 무료 영수증으로 끝내기 (2026-12-10 사용자 결정 — 권한이 있어도 늘 승인 건이 필요하다) */
export const OwnerApprovalKindSchema = z.enum(['DISCOUNT', 'COMPLIMENTARY', 'REFUND', 'FREE_SALE']);
export type OwnerApprovalKind = z.infer<typeof OwnerApprovalKindSchema>;

export const OwnerApprovalStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED']);
export type OwnerApprovalStatus = z.infer<typeof OwnerApprovalStatusSchema>;

export interface OwnerApprovalRequestDto {
  approvalId: string;
  kind: OwnerApprovalKind;
  status: OwnerApprovalStatus;
  title: string;
  detail: string;
  amount: number;
  requestedBy: string;
  tableLabel?: string | null;
  decidedBy?: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string | null;
}

export interface OwnerHoursOverride {
  date: string; // YYYYMMDD
  closedYn: boolean;
  openTime: string; // HH:MM
  closeTime: string; // HH:MM
  note: string;
}

export const OwnerStorePrefsSchema = z.object({
  monthlySalesTarget: z.number().int().min(0).default(30_000_000),
  hoursOverrides: z
    .array(
      z.object({
        date: z.string().min(8).max(10),
        closedYn: z.boolean().default(false),
        openTime: z.string().default('10:00'),
        closeTime: z.string().default('22:00'),
        note: z.string().default(''),
      }),
    )
    .default([]),
  mutedAlertCodes: z.array(z.string()).default([]),
  quietHoursFrom: z.string().nullable().default('23:00'),
  quietHoursTo: z.string().nullable().default('08:00'),
});
export type OwnerStorePrefs = z.infer<typeof OwnerStorePrefsSchema>;

export function parseOwnerStorePrefs(rawJson: string | null | undefined): OwnerStorePrefs {
  try {
    return OwnerStorePrefsSchema.parse(JSON.parse(rawJson || '{}'));
  } catch {
    return OwnerStorePrefsSchema.parse({});
  }
}

/**
 * 사장님앱 로그인 허용 판정 (docs/18 §6-2):
 * 점주(isAdmin) 또는 관리자 웹 주요 메뉴 권한(대시보드·리포트·상품·설정·사원)이 하나라도 있는 매니저만 허용하며,
 * 일반 판매원(캐셔)·주방 전용 계정은 사장님앱 진입을 차단한다.
 */
export function isEmployeeAllowedInOwnerApp(emp: {
  isAdmin: boolean;
  menuPermissions?: readonly string[];
  roleId?: string | null;
}): boolean {
  if (emp.isAdmin) return true;
  if (emp.roleId === 'ROLE-STAFF' || emp.roleId === 'ROLE-KITCHEN') return false;
  const perms = emp.menuPermissions ?? [];
  if (perms.includes('*')) return true;
  const managerMenus = ['REPORTS', 'CATALOG', 'SETTINGS', 'STAFF', 'ADM-04', 'ADM-17', 'ADM-02', 'ADM-10'];
  return perms.some((p) => managerMenus.includes(p.toUpperCase()));
}

/**
 * 매장 관리자 웹(:5220) 로그인 및 개별 메뉴 접근 허용 판정:
 * 점주(isAdmin) 또는 관리 메뉴 권한이 부여된 매니저만 접속할 수 있으며 일반 캐셔·주방 계정은 차단한다.
 */
export function isEmployeeAllowedInAdminWeb(emp: {
  isAdmin: boolean;
  menuPermissions?: readonly string[];
  roleId?: string | null;
}): boolean {
  if (emp.isAdmin) return true;
  if (emp.roleId === 'ROLE-STAFF' || emp.roleId === 'ROLE-KITCHEN') return false;
  const perms = (emp.menuPermissions ?? []).map((p) => p.toLowerCase());
  if (perms.includes('*')) return true;
  const adminNavMenus = ['settings', 'printers', 'ads', 'catalog', 'tables', 'reports', 'members', 'staff'];
  return perms.some((p) => adminNavMenus.includes(p));
}

export function canAccessAdminNav(
  emp: { isAdmin: boolean; menuPermissions?: readonly string[] } | null | undefined,
  navId: string,
): boolean {
  if (!emp) return false;
  if (emp.isAdmin) return true;
  const perms = (emp.menuPermissions ?? []).map((p) => p.toLowerCase());
  return perms.includes('*') || perms.includes(navId.toLowerCase());
}

/**
 * 국가 및 매장 결제 설정(paymentConfigJson)을 검사하여
 * 테이블오더에서 실제 결제 모듈이 준비된 수단만 활성화할 수 있도록 판정
 */
export interface TablePaymentModuleCapability {
  qris: { supportedInCountry: boolean; ready: boolean; moduleLabel: string; reasonIfLocked: string };
  qr: { supportedInCountry: boolean; ready: boolean; moduleLabel: string; reasonIfLocked: string };
  card: { supportedInCountry: boolean; ready: boolean; moduleLabel: string; reasonIfLocked: string };
}

export function evaluateTablePaymentModules(
  country: string,
  paymentConfigJson: string | null | undefined,
): TablePaymentModuleCapability {
  void paymentConfigJson;
  // 테이블에서 손님이 직접 결제하려면 PG(동적 QR · QRIS) 또는 테이블 카드 리더와의 실제 연동이 있어야 한다.
  // 그 드라이버가 아직 없으므로 공급사 이름이 설정돼 있어도 "준비됨"으로 열지 않는다 (예전에는 열려서 돈을 받지 않고 결제 완료가 됐다).
  // i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel — labels-i18n.ts)
  const isKr = country.toUpperCase() === 'KR';
  const payAtCounter = '테이블 결제 연동은 준비 중입니다. 지금은 계산대에서 결제해 주세요.';
  if (isKr) {
    return {
      qris: {
        supportedInCountry: false,
        ready: false,
        moduleLabel: '인도네시아 전용 (QRIS)',
        reasonIfLocked: '대한민국 매장에서는 QR · 간편결제 옵션을 사용합니다.',
      },
      qr: { supportedInCountry: true, ready: false, moduleLabel: '온라인 PG 결제 준비 중', reasonIfLocked: payAtCounter },
      card: { supportedInCountry: true, ready: false, moduleLabel: '테이블 카드 결제 준비 중', reasonIfLocked: payAtCounter },
    };
  }
  return {
    qris: { supportedInCountry: true, ready: false, moduleLabel: '동적 QRIS 연동 준비 중', reasonIfLocked: payAtCounter },
    qr: { supportedInCountry: true, ready: false, moduleLabel: '전자지갑 QR 연동 준비 중', reasonIfLocked: payAtCounter },
    card: { supportedInCountry: true, ready: false, moduleLabel: '은행 EDC 연동 준비 중', reasonIfLocked: payAtCounter },
  };
  // i18n-ignore-end
}
