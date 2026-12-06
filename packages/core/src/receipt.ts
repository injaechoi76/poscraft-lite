import type { UiLang } from './countries.js';
import type { BillBreakdown } from './money.js';
import { serverText, storeBaseLang, type ServerTextKey, type TextVars } from './server-text.js';

// i18n-ignore-start (샘플 매장의 견본 사업자번호 · 전화 · 주소 — 화면 문구가 아니라 데이터)
/** 샘플 매장으로 시작할 때 넣는 견본 매장 정보. 점주가 고치지 않은 채면 영수증에 찍지 않는다(가짜 사업자번호 금지) */
export const SAMPLE_STORE_INFO = {
  KR: { bizNo: '123-45-67890', phone: '02-334-5678', address: '서울특별시 마포구 월드컵북로 42' },
  ID: { bizNo: '01.234.567.8-901.000', phone: '024-8899-1234', address: 'Jl. Pemuda No. 18, Semarang' },
} as const;
// i18n-ignore-end

/** 영수증 · 시험 출력 · 화면 미리보기에 찍을 매장 정보 — 샘플 견본 값 그대로인 칸은 비운다 */
export function receiptStoreInfo(s: { bizNo: string | null; phone: string | null; address: string | null }): { bizNo: string; phone: string; address: string } {
  const samples = Object.values(SAMPLE_STORE_INFO);
  const keep = (field: 'bizNo' | 'phone' | 'address') => {
    const v = (s[field] ?? '').trim();
    return samples.some((x) => x[field] === v) ? '' : v;
  };
  return { bizNo: keep('bizNo'), phone: keep('phone'), address: keep('address') };
}

export interface ReceiptTenderInput {
  /** 결제 수단 (CASH · CARD · QR …). 있으면 결제 줄 이름을 사전으로 만든다 (매장 언어로) */
  tenderKind?: string | null;
  /** 결제 대행 · VAN · QRIS 사업자 코드 (결제 줄 이름 옆에 붙는다) */
  providerCode?: string | null;
  /** tenderKind 가 없을 때만 쓰는 결제 줄 이름 (예전 호출 호환) */
  label?: string;
  amount: number;
  approvalNo?: string | null;
  /** 카드 끝 4자리로 만든 가린 번호 (직원이 넣었을 때만) */
  maskedCardNo?: string | null;
  /** 현금영수증 승인번호 (단말기에서 발행한 번호) */
  cashReceiptNo?: string | null;
  cashReceived?: number | null;
  cashChange?: number | null;
  /** 반품 때 통째로 취소한 카드 결제 */
  canceled?: boolean;
}

export interface ReceiptPrintInput {
  country: string; // 'KR' | 'ID' | ...
  currency: string;
  /** 영수증 언어 (기본: 매장 국가의 기본 언어 — KR 한국어, ID 인도네시아어) */
  lang?: UiLang;
  storeName: string;
  bizNo?: string;
  phone?: string;
  address?: string;
  footerText?: string;
  receiptNo: number;
  saleDate: string;
  cashierName: string;
  isTest: boolean;
  callNo?: number | null;
  tableLabel?: string | null;
  items: { name: string; qty: number; amount: number; optionsSummary?: string; takeout?: boolean }[];
  /** 테이블 주문을 영수증 여러 장으로 나눠 결제한 것 중 한 장 */
  splitPart?: boolean;
  /** 카드 차액 영수증이면 원 영수증 번호 (반품 때 카드를 취소하고 다시 결제한 것 — 상품 · 세금 줄 없이 합계와 카드만) */
  reapprovalOfReceiptNo?: number | null;
  bill: BillBreakdown;
  tenders: ReceiptTenderInput[];
  memberSummary?: { maskedName: string; earnedPoints: number; remainingPoints: number } | null;
  /** 인도네시아 QRIS 가맹점 번호 — BI 표시 규칙: QRIS 결제 영수증에 NMID 를 찍는다 */
  qrisNmid?: string | null;
}

