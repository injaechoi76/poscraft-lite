import { useCallback, useEffect, useRef, useState } from 'react';
import { tr, type CoreDictKey, type UiLang } from '@poscraft-lite/core';
import { adminApi, type ExternalAccessStatusDto } from './api';
import { QrCodeSvg } from './QrCodeSvg';

/** 장비 설정은 매장주(점주)로 로그인했을 때만 (2026-11-30 사용자 결정 — 사번 · PIN 을 다시 받지 않는다. 허브도 세션으로 확인한다) */
const isOwnerNow = (): boolean => Boolean(adminApi.getSavedSession()?.isAdmin);

/** 주소 만드는 방법 — 고른 것 하나만 보인다 */
type Method = 'login' | 'token';

const STATE_BADGE: Record<ExternalAccessStatusDto['connectionState'], { label: CoreDictKey; cls: string }> = {
  STOPPED: { label: 'ext.state.STOPPED', cls: 'bg-slate-200 text-slate-700' },
  STARTING: { label: 'ext.state.STARTING', cls: 'bg-amber-100 text-amber-800' },
  RUNNING: { label: 'ext.state.RUNNING', cls: 'bg-emerald-100 text-emerald-800' },
  ERROR: { label: 'ext.state.ERROR', cls: 'bg-rose-100 text-rose-800' },
};

function formatLocal(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : '-';
}

/** 허브가 외부 접속 설정 변경을 메인 계산대 PC(loopback)에서 온 요청만 받는다 */
const ON_MAIN_PC = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

/**
 * 사장님앱 외부 접속 설정 카드 — 매장주 본인의 Cloudflare 계정에 고정 주소(매장ID.계정ID.workers.dev)를 만들어 연결한다.
 * 위: 켜기 · 끄기 스위치. 아래: 주소 만드는 방법(원터치 로그인 · 토큰) 중 고른 것만 보인다.
 * 매장주(점주)로 로그인한 세션이면 사번 · PIN 없이 된다(허브가 세션으로 확인).
 */
