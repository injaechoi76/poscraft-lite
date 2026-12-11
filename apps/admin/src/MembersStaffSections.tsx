import { useEffect, useRef, useState } from 'react';
import {
  POS_PERMISSIONS,
  coreLabel,
  UI_LANG_CODES,
  UI_LANG_META,
  getCountryProfile,
  type MemberGradePolicy,
  type MembershipPolicy,
  type UiLang,
} from '@poscraft-lite/core';
import {
  adminApi,
  type AdminBootstrapPayload,
  type AttendanceReportDto,
  type AuditLogDto,
  type MemberDto,
  type MemberLedgerDto,
  type RoleDto,
} from './api';
import { t } from './i18n';
import { runExclusive, type InFlightLock } from './in-flight';

const ADMIN_MENU_PERM_OPTIONS = [
  { id: 'dashboard', labelKey: 'stf.menuDashboard' },
  { id: 'settings', labelKey: 'stf.menuSettings' },
  { id: 'printers', labelKey: 'stf.menuPrinters' },
  { id: 'ads', labelKey: 'stf.menuAds' },
  { id: 'catalog', labelKey: 'stf.menuCatalog' },
  { id: 'tables', labelKey: 'stf.menuTables' },
  { id: 'reports', labelKey: 'stf.menuReports' },
  { id: 'backup', labelKey: 'stf.menuBackup' },
  { id: 'members', labelKey: 'stf.menuMembers' },
  { id: 'staff', labelKey: 'stf.menuStaff' },
] as const;

