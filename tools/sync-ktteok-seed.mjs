import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const liteRoot = path.resolve(__dirname, '..');
const upstreamMenuDir = 'D:/project/POS/tools/menu-import';

const menuRaw = JSON.parse(readFileSync(path.join(upstreamMenuDir, 's0001-menu.json'), 'utf8'));
const photosRaw = JSON.parse(readFileSync(path.join(upstreamMenuDir, 'photos.json'), 'utf8'));

const targetAssetsDir = path.join(liteRoot, 'assets', 'k-tteok-photos');
mkdirSync(targetAssetsDir, { recursive: true });

// 1) PHOTO-CREDITS.md 복사 (CC BY / CC BY-SA / Pexels 라이선스 출처 보존)
const creditsSrc = path.join(upstreamMenuDir, 'PHOTO-CREDITS.md');
if (existsSync(creditsSrc)) {
  copyFileSync(creditsSrc, path.join(targetAssetsDir, 'PHOTO-CREDITS.md'));
}

// 2) 원본 상품 사진 복사 (읽기 전용 참조 -> POSCraft-Lite/assets/k-tteok-photos)
const upstreamPhotosDir = path.join(upstreamMenuDir, 'photos');
let copiedCount = 0;
if (existsSync(upstreamPhotosDir)) {
  for (const file of readdirSync(upstreamPhotosDir)) {
    if (!/\.(jpg|jpeg|png|webp)$/i.test(file)) continue;
    copyFileSync(path.join(upstreamPhotosDir, file), path.join(targetAssetsDir, file));
    copiedCount += 1;
  }
}

const TILE_COLOR_BY_CAT = {
  M01: 'rose',
  M02: 'amber',
  M03: 'amber',
  M04: 'emerald',
  M05: 'sky',
  M06: 'amber',
  M07: 'emerald',
  M08: 'rose',
  M09: 'indigo',
  M10: 'sky',
  M11: 'stone',
  M12: 'rose',
  M13: 'violet',
};

const BUILTIN_LABELS = [
  {
    code: 'POPULAR',
    nameId: 'Populer',
    nameKo: '인기',
    color: '#e11d48',
    nameI18n: { id: 'Populer', ko: '인기', en: 'Popular', zh: '人气', ja: '人気' },
  },
  {
    code: 'RECOMMENDED',
    nameId: 'Rekomendasi',
    nameKo: '추천',
    color: '#d97706',
    nameI18n: { id: 'Rekomendasi', ko: '추천', en: 'Recommended', zh: '推荐', ja: 'おすすめ' },
  },
  {
    code: 'NEW',
    nameId: 'Baru',
    nameKo: '신메뉴',
    color: '#059669',
    nameI18n: { id: 'Baru', ko: '신메뉴', en: 'New', zh: '新品', ja: '新メニュー' },
  },
];

const customLabels = (menuRaw.labels ?? []).map((lb) => ({
  code: lb.key,
  nameId: lb.name,
  nameKo: lb.ko || lb.name,
  color: lb.color || '#475569',
  nameI18n: {
    id: lb.name,
    ko: lb.ko || lb.name,
    en: lb.en || lb.name,
    zh: lb.zh || lb.name,
    ja: lb.ja || lb.name,
  },
}));

const stations = [
  {
    stationCode: 'HOT',
    nameId: 'Dapur Utama',
    nameKo: '메인주방',
    nameI18n: {
      id: 'Dapur Utama',
      ko: '메인주방',
      en: 'Main Kitchen',
      zh: '主厨房',
      ja: 'メインキッチン',
    },
    cookYn: true,
    outputType: 'BOTH',
    warnMin: 8,
    lateMin: 12,
    sortOrder: 1,
    isDefault: true,
  },
  {
    stationCode: 'GRILL',
    nameId: 'Panggangan',
    nameKo: '직화 · 야외그릴',
    nameI18n: {
      id: 'Panggangan',
      ko: '직화 · 야외그릴',
      en: 'Grill Station',
      zh: '直火烧烤区',
      ja: '直火・グリル',
    },
    cookYn: true,
    outputType: 'BOTH',
    warnMin: 10,
    lateMin: 15,
    sortOrder: 2,
    isDefault: false,
  },
  {
    stationCode: 'COLD',
    nameId: 'Dingin · Penyajian',
    nameKo: '콜드 · 배식',
    nameI18n: {
      id: 'Dingin · Penyajian',
      ko: '콜드 · 배식',
      en: 'Cold & Drinks',
      zh: '冷饮·配餐台',
      ja: 'コールド・配膳',
    },
    cookYn: false,
    outputType: 'BOTH',
    warnMin: 6,
    lateMin: 10,
    sortOrder: 3,
    isDefault: false,
  },
];

const categories = (menuRaw.categories ?? []).map((c, idx) => ({
  categoryId: `CAT-${c.code}`,
  code: c.code,
  nameId: c.name,
  nameKo: c.ko || c.name,
  nameI18n: {
    id: c.name,
    ko: c.ko || c.name,
    en: c.en || c.name,
    zh: c.zh || c.name,
    ja: c.ja || c.name,
  },
  sortOrder: idx + 1,
}));

