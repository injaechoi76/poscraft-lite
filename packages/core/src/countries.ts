import { z } from 'zod';

/** 지원 UI 언어 5종 */
export const UI_LANG_CODES = ['id', 'ko', 'en', 'zh', 'ja'] as const;
export const UiLangSchema = z.enum(UI_LANG_CODES);
export type UiLang = z.infer<typeof UiLangSchema>;

export interface UiLangMeta {
  code: UiLang;
  label: string;
  nativeLabel: string;
  flag: string;
  bcp47: string;
}

export const UI_LANG_META: Record<UiLang, UiLangMeta> = {
  id: { code: 'id', label: 'Indonesian', nativeLabel: 'Bahasa', flag: '🇮🇩', bcp47: 'id-ID' },
  // i18n-ignore-start (data: native language name — the language picker always shows each language in its own script)
  ko: { code: 'ko', label: 'Korean', nativeLabel: '한국어', flag: '🇰🇷', bcp47: 'ko-KR' },
  // i18n-ignore-end
  en: { code: 'en', label: 'English', nativeLabel: 'English', flag: '🇺🇸', bcp47: 'en-US' },
  zh: { code: 'zh', label: 'Chinese (Simplified)', nativeLabel: '中文', flag: '🇨🇳', bcp47: 'zh-CN' },
  ja: { code: 'ja', label: 'Japanese', nativeLabel: '日本語', flag: '🇯🇵', bcp47: 'ja-JP' },
};

export type PriceTaxMode = 'INCLUSIVE' | 'EXCLUSIVE';
export type RoundingMode = 'DOWN' | 'NEAREST' | 'UP';
export type ProductTaxCategory = 'TAXABLE' | 'EXEMPT' | 'ZERO' | 'LOCAL_TAX';

export interface TaxRuleDef {
  code: string;
  nameI18n: Partial<Record<UiLang, string>> & { en: string };
  /** 만분율 (10% = 1000, 7% = 700, 11% = 1100) */
  rateBp: number;
  appliesTo: ProductTaxCategory;
  base: 'SUBTOTAL' | 'SUBTOTAL_PLUS_SERVICE';
}

export interface ServiceChargeDef {
  /** 만분율 (5% = 500, 10% = 1000) */
  rateBp: number;
  /** 세금 과세표준에 합산 여부 (인니 PBJT = true) */
  taxable: boolean;
  labelI18n: Partial<Record<UiLang, string>> & { en: string };
}

export interface RoundingDef {
  /** 단수 기준 단위 (KR = 1, ID = 100) */
  unit: number;
  mode: RoundingMode;
  showLineOnReceipt: boolean;
}

export interface TaxProfilePreset {
  id: string;
  country: string;
  regionCode?: string;
  name: string;
  description: string;
  priceMode: PriceTaxMode;
  rules: TaxRuleDef[];
  serviceCharge: ServiceChargeDef | null;
  rounding: RoundingDef;
}

export interface CountryProfile {
  /** ISO 3166-1 alpha-2 국가 코드 (예: 'ID', 'KR', 확장 국가 'VN', 'JP' 등) */
  code: string;
  nameI18n: Record<UiLang, string>;
  currency: string;
  currencySymbol: string;
  currencyDecimals: number;
  defaultTimezone: string;
  /** 국가 선택 시 기본 언어 (langOrder 첫 항목과 일치) */
  defaultLang: UiLang;
  /** 상단 언어 전환 버튼 노출 순서 (좌 → 우) */
  langOrder: readonly UiLang[];
  /** 계산대 현금 결제 빠른 금액 입력 권종 */
  quickCashDenominations: readonly number[];
  /** 기본 제공 세금 프로필 목록 */
  taxPresets: readonly TaxProfilePreset[];
  defaultTaxPresetId: string;
  /** 현금영수증 제도 존재 여부 */
  supportsCashReceipt: boolean;
  /** 세금 식별번호 명칭 (예: 사업자등록번호, NPWPD) */
  taxIdLabel: string;
}

