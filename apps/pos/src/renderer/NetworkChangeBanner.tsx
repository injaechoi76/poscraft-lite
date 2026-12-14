import { useState } from 'react';
import { startMenuShortcutName, tr, type NetworkChangeNoticeDto, type UiLang } from '@poscraft-lite/core';

/** 확인을 누른 알림 (감지 시각으로 구분 — 다음에 또 바뀌면 다시 보인다) */
const ACK_KEY = 'poscraft_lite_network_change_ack';

/**
 * 공유기(네트워크) 교체 안내 — 허브가 매장 대역이 바뀐 것을 알아채면 24시간 동안 계산대에 순서를 보여 준다 (관리자 웹과 같은 문구).
 */
export function NetworkChangeBanner({ notice, lang }: { notice: NetworkChangeNoticeDto | null | undefined; lang: UiLang }) {
  const [acked, setAcked] = useState(() => window.localStorage.getItem(ACK_KEY));
  if (!notice || acked === notice.detectedAt) return null;
  return (
    <div className="rounded-2xl bg-sky-950/80 border border-sky-500/40 p-4 text-xs text-sky-100 space-y-1">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-extrabold text-sky-50">{tr('net.change.title', lang)}</span>
        <button
          type="button"
          onClick={() => {
            window.localStorage.setItem(ACK_KEY, notice.detectedAt);
            setAcked(notice.detectedAt);
          }}
          className="shrink-0 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-extrabold"
        >
          {tr('net.change.dismiss', lang)}
        </button>
      </div>
      <div className="font-bold text-sky-50">{tr('net.change.addr', lang, { urls: notice.hubUrls.join(' · ') })}</div>
      <div>{tr('net.change.step1', lang)}</div>
      <div>{tr('net.change.step2', lang)}</div>
      <div>{tr('net.change.step3', lang)}</div>
      {/* 바로가기 이름은 화면 언어가 아니라 설치 때 고른 국가로 설치 프로그램이 정한 실제 이름 (허브가 알림에 싣는 installCountry) */}
      <div>{tr('net.change.step4', lang, { shortcut: startMenuShortcutName('rebind', notice.installCountry) })}</div>
      {notice.hubUrls.length > 1 && <div className="font-bold text-amber-300">{tr('net.change.multi', lang)}</div>}
    </div>
  );
}
