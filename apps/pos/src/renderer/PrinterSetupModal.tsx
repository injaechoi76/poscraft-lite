// 계산대 [프린터 설정] (예전 출력센터 — 2026-12-02 사용자 결정 "프린터 설정만", 원본 POS PrinterSetup 참고)
//
//   - 이 계산대(허브 PC)에 설치된 Windows 프린터 목록에서 골라 등록한다. 관리자 웹은 브라우저라 이 목록을 볼 수 없다.
//   - 등록·고치기·삭제는 점주·매니저만(허브가 다시 확인). 테스트 출력 · 실패한 주방 전표 다시 보내기는 누구나.
//   - 2-PC 로 연결된 메인 계산대는 프린터 원본이 관리자 PC 라 고치기를 막고 안내만 한다.
//   - 스테이션 지정 · 출력 양식은 관리자 웹 [스테이션·프린터 관리]에 있다(여기 넣지 않는다).
import { useCallback, useEffect, useState } from 'react';
import { tableDisplayName, type UiLang } from '@poscraft-lite/core';
import { posApi, type PosPrinterDto, type PosPrinterInput, type PosPrinterSetupDto } from './api';
import { closeOnBackdrop } from './backdrop';
import { t } from './i18n';

interface Props {
  lang: UiLang;
  onClose(): void;
}

type Draft = {
  printerId?: string;
  name: string;
  kind: PosPrinterInput['kind'];
  connType: PosPrinterInput['connType'];
  address: string;
  port: string;
  paperWidth: 58 | 80;
  copies: string;
  commandLang: 'ESCPOS' | 'ZPL';
  openDrawerYn: boolean;
  flip: boolean;
};

const EMPTY_DRAFT: Draft = {
  name: '',
  kind: 'RECEIPT',
  connType: 'USB',
  address: '',
  port: '9100',
  paperWidth: 80,
  copies: '1',
  commandLang: 'ESCPOS',
  openDrawerYn: true,
  flip: false,
};

const draftOf = (p: PosPrinterDto): Draft => ({
  printerId: p.printerId,
  name: p.name,
  kind: p.kind,
  connType: p.connType === 'LAN' ? 'LAN' : 'USB',
  address: p.address,
  port: String(p.port || 9100),
  paperWidth: p.paperWidth === 58 ? 58 : 80,
  copies: String(p.copies || 1),
  commandLang: p.commandLang === 'ZPL' ? 'ZPL' : 'ESCPOS',
  openDrawerYn: p.openDrawerYn,
  flip: p.flip,
});

