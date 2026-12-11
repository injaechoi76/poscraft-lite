import { StrictMode, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CREDIT_LINE, LITE_NETWORK_DEFAULTS, UI_LANG_CODES, canAccessAdminNav, tr, type CoreDictKey, type UiLang } from '@poscraft-lite/core';
import { ADMIN_SESSION_ENDED_EVENT, adminApi, setAdminApiLang, type AdminAuthUser, type AdminBootstrapPayload } from './api';
import { AdminAccountModal } from './AdminAccountModal';
import { AdminLoginScreen } from './AdminLoginScreen';
import { LangSelectBox } from './LangSelectBox';
import { LogoutIcon } from './LogoutIcon';
import { CatalogSection, DashboardSection, TablesSection } from './CatalogTablesStaffSections';
import { AdsAndBannersSection, PrintersAndStationsSection } from './PrintersAdsSections';
import { MembersSection, StaffSection } from './MembersStaffSections';
import { ReportsSection, SettingsSection } from './SettingsReportsBackupSections';
import { TwoPcBanner } from './TwoPcSyncCard';
import { NetworkChangeBanner } from './NetworkChangeBanner';
import { SetupWizard } from './SetupWizard';
import { RestoreBackupModal } from './RestoreBackupModal';
import { t } from './i18n';
import './styles.css';

type AdminNavId =
  | 'dashboard'
  | 'settings'
  | 'printers'
  | 'ads'
  | 'catalog'
  | 'tables'
  | 'reports'
  | 'members'
  | 'staff';