const optionGroups = (menuRaw.option_groups ?? []).map((og) => ({
  groupId: `OPT-${og.code}`,
  code: og.code,
  nameId: og.name,
  nameKo: og.ko || og.name,
  nameI18n: {
    id: og.name,
    ko: og.ko || og.name,
    en: og.en || og.name,
    zh: og.zh || og.name,
    ja: og.ja || og.name,
  },
  requiredYn: Boolean(og.required),
  multiSelectYn: Number(og.max ?? 1) > 1,
  minSelect: Number(og.min ?? (og.required ? 1 : 0)),
  maxSelect: Number(og.max ?? 1),
  items: (og.items ?? []).map((it, iIdx) => ({
    itemId: `${og.code}-${iIdx + 1}`,
    nameId: it.name,
    nameKo: it.ko || it.name,
    nameI18n: {
      id: it.name,
      ko: it.ko || it.name,
      en: it.en || it.name,
      zh: it.zh || it.name,
      ja: it.ja || it.name,
    },
    extraPriceIdr: Number(it.price ?? 0),
    soldOutYn: false,
  })),
}));

const channelsMap = menuRaw.channels ?? {
  A: ['POS', 'TABLE_ORDER', 'DELIVERY'],
  B: ['POS', 'TABLE_ORDER'],
  C: ['POS'],
};

const products = (menuRaw.products ?? []).map((p, idx) => {
  const rawPhotos = photosRaw[p.code] ?? [];
  const images = rawPhotos.map((ph) => ({
    url: `/media/${ph.file}`,
    show: ph.show !== false,
    credit: ph.credit || '',
    title: ph.title || '',
  }));
  const primary = images.find((img) => img.show) ?? images[0] ?? null;

  return {
    productId: `PRD-${p.code}`,
    code: p.code,
    categoryId: `CAT-${p.cat}`,
    nameId: p.name,
    nameKo: p.ko || p.name,
    kitchenName: p.kitchen || p.name,
    nameI18n: {
      id: p.name,
      ko: p.ko || p.name,
      en: p.en || p.name,
      zh: p.zh || p.name,
      ja: p.ja || p.name,
    },
    description: p.desc || '',
    descriptionI18n: p.desc_i18n || {},
    priceIdr: Number(p.price ?? 0),
    stationCode: p.station || 'HOT',
    tileColor: TILE_COLOR_BY_CAT[p.cat] || 'slate',
    imageUrl: primary ? primary.url : null,
    images,
    labels: p.labels ?? [],
    channelVisibility: channelsMap[p.channel] ?? ['POS', 'TABLE_ORDER'],
    optionGroupIds: (p.options ?? []).map((optCode) => `OPT-${optCode}`),
    sortOrder: idx + 1,
  };
});

const meta = {
  hqCode: 'HQ0001',
  storeCode: '0001-001',
  fullStoreCode: 'S0001001',
  storeNameId: 'K-Tteok Semarang',
  storeNameKo: 'K-Tteok 스마랑 본점 (HQ0001 · 0001-001)',
  taxPresetId: menuRaw.tax_profile_id || 'ID_SMG_PBJT10_SC5_EXCL',
  memoPresets: menuRaw.memo_presets ?? ['Tidak pedas', 'Tanpa daun bawang', 'Saus dipisah'],
  memoPresetsKo: ['안 맵게', '파 빼고', '소스 따로'],
  notice: menuRaw.notice ?? { title: '', body: '' },
};

const outTs = `// AUTO-GENERATED by tools/sync-ktteok-seed.mjs from K-Tteok Semarang (HQ0001 · 0001-001)
// Contains 3 stations (HOT / GRILL / COLD), 13 categories, 10 option groups, 12 labels, and ${products.length} products with photos.

export interface KTteokProductImage {
  url: string;
  show: boolean;
  credit: string;
  title: string;
}

export const KTTEOK_SEMARANG_META = ${JSON.stringify(meta, null, 2)} as const;

export const KTTEOK_STATIONS = ${JSON.stringify(stations, null, 2)} as const;

export const KTTEOK_LABELS = ${JSON.stringify([...BUILTIN_LABELS, ...customLabels], null, 2)} as const;

export const KTTEOK_CATEGORIES = ${JSON.stringify(categories, null, 2)} as const;

export const KTTEOK_OPTION_GROUPS = ${JSON.stringify(optionGroups, null, 2)} as const;

export const KTTEOK_PRODUCTS = ${JSON.stringify(products, null, 2)};

/** IDR 기준 단가를 국가 통화(IDR / KRW)에 맞춰 정수 변환 (1 KRW = 10 IDR 기준 100원 단위 반올림) */
export function convertKTteokPrice(priceIdr: number, country: string): number {
  if (priceIdr <= 0) return 0;
  if (country.toUpperCase() === 'ID') return Math.trunc(priceIdr);
  return Math.max(100, Math.round(priceIdr / 10 / 100) * 100);
}
`;

const targetTsPath = path.join(liteRoot, 'packages', 'db', 'src', 'ktteok-catalog-seed.ts');
writeFileSync(targetTsPath, outTs, 'utf8');

console.log(
  JSON.stringify(
    {
      copiedPhotos: copiedCount,
      stations: stations.length,
      categories: categories.length,
      optionGroups: optionGroups.length,
      labels: BUILTIN_LABELS.length + customLabels.length,
      products: products.length,
      productsWithPhoto: products.filter((p) => p.imageUrl).length,
      byStation: stations.map((s) => ({
        code: s.stationCode,
        count: products.filter((p) => p.stationCode === s.stationCode).length,
      })),
    },
    null,
    2,
  ),
);
