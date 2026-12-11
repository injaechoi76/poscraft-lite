import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_PRODUCT_LABELS,
  PRODUCT_TILE_COLORS,
  UI_LANG_CODES,
  UI_LANG_META,
  coreLabel,
  deviceDisplayName,
  deviceKindName,
  getCountryProfile,
  pickLocalizedName,
  resolveProductLabel,
  tr,
  type UiLang,
} from '@poscraft-lite/core';
import {
  adminApi,
  resolveMediaUrl,
  type AdminBootstrapPayload,
  type CloseSummaryDto,
  type OptionGroupDto,
  type OptionItemDto,
  type ProductDto,
  type ProductImageDto,
} from './api';
import { t } from './i18n';
import { runExclusive, type InFlightLock } from './in-flight';

// ============================================================================
// 1. 오늘 현황 대시보드 (Today Overview + 3 Stations Live Status)
// ============================================================================
export function DashboardSection({ boot, lang }: { boot: AdminBootstrapPayload; lang: UiLang }) {
  const profile = getCountryProfile(boot.settings.country);
  const [summary, setSummary] = useState<CloseSummaryDto | null>(null);

  useEffect(() => {
    void adminApi.getCloseSummary().then(setSummary).catch(() => {});
  }, [boot.settings.configVersion, boot.openTickets.length]);

  const avgTicket = summary && summary.receiptCount > 0 ? Math.round(summary.netSales / summary.receiptCount) : 0;
  const soldOutCount = boot.products.filter((p) => p.soldOutYn).length;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="text-xs font-semibold text-slate-500">{t('cat.dashNetToday', lang)}</div>
          <div className="text-2xl font-extrabold text-emerald-600 mt-1">
            {profile.currencySymbol} {(summary?.netSales ?? 0).toLocaleString()}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            {t('cat.dashGrossRefund', lang, { amt: `${profile.currencySymbol} ${(summary?.grossSales ?? 0).toLocaleString()}`, n: summary?.refundCount ?? 0 })}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="text-xs font-semibold text-slate-500">{t('cat.dashReceiptAvg', lang)}</div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">{t('cat.nReceipts', lang, { n: summary?.receiptCount ?? 0 })}</div>
          <div className="text-xs text-slate-400 mt-1">
            {t('cat.dashAvgTicket', lang, { amt: `${profile.currencySymbol} ${avgTicket.toLocaleString()}` })}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="text-xs font-semibold text-slate-500">{t('cat.dashHallKds', lang)}</div>
          <div className="text-2xl font-extrabold text-indigo-600 mt-1">
            {t('cat.dashDining', lang, { open: summary?.openTableCount ?? 0, n: boot.kdsTickets.length })}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            {t('cat.dashAllMenu', lang, { n: boot.products.length, sold: soldOutCount })}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="text-xs font-semibold text-slate-500">{t('cat.dashDayCash', lang)}</div>
          <div className="text-lg font-extrabold text-slate-900 mt-1">
            {summary?.dayStatus === 'OPEN' ? t('cat.dashOpen', lang) : t('cat.dashClosed', lang)}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {t('cat.dashExpectedCash', lang, { amt: `${profile.currencySymbol} ${(summary?.expectedDrawerCash ?? 0).toLocaleString()}` })}
          </div>
        </div>
      </div>

      {/* 주방 스테이션 3종 실시간 대기 현황 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-extrabold">{t('cat.dashStations', lang)}</h3>
          <span className="text-xs text-slate-500">{t('cat.dashAssigned', lang, { n: boot.products.length })}</span>
        </div>
        <div className="grid grid-cols-3 gap-4">
          {boot.stations.map((st) => {
            const waiting = boot.kdsTickets.filter((k) => k.stationCode === st.stationCode).length;
            const prodCnt = boot.products.filter((p) => p.stationCode === st.stationCode).length;
            return (
              <div key={st.stationCode} className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded bg-slate-900 text-white font-mono text-xs font-bold">{st.stationCode}</span>
                    <span className="font-extrabold text-sm">{st.name}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {st.cookYn ? t('cat.dashCook', lang) : t('cat.dashColdBev', lang)} · {t('cat.dashStationCnt', lang, { n: prodCnt, out: st.outputType })}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xl font-black text-emerald-600">{t('cat.nCases', lang, { n: waiting })}</div>
                  <div className="text-[11px] text-slate-400">{t('cat.dashActiveTicket', lang)}</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-5">
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
          <h3 className="text-base font-bold">{t('cat.dashByTender', lang)}</h3>
          {(summary?.byTender ?? []).length === 0 ? (
            <p className="text-xs text-slate-400 py-6">{t('cat.dashNoPay', lang)}</p>
          ) : (
            <div className="space-y-2">
              {summary?.byTender.map((tn) => (
                <div key={tn.tenderKind} className="flex justify-between items-center p-3 rounded-xl bg-slate-50 border border-slate-100 text-sm">
                  <span className="font-semibold">{tn.tenderKind}</span>
                  <span>
                    <b>
                      {profile.currencySymbol} {tn.amount.toLocaleString()}
                    </b>{' '}
                    ({t('cat.nCases', lang, { n: tn.count })})
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
          <h3 className="text-base font-bold">{t('cat.dashNet', lang)}</h3>
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs flex justify-between items-center">
            <span className="font-bold text-emerald-900">{t('cat.dashHub', lang)}</span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white font-bold">{t('cat.dashRunning', lang)}</span>
          </div>
          {boot.devices.length === 0 ? (
            <p className="text-xs text-slate-500">
              {t('cat.dashDevHint', lang)}
            </p>
          ) : (
            // 허브가 정리한 목록(24시간 넘은 옛 기록 없음 · 같은 태블릿 한 줄). 3분 넘게 신호가 없으면 끊김으로 보인다
            boot.devices.map((d) => {
              const offline = Date.now() - Date.parse(d.lastSeenAt) > 3 * 60 * 1000;
              return (
                <div key={d.deviceId} className="flex justify-between p-2.5 rounded-lg bg-slate-50 text-xs">
                  <span className="font-bold">
                    {deviceDisplayName(d, lang)} ({deviceKindName(d.deviceKind, lang)})
                  </span>
                  <span className={offline ? 'text-rose-600 font-bold' : 'text-slate-500'}>
                    {offline ? tr('kio.state.offline', lang, { time: new Date(d.lastSeenAt).toLocaleTimeString() }) : (d.ipAddress ?? 'LAN')}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 2. 상품 · 옵션 · 품절 · 할인 마스터 (K-Tteok Semarang 86개 상품 + 270장 사진 완벽 대응)
// ============================================================================
export function CatalogSection({
  boot,
  lang,
  onChanged,
  onToast,
}: {
  boot: AdminBootstrapPayload;
  lang: UiLang;
  onChanged: () => void;
  onToast: (m: string) => void;
}) {
  const profile = getCountryProfile(boot.settings.country);
  const [subTab, setSubTab] = useState<'LIST' | 'MASTER' | 'CATEGORIES' | 'OPTIONS' | 'SOLDOUT' | 'DISCOUNTS'>('LIST');
  // 상품 · 카테고리 · 옵션 그룹 저장은 요청 중 다시 누르면 무시한다 (새로 만들 때 두 개가 생기지 않게)
  const saveLock = useRef<InFlightLock>({ running: false });
  const [saving, setSaving] = useState(false);

  // --- 목록 필터 ---
  const [catFilter, setCatFilter] = useState('ALL');
  const [stationFilter, setStationFilter] = useState('ALL');
  const [searchQ, setSearchQ] = useState('');

  // --- 상품 마스터 등록/편집 상태 ---
  const [editingProdId, setEditingProdId] = useState<string | undefined>(undefined);
  const [prodCode, setProdCode] = useState('');
  const [prodCatId, setProdCatId] = useState(boot.categories[0]?.categoryId ?? '');
  const [prodName, setProdName] = useState('');
  const [kitchenName, setKitchenName] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodPrice, setProdPrice] = useState('');
  const [prodCost, setProdCost] = useState('');
  const [prodTax, setProdTax] = useState(boot.settings.country === 'ID' ? 'LOCAL_TAX' : 'TAXABLE');
  const [prodStation, setProdStation] = useState(boot.stations[0]?.stationCode ?? 'HOT');
  const [prodTileColor, setProdTileColor] = useState('rose');
  const [prodMaxQty, setProdMaxQty] = useState('');
  const [prodImages, setProdImages] = useState<ProductImageDto[]>([]);
  const [prodLabels, setProdLabels] = useState<string[]>([]);
  const [prodChannels, setProdChannels] = useState<string[]>(['POS', 'TABLE_ORDER']);
  const [prodOptIds, setProdOptIds] = useState<string[]>([]);
  const [i18nMap, setI18nMap] = useState<Record<string, string>>({ ko: '', id: '', en: '', zh: '', ja: '' });

  // --- 분류 추가 상태 ---
  const [newCatCode, setNewCatCode] = useState('');
  const [newCatName, setNewCatName] = useState('');
  const [newCatI18n, setNewCatI18n] = useState<Record<string, string>>({ ko: '', id: '', en: '', zh: '', ja: '' });

  // --- 옵션 그룹 추가/편집 (항목은 한 줄씩 — 금액의 쉼표 "3,000" 때문에 항목이 쪼개지지 않게) ---
  type OptRow = { key: string; itemId: string; name: string; price: string; nameI18n?: Record<string, string>; origName?: string };
  const defaultOptRows = (): OptRow[] =>
    t('cat.optItemsDefault', lang)
      .split(',')
      .map((chunk, i) => {
        const [n, p] = chunk.split(':');
        return { key: `new-${i}`, itemId: '', name: (n ?? '').trim(), price: String(Math.max(0, Math.trunc(Number((p ?? '0').trim()) || 0))) };
      })
      .filter((r) => r.name.length > 0);
  const [editOptId, setEditOptId] = useState<string | undefined>(undefined);
  /** 고치기 전 그룹 이름 · 번역 — 이름을 그대로 두면 번역을 이어받는다 */
  const [editOptOrig, setEditOptOrig] = useState<{ name: string; nameI18n: Record<string, string> } | null>(null);
  const [optGroupName, setOptGroupName] = useState('');
  const [optRequired, setOptRequired] = useState(false);
  const [optMulti, setOptMulti] = useState(false);
  const [optMin, setOptMin] = useState('0');
  const [optMax, setOptMax] = useState('1');
  const [optRows, setOptRows] = useState<OptRow[]>(defaultOptRows);

  // --- 할인 프리셋 ---
  const discountPresets: { id: string; name: string; type: 'PERCENT' | 'AMOUNT'; value: number; requireAdminPin: boolean }[] =
    (() => {
      try {
        return JSON.parse(boot.settings.discountPresetsJson || '[]');
      } catch {
        return [];
      }
    })();
  const [dscName, setDscName] = useState('');
  const [dscType, setDscType] = useState<'PERCENT' | 'AMOUNT'>('PERCENT');
  const [dscValue, setDscValue] = useState('10');

  const startEditProduct = (p: ProductDto) => {
    setEditingProdId(p.productId);
    setProdCode(p.code);
    setProdCatId(p.categoryId);
    setProdName(p.name);
    setKitchenName(p.kitchenName || p.name);
    setProdDesc(p.description || '');
    setProdPrice(String(p.price));
    setProdCost(String(p.costPrice || 0));
    setProdTax(p.taxCategory);
    setProdStation(p.stationCode);
    setProdTileColor(p.tileColor || 'slate');
    setProdMaxQty(p.maxQtyPerOrder ? String(p.maxQtyPerOrder) : '');
    try {
      setProdImages(JSON.parse(p.imagesJson || '[]') as ProductImageDto[]);
    } catch {
      setProdImages(p.imageUrl ? [{ url: p.imageUrl, show: true, credit: '', title: '' }] : []);
    }
    try {
      setProdLabels(JSON.parse(p.labelsJson || '[]') as string[]);
    } catch {
      setProdLabels([]);
    }
    try {
      setProdChannels(JSON.parse(p.channelVisibilityJson || '["POS","TABLE_ORDER"]') as string[]);
    } catch {
      setProdChannels(['POS', 'TABLE_ORDER']);
    }
    try {
      setProdOptIds(JSON.parse(p.optionGroupIdsJson || '[]') as string[]);
    } catch {
      setProdOptIds([]);
    }
    try {
      const parsed = JSON.parse(p.nameI18nJson || '{}') as Record<string, string>;
      setI18nMap({ ko: parsed.ko ?? '', id: parsed.id ?? '', en: parsed.en ?? '', zh: parsed.zh ?? '', ja: parsed.ja ?? '' });
    } catch {
      setI18nMap({ ko: '', id: '', en: '', zh: '', ja: '' });
    }
    setSubTab('MASTER');
  };

  const resetProdForm = () => {
    setEditingProdId(undefined);
    setProdCode('');
    setProdName('');
    setKitchenName('');
    setProdDesc('');
    setProdPrice('');
    setProdCost('');
    setProdMaxQty('');
    setProdImages([]);
    setProdLabels([]);
    setProdChannels(['POS', 'TABLE_ORDER']);
    setProdOptIds([]);
    setI18nMap({ ko: '', id: '', en: '', zh: '', ja: '' });
  };

  const handleSaveProduct = async () => {
    if (!prodName.trim()) {
      onToast(t('cat.toastNeedName', lang));
      return;
    }
    const catId = prodCatId || boot.categories[0]?.categoryId;
    if (!catId) {
      onToast(t('cat.toastNeedCategory', lang));
      return;
    }
    const primaryUrl = prodImages.find((im) => im.show)?.url ?? prodImages[0]?.url ?? null;
    await adminApi.upsertProduct({
      productId: editingProdId,
      code: prodCode.trim() || undefined,
      categoryId: catId,
      name: prodName.trim(),
      kitchenName: kitchenName.trim() || prodName.trim(),
      nameI18n: i18nMap,
      description: prodDesc.trim(),
      price: Math.max(0, Math.trunc(Number(prodPrice) || 0)),
      costPrice: Math.max(0, Math.trunc(Number(prodCost) || 0)),
      taxCategory: prodTax,
      stationCode: prodStation,
      tileColor: prodTileColor,
      imageUrl: primaryUrl,
      images: prodImages,
      labels: prodLabels,
      channelVisibility: prodChannels,
      maxQtyPerOrder: prodMaxQty ? Math.max(1, Number(prodMaxQty)) : null,
      optionGroupIds: prodOptIds,
    });
    resetProdForm();
    onChanged();
    setSubTab('LIST');
    onToast(t('cat.toastProductSaved', lang));
  };

  const handleSaveCategory = async () => {
    if (!newCatName.trim()) return;
    await adminApi.upsertCategory({
      code: newCatCode.trim() || undefined,
      name: newCatName.trim(),
      nameI18n: newCatI18n,
    });
    setNewCatCode('');
    setNewCatName('');
    setNewCatI18n({ ko: '', id: '', en: '', zh: '', ja: '' });
    onChanged();
    onToast(t('cat.toastCatSaved', lang));
  };

  const resetOptForm = () => {
    setEditOptId(undefined);
    setEditOptOrig(null);
    setOptGroupName('');
    setOptRequired(false);
    setOptMulti(false);
    setOptMin('0');
    setOptMax('1');
    setOptRows(defaultOptRows());
  };

  /** 기존 그룹을 아래 폼으로 불러온다 — 항목 번호 · 번역은 그대로 두고 저장한다 */
  const startEditOptionGroup = (g: OptionGroupDto) => {
    let items: OptionItemDto[] = [];
    let nameI18n: Record<string, string> = {};
    try {
      items = JSON.parse(g.itemsJson || '[]') as OptionItemDto[];
    } catch {
      items = [];
    }
    try {
      nameI18n = JSON.parse(g.nameI18nJson || '{}') as Record<string, string>;
    } catch {
      nameI18n = {};
    }
    setEditOptId(g.groupId);
    setEditOptOrig({ name: g.name, nameI18n });
    setOptGroupName(g.name);
    setOptRequired(g.requiredYn);
    setOptMulti(g.multiSelectYn);
    setOptMin(String(g.minSelect));
    setOptMax(String(g.maxSelect));
    setOptRows(items.map((it) => ({ key: it.itemId, itemId: it.itemId, name: it.name, price: String(it.extraPrice), nameI18n: it.nameI18n, origName: it.name })));
  };

  const handleSaveOptionGroup = async () => {
    if (!optGroupName.trim()) return;
    const items: OptionItemDto[] = optRows
      .map((r, i) => {
        return {
          // 새 항목은 겹치지 않는 번호를 준다 (기존 항목은 번호를 그대로 — 주문 · 장바구니가 번호로 찾는다)
          itemId: r.itemId || `IT-${Date.now().toString(36)}-${i}`,
          name: r.name.trim(),
          extraPrice: Math.max(0, Math.trunc(Number(r.price.replace(/[^0-9]/g, '')) || 0)),
          // 이름을 그대로 두면 항목 번역을 이어받는다
          ...(r.nameI18n && r.origName === r.name.trim() ? { nameI18n: r.nameI18n } : {}),
        };
      })
      .filter((x) => x.name.length > 0);
    if (items.length === 0) {
      onToast(t('cat.optNeedItem', lang));
      return;
    }
    const name = optGroupName.trim();
    try {
      await adminApi.upsertOptionGroup({
        groupId: editOptId,
        name,
        // 그룹 이름을 그대로 두면 번역을 이어받고, 바꾸면 예전 번역은 지운다
        ...(editOptOrig ? { nameI18n: editOptOrig.name === name ? editOptOrig.nameI18n : {} } : {}),
        requiredYn: optRequired,
        multiSelectYn: optMulti,
        minSelect: Number(optMin) || 0,
        maxSelect: Number(optMax) || 1,
        items,
      });
      resetOptForm();
      onChanged();
      onToast(t('cat.toastOptSaved', lang));
    } catch (e) {
      onToast((e as Error).message);
    }
  };

  const filteredProducts = boot.products.filter((p) => {
    if (catFilter !== 'ALL' && p.categoryId !== catFilter) return false;
    if (stationFilter !== 'ALL' && p.stationCode !== stationFilter) return false;
    if (!searchQ.trim()) return true;
    const kw = searchQ.trim().toLowerCase();
    return (
      p.name.toLowerCase().includes(kw) ||
      p.code.toLowerCase().includes(kw) ||
      p.kitchenName.toLowerCase().includes(kw) ||
      pickLocalizedName(p.name, p.nameI18nJson, lang).toLowerCase().includes(kw)
    );
  });

  const soldOutProducts = boot.products.filter((p) => p.soldOutYn);

  return (
    <div className="space-y-6">
      {/* 원본 POS 동일 6개 하위 탭 */}
      <div className="flex flex-wrap gap-2 bg-white p-2.5 rounded-2xl border border-slate-200 shadow-2xs">
        {(
          [
            ['LIST', t('cat.tabList', lang, { n: boot.products.length })],
            ['MASTER', editingProdId ? t('cat.tabMasterEdit', lang) : t('cat.tabMasterNew', lang)],
            ['CATEGORIES', t('cat.tabCategories', lang, { n: boot.categories.length })],
            ['OPTIONS', t('cat.tabOptions', lang, { n: boot.optionGroups.length })],
            ['SOLDOUT', t('cat.tabSoldOut', lang, { n: soldOutProducts.length })],
            ['DISCOUNTS', t('cat.tabDiscounts', lang, { n: discountPresets.length })],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`px-3.5 py-2 rounded-xl text-xs font-extrabold transition ${
              subTab === id ? 'bg-slate-900 text-white shadow' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 탭 1: 전체 메뉴 목록 (사진 썸네일 + 스테이션 + 라벨 + 즉시 품절/편집) */}
      {subTab === 'LIST' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setCatFilter('ALL')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                  catFilter === 'ALL' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {t('cat.filterAll', lang, { n: boot.products.length })}
              </button>
              {boot.categories.map((c) => (
                <button
                  key={c.categoryId}
                  type="button"
                  onClick={() => setCatFilter(c.categoryId)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                    catFilter === c.categoryId ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <select
                value={stationFilter}
                onChange={(e) => setStationFilter(e.target.value)}
                className="rounded-xl border border-slate-300 px-2.5 py-1.5 text-xs font-bold"
              >
                <option value="ALL">{t('cat.allStations', lang)}</option>
                {boot.stations.map((s) => (
                  <option key={s.stationCode} value={s.stationCode}>
                    {s.stationCode} ({s.name})
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder={t('cat.searchPh', lang)}
                className="w-52 rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-2xl overflow-hidden max-h-[620px] overflow-y-auto">
            {filteredProducts.map((p) => {
              const thumb = resolveMediaUrl(p.imageUrl);
              let labels: string[] = [];
              try {
                labels = JSON.parse(p.labelsJson || '[]') as string[];
              } catch {
                labels = [];
              }
              return (
                <div key={p.productId} className="p-3.5 flex items-center justify-between gap-3 bg-white hover:bg-slate-50 text-xs">
                  <div className="flex items-center gap-3.5 min-w-0">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={p.name}
                        loading="lazy"
                        className="h-12 w-12 rounded-xl object-cover border border-slate-200 shrink-0"
                      />
                    ) : (
                      <div className="h-12 w-12 rounded-xl bg-slate-100 flex items-center justify-center text-[10px] text-slate-400 shrink-0">
                        NO IMG
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-[11px] text-slate-400">{p.code}</span>
                        <span className="font-extrabold text-sm text-slate-900">
                          {pickLocalizedName(p.name, p.nameI18nJson, lang)}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 font-mono text-[10px] font-bold text-slate-600">
                          {t('cat.kitchenLabel', lang, { name: p.kitchenName || p.name })}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded font-mono text-[10px] font-extrabold ${
                            p.stationCode === 'HOT'
                              ? 'bg-rose-100 text-rose-800'
                              : p.stationCode === 'GRILL'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-sky-100 text-sky-800'
                          }`}
                        >
                          {p.stationCode}
                        </span>
                        {labels.map((lb) => {
                          const resolved = resolveProductLabel(lb, lang);
                          return (
                            <span
                              key={lb}
                              style={{ backgroundColor: resolved.color }}
                              className="px-1.5 py-0.5 rounded text-white text-[10px] font-bold"
                            >
                              {resolved.text}
                            </span>
                          );
                        })}
                      </div>
                      <div className="text-slate-500 mt-0.5">
                        {t('cat.priceLabel', lang)}{' '}
                        <b className="text-slate-900">
                          {profile.currencySymbol} {p.price.toLocaleString()}
                        </b>{' '}
                        · {t('cat.taxLabel', lang)} {p.taxCategory}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={async () => {
                        await adminApi.toggleSoldOut(p.productId, !p.soldOutYn);
                        onChanged();
                        onToast(`${p.name}: ${!p.soldOutYn ? t('cat.toastSoldOutOn', lang) : t('cat.toastSoldOutOff', lang)}`);
                      }}
                      className={`px-3 py-1.5 rounded-xl font-extrabold ${
                        p.soldOutYn ? 'bg-rose-600 text-white' : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {p.soldOutYn ? t('cat.soldOutBtn', lang) : t('cat.onSale', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEditProduct(p)}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 font-bold"
                    >
                      {t('cat.editMaster', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await adminApi.deleteProduct(p.productId);
                        onChanged();
                      }}
                      className="px-2.5 py-1.5 rounded-xl text-rose-600 font-bold"
                    >
                      {t('cat.delete', lang)}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 탭 2: 상품 마스터 등록·편집 (다중 사진 + 5개국어 + 12종 라벨 + 채널 + 3종 스테이션) */}
      {subTab === 'MASTER' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-extrabold">{editingProdId ? t('cat.masterEditTitle', lang, { code: prodCode }) : t('cat.masterNewTitle', lang)}</h3>
            {editingProdId && (
              <button type="button" onClick={resetProdForm} className="text-xs text-indigo-600 font-bold underline">
                {t('cat.resetForm', lang)}
              </button>
            )}
          </div>

          <div className="grid grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-500 mb-1">{t('cat.fCategory', lang)}</label>
              <select
                value={prodCatId}
                onChange={(e) => setProdCatId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-bold"
              >
                {boot.categories.map((c) => (
                  <option key={c.categoryId} value={c.categoryId}>
                    [{c.code}] {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-500 mb-1">{t('cat.fCode', lang)}</label>
              <input
                type="text"
                value={prodCode}
                onChange={(e) => setProdCode(e.target.value)}
                placeholder={t('cat.codePh', lang)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono font-bold"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-500 mb-1">{t('cat.fName', lang)}</label>
              <input
                type="text"
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-bold"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-500 mb-1">{t('cat.fKitchen', lang)}</label>
              <input
                type="text"
                value={kitchenName}
                onChange={(e) => setKitchenName(e.target.value)}
                placeholder={t('cat.kitchenPh', lang)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono font-bold"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-500 mb-1">{t('cat.fPrice', lang, { cur: profile.currency })}</label>
              <input
                type="number"
                value={prodPrice}
                onChange={(e) => setProdPrice(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-extrabold"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-500 mb-1">{t('cat.fCost', lang, { cur: profile.currency })}</label>
              <input
                type="number"
                value={prodCost}
                onChange={(e) => setProdCost(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-500 mb-1">{t('cat.fStation', lang)}</label>
              <select
                value={prodStation}
                onChange={(e) => setProdStation(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 font-bold"
              >
                {boot.stations.map((s) => (
                  <option key={s.stationCode} value={s.stationCode}>
                    {s.stationCode} — {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold text-slate-500 mb-1">{t('cat.fTax', lang)}</label>
                <select
                  value={prodTax}
                  onChange={(e) => setProdTax(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-2 py-2 font-bold"
                >
                  <option value="TAXABLE">{t('cat.taxVat', lang)}</option>
                  <option value="EXEMPT">{t('cat.taxExempt', lang)}</option>
                  <option value="LOCAL_TAX">{t('cat.taxPbjt', lang)}</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-500 mb-1">{t('cat.fMaxQty', lang)}</label>
                <input
                  type="number"
                  value={prodMaxQty}
                  onChange={(e) => setProdMaxQty(e.target.value)}
                  placeholder={t('cat.unlimited', lang)}
                  className="w-full rounded-xl border border-slate-300 px-2 py-2"
                />
              </div>
            </div>
          </div>

          {/* 5개 국어 메뉴명 */}
          <div>
            <label className="block text-xs font-extrabold text-slate-700 mb-1.5">{t('cat.fNames5', lang)}</label>
            <div className="grid grid-cols-5 gap-2">
              {UI_LANG_CODES.map((code) => (
                <div key={code}>
                  <span className="block text-[10px] text-slate-500 mb-0.5">{UI_LANG_META[code].nativeLabel}</span>
                  <input
                    type="text"
                    value={i18nMap[code] ?? ''}
                    onChange={(e) => setI18nMap((m) => ({ ...m, [code]: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* 상품 설명 & 타일 색상 */}
          <div className="grid grid-cols-12 gap-3 items-center">
            <div className="col-span-8">
              <label className="block text-xs font-bold text-slate-600 mb-1">{t('cat.fDesc', lang)}</label>
              <input
                type="text"
                value={prodDesc}
                onChange={(e) => setProdDesc(e.target.value)}
                placeholder={t('cat.descPh', lang)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="col-span-4">
              <label className="block text-xs font-bold text-slate-600 mb-1">{t('cat.fTileColor', lang)}</label>
              <div className="flex gap-1.5">
                {PRODUCT_TILE_COLORS.map((tc) => (
                  <button
                    key={tc.code}
                    type="button"
                    title={coreLabel(tc.label, lang)}
                    onClick={() => setProdTileColor(tc.code)}
                    style={{ backgroundColor: tc.hex }}
                    className={`h-6 w-6 rounded-full border-2 ${
                      prodTileColor === tc.code ? 'border-white ring-2 ring-slate-900' : 'border-transparent'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* 다중 사진 갤러리 & 업로드 */}
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold">{t('cat.galleryTitle', lang, { n: prodImages.length })}</span>
              <label className="px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer">
                {t('cat.uploadPhoto', lang)}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const up = await adminApi.uploadImageFile(f);
                    setProdImages((prev) => [{ url: up.url, show: true, credit: '', title: f.name }, ...prev]);
                    onToast(t('cat.toastPhotoAdded', lang));
                  }}
                />
              </label>
            </div>
            {prodImages.length > 0 && (
              <div className="flex flex-wrap gap-3">
                {prodImages.map((im, idx) => (
                  <div key={im.url + idx} className="w-28 rounded-xl bg-white border border-slate-200 p-1.5 space-y-1 text-[10px]">
                    <img src={resolveMediaUrl(im.url) ?? ''} alt="" className="h-20 w-full rounded-lg object-cover" />
                    <div className="flex items-center justify-between">
                      <label className="inline-flex items-center gap-1 font-bold">
                        <input
                          type="checkbox"
                          checked={im.show}
                          onChange={(e) =>
                            setProdImages((prev) => prev.map((x, i) => (i === idx ? { ...x, show: e.target.checked } : x)))
                          }
                        />
                        {t('cat.show', lang)}
                      </label>
                      <button
                        type="button"
                        onClick={() => setProdImages((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-rose-600 font-bold"
                      >
                        {t('cat.delete', lang)}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 12종 상품 라벨(배지) & 노출 채널 & 연결 옵션그룹 */}
          <div className="space-y-3 text-xs">
            <div>
              <span className="block font-extrabold text-slate-700 mb-1.5">{t('cat.fLabels', lang)}</span>
              <div className="flex flex-wrap gap-2">
                {DEFAULT_PRODUCT_LABELS.map((lb) => {
                  const checked = prodLabels.includes(lb.code);
                  return (
                    <label
                      key={lb.code}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border cursor-pointer font-bold ${
                        checked ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="hidden"
                        checked={checked}
                        onChange={(e) =>
                          setProdLabels((prev) =>
                            e.target.checked ? [...prev, lb.code] : prev.filter((x) => x !== lb.code),
                          )
                        }
                      />
                      <span style={{ backgroundColor: lb.color }} className="h-2.5 w-2.5 rounded-full" />
                      {resolveProductLabel(lb.code, lang).text} ({lb.code})
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1">
              <div className="flex items-center gap-3">
                <span className="font-extrabold text-slate-700">{t('cat.fChannels', lang)}</span>
                {(['POS', 'TABLE_ORDER', 'DELIVERY'] as const).map((ch) => (
                  <label key={ch} className="inline-flex items-center gap-1.5 font-bold">
                    <input
                      type="checkbox"
                      checked={prodChannels.includes(ch)}
                      onChange={(e) =>
                        setProdChannels((prev) => (e.target.checked ? [...prev, ch] : prev.filter((x) => x !== ch)))
                      }
                    />
                    {ch === 'POS' ? t('cat.chPos', lang) : ch === 'TABLE_ORDER' ? t('cat.chTable', lang) : t('cat.chDelivery', lang)}
                  </label>
                ))}
              </div>
            </div>

            <div>
              <span className="block font-extrabold text-slate-700 mb-1.5">{t('cat.fOptGroups', lang)}</span>
              <div className="flex flex-wrap gap-2.5">
                {boot.optionGroups.map((g) => {
                  const checked = prodOptIds.includes(g.groupId);
                  return (
                    <label
                      key={g.groupId}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border cursor-pointer font-bold ${
                        checked ? 'bg-emerald-50 border-emerald-500 text-emerald-900' : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setProdOptIds((prev) =>
                            e.target.checked ? [...prev, g.groupId] : prev.filter((x) => x !== g.groupId),
                          )
                        }
                      />
                      {pickLocalizedName(g.name, g.nameI18nJson, lang)}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void runExclusive(saveLock.current, handleSaveProduct, onToast, setSaving)}
              className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-extrabold shadow disabled:opacity-50"
            >
              {editingProdId ? t('cat.saveProduct', lang) : t('cat.addProduct', lang)}
            </button>
          </div>
        </div>
      )}

      {/* 탭 3: 상품 분류 13종 */}
      {subTab === 'CATEGORIES' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
          <h3 className="text-base font-extrabold">{t('cat.catTitle', lang)}</h3>
          <div className="grid grid-cols-3 gap-3">
            {boot.categories.map((c) => (
              <div key={c.categoryId} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                <div>
                  <span className="font-mono text-slate-400 mr-2">{c.code}</span>
                  <span className="font-extrabold text-sm">{pickLocalizedName(c.name, c.nameI18nJson, lang)}</span>
                  <span className="ml-2 text-slate-500">
                    ({t('cat.nItems', lang, { n: boot.products.filter((p) => p.categoryId === c.categoryId).length })})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await adminApi.deleteCategory(c.categoryId);
                    onChanged();
                  }}
                  className="text-rose-500 font-bold"
                >
                  {t('cat.delete', lang)}
                </button>
              </div>
            ))}
          </div>

          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="text-xs font-extrabold">{t('cat.newCat', lang)}</div>
            <div className="grid grid-cols-7 gap-2">
              <input
                type="text"
                value={newCatCode}
                onChange={(e) => setNewCatCode(e.target.value)}
                placeholder={t('cat.catCodePh', lang)}
                className="rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
              />
              <input
                type="text"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder={t('cat.catNamePh', lang)}
                className="rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs font-bold"
              />
              {UI_LANG_CODES.map((code) => (
                <input
                  key={code}
                  type="text"
                  value={newCatI18n[code] ?? ''}
                  onChange={(e) => setNewCatI18n((m) => ({ ...m, [code]: e.target.value }))}
                  placeholder={t('cat.catTransPh', lang, { code: code.toUpperCase() })}
                  className="rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              ))}
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void runExclusive(saveLock.current, handleSaveCategory, onToast, setSaving)}
              className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold disabled:opacity-50"
            >
              {t('cat.saveCat', lang)}
            </button>
          </div>
        </div>
      )}

      {/* 탭 4: 옵션 그룹 10종 & 옵션 품절 */}
      {subTab === 'OPTIONS' && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <h3 className="text-base font-extrabold">{t('cat.optTitle', lang, { n: boot.optionGroups.length })}</h3>
            <div className="grid grid-cols-2 gap-4">
              {boot.optionGroups.map((g) => {
                const items = (JSON.parse(g.itemsJson || '[]') as OptionItemDto[]) ?? [];
                return (
                  <div key={g.groupId} className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-extrabold text-sm">{pickLocalizedName(g.name, g.nameI18nJson, lang)}</span>
                        <span className="ml-2 text-slate-500">
                          ({g.requiredYn ? t('cat.required', lang) : t('cat.optional', lang)} · {t('cat.optRange', lang, { min: g.minSelect, max: g.maxSelect })})
                        </span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <button type="button" onClick={() => startEditOptionGroup(g)} className="text-indigo-600 font-bold">
                          {t('cat.optEdit', lang)}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            // 이 그룹을 쓰는 상품이 있으면 몇 개인지 알리고 묻는다
                            const used = boot.products.filter((p) => {
                              try {
                                return (JSON.parse(p.optionGroupIdsJson || '[]') as string[]).includes(g.groupId);
                              } catch {
                                return false;
                              }
                            }).length;
                            if (!window.confirm(t('cat.optDeleteConfirm', lang, { name: g.name, n: used }))) return;
                            await adminApi.deleteOptionGroup(g.groupId);
                            if (editOptId === g.groupId) resetOptForm();
                            onChanged();
                          }}
                          className="text-rose-500 font-bold"
                        >
                          {t('cat.groupDelete', lang)}
                        </button>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {items.map((it) => (
                        <button
                          key={it.itemId}
                          type="button"
                          onClick={async () => {
                            await adminApi.toggleOptionItemSoldOut(g.groupId, it.itemId, !it.soldOutYn);
                            onChanged();
                            onToast(t('cat.toastOptItem', lang, { name: it.name, state: !it.soldOutYn ? t('cat.optSold', lang) : t('cat.optResume', lang) }));
                          }}
                          className={`px-2.5 py-1 rounded-lg border font-semibold ${
                            it.soldOutYn
                              ? 'bg-rose-600 text-white border-rose-600 line-through'
                              : 'bg-white border-slate-200 text-slate-700'
                          }`}
                        >
                          {pickLocalizedName(it.name, it.nameI18n, lang)} (+{it.extraPrice.toLocaleString()})
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-extrabold">
                {editOptId ? t('cat.optEditing', lang, { name: editOptOrig?.name ?? '' }) : t('cat.newOptGroup', lang)}
              </h4>
              {editOptId && (
                <button type="button" onClick={resetOptForm} className="text-xs font-bold text-slate-500">
                  {t('cat.optCancelEdit', lang)}
                </button>
              )}
            </div>
            <div className="grid grid-cols-12 gap-2 items-center text-xs">
              <input
                type="text"
                value={optGroupName}
                onChange={(e) => setOptGroupName(e.target.value)}
                placeholder={t('cat.optGroupPh', lang)}
                className="col-span-4 rounded-xl border border-slate-300 px-3 py-2 font-bold"
              />
              <label className="col-span-2 inline-flex items-center gap-1 font-bold">
                <input type="checkbox" checked={optRequired} onChange={(e) => setOptRequired(e.target.checked)} /> {t('cat.required', lang)}
              </label>
              <label className="col-span-2 inline-flex items-center gap-1 font-bold">
                <input type="checkbox" checked={optMulti} onChange={(e) => setOptMulti(e.target.checked)} /> {t('cat.multi', lang)}
              </label>
              <label className="col-span-2 inline-flex items-center gap-1 text-slate-600">
                <span>{t('cat.minSel', lang)}</span>
                <input type="number" min={0} value={optMin} onChange={(e) => setOptMin(e.target.value)} className="w-14 rounded-xl border border-slate-300 px-2 py-2" />
              </label>
              <label className="col-span-2 inline-flex items-center gap-1 text-slate-600">
                <span>{t('cat.maxSel', lang)}</span>
                <input type="number" min={1} value={optMax} disabled={!optMulti} onChange={(e) => setOptMax(e.target.value)} className="w-14 rounded-xl border border-slate-300 px-2 py-2 disabled:bg-slate-100" />
              </label>
            </div>
            <div className="space-y-1.5">
              {optRows.map((r, idx) => (
                <div key={r.key} className="grid grid-cols-12 gap-2 items-center text-xs">
                  <input
                    type="text"
                    value={r.name}
                    onChange={(e) => setOptRows((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))}
                    placeholder={t('cat.optItemName', lang)}
                    className="col-span-6 rounded-xl border border-slate-300 px-3 py-2"
                  />
                  <input
                    type="text"
                    inputMode="numeric"
                    value={r.price}
                    onChange={(e) => setOptRows((prev) => prev.map((x, i) => (i === idx ? { ...x, price: e.target.value } : x)))}
                    placeholder={t('cat.optItemPrice', lang)}
                    className="col-span-3 rounded-xl border border-slate-300 px-3 py-2 font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => setOptRows((prev) => prev.filter((_, i) => i !== idx))}
                    className="col-span-1 text-rose-500 font-bold"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setOptRows((prev) => [...prev, { key: `new-${Date.now()}`, itemId: '', name: '', price: '0' }])}
                className="px-3 py-1.5 rounded-xl bg-slate-100 text-xs font-bold text-slate-700"
              >
                {t('cat.optAddItem', lang)}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void runExclusive(saveLock.current, handleSaveOptionGroup, onToast, setSaving)}
                className="px-5 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold disabled:opacity-50"
              >
                {t('cat.save', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 탭 5: 품절 통합관리 및 일괄 해제 */}
      {subTab === 'SOLDOUT' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-extrabold">{t('cat.soTitle', lang, { n: soldOutProducts.length })}</h3>
              <p className="text-xs text-slate-500">{t('cat.soDesc', lang)}</p>
            </div>
            <button
              type="button"
              onClick={async () => {
                await adminApi.clearAllSoldOut();
                onChanged();
                onToast(t('cat.toastClearSo', lang));
              }}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
            >
              {t('cat.clearSoBtn', lang)}
            </button>
          </div>

          {soldOutProducts.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-400">{t('cat.noSo', lang)}</div>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {soldOutProducts.map((p) => {
                let infoText = '';
                try {
                  const inf = p.soldOutInfoJson ? (JSON.parse(p.soldOutInfoJson) as { at?: string; byName?: string; source?: string }) : null;
                  if (inf) infoText = `${inf.source ?? 'WEB'} · ${inf.byName ?? ''} · ${(inf.at ?? '').slice(11, 16)}`;
                } catch {
                  infoText = '';
                }
                return (
                  <div key={p.productId} className="p-3.5 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-extrabold text-sm text-rose-700">{p.name}</span>
                      {infoText && <span className="ml-3 text-slate-400">{t('cat.soInfo', lang, { info: infoText })}</span>}
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await adminApi.toggleSoldOut(p.productId, false);
                        onChanged();
                      }}
                      className="px-3.5 py-1.5 rounded-xl bg-emerald-600 text-white font-bold"
                    >
                      {t('cat.resume', lang)}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 탭 6: 계산대 빠른 할인 프리셋 */}
      {subTab === 'DISCOUNTS' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div>
            <h3 className="text-base font-extrabold">{t('cat.dcTitle', lang)}</h3>
            <p className="text-xs text-slate-500">{t('cat.dcDesc', lang)}</p>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {discountPresets.map((d) => (
              <div key={d.id} className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
                <div>
                  <div className="font-extrabold text-sm">{d.name}</div>
                  <div className="text-emerald-700 font-bold mt-0.5">
                    {d.type === 'PERCENT' ? t('cat.dcPct', lang, { n: (d.value / 100).toFixed(0) }) : t('cat.dcAmt', lang, { amt: `${profile.currencySymbol} ${d.value.toLocaleString()}` })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const next = discountPresets.filter((x) => x.id !== d.id);
                    await adminApi.patchSettings({ discountPresetsJson: JSON.stringify(next) });
                    onChanged();
                  }}
                  className="text-rose-500 font-bold"
                >
                  {t('cat.delete', lang)}
                </button>
              </div>
            ))}
          </div>

          <div className="flex gap-2 max-w-2xl pt-2">
            <input
              type="text"
              value={dscName}
              onChange={(e) => setDscName(e.target.value)}
              placeholder={t('cat.dcNamePh', lang)}
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
            />
            <select
              value={dscType}
              onChange={(e) => setDscType(e.target.value as 'PERCENT' | 'AMOUNT')}
              className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
            >
              <option value="PERCENT">{t('cat.dcTypePct', lang)}</option>
              <option value="AMOUNT">{t('cat.dcTypeAmt', lang, { cur: profile.currency })}</option>
            </select>
            <input
              type="number"
              value={dscValue}
              onChange={(e) => setDscValue(e.target.value)}
              className="w-28 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
            />
            <button
              type="button"
              onClick={async () => {
                if (!dscName.trim()) return;
                const rawVal = Math.max(1, Number(dscValue) || 0);
                const next = [
                  ...discountPresets,
                  {
                    id: `DSC-${Date.now()}`,
                    name: dscName.trim(),
                    type: dscType,
                    value: dscType === 'PERCENT' ? Math.min(100, rawVal) * 100 : Math.trunc(rawVal),
                    requireAdminPin: false,
                  },
                ];
                await adminApi.patchSettings({ discountPresetsJson: JSON.stringify(next) });
                setDscName('');
                onChanged();
                onToast(t('cat.toastDcAdded', lang));
              }}
              className="px-5 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold"
            >
              {t('cat.addPreset', lang)}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 3. 테이블 배치(바둑판 격자 스냅 · 빈 복도 · 구조물) · 가로/세로 레이아웃 · 테이블 결제 설정 (전용 모듈 재수출)
// ============================================================================
export { TablesSection } from './TableFloorAndOrderConfig';