function AdminApp() {
  const [boot, setBoot] = useState<AdminBootstrapPayload | null>(null);
  const [adminUser, setAdminUser] = useState<AdminAuthUser | null>(() => adminApi.getSavedSession());
  const [sessionEnded, setSessionEnded] = useState(false);
  const [showAccountModal, setShowAccountModal] = useState(false);
  const [lang, setLang] = useState<UiLang>('ko');
  const [activeNav, setActiveNav] = useState<AdminNavId>('dashboard');
  const [showBackupModal, setShowBackupModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [backupDirInput, setBackupDirInput] = useState('./backup');
  const [runningBackup, setRunningBackup] = useState(false);
  const [lastBackupFile, setLastBackupFile] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  const refresh = useCallback(async (resetLang = false) => {
    const data = await adminApi.bootstrap();
    setBoot(data);
    setBackupDirInput(data.settings.backupDir ?? './backup');
    if (resetLang) {
      setLang(data.langOrder[0] ?? 'ko');
    } else {
      setLang((prev) => (data.langOrder.includes(prev) ? prev : (data.langOrder[0] ?? 'ko')));
    }
    if (!data.settings.memberEnabled) {
      setActiveNav((cur) => (cur === 'members' ? 'settings' : cur));
    }
  }, []);

  useEffect(() => {
    void refresh(true);
    const unsub = adminApi.subscribeRealtime(() => {
      void refresh(false);
    });
    return unsub;
  }, [refresh]);

  useEffect(() => {
    setAdminApiLang(lang);
  }, [lang]);

  // 저장된 세션으로 다시 열 때(새로고침): 첫 화면 정보를 읽은 뒤 이 계정이 고른 언어로 맞춘다
  const savedLangAppliedRef = useRef(false);
  useEffect(() => {
    if (savedLangAppliedRef.current || !boot || !adminUser) return;
    savedLangAppliedRef.current = true;
    const saved = UI_LANG_CODES.find((c) => c === adminUser.uiLang);
    if (saved && boot.langOrder.includes(saved)) setLang(saved);
  }, [boot, adminUser]);

  /** 로그인한 뒤 언어를 바꾸면 이 계정에 남긴다 (허브에 닿지 않으면 화면만 바꾼다) */
  const changeLang = (next: UiLang) => {
    setLang(next);
    if (adminUser) void adminApi.saveMyLang(next).catch(() => undefined);
  };

  useEffect(() => {
    const onEnded = () => {
      setShowAccountModal(false);
      setSessionEnded(true);
      setAdminUser(null);
    };
    window.addEventListener(ADMIN_SESSION_ENDED_EVENT, onEnded);
    return () => window.removeEventListener(ADMIN_SESSION_ENDED_EVENT, onEnded);
  }, []);

  // 처음 설정 마법사: 로그인한 뒤 아직 안 마친 새 매장이면 한 번 저절로 띄운다 (건너뛰면 왼쪽 아래 버튼으로 다시 연다)
  const loggedInId = adminUser?.employeeId ?? null;
  const hubConnected = boot?.connectedToHub ?? false;
  useEffect(() => {
    if (!loggedInId || !hubConnected) return;
    let alive = true;
    adminApi
      .getSetupStatus()
      .then((st) => {
        if (alive && st?.autoOpen) setShowSetup(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [loggedInId, hubConnected]);

  if (!boot) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-600 flex items-center justify-center text-sm font-semibold">
{t('main.loading', lang)}
      </div>
    );
  }

  const handleLoggedIn = (user: AdminAuthUser) => {
    setSessionEnded(false);
    setAdminUser(user);
    // 이 계정이 지난번에 고른 언어로 연다. 아직 고른 적이 없으면 로그인 화면에서 고른 언어를 이 계정에 남긴다
    const saved = UI_LANG_CODES.find((c) => c === user.uiLang);
    if (saved && boot.langOrder.includes(saved)) setLang(saved);
    else void adminApi.saveMyLang(lang).catch(() => undefined);
    // 사원·역할·기기 목록은 로그인한 뒤에만 허브가 내준다 — 로그인 직후 다시 읽는다
    void refresh(false);
    if (!canAccessAdminNav(user, activeNav)) {
      const firstAllowed = (
        ['dashboard', 'reports', 'catalog', 'tables', 'printers', 'ads', 'members', 'settings', 'staff'] as AdminNavId[]
      ).find((id) => canAccessAdminNav(user, id));
      setActiveNav(firstAllowed ?? 'dashboard');
    }
  };

  if (!adminUser) {
    return (
      <AdminLoginScreen
        boot={boot}
        lang={lang}
        onLangChange={setLang}
        notice={sessionEnded ? tr('adminAuth.sessionEnded', lang) : null}
        onLoggedIn={handleLoggedIn}
      />
    );
  }

  // 사용자 요청 확정 순서 + 로그인 계정의 역할별 menuPermissions 실시간 필터링
  const navItems: { id: AdminNavId; key: CoreDictKey; hidden?: boolean }[] = [
    { id: 'dashboard', key: 'admin.nav.dashboard', hidden: !canAccessAdminNav(adminUser, 'dashboard') },
    { id: 'reports', key: 'admin.nav.reports', hidden: !canAccessAdminNav(adminUser, 'reports') },
    { id: 'settings', key: 'admin.nav.settings', hidden: !canAccessAdminNav(adminUser, 'settings') },
    { id: 'catalog', key: 'admin.nav.catalog', hidden: !canAccessAdminNav(adminUser, 'catalog') },
    { id: 'printers', key: 'admin.nav.printers', hidden: !canAccessAdminNav(adminUser, 'printers') },
    { id: 'tables', key: 'admin.nav.tables', hidden: !canAccessAdminNav(adminUser, 'tables') },
    { id: 'ads', key: 'admin.nav.ads', hidden: !canAccessAdminNav(adminUser, 'ads') },
    { id: 'members', key: 'admin.nav.members', hidden: !boot.settings.memberEnabled || !canAccessAdminNav(adminUser, 'members') },
    { id: 'staff', key: 'admin.nav.staff', hidden: !canAccessAdminNav(adminUser, 'staff') },
  ];

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      <aside className="w-68 shrink-0 sticky top-0 h-screen overflow-y-auto bg-slate-900 text-slate-100 flex flex-col justify-between p-5">
        <div>
          <div className="mb-5">
            <div className="flex items-center justify-between">
              <h1 className="text-lg font-extrabold text-emerald-400">POSCraft Lite</h1>
              <span
                className={`h-2.5 w-2.5 rounded-full ${boot.connectedToHub ? 'bg-emerald-400' : 'bg-amber-400'}`}
                title={boot.connectedToHub ? t('main.hubConnected', lang) : t('main.previewMode', lang)}
              />
            </div>
            <p className="text-xs text-slate-400 mt-0.5">{boot.settings.storeName} · {t('main.storeAdmin', lang)}</p>
          </div>

          <nav className="space-y-1">
            {navItems
              .filter((n) => !n.hidden)
              .map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveNav(item.id)}
                  className={`w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-bold transition ${
                    activeNav === item.id ? 'bg-emerald-500 text-slate-950 font-extrabold shadow' : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  {tr(item.key, lang)}
                </button>
              ))}
          </nav>
        </div>

        {/* 왼쪽 하단: 컴팩트 자동 백업 설정 위젯 + 허브 동기화 상태 */}
        <div className="border-t border-slate-800 pt-3.5 space-y-2.5">
          {boot.connectedToHub && canAccessAdminNav(adminUser, 'settings') && (
            <button
              type="button"
              onClick={() => setShowSetup(true)}
              className="w-full flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700/80 text-[11px] font-bold text-slate-200 transition"
            >
              <span>🧭</span>
              <span>{t('sw.reopen', lang)}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowBackupModal(true)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700/80 text-[11px] font-bold text-slate-200 transition"
          >
            <span className="inline-flex items-center gap-1.5">
              <span>💾</span>
<span>{t('main.autoBackupSetting', lang)}</span>
            </span>
            <span className="px-1.5 py-0.5 rounded bg-slate-900 text-[10px] text-emerald-400 font-mono">
{t('main.keepDays', lang, { n: boot.settings.backupRetentionDays })}
            </span>
          </button>

          <div className="text-[11px] text-slate-400 space-y-0.5 px-0.5">
            <div className="font-semibold text-slate-300">
              {boot.connectedToHub ? `🟢 ${t('main.syncLive', lang)}` : `🟡 ${t('main.standalonePreview', lang)}`}
            </div>
            <div className="text-[10px] text-slate-500">
{t('main.netTracking', lang, { port: LITE_NETWORK_DEFAULTS.MAIN_POS_PORT })}
            </div>
          </div>
          <div className="text-[10px] text-slate-500 px-0.5 pt-2 border-t border-slate-800">{CREDIT_LINE}</div>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        {boot.settings.paymentTestMode !== 'OFF' && (
          <div className="bg-amber-400 text-slate-950 text-center text-xs font-extrabold py-1.5">
            ⚠️ {tr('payment.testBanner', lang)} ({boot.settings.paymentTestMode})
          </div>
        )}

        <header className="bg-white border-b border-slate-200 px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-sm font-bold text-slate-800">{tr('app.subtitle', lang)}</span>
          </div>
          <div className="flex items-center gap-2.5">
            <span className="px-3 py-1.5 rounded-xl bg-slate-100 text-xs font-bold text-slate-700">
              👤 {adminUser.name} ({adminUser.roleName || adminUser.empNo})
            </span>
            {boot.connectedToHub && (
              <button
                type="button"
                onClick={() => setShowAccountModal(true)}
                className="px-3 py-1.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-600"
              >
                🔑 {tr('adminAuth.myAccount', lang)}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void adminApi.logout();
                setAdminUser(null);
              }}
              className="inline-flex items-center px-3 py-1.5 rounded-xl border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-600"
            >
              <LogoutIcon size={16} />
              <span className="ml-1.5">{tr('adminAuth.logout', lang)}</span>
            </button>
            <LangSelectBox value={lang} langOrder={boot.langOrder} onChange={changeLang} theme="light" />
          </div>
        </header>

        {showAccountModal && (
          <AdminAccountModal
            lang={lang}
            adminUser={adminUser}
            employees={boot.employees}
            roles={boot.roles}
            onClose={() => setShowAccountModal(false)}
            onToast={showToast}
          />
        )}

        {toast && (
          <div className="fixed bottom-6 right-6 z-50 px-5 py-3 rounded-2xl bg-slate-900 text-emerald-300 text-xs font-extrabold shadow-xl">
            ✓ {toast}
          </div>
        )}

        {showRestoreModal && <RestoreBackupModal lang={lang} onClose={() => setShowRestoreModal(false)} />}

        {showBackupModal && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">💾 {t('main.backupModalTitle', lang)}</h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
{t('main.backupModalDesc', lang)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowBackupModal(false)}
                  className="text-xs font-bold text-slate-400 hover:text-slate-700 px-2 py-1"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-600">{t('main.backupRetention', lang)}</label>
                <div className="grid grid-cols-2 gap-2">
                  {([15, 30] as const).map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={async () => {
                        await adminApi.patchSettings({ backupRetentionDays: days, backupDir: backupDirInput });
                        await refresh(false);
                        showToast(t('main.retentionSaved', lang, { n: days }));
                      }}
                      className={`py-2 rounded-xl text-xs font-extrabold border ${
                        boot.settings.backupRetentionDays === days
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-slate-50 text-slate-700 border-slate-200'
                      }`}
                    >
                      {days === 15 ? t('bak.keep15', lang) : t('bak.keep30', lang)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-600">{t('main.backupDirLabel', lang)}</label>
                <input
                  type="text"
                  value={backupDirInput}
                  onChange={(e) => setBackupDirInput(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>

              {lastBackupFile && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 font-semibold break-all">
{t('main.lastBackupDone', lang, { file: lastBackupFile })}
                </div>
              )}

              {/* 백업에서 되돌리기 — 점주만 (허브가 메인 PC · 점주 세션 · 점주 PIN 을 다시 확인한다) */}
              {adminUser?.isAdmin && (
                <button
                  type="button"
                  onClick={() => setShowRestoreModal(true)}
                  className="w-full py-2 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-xs font-extrabold text-rose-700"
                >
                  ♻️ {t('rst.open', lang)}
                </button>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowBackupModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-600"
                >
{t('main.close', lang)}
                </button>
                <button
                  type="button"
                  disabled={runningBackup}
                  onClick={async () => {
                    setRunningBackup(true);
                    try {
                      await adminApi.patchSettings({ backupDir: backupDirInput });
                      const res = await adminApi.runBackupNow();
                      setLastBackupFile(res.backupFile);
                      await refresh(false);
                      showToast(t('main.backupNowDone', lang));
                    } catch (e) {
                      showToast((e as Error).message);
                    } finally {
                      setRunningBackup(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
                >
                  {runningBackup ? t('main.backingUp', lang) : t('main.backupRunNow', lang)}
                </button>
              </div>
            </div>
          </div>
        )}

        {showSetup && (
          <SetupWizard boot={boot} lang={lang} onClose={() => setShowSetup(false)} onChanged={() => void refresh(false)} onToast={showToast} />
        )}

        <TwoPcBanner lang={lang} />
        <NetworkChangeBanner notice={boot.networkChange} lang={lang} />

        <main className="p-8 max-w-6xl w-full">
          {activeNav === 'dashboard' && <DashboardSection boot={boot} lang={lang} />}
          {activeNav === 'settings' && (
            <SettingsSection boot={boot} lang={lang} onChanged={() => void refresh(false)} onToast={showToast} />
          )}
          {activeNav === 'printers' && (
            <PrintersAndStationsSection boot={boot} lang={lang} onChanged={() => void refresh(false)} onToast={showToast} />
          )}
          {activeNav === 'ads' && (
            <AdsAndBannersSection boot={boot} lang={lang} onChanged={() => void refresh(false)} onToast={showToast} />
          )}
          {activeNav === 'catalog' && (
            <CatalogSection boot={boot} lang={lang} onChanged={() => void refresh(false)} onToast={showToast} />
          )}
          {activeNav === 'tables' && (
            <TablesSection boot={boot} lang={lang} onChanged={() => void refresh(false)} onToast={showToast} />
          )}
          {activeNav === 'reports' && <ReportsSection boot={boot} lang={lang} />}
          {activeNav === 'members' && boot.settings.memberEnabled && (
            <MembersSection boot={boot} lang={lang} onChanged={() => void refresh(false)} onToast={showToast} />
          )}
          {activeNav === 'staff' && (
            <StaffSection boot={boot} lang={lang} onChanged={() => void refresh(false)} onToast={showToast} />
          )}
        </main>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AdminApp />
  </StrictMode>,
);
