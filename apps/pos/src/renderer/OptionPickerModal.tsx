import { useState } from 'react';
import { closeOnBackdrop } from './backdrop';
import { pickLocalizedName, type UiLang } from '@poscraft-lite/core';
import type { OptionGroupDto, OptionItemDto, ProductDto } from './api';
import { t } from './i18n';

interface Props {
  product: ProductDto;
  optionGroups: OptionGroupDto[];
  memoPresets?: string[];
  currencySymbol: string;
  lang: UiLang;
  onConfirm: (result: { qty: number; optionExtraPrice: number; optionsSummary: string; memo: string }) => void;
  onClose: () => void;
}

export function OptionPickerModal({
  product,
  optionGroups,
  memoPresets = [],
  currencySymbol,
  lang,
  onConfirm,
  onClose,
}: Props) {
  const parsedGroups = optionGroups.map((g) => {
    let items: OptionItemDto[] = [];
    try {
      items = JSON.parse(g.itemsJson) as OptionItemDto[];
    } catch {
      items = [];
    }
    return { ...g, items };
  });

  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, string[]>>(() => {
    const init: Record<string, string[]> = {};
    for (const g of parsedGroups) {
      const firstAvail = g.items.find((it) => !it.soldOutYn);
      init[g.groupId] = g.requiredYn && firstAvail ? [firstAvail.itemId] : [];
    }
    return init;
  });
  const [qty, setQty] = useState(1);
  const [memo, setMemo] = useState('');

  const toggleItem = (groupId: string, itemId: string, multi: boolean, required: boolean, maxSelect?: number) => {
    setSelectedByGroup((prev) => {
      const cur = prev[groupId] ?? [];
      if (!multi && (maxSelect ?? 1) <= 1) {
        if (cur.includes(itemId) && !required) return { ...prev, [groupId]: [] };
        return { ...prev, [groupId]: [itemId] };
      }
      if (cur.includes(itemId)) {
        return { ...prev, [groupId]: cur.filter((x) => x !== itemId) };
      }
      if (maxSelect && cur.length >= maxSelect) {
        return prev;
      }
      return { ...prev, [groupId]: [...cur, itemId] };
    });
  };

  let optionExtraPrice = 0;
  const chosenLabels: string[] = [];
  for (const g of parsedGroups) {
    const chosenIds = selectedByGroup[g.groupId] ?? [];
    for (const item of g.items) {
      if (chosenIds.includes(item.itemId)) {
        const localName = pickLocalizedName(item.name, item.nameI18n, lang);
        optionExtraPrice += item.extraPrice;
        chosenLabels.push(item.extraPrice > 0 ? `${localName}(+${item.extraPrice.toLocaleString()})` : localName);
      }
    }
  }

  const lineTotal = (product.price + optionExtraPrice) * qty;

  const handleSubmit = () => {
    for (const g of parsedGroups) {
      const chosenLen = (selectedByGroup[g.groupId] ?? []).length;
      const minReq = g.minSelect ?? (g.requiredYn ? 1 : 0);
      if (chosenLen < minReq) {
        alert(t('option.requiredMin', lang, { min: minReq, name: pickLocalizedName(g.name, g.nameI18nJson, lang) }));
        return;
      }
    }
    onConfirm({
      qty,
      optionExtraPrice,
      optionsSummary: chosenLabels.join(', '),
      memo: memo.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4" {...closeOnBackdrop(onClose)}>
      <div className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl overflow-hidden text-slate-100">
        <div className="px-6 py-4 bg-slate-800/80 border-b border-slate-700 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-extrabold">{pickLocalizedName(product.name, product.nameI18nJson, lang)}</h3>
            <p className="text-xs text-slate-400">
              {t('option.basePrice', lang, { price: `${currencySymbol} ${product.price.toLocaleString()}`, station: product.stationCode })}
            </p>
          </div>
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg bg-slate-700 text-xs font-bold">
            {t('common.close', lang)}
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[65vh] overflow-y-auto">
          {parsedGroups.map((g) => (
            <div key={g.groupId} className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold">{pickLocalizedName(g.name, g.nameI18nJson, lang)}</span>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                    g.requiredYn ? 'bg-rose-500/20 text-rose-300' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {t(g.requiredYn ? 'option.required' : 'option.optional', lang)} · {t('option.maxCount', lang, { max: g.maxSelect ?? (g.multiSelectYn ? 5 : 1) })}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {g.items.map((item) => {
                  const active = (selectedByGroup[g.groupId] ?? []).includes(item.itemId);
                  return (
                    <button
                      key={item.itemId}
                      type="button"
                      disabled={Boolean(item.soldOutYn)}
                      onClick={() => toggleItem(g.groupId, item.itemId, g.multiSelectYn, g.requiredYn, g.maxSelect)}
                      className={`p-3 rounded-xl border text-left transition ${
                        item.soldOutYn
                          ? 'opacity-40 border-rose-500/30 bg-slate-950 line-through'
                          : active
                            ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                            : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:border-slate-600'
                      }`}
                    >
                      <div className="text-sm font-semibold">{pickLocalizedName(item.name, item.nameI18n, lang)}</div>
                      <div className="text-xs text-slate-400">
                        +{currencySymbol} {item.extraPrice.toLocaleString()}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-400">{t('option.kitchenMemo', lang)}</label>
            {memoPresets.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pb-1">
                {memoPresets.map((mp) => (
                  <button
                    key={mp}
                    type="button"
                    onClick={() => setMemo((prev) => (prev ? `${prev}, ${mp}` : mp))}
                    className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-amber-300"
                  >
                    + {mp}
                  </button>
                ))}
              </div>
            )}
            <input
              type="text"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder={t('option.memoPh', lang)}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-slate-100"
            />
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-800">
            <span className="text-sm font-bold">{t('option.qty', lang)}</span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setQty((q) => Math.max(1, q - 1))}
                className="h-9 w-9 rounded-xl bg-slate-800 font-bold text-lg"
              >
                -
              </button>
              <span className="text-lg font-extrabold w-8 text-center">{qty}</span>
              <button
                type="button"
                onClick={() => setQty((q) => (product.maxQtyPerOrder ? Math.min(product.maxQtyPerOrder, q + 1) : q + 1))}
                className="h-9 w-9 rounded-xl bg-slate-800 font-bold text-lg"
              >
                +
              </button>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-950 border-t border-slate-800 flex items-center justify-between">
          <div className="text-sm">
            {t('option.total', lang)}{' '}
            <span className="text-lg font-extrabold text-emerald-400">
              {currencySymbol} {lineTotal.toLocaleString()}
            </span>
          </div>
          <button
            type="button"
            onClick={handleSubmit}
            className="px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm"
          >
            {t('option.addToOrder', lang)}
          </button>
        </div>
      </div>
    </div>
  );
}
