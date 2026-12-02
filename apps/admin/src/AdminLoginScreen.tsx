import { useEffect, useState } from 'react';
import { CREDIT_LINE, tr, type CoreDictKey, type UiLang } from '@poscraft-lite/core';
import { adminApi, type AdminAuthStatusDto, type AdminAuthUser, type AdminBootstrapPayload, ADMIN_SERVED_BY_HUB } from './api';
import { LangSelectBox } from './LangSelectBox';

/**
 * 관리자 웹 로그인 화면. 웹용 ID/비밀번호로만 들어온다 (6자리 PIN 은 계산대·사장님앱 전용).
 * 웹 계정이 하나도 없으면 최초 설정 화면을 보여 준다 — 메인 계산대 PC 에서 점주 PIN 을 확인하고 만든다.
 */
export function AdminLoginScreen({
  boot,
  lang,
  onLangChange,
  notice,
  onLoggedIn,
}: {
  boot: AdminBootstrapPayload;
  lang: UiLang;
  onLangChange: (lang: UiLang) => void;
  /** 세션 만료 등으로 되돌아왔을 때 보여 줄 안내 */
  notice: string | null;
  onLoggedIn: (user: AdminAuthUser) => void;
}) {
  const t = (key: CoreDictKey) => tr(key, lang);
  const [status, setStatus] = useState<AdminAuthStatusDto | null>(null);
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [empNo, setEmpNo] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!boot.connectedToHub) return;
    void adminApi.getAuthStatus().then(setStatus, () => setStatus(null));
  }, [boot.connectedToHub]);

  const setupMode = boot.connectedToHub && status?.setupRequired === true;

  const submit = async () => {
    setError(null);
    if (setupMode && password !== confirm) {
      setError(t('adminAuth.setup.mismatch'));
      return;
    }
    setWorking(true);
    try {
      const user = setupMode
        ? await adminApi.setupFirstAccount({ empNo: empNo.trim(), pin: pin.trim(), loginId: loginId.trim().toLowerCase(), password })
        : await adminApi.login(loginId.trim(), password);
      onLoggedIn(user);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  };

  const inputCls = 'w-full rounded-xl bg-slate-950 border border-slate-700 px-4 py-3 text-base font-bold';
  const labelCls = 'block text-xs font-semibold text-slate-400 mb-1';
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') void submit();
  };
  const setupBlocked = setupMode && status?.canSetupHere === false;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-3xl bg-slate-900 border border-slate-800 p-8 shadow-2xl space-y-6">
        <div className="flex items-start justify-between">
          <div>
            <span className="text-xs font-extrabold text-emerald-400 tracking-wider">POSCRAFT LITE ADMIN</span>
            <h1 className="text-2xl font-extrabold mt-0.5">{boot.settings.storeName}</h1>
            <p className="text-xs text-slate-400 mt-1">{setupMode ? t('adminAuth.setup.title') : t('adminAuth.subtitle')}</p>
          </div>
          <LangSelectBox value={lang} langOrder={boot.langOrder} onChange={onLangChange} theme="dark" />
        </div>

        {notice && !error && (
          <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-xs text-amber-100 font-semibold">{notice}</div>
        )}
        {!boot.connectedToHub && (
          <div
            className={`p-3 rounded-xl border text-xs font-semibold ${
              ADMIN_SERVED_BY_HUB ? 'bg-rose-950/50 border-rose-700 text-rose-100' : 'bg-slate-800 border-slate-700 text-slate-300'
            }`}
          >
            {t(ADMIN_SERVED_BY_HUB ? 'adminAuth.hubDown' : 'adminAuth.offline')}
          </div>
        )}
        {setupMode && (
          <p className="text-xs text-slate-300 leading-relaxed">{t(setupBlocked ? 'adminAuth.setup.mainPcOnly' : 'adminAuth.setup.desc')}</p>
        )}

        {!setupBlocked && (
          <div className="space-y-3">
            {setupMode && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>{t('adminAuth.setup.empNo')}</label>
                  <input type="text" autoComplete="off" value={empNo} onChange={(e) => setEmpNo(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>{t('adminAuth.setup.pin')}</label>
                  <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} className={`${inputCls} tracking-widest`} />
                </div>
              </div>
            )}
            <div>
              <label className={labelCls}>{t(setupMode ? 'adminAuth.setup.newId' : 'adminAuth.loginId')}</label>
              <input type="text" autoComplete="username" autoCapitalize="none" value={loginId} onChange={(e) => setLoginId(e.target.value)} onKeyDown={onEnter} className={inputCls} />
              {setupMode && <p className="text-[11px] text-slate-500 mt-1">{t('adminAuth.idRule')}</p>}
            </div>
            <div>
              <label className={labelCls}>{t(setupMode ? 'adminAuth.setup.newPassword' : 'adminAuth.password')}</label>
              <input
                type="password"
                autoComplete={setupMode ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={onEnter}
                className={inputCls}
              />
            </div>
            {setupMode && (
              <div>
                <label className={labelCls}>{t('adminAuth.setup.confirm')}</label>
                <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} onKeyDown={onEnter} className={inputCls} />
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/20 border border-rose-500/40 text-xs text-rose-200 font-semibold">⚠️ {error}</div>
        )}

        {!setupBlocked && (
          <button
            type="button"
            disabled={working}
            onClick={() => void submit()}
            className="w-full py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-extrabold text-base"
          >
            {working ? t('adminAuth.working') : t(setupMode ? 'adminAuth.setup.submit' : 'adminAuth.login')}
          </button>
        )}
        <p className="text-center text-[11px] text-slate-500">{CREDIT_LINE}</p>
      </div>
    </div>
  );
}