function fmtMoney(n: number, country: string): string {
  return n.toLocaleString(country === 'ID' ? 'id-ID' : 'ko-KR');
}

const TENDER_KEYS: Record<string, ServerTextKey> = {
  CASH: 'tender.CASH',
  CARD: 'tender.CARD',
  QR: 'tender.QR',
  EASYPAY: 'tender.EASYPAY',
  POINT: 'tender.POINT',
  STAMP: 'tender.STAMP',
  CREDIT: 'tender.CREDIT',
  TRANSFER: 'tender.TRANSFER',
  VOUCHER: 'tender.VOUCHER',
  CHANNEL_PREPAID: 'tender.CHANNEL_PREPAID',
};

/** 영수증 결제 줄 이름: 결제 수단(사전) + 사업자 코드. 수단을 모르면 넘겨받은 이름 그대로 */
export function receiptTenderLabel(tender: Pick<ReceiptTenderInput, 'tenderKind' | 'providerCode' | 'label'>, lang: UiLang): string {
  if (!tender.tenderKind) return tender.label ?? '';
  const key = TENDER_KEYS[tender.tenderKind];
  const name = key ? serverText(key, lang) : tender.tenderKind;
  return tender.providerCode ? `${name} (${tender.providerCode})` : name;
}

/**
 * 국가별 표준 영수증 텍스트 생성기 (브라우저·프린터 공용):
 * - BillBreakdown(주문·결제 계산 결과)을 그대로 사용하여 금액 불일치를 원천 차단한다 (크로스 체크 3번).
 * - 테스트 모드일 때 상·하단에 테스트 워터마크를 강제 출력한다.
 * - 세금 줄은 국가 규칙을 따르고(KR 부가세 포함가 · ID PBJT/DPP/서비스차지/Pembulatan), 글은 `lang` 언어로 쓴다.
 *   인니 법정 용어(PBJT · DPP · Pembulatan · NPWPD)는 어느 언어에서도 그대로 두고 풀이만 붙인다. ID 영수증에는 PPN 을 쓰지 않는다.
 */
