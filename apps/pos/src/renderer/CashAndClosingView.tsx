import { useEffect, useState } from 'react';
import { getCountryProfile, type UiLang } from '@poscraft-lite/core';
import { posApi, type CashIoDto, type CloseSummaryDto, type StoreSettingsDto } from './api';
import { t } from './i18n';

interface Props {
  lang: UiLang;
  settings: StoreSettingsDto;
  cashierName: string;
  onDayChanged: () => void;
}

export function CashAndClosingView({ lang, settings, cashierName, onDayChanged }: Props) {
  const profile = getCountryProfile(settings.country);
  const [summary, setSummary] = useState<CloseSummaryDto | null>(null);
  const [ioList, setIoList] = useState<CashIoDto[]>([]);
  const [ioType, setIoType] = useState<'IN' | 'OUT'>('OUT');
  const [ioAmount, setIoAmount] = useState('');
  const [ioReason, setIoReason] = useState('');
  const [countedCashInput, setCountedCashInput] = useState('');
  const [openCashInput, setOpenCashInput] = useState(settings.country === 'ID' ? '500000' : '100000');
  const [attEmpNo, setAttEmpNo] = useState('1001');
  const [attPin, setAttPin] = useState('111111');
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = async () => {
    const [sum, ios] = await Promise.all([posApi.getCloseSummary(), posApi.listCashIo()]);
    setSummary(sum);
    setIoList(ios);
    setCountedCashInput(String(sum.expectedDrawerCash));
  };

  useEffect(() => {
    void refresh();
  }, [settings.country]);

  const handleRecordIo = async () => {
    setNotice(null);
    try {
      const amt = Math.trunc(Number(ioAmount) || 0);
      await posApi.recordCashIo(ioType, amt, ioReason);
      setIoAmount('');
      setIoReason('');
      await refresh();
      setNotice(t('cash.ioRecorded', lang));
    } catch (e) {
      setNotice(t('common.errorPrefix', lang, { msg: (e as Error).message }));
    }
  };

  const handleCloseDay = async () => {
    setNotice(null);
    try {
      await posApi.closeDay(Math.trunc(Number(countedCashInput) || 0), cashierName);
      await refresh();
      onDayChanged();
      setNotice(t('cash.dayClosed', lang));
    } catch (e) {
      setNotice(t('cash.closeFailed', lang, { msg: (e as Error).message }));
    }
  };

  const handleOpenDay = async () => {
    setNotice(null);
    try {
      await posApi.openDay(Math.trunc(Number(openCashInput) || 0), cashierName);
      await refresh();
      onDayChanged();
      setNotice(t('common.dayOpened', lang));
    } catch (e) {
      setNotice(t('cash.openFailed', lang, { msg: (e as Error).message }));
    }
  };

  if (!summary) {
    return <div className="p-8 text-sm text-slate-400">{t('cash.loading', lang)}</div>;
  }

  const counted = Math.trunc(Number(countedCashInput) || 0);
  const overShort = counted - summary.expectedDrawerCash;

  return (
    <div className="flex-1 min-h-0 grid grid-cols-12 gap-5 p-6 overflow-y-auto">
      {/* 좌측: 사원 출퇴근 타각 + 시재 입출금 등록 및 내역 */}
      <div className="col-span-5 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
        <div className="p-3.5 rounded-xl bg-slate-950 border border-indigo-500/30 space-y-2">
          <div className="text-xs font-extrabold text-indigo-300">{t('cash.attendanceTitle', lang)}</div>
          <div className="grid grid-cols-4 gap-2">
            <input
              type="text"
              value={attEmpNo}
              onChange={(e) => setAttEmpNo(e.target.value)}
              placeholder={t('cash.empNo', lang)}
              className="rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono"
            />
            <input
              type="password"
              value={attPin}
              onChange={(e) => setAttPin(e.target.value)}
              placeholder="PIN"
              className="rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={async () => {
                try {
                  const r = await posApi.clockAttendance(attEmpNo, attPin, 'IN');
                  setNotice(t('cash.clockedIn', lang, { name: r.employeeName }));
                } catch (e) {
                  setNotice((e as Error).message);
                }
              }}
              className="rounded-lg bg-emerald-600 text-white text-xs font-extrabold"
            >
              {t('cash.clockIn', lang)}
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const r = await posApi.clockAttendance(attEmpNo, attPin, 'OUT');
                  setNotice(t('cash.clockedOut', lang, { name: r.employeeName, min: r.workedMin ?? 1 }));
                } catch (e) {
                  setNotice((e as Error).message);
                }
              }}
              className="rounded-lg bg-slate-700 text-white text-xs font-extrabold"
            >
              {t('cash.clockOut', lang)}
            </button>
          </div>
        </div>

        <h2 className="text-base font-extrabold">{t('cash.ioTitle', lang)}</h2>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setIoType('IN')}
            className={`py-2.5 rounded-xl text-xs font-extrabold ${
              ioType === 'IN' ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-300'
            }`}
          >
            {t('cash.ioIn', lang)}
          </button>
          <button
            type="button"
            onClick={() => setIoType('OUT')}
            className={`py-2.5 rounded-xl text-xs font-extrabold ${
              ioType === 'OUT' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'
            }`}
          >
            {t('cash.ioOut', lang)}
          </button>
        </div>

        <div className="space-y-2">
          <input
            type="number"
            value={ioAmount}
            onChange={(e) => setIoAmount(e.target.value)}
            placeholder={t('cash.amountPh', lang, { currency: profile.currency })}
            className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-sm"
          />
          <input
            type="text"
            value={ioReason}
            onChange={(e) => setIoReason(e.target.value)}
            placeholder={t('cash.reasonPh', lang)}
            className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2 text-sm"
          />
          <button
            type="button"
            onClick={() => void handleRecordIo()}
            className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-bold"
          >
            {t('cash.ioSubmit', lang)}
          </button>
        </div>

        <div className="space-y-2 pt-3 border-t border-slate-800 max-h-64 overflow-y-auto">
          {ioList.length === 0 && <div className="text-xs text-slate-500 text-center py-6">{t('cash.ioEmpty', lang)}</div>}
          {ioList.map((io) => (
            <div key={io.ioId} className="flex justify-between items-center p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">
              <div>
                <span className={`font-bold mr-2 ${io.ioType === 'IN' ? 'text-emerald-400' : 'text-amber-400'}`}>
                  [{t(io.ioType === 'IN' ? 'cash.in' : 'cash.out', lang)}]
                </span>
                <span>{io.reason}</span>
              </div>
              <span className="font-bold">
                {profile.currencySymbol} {io.amount.toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* 우측: 일일 마감 정산 대사표 */}
      <div className="col-span-7 rounded-2xl bg-slate-900 border border-slate-800 p-6 space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-extrabold">{t('cash.closingTitle', lang, { date: summary.saleDate })}</h2>
            <p className="text-xs text-slate-400">{t('cash.closingNote', lang)}</p>
          </div>
          <span
            className={`px-3 py-1 rounded-full text-xs font-extrabold ${
              summary.dayStatus === 'OPEN' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-700 text-slate-300'
            }`}
          >
            {t('cash.status', lang, { status: t(summary.dayStatus === 'OPEN' ? 'cash.statusOpen' : 'cash.statusClosed', lang) })}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
            <div className="text-xs text-slate-400">{t('cash.grossSales', lang, { count: summary.receiptCount })}</div>
            <div className="text-lg font-extrabold mt-1">
              {profile.currencySymbol} {summary.grossSales.toLocaleString()}
            </div>
          </div>
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
            <div className="text-xs text-slate-400">{t('cash.refundDeduct', lang, { count: summary.refundCount })}</div>
            <div className="text-lg font-extrabold text-rose-400 mt-1">
              -{profile.currencySymbol} {summary.refundTotal.toLocaleString()}
            </div>
          </div>
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
            <div className="text-xs text-slate-400">{t('cash.netSales', lang)}</div>
            <div className="text-lg font-extrabold text-emerald-400 mt-1">
              {profile.currencySymbol} {summary.netSales.toLocaleString()}
            </div>
          </div>
        </div>

        {(summary.cardCancelTotal ?? 0) > 0 && (
          <div className="rounded-xl bg-slate-950 border border-slate-800 px-4 py-2.5 text-xs text-slate-400">
            {t('cash.cardReapprovalLine', lang, {
              cancel: `${profile.currencySymbol} ${(summary.cardCancelTotal ?? 0).toLocaleString()}`,
              reapproval: `${profile.currencySymbol} ${(summary.cardReapprovalTotal ?? 0).toLocaleString()}`,
            })}
          </div>
        )}

        <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 space-y-2 text-xs">
          <div className="font-bold text-slate-200 mb-1">{t('cash.formulaTitle', lang)}</div>
          <div className="flex justify-between text-slate-400">
            <span>{t('cash.f1', lang)}</span>
            <span>
              +{profile.currencySymbol} {summary.openCash.toLocaleString()}
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>{t('cash.f2', lang)}</span>
            <span>
              +{profile.currencySymbol} {summary.cashSalesTotal.toLocaleString()}
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>{t('cash.f3', lang)}</span>
            <span>
              -{profile.currencySymbol} {summary.cashRefundTotal.toLocaleString()}
            </span>
          </div>
          <div className="flex justify-between text-slate-400">
            <span>{t('cash.f4', lang)}</span>
            <span>
              +{summary.cashInTotal.toLocaleString()} / -{summary.cashOutTotal.toLocaleString()}
            </span>
          </div>
          <div className="flex justify-between text-base font-extrabold text-amber-300 pt-2 border-t border-slate-800">
            <span>{t('cash.expected', lang)}</span>
            <span>
              {profile.currencySymbol} {summary.expectedDrawerCash.toLocaleString()}
            </span>
          </div>
        </div>

        {summary.byTender.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {summary.byTender.map((tn) => (
              <span key={tn.tenderKind} className="px-3 py-1.5 rounded-lg bg-slate-800 text-xs">
                {tn.tenderKind}: <b>{profile.currencySymbol}{tn.amount.toLocaleString()}</b> ({t('cash.countUnit', lang, { count: tn.count })})
              </span>
            ))}
          </div>
        )}

        {summary.dayStatus === 'OPEN' ? (
          <div className="space-y-3 pt-2 border-t border-slate-800">
            {(summary.openTableCount > 0 || summary.heldOrderCount > 0) && (
              <div className="p-3 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-200 text-xs font-semibold">
                {t('cash.openWarn', lang, { tables: summary.openTableCount, held: summary.heldOrderCount })}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 items-end">
              <div>
                <label className="block text-xs font-semibold text-slate-400 mb-1">{t('cash.countedCash', lang)}</label>
                <input
                  type="number"
                  value={countedCashInput}
                  onChange={(e) => setCountedCashInput(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-4 py-2.5 text-base font-extrabold"
                />
              </div>
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                <div className="text-slate-400">{t('cash.overShort', lang)}</div>
                <div className={`text-base font-extrabold ${overShort === 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {overShort > 0 ? '+' : ''}
                  {profile.currencySymbol} {overShort.toLocaleString()}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCloseDay()}
              className="w-full py-3.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-white font-extrabold text-sm"
            >
              {t('cash.closeConfirm', lang)}
            </button>
          </div>
        ) : (
          <div className="space-y-3 pt-2 border-t border-slate-800">
            <label className="block text-xs font-semibold text-slate-400">{t('cash.openCashLabel', lang)}</label>
            <div className="flex gap-3">
              <input
                type="number"
                value={openCashInput}
                onChange={(e) => setOpenCashInput(e.target.value)}
                className="flex-1 rounded-xl bg-slate-950 border border-slate-700 px-4 py-2.5 text-base font-bold"
              />
              <button
                type="button"
                onClick={() => void handleOpenDay()}
                className="px-6 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-sm"
              >
                {t('cash.openStart', lang)}
              </button>
            </div>
          </div>
        )}

        {notice && <div className="p-3 rounded-xl bg-slate-800 text-xs font-semibold text-emerald-300">{notice}</div>}
      </div>
    </div>
  );
}