export function PrinterSetupModal({ lang, onClose }: Props) {
  const [data, setData] = useState<PosPrinterSetupDto | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<PosPrinterDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 처리 결과 — 계산대 알림 띠는 이 창 뒤에 가려지므로 창 안에 보인다 */
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const onToast = (text: string, ok = true) => setNotice({ ok, text });

  const load = useCallback(async () => {
    try {
      setData(await posApi.getPrinterSetup());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const editable = Boolean(data?.canEdit && !data.readOnlyMain);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const kindLabel = (k: string) => t(k === 'KITCHEN' ? 'prs.kindKitchen' : k === 'LABEL' ? 'prs.kindLabel' : 'prs.kindReceipt', lang);
  const connLabel = (p: PosPrinterDto) =>
    p.connType === 'LAN' ? `${t('prs.connLan', lang)} · ${p.address}:${p.port}` : p.connType === 'USB' ? `${t('prs.connUsb', lang)} · ${p.address || '-'}` : t('prs.connSim', lang);
  const usedBy = (printerId: string) =>
    (data?.stations ?? []).filter((s) => s.printerId === printerId && (s.outputType === 'PRINTER' || s.outputType === 'BOTH')).map((s) => s.name);

  const save = () =>
    run(async () => {
      if (!draft) return;
      if (!draft.name.trim() || !draft.address.trim()) {
        setError(t('prs.required', lang));
        return;
      }
      await posApi.savePrinter({
        printerId: draft.printerId,
        name: draft.name.trim(),
        kind: draft.kind,
        connType: draft.connType,
        address: draft.address.trim(),
        port: draft.connType === 'LAN' ? Number(draft.port) || 9100 : undefined,
        paperWidth: draft.paperWidth,
        copies: Math.min(5, Math.max(1, Number(draft.copies) || 1)),
        flip: draft.flip,
        commandLang: draft.commandLang,
        openDrawerYn: draft.kind === 'RECEIPT' ? draft.openDrawerYn : false,
      });
      setDraft(null);
      onToast(t('prs.saved', lang));
      await load();
    });

  const field = 'w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-2 text-xs';
  const usb = data?.usbPrinters ?? null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" {...closeOnBackdrop(onClose)}>
      <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-slate-900 border border-slate-700 p-6 space-y-4 text-xs">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <h3 className="text-base font-extrabold">{t('prs.title', lang)}</h3>
          <div className="flex items-center gap-2">
            {editable && !draft && (
              <button
                type="button"
                onClick={() => setDraft({ ...EMPTY_DRAFT, connType: usb === null ? 'LAN' : 'USB' })}
                className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-extrabold"
              >
                {t('prs.add', lang)}
              </button>
            )}
            <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg bg-slate-800 font-bold">
              {t('common.close', lang)}
            </button>
          </div>
        </div>

        {data?.readOnlyMain && (
          <div className="p-2.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-200 font-semibold">{t('prs.readOnlyMain', lang)}</div>
        )}
        {data && !data.readOnlyMain && !data.canEdit && (
          <div className="p-2.5 rounded-lg bg-slate-800 text-slate-300 font-semibold">{t('prs.noPermission', lang)}</div>
        )}
        {notice && (
          <div
            className={`p-2.5 rounded-lg font-semibold ${notice.ok ? 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-200' : 'bg-rose-500/15 border border-rose-500/40 text-rose-200'}`}
          >
            {notice.text}
          </div>
        )}
        {error && <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 font-semibold">{error}</div>}

        {/* 등록·고치기 */}
        {draft && (
          <div className="p-4 rounded-xl bg-slate-950 border border-emerald-500/40 space-y-3">
            <div className="font-extrabold text-emerald-300">{draft.printerId ? t('prs.formEdit', lang) : t('prs.formNew', lang)}</div>
            <div className="grid grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="text-slate-400">{t('prs.name', lang)}</span>
                <input className={field} value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">{t('prs.kind', lang)}</span>
                <select className={field} value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as Draft['kind'] })}>
                  <option value="RECEIPT">{t('prs.kindReceipt', lang)}</option>
                  <option value="KITCHEN">{t('prs.kindKitchen', lang)}</option>
                  <option value="LABEL">{t('prs.kindLabel', lang)}</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-400">{t('prs.conn', lang)}</span>
                <select
                  className={field}
                  value={draft.connType}
                  onChange={(e) => setDraft({ ...draft, connType: e.target.value as Draft['connType'], address: '' })}
                >
                  <option value="USB">{t('prs.connUsb', lang)}</option>
                  <option value="LAN">{t('prs.connLan', lang)}</option>
                </select>
              </label>
            </div>

            {draft.connType === 'USB' ? (
              <div className="space-y-1">
                <span className="text-slate-400">{usb && usb.length > 0 ? t('prs.pickWindows', lang) : t('prs.windowsName', lang)}</span>
                {usb && usb.length > 0 ? (
                  <div className="grid grid-cols-2 gap-2">
                    {usb.map((p) => (
                      <button
                        key={p.name}
                        type="button"
                        onClick={() => setDraft({ ...draft, address: p.name, name: draft.name || p.name })}
                        className={`px-3 py-2 rounded-lg border text-left font-semibold ${
                          draft.address === p.name ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200' : 'bg-slate-900 border-slate-700 text-slate-200'
                        }`}
                      >
                        {p.name}
                      </button>
                    ))}
                  </div>
                ) : (
                  <>
                    <div className="text-amber-300">{usb === null ? t('prs.windowsListUnavailable', lang) : t('prs.noWindowsPrinters', lang)}</div>
                    <input className={field} value={draft.address} maxLength={120} onChange={(e) => setDraft({ ...draft, address: e.target.value })} />
                  </>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-3">
                <label className="col-span-2 space-y-1">
                  <span className="text-slate-400">{t('prs.ip', lang)}</span>
                  <input
                    className={`${field} font-mono`}
                    value={draft.address}
                    placeholder="192.168.0.50"
                    maxLength={120}
                    onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400">{t('prs.port', lang)}</span>
                  <input className={`${field} font-mono`} type="number" value={draft.port} onChange={(e) => setDraft({ ...draft, port: e.target.value })} />
                </label>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-1.5">
                <span className="text-slate-400">{t('prs.paper', lang)}</span>
                <select
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5"
                  value={draft.paperWidth}
                  onChange={(e) => setDraft({ ...draft, paperWidth: Number(e.target.value) === 58 ? 58 : 80 })}
                >
                  <option value={80}>80mm</option>
                  <option value={58}>58mm</option>
                </select>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <span className="text-slate-400">{t('prs.copies', lang)}</span>
                <input
                  className="w-14 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5"
                  type="number"
                  min={1}
                  max={5}
                  value={draft.copies}
                  onChange={(e) => setDraft({ ...draft, copies: e.target.value })}
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                <span className="text-slate-400">{t('prs.cmd', lang)}</span>
                <select
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5"
                  value={draft.commandLang}
                  onChange={(e) => setDraft({ ...draft, commandLang: e.target.value === 'ZPL' ? 'ZPL' : 'ESCPOS' })}
                >
                  <option value="ESCPOS">ESC/POS</option>
                  <option value="ZPL">ZPL</option>
                </select>
              </label>
              {draft.kind === 'RECEIPT' && (
                <label className="inline-flex items-center gap-1.5">
                  <input type="checkbox" checked={draft.openDrawerYn} onChange={(e) => setDraft({ ...draft, openDrawerYn: e.target.checked })} />
                  <span>{t('prs.drawer', lang)}</span>
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDraft(null)} className="px-4 py-2 rounded-lg bg-slate-800 font-bold">
                {t('prs.cancel', lang)}
              </button>
              <button type="button" disabled={busy} onClick={() => void save()} className="px-4 py-2 rounded-lg bg-emerald-500 text-slate-950 font-extrabold disabled:opacity-40">
                {t('prs.save', lang)}
              </button>
            </div>
          </div>
        )}

        {/* 등록된 프린터 */}
        <div className="space-y-2">
          {data && data.printers.length === 0 && <div className="py-6 text-center text-slate-500">{t('prs.empty', lang)}</div>}
          {(data?.printers ?? []).map((p) => {
            const stations = usedBy(p.printerId);
            return (
              <div key={p.printerId} className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center gap-3">
                <div className="flex-1 min-w-0 space-y-0.5">
                  <div className="font-extrabold text-slate-100">
                    {p.name} <span className="ml-1 px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-300">{kindLabel(p.kind)}</span>
                  </div>
                  <div className="text-slate-400 break-all">
                    {connLabel(p)} · {p.paperWidth}mm
                  </div>
                  {stations.length > 0 && <div className="text-slate-500">{t('prs.usedBy', lang, { list: stations.join(', ') })}</div>}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const res = await posApi.testPrinter(p.printerId);
                      onToast(res.ok ? t('prs.testSent', lang, { name: p.name }) : t('prs.testFailed', lang, { name: p.name, error: res.error ?? '' }), res.ok);
                    })
                  }
                  className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 font-bold disabled:opacity-40"
                >
                  {t('prs.test', lang)}
                </button>
                {editable && (
                  <>
                    <button type="button" onClick={() => setDraft(draftOf(p))} className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 font-bold">
                      {t('prs.edit', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(p)}
                      className="px-3 py-2 rounded-lg border border-rose-500/40 text-rose-300 hover:bg-rose-500/15 font-bold"
                    >
                      {t('prs.delete', lang)}
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>

        {confirmDelete && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/40 flex items-center gap-3">
            <div className="flex-1 font-semibold text-rose-100">{t('prs.deleteConfirm', lang, { name: confirmDelete.name })}</div>
            <button type="button" onClick={() => setConfirmDelete(null)} className="px-3 py-2 rounded-lg bg-slate-800 font-bold">
              {t('prs.cancel', lang)}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await posApi.deletePrinter(confirmDelete.printerId);
                  setConfirmDelete(null);
                  onToast(t('prs.deleted', lang));
                  await load();
                })
              }
              className="px-3 py-2 rounded-lg bg-rose-500 text-white font-extrabold disabled:opacity-40"
            >
              {t('prs.delete', lang)}
            </button>
          </div>
        )}

        {/* 출력되지 않은 주방 전표 — 다시 보낼 곳이 여기뿐이다 */}
        <div className="space-y-2 border-t border-slate-800 pt-3">
          <div className="font-extrabold text-slate-200">{t('prs.failTitle', lang, { n: data?.kitchenFailures.length ?? 0 })}</div>
          {data && data.kitchenFailures.length === 0 ? (
            <div className="text-slate-500">{t('prs.failNone', lang)}</div>
          ) : (
            <>
              <div className="text-slate-500">{t('prs.failHint', lang)}</div>
              {(data?.kitchenFailures ?? []).map((f) => (
                <div key={f.failId} className="p-3 rounded-xl bg-slate-950 border border-rose-500/30 flex items-center gap-3">
                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div className="font-bold text-slate-100">
                      [{f.stationName}] {f.tableLabel ? tableDisplayName(f.tableLabel, lang) : f.callNo ? t('prs.callNo', lang, { no: f.callNo }) : ''}
                      <span className="ml-2 text-slate-500 font-mono">
                        {new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}
                      </span>
                    </div>
                    <div className="text-rose-300 break-all">
                      {f.printerName}: {f.error}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const res = await posApi.retryKitchenFailure(f.failId);
                        onToast(res.ok ? t('prs.retryOk', lang, { printer: res.printerName }) : t('prs.retryFailed', lang, { printer: res.printerName, error: res.error ?? '' }), res.ok);
                        await load();
                      })
                    }
                    className="px-3 py-2 rounded-lg bg-emerald-500 text-slate-950 font-extrabold disabled:opacity-40"
                  >
                    {t('prs.retry', lang)}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await posApi.dismissKitchenFailure(f.failId);
                        await load();
                      })
                    }
                    className="px-3 py-2 rounded-lg bg-slate-800 font-bold disabled:opacity-40"
                  >
                    {t('prs.dismiss', lang)}
                  </button>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