// i18n-ignore-start core-label (translated via CORE_LABEL_I18N / coreLabel — generated preset name/description entries are built in labels-i18n.ts)
const ID_REGIONS: { code: string; name: string; exemptNote: string; defaultRound?: RoundingMode }[] = [
  { code: 'COMMON', name: '지역 공통 (Indonesia Common)', exemptNote: '관할 시·군 Perda 면세 기준 확인' },
  { code: 'JKT', name: 'DKI Jakarta', exemptNote: '월 Rp42,000,000 이하 면세 (Perda 1/2024)' },
  { code: 'SMG', name: 'Kota Semarang', exemptNote: '월 Rp12,000,000 이하 면세 (Perda 10/2023)', defaultRound: 'DOWN' },
  { code: 'SBY', name: 'Kota Surabaya', exemptNote: '월 Rp15,000,000 이하 면세 (Perda 7/2023)' },
  { code: 'BDG', name: 'Kota Bandung', exemptNote: '월 Rp10,000,000 이하 면세 (Perda 1/2024)' },
  { code: 'MDN', name: 'Kota Medan', exemptNote: '월 Rp10,000,000 이하 면세 (Perda 1/2024)' },
  { code: 'BDU', name: 'Kab. Badung (Bali)', exemptNote: '월 Rp10,000,000 미만 면세 (Perda 7/2023)' },
  { code: 'DPS', name: 'Kota Denpasar (Bali)', exemptNote: '월 Rp3,000,000 이하 면세 (Perda 5/2023)' },
  { code: 'GNY', name: 'Kab. Gianyar (Bali)', exemptNote: '월 Rp5,000,000 이하 면세 (Perda 7/2023)' },
  { code: 'YOG', name: 'Kota Yogyakarta', exemptNote: '월 Rp10,000,000 이하 면세 (징수 시 납부 의무)' },
  { code: 'SLM', name: 'Kab. Sleman', exemptNote: '월 Rp10,000,000 미만 면세 (Perda 7/2023)' },
  { code: 'TNG', name: 'Kota Tangerang', exemptNote: '월 Rp20,000,000 이하 면세' },
  { code: 'TGS', name: 'Kota Tangerang Selatan', exemptNote: '월 Rp15,000,000 미만 면세 (등록 납세자 과세)' },
  { code: 'BKS', name: 'Kota Bekasi', exemptNote: '월 Rp10,000,000 이하 면세' },
  { code: 'DPK', name: 'Kota Depok', exemptNote: '월 Rp10,000,000 이하 면세 (전자 연동 식당 7%)' },
  { code: 'BGR', name: 'Kota Bogor', exemptNote: '연 Rp120,000,000 이하 면세' },
  { code: 'MLG', name: 'Kota Malang', exemptNote: '월 Rp15,000,000 이하 면세' },
  { code: 'BTM', name: 'Kota Batam', exemptNote: '월 Rp20,000,000 이하 면세' },
  { code: 'MKS', name: 'Kota Makassar', exemptNote: '월 Rp5,000,000 이하 면세' },
  { code: 'SKT', name: 'Kota Surakarta (Solo)', exemptNote: '월 Rp7,500,000 이하 면세' },
  { code: 'PLM', name: 'Kota Palembang', exemptNote: '월 Rp9,000,000 이하 면세' },
];

function buildIndonesiaTaxPresets(): TaxProfilePreset[] {
  const presets: TaxProfilePreset[] = [];
  for (const r of ID_REGIONS) {
    for (const sc of [0, 5] as const) {
      const prefix = r.code === 'COMMON' ? 'ID' : `ID_${r.code}`;
      // 인도네시아 최저 화폐단위는 100 루피아(Rp 100)이며 기본값은 100 루피아 미만 절사(DOWN)
      const roundMode: RoundingMode = r.defaultRound ?? 'DOWN';
      presets.push({
        id: `${prefix}_PBJT10_SC${sc}_EXCL`,
        country: 'ID',
        regionCode: r.code,
        name: `Indonesia · ${r.name} · PBJT 10% · SC ${sc}%`,
        description: `${r.name} 식당·카페 외세 프로필 (${r.exemptNote}). 서비스차지 ${sc}%, 최저단위 Rp100(${roundMode}).`,
        priceMode: 'EXCLUSIVE',
        rules: [
          {
            code: 'PBJT',
            nameI18n: { id: 'PBJT (Pajak Restoran)', ko: '지방세(PBJT)', en: 'Restaurant Tax (PBJT)' },
            rateBp: 1000,
            appliesTo: 'LOCAL_TAX',
            base: 'SUBTOTAL_PLUS_SERVICE',
          },
        ],
        serviceCharge: {
          rateBp: sc * 100,
          taxable: true,
          labelI18n: { id: 'Biaya layanan', ko: '서비스차지', en: 'Service charge' },
        },
        rounding: { unit: 100, mode: roundMode, showLineOnReceipt: true },
      });
    }
  }
  presets.push(
    {
      id: 'ID_DPK_PBJT7_SC0_EXCL',
      country: 'ID',
      regionCode: 'DPK',
      name: 'Indonesia · Kota Depok (전자 연동 7%) · SC 0%',
      description: 'Kota Depok 시 세무 전자 연동 식당 전용 PBJT 7% 프로필.',
      priceMode: 'EXCLUSIVE',
      rules: [
        {
          code: 'PBJT',
          nameI18n: { id: 'PBJT (Pajak Restoran)', ko: '지방세(PBJT)', en: 'Restaurant Tax (PBJT)' },
          rateBp: 700,
          appliesTo: 'LOCAL_TAX',
          base: 'SUBTOTAL_PLUS_SERVICE',
        },
      ],
      serviceCharge: {
        rateBp: 0,
        taxable: true,
        labelI18n: { id: 'Biaya layanan', ko: '서비스차지', en: 'Service charge' },
      },
      rounding: { unit: 100, mode: 'DOWN', showLineOnReceipt: true },
    },
    {
      id: 'ID_EXEMPT_EXCL',
      country: 'ID',
      regionCode: 'EXEMPT',
      name: 'Indonesia · 지방세(PBJT) 면세 매장 · 세금 없음',
      description: '관할 지역 월/연 매출 면세 기준 이하로 PBJT를 부과하지 않는 소규모 매장.',
      priceMode: 'EXCLUSIVE',
      rules: [],
      serviceCharge: null,
      rounding: { unit: 100, mode: 'DOWN', showLineOnReceipt: true },
    },
  );
  return presets;
}