export function ExternalAccessCard({ lang, onToast }: { lang: UiLang; onToast: (m: string) => void }) {
  const t = (key: CoreDictKey, vars?: Record<string, string | number>) => tr(key, lang, vars);
  // 지금 로그인한 계정이 매장주인지 — 그릴 때마다 본다 (파일을 불러올 때 한 번만 보면 로그인 전 값으로 굳는다)
  const IS_OWNER = isOwnerNow();
  const [status, setStatus] = useState<ExternalAccessStatusDto | null>(null);
  const [method, setMethod] = useState<Method>('login');
  const [cfApiToken, setCfApiToken] = useState('');
  const [storeId, setStoreId] = useState('');
  /** 토큰 방법: 붙여 넣은 토큰의 계정 ID (자동으로 채움 · 고칠 수 없음) */
  const [tokenAccountId, setTokenAccountId] = useState('');
  const [tokenAccountError, setTokenAccountError] = useState('');
  const [deviceLabel, setDeviceLabel] = useState('');
  const [pair, setPair] = useState<{ pairUrl: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Cloudflare 공식 로그인을 쓸 수 있는지 · 로그인 창을 연 시각(결과를 기다리는 동안) */
  const [oauthReady, setOauthReady] = useState(false);
  const [oauthWaitingSince, setOauthWaitingSince] = useState<string | null>(null);
  /** 브라우저가 로그인 창(팝업)을 막았을 때 직접 여는 링크 주소 */
  const [oauthBlockedUrl, setOauthBlockedUrl] = useState<string | null>(null);
  /** 링크를 보이는 까닭 — 브라우저가 팝업을 막음 · 동의 화면으로 보내기 전에 로그인 창이 닫힘 */
  const [oauthIssue, setOauthIssue] = useState<'blocked' | 'closed'>('blocked');
  const oauthPopup = useRef<Window | null>(null);
  /** 같은 결과를 두 번 알리지 않게 (끝 페이지 알림 · 3초 읽기가 겹칠 때) */
  const oauthHandled = useRef<string | null>(null);

  const refresh = useCallback(async (syncForm: boolean) => {
    try {
      const next = await adminApi.getExternalAccess();
      setStatus(next);
      // 이미 만든 주소가 있으면 매장 ID 를 채워 둔다 (다시 만들 때 다시 적지 않게)
      if (syncForm && next.relayWorkerName) setStoreId((cur) => cur || next.relayWorkerName!);
    } catch {
      // 허브 미연결(오프라인 미리보기)에서는 카드만 비활성으로 둔다
    }
  }, []);

  useEffect(() => {
    void refresh(true);
    void adminApi.getCloudflareLoginResult().then(
      (r) => {
        setOauthReady(r.ready);
        if (!r.ready) setMethod('token');
      },
      () => setOauthReady(false),
    );
  }, [refresh]);

  // 로그인 창을 연 뒤에는 결과(주소 만들기 성공 · 실패)를 허브에서 읽는다 (최대 10분)
  const checkOauthResult = useCallback(async () => {
    if (!oauthWaitingSince || oauthHandled.current === oauthWaitingSince) return;
    if (Date.now() - Date.parse(oauthWaitingSince) > 10 * 60_000) {
      setOauthWaitingSince(null);
      setOauthBlockedUrl(null);
      return;
    }
    const r = await adminApi.getCloudflareLoginResult().catch(() => null);
    if (r?.last && Date.parse(r.last.at) >= Date.parse(oauthWaitingSince) && oauthHandled.current !== oauthWaitingSince) {
      oauthHandled.current = oauthWaitingSince;
      setOauthWaitingSince(null);
      setOauthBlockedUrl(null);
      onToast(r.last.ok ? t('ext.toast.deployed') : t('ext.toast.failed', { label: t('ext.oauth.button'), error: r.last.message }));
      await refresh(true);
    }
  }, [oauthWaitingSince, onToast, refresh]);

  // 3초마다 읽고, 로그인 창의 끝 페이지(허브 · 같은 출처)가 BroadcastChannel 로 알리면 바로 읽는다 — 알림 내용은 믿지 않고 허브 결과로.
  // 관리자 웹을 다른 출처(127.0.0.1 · LAN 주소)로 열었으면 알림이 오지 않지만 3초 읽기로 반영된다
  useEffect(() => {
    if (!oauthWaitingSince) return;
    const timer = window.setInterval(() => void checkOauthResult(), 3000);
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('poscraft-cf-login');
      channel.onmessage = () => void checkOauthResult();
    } catch {
      channel = null;
    }
    return () => {
      window.clearInterval(timer);
      channel?.close();
    };
  }, [oauthWaitingSince, checkOauthResult]);

  // 연결되는 동안과 QR 을 띄워 둔 동안에는 상태(연결됨 · 등록된 기기)를 자동으로 다시 읽는다
  const shouldPoll = status?.connectionState === 'STARTING' || status?.connectionState === 'ERROR' || pair !== null;
  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => void refresh(false), 2500);
    return () => window.clearInterval(timer);
  }, [shouldPoll, refresh]);

  // 등록 코드가 만료되면 QR 을 치운다
  useEffect(() => {
    if (!pair) return;
    const remain = new Date(pair.expiresAt).getTime() - Date.now();
    const timer = window.setTimeout(() => setPair(null), Math.max(0, remain));
    return () => window.clearTimeout(timer);
  }, [pair]);

  // 토큰 방법: 토큰을 붙여 넣으면 그 계정의 계정 ID 를 읽어 칸을 채운다 (읽기만 — Cloudflare 에서 아무것도 바꾸지 않는다)
  useEffect(() => {
    const token = cfApiToken.trim();
    setTokenAccountId('');
    setTokenAccountError('');
    if (method !== 'token' || token.length < 20 || !IS_OWNER || !ON_MAIN_PC) return;
    const timer = window.setTimeout(() => {
      adminApi.inspectExternalRelayAccount({ apiToken: token, ...(storeId.trim() ? { storeId: storeId.trim() } : {}) }).then(
        (r) => setTokenAccountId(r.accountSubdomain),
        (e: Error) => setTokenAccountError(e.message),
      );
    }, 600);
    return () => window.clearTimeout(timer);
  }, [cfApiToken, method, IS_OWNER]);

  // 매장주 세션이면 허브가 확인한다 — 사번 · PIN 을 보내지 않는다
  const run = async (labelKey: CoreDictKey, action: () => Promise<void>) => {
    if (!IS_OWNER) {
      onToast(t('dev.ownerOnly'));
      return;
    }
    setBusy(true);
    try {
      await action();
    } catch (e) {
      onToast(t('ext.toast.failed', { label: t(labelKey), error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  // 켜기 · 끄기 스위치 (켜기는 주소를 만든 적이 있을 때만 — 토큰 · 로그인 없이 같은 주소로 다시 붙는다)
  const toggle = (on: boolean) =>
    run('ext.switch.label', async () => {
      const next = await adminApi.putExternalAccess({ mode: on ? 'RELAY' : 'OFF' });
      setStatus(next);
      setPair(null);
      onToast(t(next.mode === 'OFF' ? 'ext.toast.off' : 'ext.toast.on'));
    });

  const deployRelay = () =>
    run('ext.btn.deploy', async () => {
      const next = await adminApi.deployExternalRelay({ apiToken: cfApiToken.trim(), storeId: storeId.trim() });
      setStatus(next);
      setCfApiToken('');
      setPair(null);
      onToast(t('ext.toast.deployed'));
    });

  // Cloudflare 공식 로그인: 매장주가 본인 Cloudflare 계정으로 동의하면 허브가 주소를 만든다 (토큰을 복사 · 붙여넣지 않는다)
  // 작은 로그인 창(팝업)을 화면 가운데 연다. 누르자마자 빈 창을 열어야 브라우저가 팝업으로 막지 않고, 막혔는지도 알 수 있다.
  // 로그인 창이 이 화면을 건드리지 못하게 opener 를 끊고 동의 화면으로 보낸다(Cloudflare 화면은 COOP 로 어차피 끊긴다).
  // [다시 열기](reopen): 예전 로그인 창에 아직 닿으면(동의 화면으로 가기 전) 그 창을 다시 쓴다. Cloudflare 화면(COOP)에 들어간 창은
  // 닫을 수도 이름으로 다시 쓸 수도 없어(Chrome · Edge 159 시험) 새 창을 열고 예전 창을 닫으라고 알린다 — 허브는 최근 요청만 받는다.
  const startCloudflareLogin = (reopen = false) => {
    let popup: Window | null = null;
    /** 예전 빈 창을 다시 썼으면 새 창이 아니다 — '예전 창 닫으세요' 대신 '열었습니다' */
    let reused = false;
    if (IS_OWNER) {
      const reuse = oauthPopup.current && !oauthPopup.current.closed ? oauthPopup.current : null;
      if (reuse) {
        popup = reuse;
        reused = true;
        popup.focus();
      } else {
        const w = 520;
        const h = 720;
        const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
        const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
        popup = window.open('about:blank', 'poscraft-cf-login', `popup,width=${w},height=${h},left=${left},top=${top}`);
        if (popup) popup.opener = null;
      }
      oauthPopup.current = popup;
    }
    return run('ext.oauth.button', async () => {
      const startedAt = new Date().toISOString();
      let r: { authorizeUrl: string };
      try {
        r = await adminApi.startCloudflareLogin({ storeId: storeId.trim() });
      } catch (e) {
        popup?.close();
        throw e;
      }
      // 동의 화면으로 실제로 보냈을 때만 "열었습니다" — 막혔거나(창 없음) 시작 전에 사용자가 창을 닫았으면 링크와 그 까닭을 보인다
      const sent = Boolean(popup && !popup.closed);
      if (sent) {
        popup!.location.href = r.authorizeUrl;
        setOauthBlockedUrl(null);
      } else {
        setOauthIssue(popup ? 'closed' : 'blocked');
        setOauthBlockedUrl(r.authorizeUrl);
      }
      setOauthWaitingSince(startedAt);
      onToast(t(sent ? (reopen && !reused ? 'ext.oauth.reopened' : 'ext.oauth.opened') : popup ? 'ext.oauth.closedEarly' : 'ext.oauth.blocked'));
    });
  };

  const cancelCloudflareLogin = () => {
    setOauthWaitingSince(null);
    setOauthBlockedUrl(null);
    try {
      oauthPopup.current?.close();
    } catch {
      // 이미 닫힘
    }
    oauthPopup.current = null;
  };

  const createPair = () =>
    run('ext.btn.makeQr', async () => {
      setPair(await adminApi.createExternalPairCode({ ...(deviceLabel.trim() ? { label: deviceLabel.trim() } : {}) }));
    });

  const revoke = (deviceId: string, label: string) =>
    run('ext.btn.revoke', async () => {
      setStatus(await adminApi.revokeExternalDevice(deviceId));
      onToast(t('ext.toast.revoked', { label }));
    });

  const badge = STATE_BADGE[status?.connectionState ?? 'STOPPED'];
  const running = status?.connectionState === 'RUNNING' && Boolean(status.publicUrl);
  const isOn = status?.mode === 'RELAY';
  const hasAddress = Boolean(status?.relayWorkerUrl);
  const locked = busy || !ON_MAIN_PC || !IS_OWNER;
  const inputCls = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm disabled:bg-slate-100 disabled:text-slate-500';
  const labelCls = 'text-xs font-bold text-slate-700';
  const hintCls = 'text-[11px] text-slate-500 leading-relaxed';
  const primaryBtn = 'shrink-0 px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white text-sm font-extrabold';
  const sid = storeId.trim() || 'store-id';
  const storeIdOk = storeId.trim().length >= 3;
  const shownAddress = status?.publicUrl ?? status?.relayWorkerUrl ?? null;

  const storeIdField = (
    <label className="block">
      <span className={labelCls}>{t('ext.relay.storeIdLabel')}</span>
      <input
        value={storeId}
        onChange={(e) => setStoreId(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))}
        placeholder={t('ext.relay.storeIdPlaceholder')}
        maxLength={30}
        autoComplete="off"
        className={inputCls}
      />
    </label>
  );
  const preview = (url: string) => (
    <div className="px-3 py-2 rounded-lg bg-slate-100 text-xs font-bold text-slate-800 break-all">{t('ext.relay.preview', { url })}</div>
  );
  const methods: { id: Method; label: CoreDictKey }[] = [
    ...(oauthReady ? [{ id: 'login' as const, label: 'ext.method.login' as const }] : []),
    { id: 'token', label: 'ext.method.token' },
  ];

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
      {/* 제목 · 상태 · 켜기/끄기 스위치 */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-extrabold text-slate-900">🌐 {t('ext.card.title')}</h3>
            <span className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-extrabold ${badge.cls}`}>{t(badge.label)}</span>
          </div>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">{t(isOn ? 'ext.switch.onDesc' : 'ext.switch.offDesc')}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isOn}
          aria-label={t('ext.switch.label')}
          disabled={locked || (!isOn && !hasAddress)}
          onClick={() => void toggle(!isOn)}
          title={!isOn && !hasAddress ? t('ext.switch.needAddress') : undefined}
          className={`relative shrink-0 w-12 h-7 rounded-full transition-colors disabled:opacity-50 ${isOn ? 'bg-emerald-500' : 'bg-slate-300'}`}
        >
          <span className={`absolute top-1 w-5 h-5 rounded-full bg-white transition-all ${isOn ? 'left-6' : 'left-1'}`} />
        </button>
      </div>

      {!IS_OWNER && (
        <div className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-700">🔒 {t('dev.ownerOnly')}</div>
      )}
      {!ON_MAIN_PC && (
        <div className="px-3 py-2 rounded-lg bg-slate-100 border border-slate-300 text-xs font-bold text-slate-700">🔒 {t('ext.card.mainPcOnly')}</div>
      )}
      {status?.connectionMessage && (
        <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs font-bold text-amber-900">{status.connectionMessage}</div>
      )}
      {!isOn && !hasAddress && <p className={hintCls}>{t('ext.switch.needAddress')}</p>}

      {/* 지금 주소 */}
      {shownAddress && (
        <div className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
          <code className="text-xs font-bold text-emerald-800 break-all">{shownAddress}</code>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(shownAddress);
              onToast(t('ext.toast.copied'));
            }}
            className="shrink-0 px-2.5 py-1 rounded-md bg-white border border-emerald-300 text-[11px] font-bold text-emerald-800"
          >
            {t('ext.btn.copyAddress')}
          </button>
        </div>
      )}

      {shownAddress && status?.canConfirmLocalRelay && !status.localRelayConfirmed && !isOn && (
        <button type="button" disabled={locked} className={primaryBtn} onClick={() => {
          if (window.confirm(t('ext.local.confirm', { url: shownAddress }))) {
            void run('ext.local.use', async () => setStatus(await adminApi.confirmLocalRelay(shownAddress)));
          }
        }}>{t('ext.local.use')}</button>
      )}

      {/* 주소 만들기 · 바꾸기 — 고른 방법만 보인다 */}
      <div className="space-y-3">
        <div className="text-xs font-extrabold text-slate-800">{t('ext.method.title')}</div>
        <div className="flex gap-1 p-1 rounded-xl bg-slate-100">
          {methods.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMethod(m.id)}
              className={`flex-1 px-3 py-2 rounded-lg text-xs font-extrabold ${
                method === m.id ? 'bg-white text-slate-900 border border-slate-300' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {t(m.label)}
            </button>
          ))}
        </div>

        {method === 'login' && (
          <div className="space-y-2">
            <div className="flex items-end gap-3">
              <div className="flex-1">{storeIdField}</div>
              <button type="button" disabled={locked || !storeIdOk || oauthWaitingSince !== null} onClick={() => void startCloudflareLogin()} className={primaryBtn}>
                {oauthWaitingSince ? t('ext.oauth.waiting') : `☁️ ${t('ext.oauth.button')}`}
              </button>
            </div>
            {oauthWaitingSince && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {oauthBlockedUrl && (
                  <>
                    <span className="font-bold text-amber-700">{t(oauthIssue === 'closed' ? 'ext.oauth.closedEarly' : 'ext.oauth.blocked')}</span>
                    <a href={oauthBlockedUrl} target="_blank" rel="noopener noreferrer" className="font-extrabold text-orange-600 underline">
                      {t('ext.oauth.openLink')}
                    </a>
                  </>
                )}
                <button type="button" disabled={locked || !storeIdOk} onClick={() => void startCloudflareLogin(true)} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-bold text-slate-700 disabled:opacity-50">
                  {t('ext.oauth.reopen')}
                </button>
                <button type="button" onClick={cancelCloudflareLogin} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-bold text-slate-500">
                  {t('ext.oauth.cancel')}
                </button>
              </div>
            )}
            {preview(`https://${sid}.${t('ext.relay.loginAccountId')}.workers.dev`)}
            <p className={hintCls}>{t('ext.oauth.help')}</p>
          </div>
        )}

        {method === 'token' && (
          <div className="space-y-2">
            <a
              href={status?.apiTokenTemplateUrl ?? 'https://dash.cloudflare.com/profile/api-tokens'}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-block px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-xs font-extrabold"
            >
              ☁️ {t('ext.relay.openToken')}
            </a>
            <div className="grid grid-cols-3 gap-3 items-end">
              <label className="block">
                <span className={labelCls}>{t('ext.relay.tokenLabel')}</span>
                <input type="password" autoComplete="off" value={cfApiToken} onChange={(e) => setCfApiToken(e.target.value)} className={inputCls} />
              </label>
              {storeIdField}
              <label className="block">
                <span className={labelCls}>{t('ext.relay.accountIdLabel')}</span>
                <input value={tokenAccountId} disabled readOnly className={inputCls} />
              </label>
            </div>
            {preview(`https://${sid}.${tokenAccountId || t('ext.relay.loginAccountId')}.workers.dev`)}
            {tokenAccountError && <p className="text-[11px] font-bold text-rose-700">{tokenAccountError}</p>}
            <div className="flex items-center justify-between gap-3">
              <p className={hintCls}>{t('ext.relay.accountIdHelp')}</p>
              <button type="button" disabled={locked || cfApiToken.trim().length < 20 || !storeIdOk} onClick={() => void deployRelay()} className={primaryBtn}>
                {t('ext.btn.deploy')}
              </button>
            </div>
          </div>
        )}
      </div>

      {running && (
        <div className="grid grid-cols-12 gap-4 p-4 rounded-xl bg-emerald-50 border border-emerald-200">
          <div className="col-span-8 space-y-3">
            <div className="flex items-end gap-2">
              <label className="block flex-1">
                <span className={labelCls}>{t('ext.device.nameLabel')}</span>
                <input
                  value={deviceLabel}
                  onChange={(e) => setDeviceLabel(e.target.value)}
                  placeholder={t('ext.device.namePlaceholder')}
                  maxLength={40}
                  className={inputCls}
                />
              </label>
              <button
                type="button"
                disabled={locked}
                onClick={() => void createPair()}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-extrabold"
              >
                📱 {t('ext.btn.makeQr')}
              </button>
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">{t('ext.qr.help')}</p>
          </div>
          <div className="col-span-4 flex flex-col items-center justify-center">
            {pair ? (
              <>
                <QrCodeSvg value={pair.pairUrl} size={150} fallbackText={t('ext.qr.tooLong')} />
                <span className="text-[11px] font-bold text-slate-700 mt-2">{t('ext.qr.expires', { time: formatLocal(pair.expiresAt) })}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(pair.pairUrl);
                    onToast(t('ext.toast.copied'));
                  }}
                  className="mt-1.5 px-2.5 py-1 rounded-md bg-white border border-slate-300 text-[11px] font-bold text-slate-700"
                >
                  {t('ext.btn.copyLink')}
                </button>
              </>
            ) : (
              <span className="text-[11px] text-slate-500 text-center">{t('ext.qr.hint')}</span>
            )}
          </div>
        </div>
      )}

      {status && status.devices.length > 0 && (
        <div>
          <div className="text-xs font-bold text-slate-700 mb-1.5">{t('ext.devices.title', { count: status.devices.length })}</div>
          <div className="rounded-xl border border-slate-200 divide-y divide-slate-200">
            {status.devices.map((d) => (
              <div key={d.deviceId} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">{d.label}</div>
                  <div className="text-[11px] text-slate-500">
                    {t('ext.devices.meta', {
                      created: formatLocal(d.createdAt),
                      by: d.pairedBy,
                      seen: formatLocal(d.lastSeenAt),
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void revoke(d.deviceId, d.label)}
                  className="shrink-0 px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-bold disabled:opacity-50"
                >
                  {t('ext.btn.revoke')}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