// ============================================================================
// 1. 회원 · 적립정책 · 등급 · 개인정보 동의문구 (맨 밑에서 두 번째 메뉴)
// ============================================================================
export function MembersSection({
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
  const [subTab, setSubTab] = useState<'LIST' | 'POLICY' | 'CONSENT'>('LIST');
  // 회원 등록은 요청 중 다시 누르면 무시한다 (같은 회원이 두 번 등록되지 않게)
  const saveLock = useRef<InFlightLock>({ running: false });
  const [saving, setSaving] = useState(false);

  const [query, setQuery] = useState('');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [members, setMembers] = useState<MemberDto[]>([]);
  const [selectedLedger, setSelectedLedger] = useState<MemberLedgerDto | null>(null);

  // 신규 회원 등록 폼
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');
  const [newGradeId, setNewGradeId] = useState(boot.membershipPolicy.grades[0]?.gradeId ?? 'GRD-NORMAL');
  const [newBirth, setNewBirth] = useState('');

  // 수동 포인트·스탬프 조정 폼
  const [adjKind, setAdjKind] = useState<'POINT' | 'STAMP'>('POINT');
  const [adjDelta, setAdjDelta] = useState('1000');
  const [adjMemo, setAdjMemo] = useState('');

  // 적립 정책 & 등급 & 5개국어 동의문구 상태
  const [policy, setPolicy] = useState<MembershipPolicy>(() => structuredClone(boot.membershipPolicy));

  const loadMembers = async (q = query, g = gradeFilter) => {
    const rows = await adminApi.listMembers(q, g);
    setMembers(rows);
  };

  useEffect(() => {
    void loadMembers('', 'ALL');
  }, []);

  const openMemberDetail = async (memberId: string) => {
    const ledger = await adminApi.getMemberLedger(memberId);
    setSelectedLedger(ledger);
  };

  const handleRegisterMember = async () => {
    if (!newPhone.trim()) return;
    try {
      const m = await adminApi.upsertMember({
        phone: newPhone,
        name: newName,
        gradeId: newGradeId,
        birth: newBirth || null,
        consentPrivacy: true,
      });
      setNewPhone('');
      setNewName('');
      setNewBirth('');
      await loadMembers();
      await openMemberDetail(m.memberId);
      onToast(t('mem.toastRegistered', lang));
    } catch (e) {
      onToast((e as Error).message);
    }
  };

  const handleAdjustBalance = async () => {
    if (!selectedLedger) return;
    if (!adjMemo.trim()) {
      onToast(t('mem.toastNeedReason', lang));
      return;
    }
    try {
      await adminApi.adjustMemberBalance(selectedLedger.member.memberId, adjKind, Number(adjDelta) || 0, adjMemo);
      setAdjMemo('');
      await loadMembers();
      await openMemberDetail(selectedLedger.member.memberId);
      onToast(t('mem.toastAdjusted', lang));
    } catch (e) {
      onToast((e as Error).message);
    }
  };

  const handleWithdraw = async (memberId: string) => {
    if (!window.confirm(t('mem.confirmWithdraw', lang))) return;
    await adminApi.withdrawMember(memberId);
    setSelectedLedger(null);
    await loadMembers();
    onToast(t('mem.toastWithdrawn', lang));
  };

  const handleSavePolicy = async () => {
    await adminApi.saveMembershipPolicy(policy);
    onChanged();
    onToast(t('mem.toastPolicySaved', lang));
  };

  const addGrade = () => {
    const next: MemberGradePolicy = {
      gradeId: `GRD-${Date.now().toString().slice(-4)}`,
      name: t('mem.newGrade', lang),
      pointRateBp: 500,
      minTotalSpent: 300_000,
    };
    setPolicy((p) => ({ ...p, grades: [...p.grades, next] }));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-2.5 rounded-2xl border border-slate-200 shadow-2xs">
        <div className="flex gap-2">
          {(
            [
              ['LIST', t('mem.tabList', lang, { n: members.length })],
              ['POLICY', t('mem.tabPolicy', lang, { n: policy.grades.length })],
              ['CONSENT', t('mem.tabConsent', lang)],
            ] as const
          ).map(([id, title]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold ${
                subTab === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {title}
            </button>
          ))}
        </div>

        {subTab !== 'LIST' && (
          <button
            type="button"
            onClick={() => void handleSavePolicy()}
            className="px-5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold"
          >
            {t('mem.savePolicy', lang)}
          </button>
        )}
      </div>

      {/* 탭 1: 회원 목록 + 원장 상세 */}
      {subTab === 'LIST' && (
        <div className="grid grid-cols-12 gap-6">
          <div className="col-span-7 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            {/* 검색 & 등급 필터 */}
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('mem.searchPh', lang)}
                className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <select
                value={gradeFilter}
                onChange={(e) => {
                  setGradeFilter(e.target.value);
                  void loadMembers(query, e.target.value);
                }}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                <option value="ALL">{t('mem.allGrades', lang)}</option>
                {boot.membershipPolicy.grades.map((g) => (
                  <option key={g.gradeId} value={g.gradeId}>
                    {g.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void loadMembers(query, gradeFilter)}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold"
              >
                {t('mem.search', lang)}
              </button>
            </div>

            {/* 신규 등록 */}
            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-5 gap-2">
              <input
                type="text"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder={t('mem.phonePh', lang)}
                className="rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t('mem.namePh', lang)}
                className="rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <select
                value={newGradeId}
                onChange={(e) => setNewGradeId(e.target.value)}
                className="rounded-lg bg-white border border-slate-300 px-2 py-1.5 text-xs font-bold"
              >
                {boot.membershipPolicy.grades.map((g) => (
                  <option key={g.gradeId} value={g.gradeId}>
                    {g.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={newBirth}
                onChange={(e) => setNewBirth(e.target.value)}
                placeholder={t('mem.birthPh', lang)}
                className="rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void runExclusive(saveLock.current, handleRegisterMember, onToast, setSaving)}
                className="rounded-lg bg-emerald-600 text-white text-xs font-extrabold disabled:opacity-50"
              >
                {t('mem.register', lang)}
              </button>
            </div>

            {/* 목록 */}
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-96 overflow-y-auto">
              {members.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400">{t('mem.empty', lang)}</div>
              ) : (
                members.map((m) => {
                  const gName = boot.membershipPolicy.grades.find((g) => g.gradeId === m.gradeId)?.name ?? m.gradeId;
                  const active = selectedLedger?.member.memberId === m.memberId;
                  return (
                    <div
                      key={m.memberId}
                      onClick={() => void openMemberDetail(m.memberId)}
                      className={`p-3.5 flex items-center justify-between text-xs cursor-pointer ${
                        active ? 'bg-emerald-50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <div className="space-x-2">
                        <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-bold">{gName}</span>
                        <span className="font-extrabold text-sm">{m.name ?? t('mem.noName', lang)}</span>
                        <span className="font-mono text-slate-500">{m.phone}</span>
                      </div>
                      <div className="text-right">
                        <span className="font-extrabold text-emerald-700">{m.points.toLocaleString()}P</span>
                        <span className="ml-2 text-amber-700 font-bold">{t('mem.stamps', lang, { n: m.stamps })}</span>
                        <div className="text-[11px] text-slate-400">
                          {t('mem.cumulative', lang, { amt: `${profile.currencySymbol} ${m.totalSpent.toLocaleString()}` })}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 우측: 선택 회원 원장 & 수동 조정 */}
          <div className="col-span-5 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            {!selectedLedger ? (
              <div className="py-20 text-center text-xs text-slate-400">
                {t('mem.pickHint', lang)}
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between pb-3 border-b border-slate-100">
                  <div>
                    <h4 className="text-base font-extrabold">
                      {selectedLedger.member.name ?? t('mem.customer', lang)} ({selectedLedger.member.phone})
                    </h4>
                    <p className="text-xs text-slate-500">
                      {t('mem.balanceLine', lang, {
                        pts: selectedLedger.member.points.toLocaleString(),
                        n: selectedLedger.member.stamps,
                        amt: `${profile.currencySymbol} ${selectedLedger.member.totalSpent.toLocaleString()}`,
                      })}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleWithdraw(selectedLedger.member.memberId)}
                    className="px-2.5 py-1 rounded-lg border border-rose-300 text-rose-600 text-[11px] font-bold"
                  >
                    {t('mem.withdrawBtn', lang)}
                  </button>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                  <div className="text-xs font-bold">{t('mem.adjTitle', lang)}</div>
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={adjKind}
                      onChange={(e) => setAdjKind(e.target.value as 'POINT' | 'STAMP')}
                      className="rounded-lg bg-white border border-slate-300 px-2 py-1.5 text-xs font-bold"
                    >
                      <option value="POINT">{t('mem.optPoint', lang)}</option>
                      <option value="STAMP">{t('mem.optStamp', lang)}</option>
                    </select>
                    <input
                      type="number"
                      value={adjDelta}
                      onChange={(e) => setAdjDelta(e.target.value)}
                      placeholder="+1000 / -500"
                      className="rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs font-bold"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAdjustBalance()}
                      className="rounded-lg bg-slate-900 text-white text-xs font-extrabold"
                    >
                      {t('mem.applyAdj', lang)}
                    </button>
                  </div>
                  <input
                    type="text"
                    value={adjMemo}
                    onChange={(e) => setAdjMemo(e.target.value)}
                    placeholder={t('mem.adjMemoPh', lang)}
                    className="w-full rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                </div>

                <div>
                  <div className="text-xs font-extrabold mb-2">{t('mem.ledgerTitle', lang, { n: selectedLedger.logs.length })}</div>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {selectedLedger.logs.map((lg) => (
                      <div key={lg.logId} className="p-2.5 rounded-lg bg-slate-50 text-xs flex justify-between items-center">
                        <div>
                          <span className="font-bold mr-1.5">[{lg.kind}]</span>
                          <span>{lg.memo ?? lg.type}</span>
                          <div className="text-[10px] text-slate-400">{lg.createdAt.slice(0, 16).replace('T', ' ')}</div>
                        </div>
                        <div className="text-right">
                          <span className={`font-extrabold ${lg.amount >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                            {lg.amount > 0 ? `+${lg.amount.toLocaleString()}` : lg.amount.toLocaleString()}
                          </span>
                          <div className="text-[10px] text-slate-500">{t('mem.balanceAfter', lang, { n: lg.balanceAfter.toLocaleString() })}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* 탭 2: 적립 정책 및 회원 등급 */}
      {subTab === 'POLICY' && (
        <div className="grid grid-cols-2 gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <h3 className="text-base font-extrabold">{t('mem.s1Title', lang)}</h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="col-span-2 inline-flex items-center gap-2 font-bold">
                <input
                  type="checkbox"
                  checked={policy.point.use}
                  onChange={(e) => setPolicy((p) => ({ ...p, point: { ...p.point, use: e.target.checked } }))}
                />
                {t('mem.usePoint', lang)}
              </label>
              <div>
                <span className="block text-slate-500 mb-1">{t('mem.rate', lang)}</span>
                <input
                  type="number"
                  step="0.5"
                  value={policy.point.rateBp / 100}
                  onChange={(e) =>
                    setPolicy((p) => ({ ...p, point: { ...p.point, rateBp: Math.round((Number(e.target.value) || 0) * 100) } }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 font-bold"
                />
              </div>
              <div>
                <span className="block text-slate-500 mb-1">{t('mem.useMin', lang)}</span>
                <input
                  type="number"
                  value={policy.point.useMin}
                  onChange={(e) => setPolicy((p) => ({ ...p, point: { ...p.point, useMin: Number(e.target.value) || 0 } }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 font-bold"
                />
              </div>
              <div>
                <span className="block text-slate-500 mb-1">{t('mem.useUnit', lang)}</span>
                <input
                  type="number"
                  value={policy.point.useUnit}
                  onChange={(e) => setPolicy((p) => ({ ...p, point: { ...p.point, useUnit: Number(e.target.value) || 100 } }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <span className="block text-slate-500 mb-1">{t('mem.expiry', lang)}</span>
                <input
                  type="number"
                  value={policy.point.expiryDays ?? 365}
                  onChange={(e) =>
                    setPolicy((p) => ({ ...p, point: { ...p.point, expiryDays: Number(e.target.value) || null } }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-slate-100 grid grid-cols-3 gap-3 text-xs">
              <label className="col-span-3 inline-flex items-center gap-2 font-bold">
                <input
                  type="checkbox"
                  checked={policy.stamp.use}
                  onChange={(e) => setPolicy((p) => ({ ...p, stamp: { ...p.stamp, use: e.target.checked } }))}
                />
                {t('mem.useStamp', lang)}
              </label>
              <div>
                <span className="block text-slate-500 mb-1">{t('mem.stampPer', lang)}</span>
                <input
                  type="number"
                  value={policy.stamp.stampPerItem}
                  onChange={(e) =>
                    setPolicy((p) => ({ ...p, stamp: { ...p.stamp, stampPerItem: Number(e.target.value) || 1 } }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <span className="block text-slate-500 mb-1">{t('mem.stampGoal', lang)}</span>
                <input
                  type="number"
                  value={policy.stamp.goal}
                  onChange={(e) => setPolicy((p) => ({ ...p, stamp: { ...p.stamp, goal: Number(e.target.value) || 10 } }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <span className="block text-slate-500 mb-1">{t('mem.stampReward', lang)}</span>
                <input
                  type="number"
                  value={policy.stamp.reward}
                  onChange={(e) => setPolicy((p) => ({ ...p, stamp: { ...p.stamp, reward: Number(e.target.value) || 0 } }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2"
                />
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold">{t('mem.s2Title', lang)}</h3>
                <p className="text-xs text-slate-500">{t('mem.s2Desc', lang)}</p>
              </div>
              <button
                type="button"
                onClick={addGrade}
                className="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold"
              >
                {t('mem.addGrade', lang)}
              </button>
            </div>

            <div className="space-y-2.5">
              {policy.grades.map((g, idx) => (
                <div key={g.gradeId} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-12 gap-2 items-center text-xs">
                  <input
                    type="text"
                    value={g.name}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        grades: p.grades.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)),
                      }))
                    }
                    className="col-span-4 rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 font-bold"
                  />
                  <div className="col-span-3 flex items-center gap-1">
                    <input
                      type="number"
                      step="0.5"
                      value={g.pointRateBp / 100}
                      onChange={(e) =>
                        setPolicy((p) => ({
                          ...p,
                          grades: p.grades.map((x, i) =>
                            i === idx ? { ...x, pointRateBp: Math.round((Number(e.target.value) || 0) * 100) } : x,
                          ),
                        }))
                      }
                      className="w-full rounded-lg bg-white border border-slate-300 px-2 py-1.5 font-bold text-right"
                    />
                    <span>%</span>
                  </div>
                  <div className="col-span-4">
                    <input
                      type="number"
                      value={g.minTotalSpent}
                      onChange={(e) =>
                        setPolicy((p) => ({
                          ...p,
                          grades: p.grades.map((x, i) =>
                            i === idx ? { ...x, minTotalSpent: Number(e.target.value) || 0 } : x,
                          ),
                        }))
                      }
                      placeholder={t('mem.promoPh', lang)}
                      className="w-full rounded-lg bg-white border border-slate-300 px-2 py-1.5"
                    />
                  </div>
                  <div className="col-span-1 text-right">
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setPolicy((p) => ({ ...p, grades: p.grades.filter((_, i) => i !== idx) }))
                        }
                        className="text-rose-600 font-bold"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 탭 3: 5개 국어 개인정보 수집·이용 동의 문구 */}
      {subTab === 'CONSENT' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div>
            <h3 className="text-base font-extrabold">{t('mem.consentTitle', lang)}</h3>
            <p className="text-xs text-slate-500">
              {t('mem.consentDesc', lang)}
            </p>
          </div>
          <div className="space-y-3">
            {UI_LANG_CODES.map((code) => (
              <div key={code}>
                <label className="block text-xs font-extrabold text-slate-700 mb-1">
                  {UI_LANG_META[code].nativeLabel} ({code.toUpperCase()})
                </label>
                <textarea
                  rows={2}
                  value={policy.consentI18n[code] ?? ''}
                  onChange={(e) =>
                    setPolicy((p) => ({
                      ...p,
                      consentI18n: { ...p.consentI18n, [code]: e.target.value },
                    }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-xs"
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 2. 사원 · 역할 · POS 권한 9종 · 근태 · 변경로그 (맨 밑 마지막 메뉴)
// ============================================================================
export function StaffSection({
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
  const [subTab, setSubTab] = useState<'EMPLOYEES' | 'ROLES' | 'ATTENDANCE' | 'AUDIT'>('EMPLOYEES');
  // 사원 저장은 요청 중 다시 누르면 무시한다 (새 사원이 두 번 생기지 않게)
  const saveLock = useRef<InFlightLock>({ running: false });
  const [saving, setSaving] = useState(false);

  // --- 사원 폼 ---
  const [editEmpId, setEditEmpId] = useState<string | undefined>(undefined);
  const [empNo, setEmpNo] = useState('');
  const [empName, setEmpName] = useState('');
  const [empTitle, setEmpTitle] = useState(t('stf.defaultTitle', lang));
  const [empRoleId, setEmpRoleId] = useState(boot.roles[0]?.roleId ?? 'ROLE-STAFF');
  const [empPin, setEmpPin] = useState('');
  const [empStatus, setEmpStatus] = useState<'ACTIVE' | 'LEFT'>('ACTIVE');

  // --- 역할 & POS 권한 9종 폼 ---
  const [selectedRole, setSelectedRole] = useState<RoleDto | null>(boot.roles[1] ?? boot.roles[0] ?? null);
  const [roleNameInput, setRoleNameInput] = useState(selectedRole?.name ?? '');
  const [rolePosPerms, setRolePosPerms] = useState<string[]>(() => {
    try {
      return JSON.parse(selectedRole?.posPermissionsJson || '[]') as string[];
    } catch {
      return [];
    }
  });
  const [roleMenuPerms, setRoleMenuPerms] = useState<string[]>(() => {
    try {
      return JSON.parse(selectedRole?.menuPermissionsJson || '[]') as string[];
    } catch {
      return [];
    }
  });

  // --- 근태 & 감사로그 ---
  const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const [attFrom, setAttFrom] = useState(todayStr.slice(0, 6) + '01');
  const [attTo, setAttTo] = useState(todayStr);
  const [attData, setAttData] = useState<AttendanceReportDto | null>(null);

  const [auditCat, setAuditCat] = useState('ALL');
  const [auditQuery, setAuditQuery] = useState('');
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);

  const loadAttendance = async () => {
    const res = await adminApi.getAttendance(attFrom, attTo);
    setAttData(res);
  };

  const loadAudits = async (cat = auditCat, q = auditQuery) => {
    const rows = await adminApi.getAuditLogs(cat, q);
    setAuditLogs(rows);
  };

  useEffect(() => {
    if (subTab === 'ATTENDANCE') void loadAttendance();
    if (subTab === 'AUDIT') void loadAudits();
  }, [subTab]);

  const pickRole = (r: RoleDto) => {
    setSelectedRole(r);
    setRoleNameInput(r.name);
    const pp = JSON.parse(r.posPermissionsJson || '[]') as string[];
    const mp = JSON.parse(r.menuPermissionsJson || '[]') as string[];
    setRolePosPerms(pp.includes('*') ? POS_PERMISSIONS.map((x) => x.code) : pp);
    setRoleMenuPerms(mp.includes('*') ? ADMIN_MENU_PERM_OPTIONS.map((x) => x.id) : mp);
  };

  const handleSaveEmployee = async () => {
    if (!empNo.trim() || !empName.trim()) return;
    try {
      await adminApi.upsertEmployee({
        employeeId: editEmpId,
        empNo: empNo.trim(),
        name: empName.trim(),
        title: empTitle.trim(),
        roleId: empRoleId,
        ...(empPin.trim() ? { pin: empPin.trim() } : {}),
        status: empStatus,
      });
      setEditEmpId(undefined);
      setEmpNo('');
      setEmpName('');
      setEmpPin('');
      onChanged();
      onToast(t('stf.toastEmpSaved', lang));
    } catch (e) {
      onToast((e as Error).message);
    }
  };

  const handleSaveRole = async () => {
    if (!roleNameInput.trim()) return;
    await adminApi.saveRole({
      roleId: selectedRole?.roleId,
      name: roleNameInput.trim(),
      posPermissions: rolePosPerms,
      menuPermissions: roleMenuPerms,
    });
    onChanged();
    onToast(t('stf.toastRoleSaved', lang));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2 bg-white p-2.5 rounded-2xl border border-slate-200 shadow-2xs">
        {(
          [
            ['EMPLOYEES', t('stf.tabEmp', lang, { n: boot.employees.length })],
            ['ROLES', t('stf.tabRoles', lang, { n: boot.roles.length })],
            ['ATTENDANCE', t('stf.tabAtt', lang)],
            ['AUDIT', t('stf.tabAudit', lang)],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold ${
              subTab === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 탭 1: 사원 계정 */}
      {subTab === 'EMPLOYEES' && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
            <h3 className="text-base font-extrabold">{editEmpId ? t('stf.empEditTitle', lang) : t('stf.empNewTitle', lang)}</h3>
            <div className="grid grid-cols-6 gap-3">
              <input
                type="text"
                value={empNo}
                onChange={(e) => setEmpNo(e.target.value)}
                placeholder={t('stf.empNoPh', lang)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono font-bold"
              />
              <input
                type="text"
                value={empName}
                onChange={(e) => setEmpName(e.target.value)}
                placeholder={t('stf.empNamePh', lang)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              />
              <input
                type="text"
                value={empTitle}
                onChange={(e) => setEmpTitle(e.target.value)}
                placeholder={t('stf.empTitlePh', lang)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <select
                value={empRoleId}
                onChange={(e) => setEmpRoleId(e.target.value)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                {boot.roles.map((r) => (
                  <option key={r.roleId} value={r.roleId}>
                    {r.name}
                  </option>
                ))}
              </select>
              <input
                type="password"
                value={empPin}
                onChange={(e) => setEmpPin(e.target.value)}
                placeholder={editEmpId ? t('stf.pinPhEdit', lang) : t('stf.pinPhNew', lang)}
                className="rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
              <div className="flex gap-1.5">
                <select
                  value={empStatus}
                  onChange={(e) => setEmpStatus(e.target.value as 'ACTIVE' | 'LEFT')}
                  className="rounded-xl border border-slate-300 px-2 py-2 text-xs font-bold"
                >
                  <option value="ACTIVE">{t('stf.active', lang)}</option>
                  <option value="LEFT">{t('stf.left', lang)}</option>
                </select>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void runExclusive(saveLock.current, handleSaveEmployee, onToast, setSaving)}
                  className="flex-1 rounded-xl bg-emerald-600 text-white text-xs font-extrabold disabled:opacity-50"
                >
                  {t('stf.save', lang)}
                </button>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
            <h3 className="text-base font-extrabold">{t('stf.empList', lang)}</h3>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {boot.employees.map((e) => {
                const roleName = boot.roles.find((r) => r.roleId === e.roleId)?.name ?? e.roleId;
                return (
                  <div key={e.employeeId} className="p-3.5 flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono px-2 py-0.5 rounded bg-slate-100 font-bold">{e.empNo}</span>
                      <span className="font-extrabold text-sm">{e.name}</span>
                      <span className="text-slate-500">{e.title}</span>
                      <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-bold">{roleName}</span>
                      {e.status === 'LEFT' && (
                        <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-bold">{t('stf.left', lang)}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-slate-400">
                        {t('stf.lastLogin', lang, { at: e.lastLoginAt ? e.lastLoginAt.slice(0, 16).replace('T', ' ') : '-' })}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditEmpId(e.employeeId);
                          setEmpNo(e.empNo);
                          setEmpName(e.name);
                          setEmpTitle(e.title);
                          setEmpRoleId(e.roleId);
                          setEmpStatus(e.status);
                        }}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 font-bold"
                      >
                        {t('stf.edit', lang)}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await adminApi.deleteEmployee(e.employeeId);
                            onChanged();
                          } catch (err) {
                            onToast((err as Error).message);
                          }
                        }}
                        className="text-rose-600 font-bold"
                      >
                        {t('stf.deactivate', lang)}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 탭 2: 역할 및 POS 9종 기능 권한 매트릭스 */}
      {subTab === 'ROLES' && (
        <div className="grid grid-cols-12 gap-6">
          <div className="col-span-4 bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold">{t('stf.roleList', lang)}</h3>
              <button
                type="button"
                onClick={() => {
                  setSelectedRole(null);
                  setRoleNameInput(t('stf.newRoleName', lang));
                  setRolePosPerms(['CASH_IO']);
                  setRoleMenuPerms(['dashboard']);
                }}
                className="text-xs font-bold text-indigo-600 underline"
              >
                {t('stf.newRoleBtn', lang)}
              </button>
            </div>
            <div className="space-y-2">
              {boot.roles.map((r) => (
                <button
                  key={r.roleId}
                  type="button"
                  onClick={() => pickRole(r)}
                  className={`w-full text-left p-3.5 rounded-xl border text-xs font-extrabold ${
                    selectedRole?.roleId === r.roleId
                      ? 'bg-emerald-50 border-emerald-500 text-emerald-900'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div>{r.name}</div>
                  <div className="text-[11px] text-slate-500 font-normal mt-0.5">{r.roleId}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="col-span-8 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
            <div className="flex items-center justify-between">
              <input
                type="text"
                value={roleNameInput}
                onChange={(e) => setRoleNameInput(e.target.value)}
                className="rounded-xl border border-slate-300 px-3.5 py-2 text-sm font-extrabold w-64"
              />
              <button
                type="button"
                onClick={() => void handleSaveRole()}
                className="px-5 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-extrabold"
              >
                {t('stf.saveRole', lang)}
              </button>
            </div>

            <div>
              <h4 className="text-xs font-extrabold text-slate-700 mb-2">{t('stf.posPerms', lang)}</h4>
              <div className="grid grid-cols-3 gap-2.5">
                {POS_PERMISSIONS.map((perm) => {
                  const checked = rolePosPerms.includes(perm.code) || rolePosPerms.includes('*');
                  return (
                    <label
                      key={perm.code}
                      className={`p-3 rounded-xl border cursor-pointer text-xs space-y-0.5 ${
                        checked ? 'bg-emerald-50 border-emerald-400' : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="font-extrabold flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setRolePosPerms((prev) => {
                              const base = prev.includes('*') ? POS_PERMISSIONS.map((x) => x.code) : prev;
                              return e.target.checked ? [...base, perm.code] : base.filter((x) => x !== perm.code);
                            })
                          }
                        />
                        {coreLabel(perm.name, lang)}
                      </div>
                      <div className="text-[11px] text-slate-500 pl-5">{coreLabel(perm.desc, lang)}</div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <h4 className="text-xs font-extrabold text-slate-700 mb-2">{t('stf.menuPerms', lang)}</h4>
              <div className="grid grid-cols-3 gap-2">
                {ADMIN_MENU_PERM_OPTIONS.map((m) => {
                  const checked = roleMenuPerms.includes(m.id) || roleMenuPerms.includes('*');
                  return (
                    <label key={m.id} className="inline-flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setRoleMenuPerms((prev) => {
                            const base = prev.includes('*') ? ADMIN_MENU_PERM_OPTIONS.map((x) => x.id) : prev;
                            return e.target.checked ? [...base, m.id] : base.filter((x) => x !== m.id);
                          })
                        }
                      />
                      {t(m.labelKey, lang)}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 탭 3: 근태 · 출퇴근 기록 */}
      {subTab === 'ATTENDANCE' && (
        <div className="space-y-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-bold">{t('stf.period', lang)}</span>
              <input
                type="text"
                value={attFrom}
                onChange={(e) => setAttFrom(e.target.value)}
                className="w-28 rounded-xl border border-slate-300 px-3 py-1.5 font-mono font-bold"
              />
              <span>~</span>
              <input
                type="text"
                value={attTo}
                onChange={(e) => setAttTo(e.target.value)}
                className="w-28 rounded-xl border border-slate-300 px-3 py-1.5 font-mono font-bold"
              />
              <button
                type="button"
                onClick={() => void loadAttendance()}
                className="px-4 py-1.5 rounded-xl bg-slate-900 text-white font-bold"
              >
                {t('stf.search', lang)}
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500">{t('stf.quickClock', lang)}</span>
              {boot.employees
                .filter((e) => e.status === 'ACTIVE')
                .slice(0, 3)
                .map((e) => (
                  <div key={e.employeeId} className="inline-flex rounded-xl border border-slate-200 overflow-hidden">
                    <span className="px-2.5 py-1 bg-slate-100 font-bold">{e.name}</span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await adminApi.clockAttendanceAdmin(e.empNo, 'IN');
                          await loadAttendance();
                          onToast(t('stf.toastIn', lang, { name: e.name }));
                        } catch (err) {
                          onToast((err as Error).message);
                        }
                      }}
                      className="px-2 py-1 bg-emerald-600 text-white font-bold"
                    >
                      {t('stf.clockIn', lang)}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await adminApi.clockAttendanceAdmin(e.empNo, 'OUT');
                          await loadAttendance();
                          onToast(t('stf.toastOut', lang, { name: e.name }));
                        } catch (err) {
                          onToast((err as Error).message);
                        }
                      }}
                      className="px-2 py-1 bg-slate-800 text-white font-bold"
                    >
                      {t('stf.clockOut', lang)}
                    </button>
                  </div>
                ))}
            </div>
          </div>

          {attData && (
            <div className="grid grid-cols-12 gap-6">
              <div className="col-span-5 bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('stf.totalHours', lang)}</h3>
                {attData.byEmployee.length === 0 ? (
                  <p className="text-xs text-slate-400 py-6">{t('stf.noWork', lang)}</p>
                ) : (
                  attData.byEmployee.map((s) => (
                    <div key={s.employeeId} className="p-3 rounded-xl bg-slate-50 flex justify-between text-xs">
                      <span className="font-bold">
                        {t('stf.shiftsLine', lang, { name: s.employeeName, no: s.empNo, n: s.shifts })}
                      </span>
                      <span className="font-extrabold text-emerald-700">
                        {t('stf.hm', lang, { h: Math.floor(s.totalWorkedMin / 60), m: s.totalWorkedMin % 60 })}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <div className="col-span-7 bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('stf.dailyTitle', lang, { n: attData.logs.length })}</h3>
                <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto text-xs">
                  {attData.logs.map((l) => (
                    <div key={l.attendanceId} className="py-2.5 flex justify-between items-center">
                      <div>
                        <span className="font-mono font-bold mr-2">{l.saleDate}</span>
                        <span className="font-extrabold">{l.employeeName}</span>
                      </div>
                      <div className="text-slate-600 font-mono">
                        {t('stf.dailyIn', lang, { time: l.clockIn.slice(11, 16) })} → {l.clockOut ? t('stf.dailyOut', lang, { time: l.clockOut.slice(11, 16), min: l.workedMin ?? 0 }) : t('stf.working', lang)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 탭 4: 변경 내역 감사 로그 */}
      {subTab === 'AUDIT' && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['ALL', t('stf.audAll', lang)],
                  ['CATALOG', t('stf.audCatalog', lang)],
                  ['SETTINGS', t('stf.audSettings', lang)],
                  ['PEOPLE', t('stf.audPeople', lang)],
                  ['MEMBER', t('stf.audMember', lang)],
                  ['DEVICE', t('stf.audDevice', lang)],
                  ['POS', t('stf.audPos', lang)],
                ] as const
              ).map(([cat, label]) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setAuditCat(cat);
                    void loadAudits(cat, auditQuery);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                    auditCat === cat ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder={t('stf.auditPh', lang)}
                className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() => void loadAudits(auditCat, auditQuery)}
                className="px-4 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold"
              >
                {t('stf.auditSearch', lang)}
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-[480px] overflow-y-auto">
            {auditLogs.map((a) => (
              <div key={a.auditId} className="p-3.5 text-xs space-y-1 hover:bg-slate-50">
                <div className="flex items-center justify-between">
                  <div className="space-x-2">
                    <span className="px-2 py-0.5 rounded bg-slate-200 font-mono font-bold text-[10px]">{a.category}</span>
                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">{a.source}</span>
                    <span className="font-extrabold">{a.summary}</span>
                  </div>
                  <span className="text-slate-400 font-mono">
                    {a.actorName} · {a.createdAt.slice(0, 19).replace('T', ' ')}
                  </span>
                </div>
                {(a.beforeJson || a.afterJson) && (
                  <div className="text-[11px] font-mono text-slate-500 bg-slate-100 px-2.5 py-1 rounded">
                    {a.beforeJson ? `${t('stf.before', lang, { v: a.beforeJson })} ` : ''}
                    {a.afterJson ? t('stf.after', lang, { v: a.afterJson }) : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