export const INDONESIA_PROFILE: CountryProfile = {
  code: 'ID',
  nameI18n: { id: 'Indonesia', ko: '인도네시아', en: 'Indonesia', zh: '印度尼西亚', ja: 'インドネシア' },
  currency: 'IDR',
  currencySymbol: 'Rp',
  currencyDecimals: 0,
  defaultTimezone: 'Asia/Jakarta',
  defaultLang: 'id',
  // 사용자 확정 순서: 인도네시아어(기본) → 한국어 → 영어 → 중국어 → 일본어
  langOrder: ['id', 'ko', 'en', 'zh', 'ja'],
  quickCashDenominations: [10_000, 20_000, 50_000, 100_000],
  taxPresets: buildIndonesiaTaxPresets(),
  defaultTaxPresetId: 'ID_PBJT10_SC0_EXCL',
  supportsCashReceipt: false,
  taxIdLabel: 'NPWPD',
};

export const KOREA_PROFILE: CountryProfile = {
  code: 'KR',
  nameI18n: { id: 'Korea Selatan', ko: '대한민국', en: 'South Korea', zh: '韩国', ja: '韓国' },
  currency: 'KRW',
  currencySymbol: '₩',
  currencyDecimals: 0,
  defaultTimezone: 'Asia/Seoul',
  defaultLang: 'ko',
  // 사용자 확정 순서: 한국어(기본) → 영어 → 중국어 → 일본어 → 인도네시아어
  langOrder: ['ko', 'en', 'zh', 'ja', 'id'],
  quickCashDenominations: [1_000, 5_000, 10_000, 50_000],
  taxPresets: [
    {
      id: 'KR_VAT10_INCL',
      country: 'KR',
      name: '한국 · 부가가치세 10% 포함(내세 · 과세/면세 복합 지원)',
      description: '한국 일반과세 매장 표준 — 판매가에 부가세 10% 포함(내세), 상품별 과세/면세/영세 자동 분리.',
      priceMode: 'INCLUSIVE',
      rules: [
        {
          code: 'VAT',
          nameI18n: { ko: '부가세', en: 'VAT', id: 'PPN', zh: '增值税', ja: '付加価値税' },
          rateBp: 1000,
          appliesTo: 'TAXABLE',
          base: 'SUBTOTAL',
        },
      ],
      serviceCharge: null,
      rounding: { unit: 1, mode: 'NEAREST', showLineOnReceipt: false },
    },
    {
      id: 'KR_EXEMPT',
      country: 'KR',
      name: '한국 · 부가세 면세/간이 영수증 전용 (세액 표기 없음)',
      description: '면세사업자 또는 세액 미분리 간이 영수증 매장용.',
      priceMode: 'INCLUSIVE',
      rules: [],
      serviceCharge: null,
      rounding: { unit: 1, mode: 'NEAREST', showLineOnReceipt: false },
    },
  ],
  defaultTaxPresetId: 'KR_VAT10_INCL',
  supportsCashReceipt: true,
  taxIdLabel: '사업자등록번호',
};
// i18n-ignore-end

const countryRegistry = new Map<string, CountryProfile>([
  ['ID', INDONESIA_PROFILE],
  ['KR', KOREA_PROFILE],
]);

/** 제3국 확장을 위한 국가 프로필 등록 함수 */
export function registerCountryProfile(profile: CountryProfile): void {
  const code = profile.code.trim().toUpperCase();
  if (!code) throw new Error('Country code is required');
  if (!profile.langOrder.includes(profile.defaultLang) || profile.langOrder[0] !== profile.defaultLang) {
    throw new Error(`Country ${code}: langOrder must start with defaultLang (${profile.defaultLang})`);
  }
  countryRegistry.set(code, { ...profile, code });
}

export function getCountryProfile(code: string): CountryProfile {
  const found = countryRegistry.get(code.trim().toUpperCase());
  if (!found) throw new Error(`Unsupported country code: ${code}`);
  return found;
}

export function listCountryProfiles(): CountryProfile[] {
  return [...countryRegistry.values()];
}

/** 매장 국가 기준 언어 노출 순서 반환 */
export function getLanguageOrderForCountry(countryCode: string): readonly UiLang[] {
  return getCountryProfile(countryCode).langOrder;
}
