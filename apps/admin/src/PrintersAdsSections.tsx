import { useState } from 'react';
import {
  AD_BG_PALETTE,
  coreLabel,
  DEFAULT_PRINT_TEMPLATES,
  PRINT_TEMPLATE_CODES,
  UI_LANG_CODES,
  UI_LANG_META,
  pickLocalizedName,
  renderTemplateSamplePreview,
  tableDisplayName,
  type MenuPromoBanner,
  type PrintTemplateKind,
  type ScreenAdSlide,
  type StoreAdsConfig,
  type UiLang,
} from '@poscraft-lite/core';
import {
  adminApi,
  resolveMediaUrl,
  type AdminBootstrapPayload,
  type KitchenStationDto,
  type PrinterDto,
} from './api';
import { t } from './i18n';

// ============================================================================
// 1. 영수증 · 프린터 · 주방 스테이션 3종(HOT/GRILL/COLD) · 양식 4종 설정 (원본 POS 참조)
// ============================================================================
export function PrintersAndStationsSection({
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
  const [subTab, setSubTab] = useState<'PRINTERS' | 'STATIONS' | 'TEMPLATES'>('STATIONS');

  // --- 탭 A: 프린터 폼 ---
  const [editPrtId, setEditPrtId] = useState<string | undefined>(undefined);
  const [prtName, setPrtName] = useState('');
  const [prtKind, setPrtKind] = useState<PrinterDto['kind']>('RECEIPT');
  const [prtConn, setPrtConn] = useState<PrinterDto['connType']>('LAN');
  const [prtAddr, setPrtAddr] = useState('192.168.0.50');
  const [prtPort, setPrtPort] = useState('9100');
  const [prtWidth, setPrtWidth] = useState<58 | 80>(80);
  const [prtCopies, setPrtCopies] = useState('1');
  const [prtFlip, setPrtFlip] = useState(false);
  const [prtLang, setPrtLang] = useState<'ESCPOS' | 'ZPL'>('ESCPOS');
  const [prtDrawer, setPrtDrawer] = useState(true);
  const [footerText, setFooterText] = useState(boot.settings.receiptFooterText || '');

  // --- 탭 B: 주방 스테이션 3종 (HOT / GRILL / COLD) & 상품 매핑 ---
  const [selectedStationCode, setSelectedStationCode] = useState<string>(boot.stations[0]?.stationCode ?? 'HOT');
  const [stCodeInput, setStCodeInput] = useState('HOT');
  const [stNameInput, setStNameInput] = useState(boot.stations[0]?.name ?? t('prn.defaultStation', lang));
  const [stOutputType, setStOutputType] = useState<'KDS' | 'PRINTER' | 'BOTH'>(boot.stations[0]?.outputType ?? 'BOTH');
  const [stPrinterId, setStPrinterId] = useState<string>(boot.stations[0]?.printerId ?? '');
  const [stFallbackId, setStFallbackId] = useState<string>(boot.stations[0]?.fallbackPrinterId ?? '');
  const [stWarnMin, setStWarnMin] = useState(String(boot.stations[0]?.warnMin ?? 8));
  const [stLateMin, setStLateMin] = useState(String(boot.stations[0]?.lateMin ?? 12));
  const [stCookYn, setStCookYn] = useState<boolean>(boot.stations[0]?.cookYn ?? true);
  const [stIsDefault, setStIsDefault] = useState<boolean>(boot.stations[0]?.isDefault ?? true);
  const [mapCatFilter, setMapCatFilter] = useState<string>('ALL');
  const [checkedProdIds, setCheckedProdIds] = useState<string[]>(() =>
    boot.products.filter((p) => p.stationCode === (boot.stations[0]?.stationCode ?? 'HOT')).map((p) => p.productId),
  );

  const memoList: string[] = (() => {
    try {
      return JSON.parse(boot.settings.memoPresetsJson || '[]') as string[];
    } catch {
      return [];
    }
  })();
  const [memoInput, setMemoInput] = useState(memoList.join(', '));

  // --- 탭 C: 출력물 양식 4종 에디터 ---
  const [tplKind, setTplKind] = useState<PrintTemplateKind>('RECEIPT');
  const activeTpl =
    boot.printTemplates.find((t) => t.kind === tplKind && t.activeYn) ??
    boot.printTemplates.find((t) => t.kind === tplKind);
  const [tplName, setTplName] = useState(activeTpl?.name ?? DEFAULT_PRINT_TEMPLATES.RECEIPT.name);
  const [tplPaperWidth, setTplPaperWidth] = useState<58 | 80>((activeTpl?.paperWidth as 58 | 80 | undefined) ?? 80);
  const [tplCodeText, setTplCodeText] = useState(activeTpl?.codeText ?? DEFAULT_PRINT_TEMPLATES.RECEIPT.codeText);
  const [previewCountry, setPreviewCountry] = useState<'KR' | 'ID'>(boot.settings.country === 'ID' ? 'ID' : 'KR');

  const selectStationToEdit = (st: KitchenStationDto) => {
    setSelectedStationCode(st.stationCode);
    setStCodeInput(st.stationCode);
    setStNameInput(st.name);
    setStOutputType(st.outputType);
    setStPrinterId(st.printerId ?? '');
    setStFallbackId(st.fallbackPrinterId ?? '');
    setStWarnMin(String(st.warnMin));
    setStLateMin(String(st.lateMin));
    setStCookYn(st.cookYn);
    setStIsDefault(st.isDefault);
    // 이 스테이션에 소속된 상품을 체크해 둔다 — 지금 어디에 속했는지 바로 보이게
    setCheckedProdIds(boot.products.filter((p) => p.stationCode === st.stationCode).map((p) => p.productId));
  };

  const switchTemplateKind = (nextKind: PrintTemplateKind) => {
    setTplKind(nextKind);
    const found =
      boot.printTemplates.find((t) => t.kind === nextKind && t.activeYn) ??
      boot.printTemplates.find((t) => t.kind === nextKind);
    setTplName(found?.name ?? DEFAULT_PRINT_TEMPLATES[nextKind].name);
    setTplPaperWidth((found?.paperWidth as 58 | 80 | undefined) ?? 80);
    setTplCodeText(found?.codeText ?? DEFAULT_PRINT_TEMPLATES[nextKind].codeText);
  };

  const handleSavePrinter = async () => {
    if (!prtName.trim()) return;
    await adminApi.savePrinter({
      printerId: editPrtId,
      name: prtName.trim(),
      kind: prtKind,
      connType: prtConn,
      address: prtAddr.trim(),
      port: Number(prtPort) || 9100,
      paperWidth: prtWidth,
      copies: Number(prtCopies) || 1,
      flip: prtFlip,
      commandLang: prtLang,
      openDrawerYn: prtDrawer,
    });
    setEditPrtId(undefined);
    setPrtName('');
    onChanged();
    onToast(t('prn.toastPrinterSaved', lang));
  };

  const handleSaveStation = async () => {
    if (!stCodeInput.trim() || !stNameInput.trim()) return;
    await adminApi.saveStation({
      stationCode: stCodeInput.trim().toUpperCase(),
      name: stNameInput.trim(),
      outputType: stOutputType,
      printerId: stPrinterId || null,
      fallbackPrinterId: stFallbackId || null,
      warnMin: Number(stWarnMin) || 8,
      lateMin: Number(stLateMin) || 12,
      cookYn: stCookYn,
      isDefault: stIsDefault,
    });
    onChanged();
    onToast(t('prn.toastStationSaved', lang, { code: stCodeInput.toUpperCase() }));
  };

  const handleAssignProductsToStation = async () => {
    if (checkedProdIds.length === 0) {
      onToast(t('prn.toastNeedProducts', lang));
      return;
    }
    await adminApi.assignStationProducts(selectedStationCode, checkedProdIds);
    // 지정한 상품은 이제 이 스테이션 소속이라 체크를 그대로 둔다
    onChanged();
    onToast(t('prn.toastAssigned', lang, { n: checkedProdIds.length, code: selectedStationCode }));
  };

  const handleSaveMemos = async () => {
    const arr = memoInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await adminApi.patchSettings({ memoPresetsJson: JSON.stringify(arr) });
    onChanged();
    onToast(t('prn.toastMemoSaved', lang));
  };

  const handleSaveTemplate = async () => {
    await adminApi.savePrintTemplate({
      templateId: activeTpl?.templateId,
      kind: tplKind,
      name: tplName.trim() || DEFAULT_PRINT_TEMPLATES[tplKind].name,
      paperWidth: tplPaperWidth,
      codeText: tplCodeText,
      activeYn: true,
    });
    onChanged();
    onToast(t('prn.toastTplSaved', lang, { name: tplName }));
  };

  const sampleRendered = renderTemplateSamplePreview({
    codeText: tplCodeText,
    paperWidth: tplPaperWidth,
    country: previewCountry,
    storeName: boot.settings.storeName,
    bizNo: boot.settings.bizNo,
    phone: boot.settings.phone,
    address: boot.settings.address,
    footerText,
  });

  return (
    <div className="space-y-6">
      {/* 상단 서브탭 */}
      <div className="flex flex-wrap gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-2xs">
        {(
          [
            ['STATIONS', t('prn.tabStations', lang, { n: boot.stations.length })],
            ['PRINTERS', t('prn.tabPrinters', lang, { n: boot.printers.length })],
            ['TEMPLATES', t('prn.tabTemplates', lang)],
          ] as const
        ).map(([id, title]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`px-4 py-2.5 rounded-xl text-xs font-extrabold transition ${
              subTab === id ? 'bg-slate-900 text-white shadow' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {title}
          </button>
        ))}
      </div>

      {/* 탭 1: 주방 스테이션 3종 (HOT / GRILL / COLD) & 상품 매핑 */}
      {subTab === 'STATIONS' && (
        <div className="space-y-6">
          <div className="grid grid-cols-3 gap-4">
            {boot.stations.map((st) => {
              const count = boot.products.filter((p) => p.stationCode === st.stationCode).length;
              const isSel = selectedStationCode === st.stationCode;
              return (
                <div
                  key={st.stationCode}
                  onClick={() => selectStationToEdit(st)}
                  className={`cursor-pointer rounded-2xl border-2 p-5 transition space-y-2 ${
                    isSel ? 'bg-emerald-50/70 border-emerald-500 shadow-sm' : 'bg-white border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="px-2.5 py-0.5 rounded-lg bg-slate-900 text-white font-mono text-xs font-extrabold">
                        {st.stationCode}
                      </span>
                      <span className="font-extrabold text-sm">{st.name}</span>
                    </div>
                    {st.isDefault && (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-600 text-white font-bold">{t('prn.badgeDefault', lang)}</span>
                    )}
                  </div>
                  <div className="text-xs text-slate-600 flex flex-wrap gap-2">
                    <span className="px-2 py-0.5 rounded bg-slate-100 font-semibold">{t('prn.outputLine', lang, { type: st.outputType })}</span>
                    <span className="px-2 py-0.5 rounded bg-slate-100 font-semibold">
                      {st.cookYn ? t('prn.cookStation', lang) : t('prn.nonCookStation', lang)}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold">
                      {t('prn.warnLate', lang, { w: st.warnMin, l: st.lateMin })}
                    </span>
                  </div>
                  <div className="text-xs font-bold text-emerald-700 pt-1">{t('prn.linkedMenu', lang, { n: count })}</div>
                </div>
              );
            })}
          </div>

          {/* 선택된 스테이션 세부 설정 편집 */}
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold">{t('prn.stEditTitle', lang)}</h3>
              <button
                type="button"
                onClick={() => {
                  setStCodeInput('');
                  setStNameInput('');
                  setStIsDefault(false);
                }}
                className="text-xs font-bold text-indigo-600 underline"
              >
                {t('prn.stAddMode', lang)}
              </button>
            </div>

            <div className="grid grid-cols-6 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('prn.stCode', lang)}</label>
                <input
                  type="text"
                  value={stCodeInput}
                  onChange={(e) => setStCodeInput(e.target.value.toUpperCase())}
                  placeholder="HOT / GRILL / COLD"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('prn.stName', lang)}</label>
                <input
                  type="text"
                  value={stNameInput}
                  onChange={(e) => setStNameInput(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('prn.stOutput', lang)}</label>
                <select
                  value={stOutputType}
                  onChange={(e) => setStOutputType(e.target.value as 'KDS' | 'PRINTER' | 'BOTH')}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
                >
                  <option value="BOTH">{t('prn.outBoth', lang)}</option>
                  <option value="KDS">{t('prn.outKds', lang)}</option>
                  <option value="PRINTER">{t('prn.outPrinter', lang)}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('prn.stPrinter', lang)}</label>
                <select
                  value={stPrinterId}
                  onChange={(e) => setStPrinterId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">{t('prn.notAssigned', lang)}</option>
                  {boot.printers.map((p) => (
                    <option key={p.printerId} value={p.printerId}>
                      {p.name} ({p.connType})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('prn.stFallback', lang)}</label>
                <select
                  value={stFallbackId}
                  onChange={(e) => setStFallbackId(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">{t('prn.notUsed', lang)}</option>
                  {boot.printers.map((p) => (
                    <option key={p.printerId} value={p.printerId}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('prn.stAlert', lang)}</label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    value={stWarnMin}
                    onChange={(e) => setStWarnMin(e.target.value)}
                    className="w-1/2 rounded-xl border border-slate-300 px-2.5 py-2 text-xs font-bold"
                  />
                  <input
                    type="number"
                    value={stLateMin}
                    onChange={(e) => setStLateMin(e.target.value)}
                    className="w-1/2 rounded-xl border border-slate-300 px-2.5 py-2 text-xs font-bold"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between pt-2">
              <div className="flex items-center gap-5 text-xs font-bold">
                <label className="inline-flex items-center gap-2">
                  <input type="checkbox" checked={stCookYn} onChange={(e) => setStCookYn(e.target.checked)} />
                  {t('prn.cookNeeded', lang)}
                </label>
                <label className="inline-flex items-center gap-2">
                  <input type="checkbox" checked={stIsDefault} onChange={(e) => setStIsDefault(e.target.checked)} />
                  {t('prn.setDefault', lang)}
                </label>
              </div>

              <div className="flex gap-2">
                {stCodeInput && stCodeInput !== 'HOT' && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await adminApi.deleteStation(stCodeInput);
                        onChanged();
                        onToast(t('prn.toastStDeleted', lang, { code: stCodeInput }));
                      } catch (e) {
                        onToast((e as Error).message);
                      }
                    }}
                    className="px-4 py-2 rounded-xl border border-rose-300 text-rose-600 text-xs font-bold"
                  >
                    {t('prn.stDelete', lang)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSaveStation()}
                  className="px-5 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold"
                >
                  {t('prn.stSave', lang)}
                </button>
              </div>
            </div>
          </div>

          {/* 상품 <-> 스테이션 일괄 매핑 */}
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-extrabold">
                  {t('prn.mapTitle', lang, { code: selectedStationCode })}
                </h3>
                <p className="text-xs text-slate-500">
                  {t('prn.mapDesc', lang)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleAssignProductsToStation()}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
              >
                {t('prn.assignBtn', lang, { n: checkedProdIds.length, code: selectedStationCode })}
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setMapCatFilter('ALL')}
                className={`px-3 py-1 rounded-lg text-xs font-bold ${
                  mapCatFilter === 'ALL' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                }`}
              >
                {t('prn.allCategories', lang, { n: boot.products.length })}
              </button>
              {boot.categories.map((c) => (
                <button
                  key={c.categoryId}
                  type="button"
                  onClick={() => setMapCatFilter(c.categoryId)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold ${
                    mapCatFilter === c.categoryId ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {pickLocalizedName(c.name, c.nameI18nJson, lang)}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-4 gap-2 max-h-72 overflow-y-auto p-1">
              {boot.products
                .filter((p) => mapCatFilter === 'ALL' || p.categoryId === mapCatFilter)
                .map((p) => {
                  const checked = checkedProdIds.includes(p.productId);
                  return (
                    <label
                      key={p.productId}
                      className={`p-2.5 rounded-xl border text-xs flex items-center justify-between cursor-pointer ${
                        checked
                          ? 'bg-emerald-50 border-emerald-400 font-bold'
                          : p.stationCode === selectedStationCode
                            ? 'bg-slate-50 border-slate-300'
                            : 'bg-white border-slate-200'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2 truncate pr-1">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setCheckedProdIds((prev) =>
                              e.target.checked ? [...prev, p.productId] : prev.filter((x) => x !== p.productId),
                            )
                          }
                        />
                        <span className="truncate">{pickLocalizedName(p.name, p.nameI18nJson, lang)}</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-extrabold shrink-0 ${
                          p.stationCode === 'HOT'
                            ? 'bg-rose-100 text-rose-700'
                            : p.stationCode === 'GRILL'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {p.stationCode}
                      </span>
                    </label>
                  );
                })}
            </div>

            {/* 주방 메모 프리셋 */}
            <div className="pt-3 border-t border-slate-100 flex items-center gap-3">
              <span className="text-xs font-bold text-slate-600 shrink-0">{t('prn.memoLabel', lang)}</span>
              <input
                type="text"
                value={memoInput}
                onChange={(e) => setMemoInput(e.target.value)}
                placeholder={t('prn.memoPh', lang)}
                className="flex-1 rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => void handleSaveMemos()}
                className="px-4 py-1.5 rounded-xl bg-slate-800 text-white text-xs font-bold"
              >
                {t('prn.memoSave', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 탭 2: 프린터 장비 등록·수정 */}
      {subTab === 'PRINTERS' && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <h3 className="text-base font-extrabold">{editPrtId ? t('prn.prEditTitle', lang) : t('prn.prNewTitle', lang)}</h3>
            <div className="grid grid-cols-5 gap-3">
              <input
                type="text"
                value={prtName}
                onChange={(e) => setPrtName(e.target.value)}
                placeholder={t('prn.prNamePh', lang)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              />
              <select
                value={prtKind}
                onChange={(e) => setPrtKind(e.target.value as PrinterDto['kind'])}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                <option value="RECEIPT">{t('prn.kindReceipt', lang)}</option>
                <option value="KITCHEN">{t('prn.kindKitchen', lang)}</option>
                <option value="LABEL">{t('prn.kindLabel', lang)}</option>
              </select>
              <select
                value={prtConn}
                onChange={(e) => setPrtConn(e.target.value as PrinterDto['connType'])}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="LAN">{t('prn.connLan', lang)}</option>
                <option value="USB">{t('prn.connUsb', lang)}</option>
                <option value="SIMULATED">{t('prn.connSim', lang)}</option>
              </select>
              {prtConn === 'SIMULATED' ? (
                <span className="rounded-xl border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-500">{t('prn.simNoAddress', lang)}</span>
              ) : (
                <input
                  type="text"
                  value={prtAddr}
                  onChange={(e) => setPrtAddr(e.target.value)}
                  placeholder={prtConn === 'LAN' ? t('prn.addrPhLan', lang) : t('prn.addrPhOther', lang)}
                  className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              )}
              <div className="flex gap-1.5">
                {prtConn === 'LAN' && (
                  <input
                    type="number"
                    value={prtPort}
                    onChange={(e) => setPrtPort(e.target.value)}
                    placeholder="9100"
                    className="w-20 rounded-xl border border-slate-300 px-2.5 py-2 text-xs font-mono"
                  />
                )}
                <select
                  value={prtWidth}
                  onChange={(e) => setPrtWidth(Number(e.target.value) as 58 | 80)}
                  className="flex-1 rounded-xl border border-slate-300 px-2 py-2 text-xs font-bold"
                >
                  <option value={80}>80mm</option>
                  <option value={58}>58mm</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between pt-1">
              <div className="flex items-center gap-4 text-xs font-semibold">
                <label className="inline-flex items-center gap-1.5">
                  {t('prn.copies', lang)}
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={prtCopies}
                    onChange={(e) => setPrtCopies(e.target.value)}
                    className="w-14 rounded-lg border border-slate-300 px-2 py-1"
                  />
                </label>
                <label className="inline-flex items-center gap-1.5">
                  {t('prn.cmd', lang)}
                  <select
                    value={prtLang}
                    onChange={(e) => setPrtLang(e.target.value as 'ESCPOS' | 'ZPL')}
                    className="rounded-lg border border-slate-300 px-2 py-1"
                  >
                    <option value="ESCPOS">{t('prn.escpos', lang)}</option>
                    <option value="ZPL">{t('prn.zpl', lang)}</option>
                  </select>
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={prtDrawer} onChange={(e) => setPrtDrawer(e.target.checked)} />
                  {t('prn.drawer', lang)}
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={prtFlip} onChange={(e) => setPrtFlip(e.target.checked)} />
                  {t('prn.flip', lang)}
                </label>
              </div>
              <button
                type="button"
                onClick={() => void handleSavePrinter()}
                className="px-5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold"
              >
                {editPrtId ? t('prn.saveBtn', lang) : t('prn.addBtn', lang)}
              </button>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
            <h3 className="text-base font-extrabold">{t('prn.listTitle', lang, { n: boot.printers.length })}</h3>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {boot.printers.map((p) => (
                <div key={p.printerId} className="p-3.5 flex items-center justify-between text-xs">
                  <div className="space-x-2">
                    <span className="px-2 py-0.5 rounded bg-slate-900 text-white font-bold">{p.kind}</span>
                    <span className="font-extrabold text-sm">{p.name}</span>
                    <span className="text-slate-500 font-mono">
                      {p.connType === 'LAN' ? `${p.connType} · ${p.address}:${p.port}` : p.connType === 'USB' ? `${p.connType} · ${p.address || '-'}` : p.connType} · {p.paperWidth}mm ·{' '}
                      {t('prn.copiesUnit', lang, { n: p.copies })}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await adminApi.testPrinter(p.printerId);
                          if (res.ok) {
                            onToast(t('prn.toastPrintOk', lang, { name: p.name, mode: res.mode, bytes: res.bytesSent, ms: res.durationMs }));
                          } else {
                            onToast(`⚠️ [${p.name}] ${res.error ?? t('prn.noResponse', lang)}`);
                          }
                        } catch (e) {
                          onToast(`⚠️ ${(e as Error).message}`);
                        }
                      }}
                      className="px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-300 text-emerald-800 font-extrabold"
                    >
                      {t('prn.testPrint', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditPrtId(p.printerId);
                        setPrtName(p.name);
                        setPrtKind(p.kind);
                        setPrtConn(p.connType);
                        setPrtAddr(p.address);
                        setPrtPort(String(p.port));
                        setPrtWidth(p.paperWidth);
                        setPrtCopies(String(p.copies));
                        setPrtFlip(p.flip);
                        setPrtDrawer(p.openDrawerYn);
                      }}
                      className="px-3 py-1 rounded-lg border border-slate-300 font-bold"
                    >
                      {t('prn.edit', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await adminApi.deletePrinter(p.printerId);
                        onChanged();
                      }}
                      className="px-3 py-1 rounded-lg text-rose-600 font-bold"
                    >
                      {t('prn.delete', lang)}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-3 flex items-center gap-3">
              <span className="text-xs font-bold text-slate-600 shrink-0">{t('prn.footerLabel', lang, { token: '{꼬리말}' /* i18n-ignore 영수증 양식 치환 코드(한글 고정 토큰) */ })}</span>
              <input
                type="text"
                value={footerText}
                onChange={(e) => setFooterText(e.target.value)}
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <button
                type="button"
                onClick={async () => {
                  await adminApi.patchSettings({ receiptFooterText: footerText });
                  onChanged();
                  onToast(t('prn.toastFooterSaved', lang));
                }}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold"
              >
                {t('prn.footerSave', lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 탭 3: 출력물 양식 4종 에디터 */}
      {subTab === 'TEMPLATES' && (
        <div className="grid grid-cols-12 gap-6">
          <div className="col-span-7 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ['RECEIPT', t('prn.tplReceipt', lang)],
                  ['KITCHEN_SLIP', t('prn.tplKitchen', lang)],
                  ['INTERIM_BILL', t('prn.tplInterim', lang)],
                  ['CLOSE_REPORT', t('prn.tplClose', lang)],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => switchTemplateKind(k)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-extrabold ${
                    tplKind === k ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex gap-3">
              <input
                type="text"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              />
              <select
                value={tplPaperWidth}
                onChange={(e) => setTplPaperWidth(Number(e.target.value) as 58 | 80)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                <option value={80}>{t('prn.w80', lang)}</option>
                <option value={58}>{t('prn.w58', lang)}</option>
              </select>
              <button
                type="button"
                onClick={() => setTplCodeText(DEFAULT_PRINT_TEMPLATES[tplKind].codeText)}
                className="px-3 py-2 rounded-xl border border-slate-300 text-xs font-semibold"
              >
                {t('prn.tplReset', lang)}
              </button>
            </div>

            <div>
              <div className="text-xs font-bold text-slate-500 mb-1.5">{t('prn.insertCode', lang)}</div>
              <div className="flex flex-wrap gap-1.5">
                {PRINT_TEMPLATE_CODES.map((c) => (
                  <button
                    key={c.code}
                    type="button"
                    title={coreLabel(c.desc, lang)}
                    onClick={() => setTplCodeText((prev) => `${prev}\n${c.code}`)}
                    className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-emerald-100 text-[11px] font-mono font-bold text-slate-800"
                  >
                    {c.code}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              rows={13}
              value={tplCodeText}
              onChange={(e) => setTplCodeText(e.target.value)}
              className="w-full rounded-xl bg-slate-950 text-emerald-300 font-mono text-xs p-4 leading-relaxed"
            />

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => void handleSaveTemplate()}
                className="px-6 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-extrabold"
              >
                {t('prn.tplSave', lang)}
              </button>
            </div>
          </div>

          <div className="col-span-5 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-extrabold">{t('prn.preview', lang)}</h4>
              <div className="flex gap-1">
                {(['KR', 'ID'] as const).map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setPreviewCountry(c)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                      previewCountry === c ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {c === 'KR' ? t('prn.pvKr', lang) : t('prn.pvId', lang)}
                  </button>
                ))}
              </div>
            </div>
            <pre className="rounded-xl bg-amber-50/60 border border-amber-200 p-4 font-mono text-[11px] text-slate-900 whitespace-pre-wrap leading-5 overflow-x-auto">
              {sampleRendered}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 2. 광고 · 배너 3종 관리 (계산대 고객화면 CDP / 테이블오더 대기화면 / 메뉴 상단 배너)
// ============================================================================
export function AdsAndBannersSection({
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
  const [tab, setTab] = useState<'CDP' | 'TO_IDLE' | 'MENU_BANNER'>('CDP');
  const [cfg, setCfg] = useState<StoreAdsConfig>(() => structuredClone(boot.adsConfig));
  const [previewIdx, setPreviewIdx] = useState(0);

  const handleSaveAll = async () => {
    await adminApi.saveAdsConfig(cfg);
    onChanged();
    onToast(t('ads.toastSaved', lang));
  };

  const addSlide = (target: 'cdpSlides' | 'toIdleSlides') => {
    const next: ScreenAdSlide = {
      id: `SLD-${Date.now()}`,
      type: 'image',
      imageUrl: '/media/010100_1.jpg',
      text: t('ads.slideText', lang),
      caption: t('ads.slideCaption', lang),
      bg: AD_BG_PALETTE[0],
    };
    setCfg((prev) => ({ ...prev, [target]: [...prev[target], next] }));
  };

  const updateSlide = (target: 'cdpSlides' | 'toIdleSlides', idx: number, patch: Partial<ScreenAdSlide>) => {
    setCfg((prev) => ({
      ...prev,
      [target]: prev[target].map((s, i) => (i === idx ? { ...s, ...patch } : s)),
    }));
  };

  const removeSlide = (target: 'cdpSlides' | 'toIdleSlides', idx: number) => {
    setCfg((prev) => ({ ...prev, [target]: prev[target].filter((_, i) => i !== idx) }));
    setPreviewIdx(0);
  };

  const addMenuBanner = () => {
    const next: MenuPromoBanner = {
      id: `BNR-${Date.now()}`,
      kind: 'PAIRING',
      titleI18n: {
        ko: t('ads.bannerTitle', 'ko'),
        id: t('ads.bannerTitle', 'id'),
        en: t('ads.bannerTitle', 'en'),
        zh: t('ads.bannerTitle', 'zh'),
        ja: t('ads.bannerTitle', 'ja'),
      },
      subtitleI18n: {
        ko: t('ads.bannerSub', 'ko'),
        id: t('ads.bannerSub', 'id'),
        en: t('ads.bannerSub', 'en'),
        zh: t('ads.bannerSub', 'zh'),
        ja: t('ads.bannerSub', 'ja'),
      },
      bg: '#9f1239',
      imageUrl: '/media/010300_1.jpg',
      linkedProductIds: boot.products.slice(0, 2).map((p) => p.productId),
      startsOn: null,
      endsOn: null,
    };
    setCfg((prev) => ({ ...prev, menuBanners: [...prev.menuBanners, next] }));
  };

  const activeSlides = tab === 'CDP' ? cfg.cdpSlides : cfg.toIdleSlides;
  const previewSlide = activeSlides[previewIdx % Math.max(1, activeSlides.length)];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-3 rounded-2xl border border-slate-200 shadow-2xs">
        <div className="flex gap-2">
          {(
            [
              ['CDP', t('ads.tabCdp', lang, { n: cfg.cdpSlides.length })],
              ['TO_IDLE', t('ads.tabIdle', lang, { n: cfg.toIdleSlides.length })],
              ['MENU_BANNER', t('ads.tabBanner', lang, { n: cfg.menuBanners.length })],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setPreviewIdx(0);
              }}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold ${
                tab === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => void handleSaveAll()}
          className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold shadow"
        >
          {t('ads.saveAll', lang)}
        </button>
      </div>

      {/* 1 & 2: 계산대 고객화면(CDP) / 테이블오더 대기화면 슬라이드 편집기 */}
      {(tab === 'CDP' || tab === 'TO_IDLE') && (
        <div className="grid grid-cols-12 gap-6">
          <div className="col-span-7 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-4 text-xs font-bold">
                <label className="inline-flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={tab === 'CDP' ? cfg.cdpEnabled : cfg.toIdleEnabled}
                    onChange={(e) =>
                      setCfg((p) =>
                        tab === 'CDP' ? { ...p, cdpEnabled: e.target.checked } : { ...p, toIdleEnabled: e.target.checked },
                      )
                    }
                  />
                  {tab === 'CDP' ? t('ads.useCdp', lang) : t('ads.useIdle', lang)}
                </label>
                {tab === 'TO_IDLE' && (
                  <label className="inline-flex items-center gap-1.5">
                    {t('ads.idleSec', lang)}
                    <input
                      type="number"
                      min={15}
                      max={600}
                      value={cfg.toIdleTimeoutSec}
                      onChange={(e) => setCfg((p) => ({ ...p, toIdleTimeoutSec: Number(e.target.value) || 60 }))}
                      className="w-16 rounded-lg border border-slate-300 px-2 py-1"
                    />
                  </label>
                )}
                <label className="inline-flex items-center gap-1.5">
                  {t('ads.slideSec', lang)}
                  <input
                    type="number"
                    min={3}
                    max={60}
                    value={tab === 'CDP' ? cfg.cdpIntervalSec : cfg.toIdleIntervalSec}
                    onChange={(e) =>
                      setCfg((p) =>
                        tab === 'CDP'
                          ? { ...p, cdpIntervalSec: Number(e.target.value) || 6 }
                          : { ...p, toIdleIntervalSec: Number(e.target.value) || 6 },
                      )
                    }
                    className="w-14 rounded-lg border border-slate-300 px-2 py-1"
                  />
                </label>
              </div>
              <button
                type="button"
                onClick={() => addSlide(tab === 'CDP' ? 'cdpSlides' : 'toIdleSlides')}
                className="px-3.5 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold"
              >
                {t('ads.addSlide', lang)}
              </button>
            </div>

            <div className="space-y-3 max-h-[520px] overflow-y-auto pr-1">
              {activeSlides.map((sl, idx) => {
                const key = tab === 'CDP' ? 'cdpSlides' : 'toIdleSlides';
                return (
                  <div
                    key={sl.id}
                    onClick={() => setPreviewIdx(idx)}
                    className={`p-4 rounded-2xl border space-y-2.5 cursor-pointer ${
                      previewIdx === idx ? 'border-emerald-500 bg-emerald-50/30' : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-extrabold">{t('ads.slideN', lang, { n: idx + 1 })}</span>
                      <div className="flex items-center gap-2">
                        <select
                          value={sl.type}
                          onChange={(e) => updateSlide(key, idx, { type: e.target.value as ScreenAdSlide['type'] })}
                          className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold"
                        >
                          <option value="image">{t('ads.typeImage', lang)}</option>
                          <option value="video">{t('ads.typeVideo', lang)}</option>
                          <option value="text">{t('ads.typeText', lang)}</option>
                        </select>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeSlide(key, idx);
                          }}
                          className="text-xs text-rose-600 font-bold"
                        >
                          {t('ads.delete', lang)}
                        </button>
                      </div>
                    </div>

                    <textarea
                      rows={2}
                      value={sl.text ?? ''}
                      onChange={(e) => updateSlide(key, idx, { text: e.target.value })}
                      placeholder={t('ads.mainCopyPh', lang)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold"
                    />
                    <input
                      type="text"
                      value={sl.caption ?? ''}
                      onChange={(e) => updateSlide(key, idx, { caption: e.target.value })}
                      placeholder={t('ads.subCopyPh', lang)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />

                    {sl.type === 'image' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={sl.imageUrl ?? ''}
                          onChange={(e) => updateSlide(key, idx, { imageUrl: e.target.value })}
                          className="flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        >
                          <option value="">{t('ads.pickPhoto', lang)}</option>
                          {boot.products
                            .filter((p) => p.imageUrl)
                            .slice(0, 35)
                            .map((p) => (
                              <option key={p.productId} value={p.imageUrl!}>
                                {p.name} ({p.imageUrl})
                              </option>
                            ))}
                        </select>
                        <label className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer">
                          {t('ads.uploadPc', lang)}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              const up = await adminApi.uploadImageFile(file);
                              updateSlide(key, idx, { imageUrl: up.url, type: 'image' });
                              onToast(t('ads.toastUploaded', lang));
                            }}
                          />
                        </label>
                      </div>
                    )}

                    {sl.type === 'video' && (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex-1 min-w-0 truncate rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-600">
                            {sl.videoUrl || t('ads.noVideo', lang)}
                          </span>
                          <label className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer">
                            {t('ads.uploadVideo', lang)}
                            <input
                              type="file"
                              accept="video/mp4,video/webm"
                              className="hidden"
                              onChange={async (e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                if (!file) return;
                                if (file.size > 50 * 1024 * 1024) {
                                  onToast(t('ads.videoTooBig', lang));
                                  return;
                                }
                                try {
                                  onToast(t('ads.videoUploading', lang));
                                  const up = await adminApi.uploadVideoFile(file);
                                  updateSlide(key, idx, { videoUrl: up.url, type: 'video' });
                                  onToast(t('ads.toastVideoUploaded', lang));
                                } catch (err) {
                                  onToast(err instanceof Error ? err.message : String(err));
                                }
                              }}
                            />
                          </label>
                        </div>
                        <p className="text-[11px] text-slate-500">{t('ads.videoHint', lang)}</p>
                      </div>
                    )}

                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-slate-500 mr-1">{t('ads.bgColor', lang)}</span>
                      {AD_BG_PALETTE.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          onClick={() => updateSlide(key, idx, { bg: hex })}
                          style={{ backgroundColor: hex }}
                          className={`h-5 w-5 rounded-full border-2 ${sl.bg === hex ? 'border-white ring-2 ring-slate-900' : 'border-transparent'}`}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 실시간 비율 미리보기 */}
          <div className="col-span-5 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
            <h4 className="text-sm font-extrabold">
              {tab === 'CDP' ? t('ads.pvCdp', lang) : t('ads.pvIdle', lang)}
            </h4>
            {previewSlide ? (
              <div
                style={{ backgroundColor: previewSlide.bg || '#0f172a' }}
                className={`relative rounded-2xl overflow-hidden text-white flex flex-col justify-end p-6 shadow-xl ${
                  tab === 'CDP' ? 'aspect-video' : 'aspect-16/10'
                }`}
              >
                {previewSlide.type === 'image' && previewSlide.imageUrl && (
                  <img
                    src={resolveMediaUrl(previewSlide.imageUrl) ?? ''}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover opacity-55"
                  />
                )}
                {previewSlide.type === 'video' && previewSlide.videoUrl && (
                  <video
                    key={previewSlide.videoUrl}
                    src={resolveMediaUrl(previewSlide.videoUrl) ?? ''}
                    autoPlay
                    muted
                    loop
                    playsInline
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                )}
                {(previewSlide.text || previewSlide.caption) && (
                  <div className="relative z-10 space-y-2 bg-black/45 backdrop-blur-xs p-4 rounded-2xl">
                    <div className="text-lg font-black whitespace-pre-line leading-snug">{previewSlide.text}</div>
                    {previewSlide.caption && <div className="text-xs text-emerald-300 font-bold">{previewSlide.caption}</div>}
                  </div>
                )}
              </div>
            ) : (
              <div className="py-16 text-center text-xs text-slate-400">{t('ads.noSlides', lang)}</div>
            )}
          </div>
        </div>
      )}

      {/* 3: 테이블오더 상단 메뉴 홍보 배너 + 실시간 태블릿 미리보기 + 연결 상품 매핑 */}
      {tab === 'MENU_BANNER' && (() => {
        const previewBanner = cfg.menuBanners[previewIdx % Math.max(1, cfg.menuBanners.length)];
        const linkedPreviewProds = previewBanner
          ? boot.products.filter((p) => previewBanner.linkedProductIds.includes(p.productId))
          : [];
        return (
          <div className="grid grid-cols-12 gap-6 items-start">
            <div className="col-span-7 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-4 text-xs font-bold">
                  <label className="inline-flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={cfg.menuBannerEnabled}
                      onChange={(e) => setCfg((p) => ({ ...p, menuBannerEnabled: e.target.checked }))}
                    />
                    {t('ads.showBanner', lang)}
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    {t('ads.autoRotate', lang)}
                    <input
                      type="number"
                      min={4}
                      max={60}
                      value={cfg.menuBannerIntervalSec}
                      onChange={(e) => setCfg((p) => ({ ...p, menuBannerIntervalSec: Number(e.target.value) || 8 }))}
                      className="w-16 rounded-lg border border-slate-300 px-2 py-1"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    addMenuBanner();
                    setPreviewIdx(cfg.menuBanners.length);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-extrabold"
                >
                  {t('ads.addBanner', lang)}
                </button>
              </div>

              <div className="space-y-4 max-h-[620px] overflow-y-auto pr-1">
                {cfg.menuBanners.map((bn, idx) => (
                  <div
                    key={bn.id}
                    onClick={() => setPreviewIdx(idx)}
                    className={`p-5 rounded-2xl border space-y-3 cursor-pointer transition ${
                      previewIdx % Math.max(1, cfg.menuBanners.length) === idx
                        ? 'border-emerald-500 bg-emerald-50/25 shadow-2xs'
                        : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-extrabold">{t('ads.bannerN', lang, { n: idx + 1 })}</span>
                        <select
                          value={bn.kind}
                          onChange={(e) =>
                            setCfg((p) => ({
                              ...p,
                              menuBanners: p.menuBanners.map((x, i) =>
                                i === idx ? { ...x, kind: e.target.value as 'PAIRING' | 'SEASONAL' } : x,
                              ),
                            }))
                          }
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold"
                        >
                          <option value="PAIRING">{t('ads.kindPairing', lang)}</option>
                          <option value="SEASONAL">{t('ads.kindSeasonal', lang)}</option>
                        </select>
                        <div className="flex items-center gap-1 ml-2">
                          {AD_BG_PALETTE.map((hex) => (
                            <button
                              key={hex}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setCfg((p) => ({
                                  ...p,
                                  menuBanners: p.menuBanners.map((x, i) => (i === idx ? { ...x, bg: hex } : x)),
                                }));
                              }}
                              style={{ backgroundColor: hex }}
                              className={`h-4 w-4 rounded-full border ${
                                bn.bg === hex ? 'border-white ring-2 ring-slate-900' : 'border-transparent'
                              }`}
                            />
                          ))}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCfg((p) => ({ ...p, menuBanners: p.menuBanners.filter((_, i) => i !== idx) }));
                          setPreviewIdx(0);
                        }}
                        className="text-xs text-rose-600 font-bold"
                      >
                        {t('ads.delBanner', lang)}
                      </button>
                    </div>

                    {/* 5개 국어 배너 제목 및 보조문구 입력 */}
                    <div className="grid grid-cols-5 gap-2">
                      {UI_LANG_CODES.map((code) => (
                        <div key={code} className="space-y-1">
                          <label className="block text-[10px] font-bold text-slate-500">
                            {t('ads.langTitleDesc', lang, { lang: UI_LANG_META[code].nativeLabel })}
                          </label>
                          <input
                            type="text"
                            value={bn.titleI18n[code] ?? ''}
                            placeholder={t('ads.titlePh', lang)}
                            onChange={(e) =>
                              setCfg((p) => ({
                                ...p,
                                menuBanners: p.menuBanners.map((x, i) =>
                                  i === idx ? { ...x, titleI18n: { ...x.titleI18n, [code]: e.target.value } } : x,
                                ),
                              }))
                            }
                            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold"
                          />
                          <input
                            type="text"
                            value={bn.subtitleI18n[code] ?? ''}
                            placeholder={t('ads.subPh', lang)}
                            onChange={(e) =>
                              setCfg((p) => ({
                                ...p,
                                menuBanners: p.menuBanners.map((x, i) =>
                                  i === idx ? { ...x, subtitleI18n: { ...x.subtitleI18n, [code]: e.target.value } } : x,
                                ),
                              }))
                            }
                            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px]"
                          />
                        </div>
                      ))}
                    </div>

                    {/* 배너 배경 이미지 & 연결 상품 */}
                    <div className="grid grid-cols-12 gap-3 items-center">
                      <div className="col-span-5 flex items-center gap-2">
                        <select
                          value={bn.imageUrl ?? ''}
                          onChange={(e) =>
                            setCfg((p) => ({
                              ...p,
                              menuBanners: p.menuBanners.map((x, i) =>
                                i === idx ? { ...x, imageUrl: e.target.value } : x,
                              ),
                            }))
                          }
                          className="flex-1 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        >
                          <option value="">{t('ads.pickBanner', lang)}</option>
                          {boot.products
                            .filter((p) => p.imageUrl)
                            .slice(0, 45)
                            .map((p) => (
                              <option key={p.productId} value={p.imageUrl!}>
                                {p.name}
                              </option>
                            ))}
                        </select>
                        <label className="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer shrink-0">
                          {t('ads.upload', lang)}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={async (e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              const up = await adminApi.uploadImageFile(f);
                              setCfg((p) => ({
                                ...p,
                                menuBanners: p.menuBanners.map((x, i) => (i === idx ? { ...x, imageUrl: up.url } : x)),
                              }));
                            }}
                          />
                        </label>
                      </div>

                      <div className="col-span-7">
                        <div className="text-[11px] font-bold text-slate-600 mb-1">
                          {t('ads.linked', lang, { n: bn.linkedProductIds.length })}
                        </div>
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-2 rounded-xl bg-white border border-slate-200">
                          {boot.products.slice(0, 36).map((prod) => {
                            const checked = bn.linkedProductIds.includes(prod.productId);
                            return (
                              <label
                                key={prod.productId}
                                className={`px-2 py-0.5 rounded-md text-[11px] cursor-pointer border ${
                                  checked ? 'bg-amber-100 border-amber-400 font-bold' : 'bg-slate-50 border-slate-200'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  className="mr-1"
                                  checked={checked}
                                  onChange={(e) =>
                                    setCfg((p) => ({
                                      ...p,
                                      menuBanners: p.menuBanners.map((x, i) =>
                                        i === idx
                                          ? {
                                              ...x,
                                              linkedProductIds: e.target.checked
                                                ? [...x.linkedProductIds, prod.productId]
                                                : x.linkedProductIds.filter((id) => id !== prod.productId),
                                            }
                                          : x,
                                      ),
                                    }))
                                  }
                                />
                                {pickLocalizedName(prod.name, prod.nameI18nJson, lang)}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* 우측: 테이블오더 상단 메뉴 배너 실시간 태블릿 프레임 미리보기 */}
            <div className="col-span-5 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3 sticky top-6">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-extrabold">{t('ads.pvTitle', lang)}</h4>
                {cfg.menuBanners.length > 1 && (
                  <div className="flex items-center gap-1 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewIdx((i) => (i - 1 + cfg.menuBanners.length) % cfg.menuBanners.length)
                      }
                      className="px-2 py-0.5 rounded bg-slate-100 font-bold"
                    >
                      ◀
                    </button>
                    <span className="font-mono text-[11px] px-1">
                      {(previewIdx % cfg.menuBanners.length) + 1} / {cfg.menuBanners.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPreviewIdx((i) => (i + 1) % cfg.menuBanners.length)}
                      className="px-2 py-0.5 rounded bg-slate-100 font-bold"
                    >
                      ▶
                    </button>
                  </div>
                )}
              </div>

              <div className="rounded-3xl bg-stone-950 border-4 border-stone-800 p-4 text-stone-100 space-y-3 shadow-xl">
                {/* 태블릿 미니 상단바 */}
                <div className="flex items-center justify-between text-[11px] pb-2 border-b border-stone-800">
                  <span className="px-2.5 py-0.5 rounded-lg bg-amber-500 text-stone-950 font-black">{`🪑 ${tableDisplayName('1', lang)}`}</span>
                  <span className="font-bold text-stone-300 truncate mx-2">{boot.settings.storeName}</span>
                  <span className="text-stone-400 font-semibold">{UI_LANG_META[lang].nativeLabel}</span>
                </div>

                {/* 실제 배너 렌더링 */}
                {!cfg.menuBannerEnabled ? (
                  <div className="py-8 rounded-2xl border border-dashed border-stone-700 text-center text-xs text-stone-400">
                    {t('ads.bannerOff', lang)}
                  </div>
                ) : previewBanner ? (
                  <div
                    style={{ backgroundColor: previewBanner.bg || '#9f1239' }}
                    className="relative rounded-2xl overflow-hidden p-4 flex items-center justify-between min-h-28 border border-white/15 shadow-lg"
                  >
                    {previewBanner.imageUrl && (
                      <img
                        src={resolveMediaUrl(previewBanner.imageUrl) ?? ''}
                        alt=""
                        className="absolute inset-0 w-full h-full object-cover opacity-50"
                      />
                    )}
                    <div className="relative z-10 space-y-1 pr-3">
                      <span className="inline-block px-2 py-0.5 rounded-full bg-amber-400 text-stone-950 text-[10px] font-black">
                        {previewBanner.kind === 'PAIRING' ? t('ads.badgePairing', lang) : t('ads.badgeSeasonal', lang)}
                      </span>
                      <div className="text-sm font-black text-white leading-snug drop-shadow">
                        {previewBanner.titleI18n[lang] ||
                          previewBanner.titleI18n.ko ||
                          previewBanner.titleI18n.id ||
                          t('ads.bannerTitleEmpty', lang)}
                      </div>
                      <div className="text-[11px] text-amber-200 font-semibold leading-tight">
                        {previewBanner.subtitleI18n[lang] ||
                          previewBanner.subtitleI18n.ko ||
                          previewBanner.subtitleI18n.id ||
                          ''}
                      </div>
                    </div>
                    <span className="relative z-10 px-3 py-1.5 rounded-xl bg-white/95 text-stone-950 text-[11px] font-black shrink-0 shadow">
                      {t('ads.viewNow', lang)}
                    </span>
                  </div>
                ) : (
                  <div className="py-8 text-center text-xs text-stone-400">{t('ads.noBanners', lang)}</div>
                )}

                {/* 하단 연결 메뉴 미니 카드 미리보기 */}
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-bold text-stone-400">
                    {t('ads.linkedPreview', lang, { n: linkedPreviewProds.length })}
                  </div>
                  {linkedPreviewProds.length === 0 ? (
                    <div className="text-[11px] text-stone-500 py-2">{t('ads.linkedHint', lang)}</div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      {linkedPreviewProds.slice(0, 4).map((lp) => {
                        const lpImg = resolveMediaUrl(lp.imageUrl);
                        return (
                          <div
                            key={lp.productId}
                            className="rounded-xl bg-stone-900 border border-stone-800 overflow-hidden flex items-center gap-2 p-1.5"
                          >
                            {lpImg ? (
                              <img src={lpImg} alt="" className="h-10 w-10 rounded-lg object-cover shrink-0" />
                            ) : (
                              <div className="h-10 w-10 rounded-lg bg-stone-800 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="text-[11px] font-extrabold truncate">
                                {pickLocalizedName(lp.name, lp.nameI18nJson, lang)}
                              </div>
                              <div className="text-[10px] text-amber-400 font-bold">
                                {lp.price.toLocaleString()}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
