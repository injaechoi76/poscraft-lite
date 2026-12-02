import { useCallback, useEffect, useState } from 'react';
import { isEmployeeAllowedInAdminWeb, tr, type CoreDictKey, type UiLang } from '@poscraft-lite/core';
import { adminApi, type AdminAuthUser, type EmployeeDto, type RoleDto, type WebAccountDto } from './api';

/**
 * 내 계정 창: 누구나 자기 비밀번호를 바꿀 수 있고, 점주는 사원에게 관리자 웹 계정(웹용 ID/비밀번호)을 주거나 회수한다.
 * 권한 검사는 허브가 한다 — 여기서는 화면만 나눈다.
 */
export function AdminAccountModal({
  lang,
  adminUser,
  employees,
  roles,
  onClose,
  onToast,
}: {
  lang: UiLang;
  adminUser: AdminAuthUser;
  employees: EmployeeDto[];
  roles: RoleDto[];
  onClose: () => void;
  onToast: (m: string) => void;
}) {
  const t = (key: CoreDictKey, vars?: Record<string, string | number>) => tr(key, lang, vars);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [accounts, setAccounts] = useState<WebAccountDto[]>([]);
  const [drafts, setDrafts] = useState<Record<string, { loginId: string; password: string }>>({});
  const [busy, setBusy] = useState(false);

  const loadAccounts = useCallback(async () => {
    try {
      setAccounts(await adminApi.listWebAccounts());
    } catch {
      // 목록을 못 읽어도 비밀번호 변경은 쓸 수 있다
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const changePassword = () =>
    run(async () => {
      await adminApi.changeMyPassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      onToast(t('adminAuth.account.changed'));
    });

  const draftOf = (employeeId: string) =>
    drafts[employeeId] ?? { loginId: accounts.find((a) => a.employeeId === employeeId)?.loginId ?? '', password: '' };
  const setDraft = (employeeId: string, patch: Partial<{ loginId: string; password: string }>) =>
    setDrafts((prev) => ({ ...prev, [employeeId]: { ...draftOf(employeeId), ...patch } }));

  const saveAccount = (emp: EmployeeDto) =>
    run(async () => {
      const draft = draftOf(emp.employeeId);
      setAccounts(await adminApi.putWebAccount(emp.employeeId, { loginId: draft.loginId.trim().toLowerCase(), password: draft.password }));
      setDrafts((prev) => ({ ...prev, [emp.employeeId]: { loginId: draft.loginId.trim().toLowerCase(), password: '' } }));
      onToast(t('adminAuth.account.saved', { name: emp.name }));
    });

  const revokeAccount = (emp: EmployeeDto) =>
    run(async () => {
      setAccounts(await adminApi.deleteWebAccount(emp.employeeId));
      setDrafts((prev) => ({ ...prev, [emp.employeeId]: { loginId: '', password: '' } }));
      onToast(t('adminAuth.account.revoked', { name: emp.name }));
    });

  const inputCls = 'w-full px-3 py-2 rounded-lg border border-slate-300 text-sm';
  // 역할에 관리자 웹 메뉴 권한이 있는 사원만 보인다 (허브도 같은 규칙으로 거절한다).
  // 이미 계정이 있는 사원은 역할이 바뀌었어도 회수할 수 있게 남긴다.
  const menuPermsOf = (roleId: string): string[] => {
    try {
      return JSON.parse(roles.find((r) => r.roleId === roleId)?.menuPermissionsJson ?? '[]') as string[];
    } catch {
      return [];
    }
  };
  const activeEmployees = employees.filter(
    (e) =>
      e.status === 'ACTIVE' &&
      (accounts.some((a) => a.employeeId === e.employeeId) ||
        isEmployeeAllowedInAdminWeb({ isAdmin: e.isAdmin, roleId: e.roleId, menuPermissions: menuPermsOf(e.roleId) })),
  );

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-6">
      <div className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl bg-white border border-slate-200 shadow-2xl p-6 space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-extrabold text-slate-900">
            🔑 {t('adminAuth.account.title')} — {adminUser.name}
          </h2>
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold text-slate-600">
            {t('adminAuth.account.close')}
          </button>
        </div>

        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
          <div className="text-sm font-extrabold text-slate-800">{t('adminAuth.account.changePassword')}</div>
          <div className="grid grid-cols-12 gap-3 items-end">
            <label className="col-span-4 block">
              <span className="text-xs font-bold text-slate-700">{t('adminAuth.account.current')}</span>
              <input type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className={inputCls} />
            </label>
            <label className="col-span-5 block">
              <span className="text-xs font-bold text-slate-700">{t('adminAuth.setup.newPassword')}</span>
              <input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={inputCls} />
            </label>
            <div className="col-span-3 flex justify-end">
              <button
                type="button"
                disabled={busy || currentPassword.length === 0 || newPassword.length < 8}
                onClick={() => void changePassword()}
                className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-extrabold"
              >
                {t('adminAuth.account.changePassword')}
              </button>
            </div>
          </div>
        </div>

        {adminUser.isAdmin && (
          <div className="space-y-2">
            <div className="text-sm font-extrabold text-slate-800">{t('adminAuth.account.accounts')}</div>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              {t('adminAuth.account.roleHint')} {t('adminAuth.idRule')}
            </p>
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-200">
              {activeEmployees.map((emp) => {
                const account = accounts.find((a) => a.employeeId === emp.employeeId);
                const draft = draftOf(emp.employeeId);
                const isMe = emp.employeeId === adminUser.employeeId;
                return (
                  <div key={emp.employeeId} className="grid grid-cols-12 gap-2 items-center px-3 py-2">
                    <div className="col-span-3 min-w-0">
                      <div className="text-sm font-bold text-slate-900 truncate">{emp.name}</div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {emp.empNo} · {account ? account.loginId : t('adminAuth.account.none')}
                      </div>
                    </div>
                    <input
                      value={draft.loginId}
                      onChange={(e) => setDraft(emp.employeeId, { loginId: e.target.value })}
                      placeholder={t('adminAuth.loginId')}
                      autoComplete="off"
                      className={`col-span-3 ${inputCls}`}
                    />
                    <input
                      type="password"
                      value={draft.password}
                      onChange={(e) => setDraft(emp.employeeId, { password: e.target.value })}
                      placeholder={t('adminAuth.setup.newPassword')}
                      autoComplete="new-password"
                      className={`col-span-3 ${inputCls}`}
                    />
                    <div className="col-span-3 flex justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={busy || draft.loginId.trim().length < 4 || draft.password.length < 8}
                        onClick={() => void saveAccount(emp)}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold"
                      >
                        {t('adminAuth.account.give')}
                      </button>
                      {account && !isMe && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void revokeAccount(emp)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 text-xs font-bold disabled:opacity-50"
                        >
                          {t('adminAuth.account.revoke')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
