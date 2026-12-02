import { describe, expect, it } from 'vitest';
import {
  LocalizedError,
  SERVER_DICT,
  calculateBill,
  formatReceiptText,
  getCountryProfile,
  localizeError,
  parseAcceptLanguage,
  serverText,
  storeBaseLang,
  validateDictionaryQuality,
  type ReceiptPrintInput,
  type UiLang,
} from '../src/index.js';

const HANGUL = /[가-힣ㄱ-ㆎ]/;

describe('서버 문구 사전 · 번역 가능한 오류', () => {
  it('서버 사전(SERVER_DICT)은 품질 검사를 통과한다 (다섯 언어 · 한글 섞임 · 자리 표시)', () => {
    expect(validateDictionaryQuality(SERVER_DICT)).toEqual([]);
  });

  it('LocalizedError: message 는 한국어(+표식), localize 는 그 언어(+같은 표식)', () => {
    const err = new LocalizedError('db.invalidCredentials', undefined, { prefix: 'INVALID_CREDENTIALS' });
    expect(err.message).toBe('INVALID_CREDENTIALS: 사원번호 또는 PIN이 일치하지 않습니다.');
    expect(err.localize('en')).toBe('Employee number or PIN does not match.');
    expect(err.localize('id')).toBe('Nomor karyawan atau PIN tidak cocok.');
    expect(localizeError(new Error('plain'), 'en')).toBe('plain');
  });

  it('값 안의 문구도 같은 언어로 번역된다', () => {
    const inner = new LocalizedError('pay.declined');
    expect(serverText('pay.agentFailed', 'en', { provider: 'KICC', host: '127.0.0.1', port: 8090, detail: inner })).toContain(
      'The card terminal declined the approval.',
    );
    expect(serverText('db.qrisLimit', 'ja', { max: '10.000.000' })).toBe('QRISの1回あたりの上限（Rp 10.000.000）を超えています。');
  });

  it('Accept-Language 의 첫 태그를 화면 언어로 · 모르면 null · 매장 기본 언어', () => {
    expect(parseAcceptLanguage('en-US,en;q=0.9,ko;q=0.8')).toBe('en');
    expect(parseAcceptLanguage('zh-CN')).toBe('zh');
    expect(parseAcceptLanguage('in-ID')).toBe('id');
    expect(parseAcceptLanguage('ja')).toBe('ja');
    expect(parseAcceptLanguage('fr-FR,en;q=0.5')).toBeNull();
    expect(parseAcceptLanguage(undefined)).toBeNull();
    expect(storeBaseLang('KR')).toBe('ko');
    expect(storeBaseLang('ID')).toBe('id');
  });
});

describe('영수증 언어 — 국가 세금 규칙은 그대로, 글만 언어별', () => {
  const idPreset = getCountryProfile('ID').taxPresets.find((p) => p.id === 'ID_SMG_PBJT10_SC5_EXCL')!;
  const krPreset = getCountryProfile('KR').taxPresets.find((p) => p.id === 'KR_VAT10_INCL')!;
  const base = (country: 'ID' | 'KR'): ReceiptPrintInput => {
    const bill = calculateBill([{ lineId: '1', unitPrice: 50_000, qty: 2 }], country === 'ID' ? idPreset : krPreset, { serviceType: 'DINE_IN' });
    return {
      country,
      currency: country === 'ID' ? 'IDR' : 'KRW',
      storeName: 'Store',
      bizNo: '123',
      receiptNo: 7,
      saleDate: '2026-11-29',
      cashierName: 'Budi',
      isTest: true,
      tableLabel: 'A1',
      items: [{ name: 'Topokki', qty: 2, amount: 100_000 }],
      bill,
      tenders: [
        { tenderKind: 'CASH', amount: bill.total, cashReceived: bill.total + 500, cashChange: 500 },
        { tenderKind: 'QR', providerCode: 'MIDTRANS', amount: 0, approvalNo: 'T1', label: '현금 (거스름 …)' },
      ],
      memberSummary: { maskedName: '010-****-1234', earnedPoints: 5, remainingPoints: 10 },
    };
  };

  it('ID 매장 기본(인도네시아어): PBJT · DPP · TOTAL · UJI COBA, PPN 없음, 결제 줄은 tenderKind 로', () => {
    const text = formatReceiptText(base('ID'));
    expect(text).toContain('PBJT: Rp ');
    expect(text).toContain('DPP: Rp ');
    expect(text).toContain('Service Charge: Rp ');
    expect(text).toContain('TOTAL: Rp ');
    expect(text).toContain('UJI COBA');
    expect(text).toContain('NPWPD: 123');
    expect(text).toContain('Meja: A1');
    expect(text).toContain('Tunai: ');
    expect(text).toContain('QRIS (MIDTRANS): ');
    expect(text).toContain('Tunai Diterima: Rp ');
    expect(text).not.toContain('PPN');
    expect(HANGUL.test(text)).toBe(false);
  });

  it('KR 매장 기본(한국어): 부가세 포함가 줄과 원 표기 그대로', () => {
    const text = formatReceiptText(base('KR'));
    expect(text).toContain('*** 테스트 영수증 ***');
    expect(text).toContain('상품합계: 100,000원');
    expect(text).toContain('부가세(VAT): ');
    expect(text).toContain('받을금액(합계): 100,000원');
    expect(text).toContain('사업자번호: 123');
    expect(text).toContain('현금: 100,000');
    expect(text).toContain('받은현금: 100,500원 / 거스름돈: 500원');
    expect(text).toContain('회원 010-****-1234 | 적립 +5P (보유 10P)');
  });

  it.each(['en', 'zh', 'ja'] as UiLang[])('언어 %s: 한글 없이 ID(PBJT 유지 · PPN 없음) · KR(VAT) 영수증을 만든다', (lang) => {
    const id = formatReceiptText({ ...base('ID'), lang });
    expect(HANGUL.test(id)).toBe(false);
    expect(id).toContain('PBJT');
    expect(id).toContain('DPP');
    expect(id).not.toContain('PPN');
    const kr = formatReceiptText({ ...base('KR'), lang });
    expect(HANGUL.test(kr)).toBe(false);
    expect(kr).toContain('VAT');
    expect(kr).toContain('₩100,000');
  });

  it('KR 매장을 인도네시아어로: 한국 부가세는 PPN (VAT) 로 쓴다', () => {
    const kr = formatReceiptText({ ...base('KR'), lang: 'id' });
    expect(kr).toContain('PPN (VAT): ');
    expect(kr).toContain('Tunai: ');
    expect(HANGUL.test(kr)).toBe(false);
  });

  it('예전 호출(tenderKind 없이 label 만)은 label 을 그대로 쓴다', () => {
    const text = formatReceiptText({ ...base('ID'), tenders: [{ label: 'QRIS', amount: 1 }] });
    expect(text).toContain('QRIS: 1');
  });
});