export function formatReceiptText(input: ReceiptPrintInput): string {
  const lang = input.lang ?? storeBaseLang(input.country);
  const t = (key: ServerTextKey, vars?: TextVars) => serverText(key, lang, vars);
  const lines: string[] = [];
  const isId = input.country === 'ID';
  const hr = '-'.repeat(40);
  const money = (n: number) => fmtMoney(n, input.country);
  /** 통화 표시가 붙은 금액 (ID: "Rp 12.000", KR: 한국어 "12,000원" · 그 밖의 언어 "₩12,000") */
  const amount = (n: number) => (isId ? `Rp ${money(n)}` : t('rcpt.amountKrw', { amount: money(n) }));

  if (input.isTest) {
    lines.push(t('rcpt.testBanner'));
  }
  lines.push(input.storeName);
  if (input.bizNo) lines.push(`${isId ? 'NPWPD' : t('rcpt.bizNo')}: ${input.bizNo}`);
  if (input.address) lines.push(input.address);
  if (input.phone) lines.push(`TEL: ${input.phone}`);
  lines.push(`${input.saleDate}  #${String(input.receiptNo).padStart(4, '0')}  ${input.cashierName}`);
  if (input.callNo) {
    lines.push(t('rcpt.callNo', { no: input.callNo }));
  } else if (input.tableLabel) {
    lines.push(t('rcpt.table', { label: input.tableLabel }));
  }
  lines.push(hr);

  const b = input.bill;
  if (input.reapprovalOfReceiptNo != null) {
    lines.push(t('rcpt.reapprovalTitle', { no: String(input.reapprovalOfReceiptNo).padStart(4, '0') }));
    lines.push(hr);
    lines.push(`${t(isId ? 'rcpt.id.total' : 'rcpt.kr.total')}: ${amount(b.total)}`);
  }

  if (input.splitPart) lines.push(t('rcpt.splitPart'));
  for (const item of input.items) {
    lines.push(`${item.name} x${item.qty}${item.takeout ? ` ${t('rcpt.takeoutItem')}` : ''}  ${money(item.amount)}`);
    if (item.optionsSummary) {
      lines.push(`  + ${item.optionsSummary}`);
    }
  }
  if (input.reapprovalOfReceiptNo == null) lines.push(hr);

  if (input.reapprovalOfReceiptNo != null) {
    // 카드 차액 영수증: 상품 · 세금 줄은 원 영수증에 있다
  } else if (isId) {
    lines.push(`${t('rcpt.id.subtotal')}: ${amount(b.grossSubtotal)}`);
    if (b.discountTotal > 0) lines.push(`${t('rcpt.id.discount')}: -${amount(b.discountTotal)}`);
    if (b.serviceCharge > 0) lines.push(`${t('rcpt.id.service')}: ${amount(b.serviceCharge)}`);
    if (b.taxAmount > 0) {
      lines.push(`${t('rcpt.id.dpp')}: ${amount(b.taxableSupply)}`);
      // 인니 식당 영수증 규칙: PPN 표기 금지, PBJT 로 표기
      lines.push(`${t('rcpt.id.pbjt')}: ${amount(b.taxAmount)}`);
    }
    if (b.roundingDelta !== 0) {
      lines.push(`${t('rcpt.id.rounding')}: ${b.roundingDelta > 0 ? '+' : ''}${money(b.roundingDelta)}`);
    }
    lines.push(`${t('rcpt.id.total')}: ${amount(b.total)}`);
  } else {
    lines.push(`${t('rcpt.kr.subtotal')}: ${amount(b.grossSubtotal)}`);
    if (b.discountTotal > 0) lines.push(`${t('rcpt.kr.discount')}: -${amount(b.discountTotal)}`);
    if (b.serviceCharge > 0) lines.push(`${t('rcpt.kr.service')}: ${amount(b.serviceCharge)}`);
    lines.push(`${t('rcpt.kr.taxable')}: ${amount(b.taxableSupply)}`);
    lines.push(`${t('rcpt.kr.vat')}: ${amount(b.taxAmount)}`);
    if (b.taxFreeAmount > 0) lines.push(`${t('rcpt.kr.taxFree')}: ${amount(b.taxFreeAmount)}`);
    lines.push(`${t('rcpt.kr.total')}: ${amount(b.total)}`);
  }

  lines.push(hr);
  for (const tender of input.tenders) {
    const auth = tender.approvalNo ? ` (${tender.approvalNo})` : '';
    lines.push(`${receiptTenderLabel(tender, lang)}: ${money(tender.amount)}${auth}`);
    if (tender.canceled) lines.push(`  ${t('rcpt.tenderCanceled')}`);
    if (tender.maskedCardNo) lines.push(`  ${tender.maskedCardNo}`);
    if (tender.cashReceiptNo) lines.push(`  ${t('rcpt.cashReceiptNo', { no: tender.cashReceiptNo })}`);
    if (isId && tender.tenderKind === 'QR' && input.qrisNmid) lines.push(`  QRIS NMID: ${input.qrisNmid}`);
    if (tender.cashReceived && tender.cashChange !== undefined && tender.cashChange !== null && tender.cashChange > 0) {
      lines.push(`  ${t('rcpt.cashChange', { received: amount(tender.cashReceived), change: amount(tender.cashChange) })}`);
    }
  }

  if (input.memberSummary) {
    lines.push(hr);
    lines.push(
      t('rcpt.member', {
        name: input.memberSummary.maskedName,
        earned: input.memberSummary.earnedPoints,
        balance: input.memberSummary.remainingPoints,
      }),
    );
  }

  if (input.footerText && input.footerText.trim()) {
    lines.push(hr);
    lines.push(input.footerText.trim());
  }

  if (input.isTest) {
    lines.push(hr);
    lines.push(t('rcpt.testBanner'));
  }

  return lines.join('\n');
}
