import { describe, expect, it } from 'vitest';
import { CORE_DICT, createTranslator, validateDictionaryQuality } from '../src/index.js';

describe('다국어 사전 품질 — 다섯 언어 · 한글 섞임 · 자리 표시', () => {
  it('공용 사전(CORE_DICT)은 품질 검사를 통과한다', () => {
    expect(validateDictionaryQuality(CORE_DICT)).toEqual([]);
  });

  it('외국어 값에 한글이 섞이거나, 자리 표시가 언어마다 다르면 잡아낸다', () => {
    const bad = {
      'a.mixed': { ko: '로그아웃', en: 'Sign out', id: 'Keluar', zh: '退出', ja: 'ロック・로그アウト' },
      'a.placeholder': { ko: '{count}개', en: '{count} items', id: '{jumlah} item', zh: '{count} 件', ja: '{count}点' },
      'a.empty': { ko: '확인', en: 'OK', id: '', zh: '确认', ja: '確認' },
    };
    const issues = validateDictionaryQuality(bad);
    expect(issues.some((i) => i.includes('[a.mixed].ja'))).toBe(true);
    expect(issues.some((i) => i.includes('[a.placeholder].id'))).toBe(true);
    expect(issues.some((i) => i.includes('[a.empty].id'))).toBe(true);
    expect(issues).toHaveLength(3);
  });

  it('화면별 번역 함수는 그 언어 값을 주고 자리 표시를 채운다', () => {
    const t = createTranslator({
      'cart.count': { ko: '장바구니 ({count})', en: 'Cart ({count})', id: 'Keranjang ({count})', zh: '购物车（{count}）', ja: 'カート（{count}）' },
    } as const);
    expect(t('cart.count', 'id', { count: 3 })).toBe('Keranjang (3)');
    expect(t('cart.count', 'ja', { count: 2 })).toBe('カート（2）');
  });
});
