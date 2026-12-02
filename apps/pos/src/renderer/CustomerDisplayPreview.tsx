import { useEffect, useState, type ReactNode } from 'react';
import {
  DEFAULT_ADS_CONFIG,
  DEFAULT_MEMBERSHIP_POLICY,
  tr,
  type BillBreakdown,
  type CoreDictKey,
  type MembershipPolicy,
  type StoreAdsConfig,
  type UiLang,
} from '@poscraft-lite/core';
import { posApi, resolvePosMediaUrl, type MemberDto } from './api';
import { t as tp } from './i18n';

interface Props {
  storeName: string;
  idleMessage: string;
  currencySymbol: string;
  lang: UiLang;
  memberEnabled: boolean;
  membershipPolicy?: MembershipPolicy;
  adsConfig?: StoreAdsConfig;
  items: { name: string; qty: number; amount: number }[];
  bill: Pick<BillBreakdown, 'total'>;
  selectedMember: MemberDto | null;
  onSelectMember: (m: MemberDto | null) => void;
  onClose: () => void;
  /** panel = 계산대 창 안의 미리보기(기본) · fullscreen = 보조 모니터에 뜬 고객 화면 창 */
  variant?: 'panel' | 'fullscreen';
  /** 회원 조회·가입을 실제로 처리하는 쪽. 고객 화면 창은 로그인 세션이 없어 계산대 창에 부탁한다 (없으면 이 창에서 직접 처리) */
  memberActions?: {
    lookup(phoneDigits: string): Promise<MemberDto | null>;
    register(phone: string, name: string): Promise<MemberDto>;
  };
}

/** 보조 모니터 크기에 맞춰 통째로 키운다: 가로 960 기준으로 배치하고 화면 폭만큼 확대 */
const FULLSCREEN_BASE_WIDTH = 960;
function FullscreenScale({ children }: { children: (layoutHeight: number) => ReactNode }) {
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const zoom = size.w / FULLSCREEN_BASE_WIDTH;
  const layoutHeight = Math.floor(size.h / zoom);
  return (
    <div className="fixed inset-0 bg-slate-950 overflow-hidden text-slate-100 select-none">
      <div style={{ zoom, width: FULLSCREEN_BASE_WIDTH, height: layoutHeight }}>{children(layoutHeight)}</div>
    </div>
  );
}

/** 고객 화면은 뒤에 선 손님도 본다 — 이름과 전화번호를 가린다 */
const maskName = (name: string) =>
  name.length <= 1 ? name : `${name[0]}${'*'.repeat(Math.max(1, name.length - 2))}${name.length > 2 ? name[name.length - 1] : ''}`;
const maskPhone = (phone: string) => `****${phone.replace(/[^0-9]/g, '').slice(-4)}`;

const KEYPAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', 'OK'] as const;

export function CustomerDisplayPreview({
  storeName,
  idleMessage,
  currencySymbol,
  lang,
  memberEnabled,
  membershipPolicy = DEFAULT_MEMBERSHIP_POLICY,
  adsConfig = DEFAULT_ADS_CONFIG,
  items,
  bill,
  selectedMember,
  onSelectMember,
  onClose,
  variant = 'panel',
  memberActions,
}: Props) {
  const fullscreen = variant === 'fullscreen';
  const t = (key: CoreDictKey, vars?: Record<string, string | number>) => tr(key, lang, vars);
  const [slideIdx, setSlideIdx] = useState(0);
  const [phoneInput, setPhoneInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [consentChecked, setConsentChecked] = useState(true);
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const slides = adsConfig.cdpEnabled ? adsConfig.cdpSlides : [];
  const intervalMs = Math.max(3, adsConfig.cdpIntervalSec || 6) * 1000;
  const activeSlide = slides[slideIdx % Math.max(1, slides.length)];
  // 동영상 장은 시간이 아니라 "끝까지 재생"으로 넘긴다. 못 틀면(파일 없음 · 형식 미지원) 사진처럼 시간으로 넘긴다
  const [brokenVideoId, setBrokenVideoId] = useState<string | null>(null);
  const playingVideo = Boolean(activeSlide?.type === 'video' && activeSlide.videoUrl && brokenVideoId !== activeSlide.id);
  const nextSlide = () => setSlideIdx((prev) => (prev + 1) % Math.max(1, slides.length));

  useEffect(() => {
    if (items.length > 0 || slides.length <= 1 || playingVideo) return;
    const timer = setInterval(() => {
      setSlideIdx((prev) => (prev + 1) % slides.length);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [items.length, slides.length, intervalMs, playingVideo]);

  // 주문이 끝나 대기 화면으로 돌아가면 손님이 넣던 번호와 안내를 지운다
  useEffect(() => {
    if (items.length > 0) return;
    setPhoneInput('');
    setNameInput('');
    setShowRegisterForm(false);
    setStatusMsg(null);
  }, [items.length]);

  const slideVideo = (className: string) =>
    playingVideo && activeSlide?.videoUrl ? (
      <video
        key={activeSlide.id}
        src={resolvePosMediaUrl(activeSlide.videoUrl) ?? ''}
        autoPlay
        muted
        playsInline
        loop={slides.length <= 1}
        onEnded={nextSlide}
        onError={() => setBrokenVideoId(activeSlide.id)}
        className={className}
      />
    ) : null;
  const consentText = membershipPolicy.consentI18n[lang] || membershipPolicy.consentDefaultText;
  const totalQty = items.reduce((a, x) => a + x.qty, 0);

  const handleLookupPhone = async () => {
    setStatusMsg(null);
    const clean = phoneInput.replace(/[^0-9]/g, '');
    if (clean.length < 4) {
      setStatusMsg(t('cdp.msg.phoneTooShort'));
      return;
    }
    try {
      const exact = memberActions
        ? await memberActions.lookup(clean)
        : await posApi.searchMembers(clean).then((hits) => hits.find((h) => h.phone.endsWith(clean) || h.phone === clean) ?? hits[0] ?? null);
      if (exact) {
        onSelectMember(exact);
        setShowRegisterForm(false);
        const shownName = exact.name ? (fullscreen ? maskName(exact.name) : exact.name) : t('cdp.member.guest');
        setStatusMsg(t('cdp.msg.welcome', { name: shownName, points: exact.points.toLocaleString() }));
      } else {
        setShowRegisterForm(true);
        setStatusMsg(t('cdp.msg.newCustomer'));
      }
    } catch (e) {
      setStatusMsg((e as Error).message);
    }
  };

  const handleCustomerSelfRegister = async () => {
    if (!consentChecked) {
      setStatusMsg(t('cdp.msg.consentRequired'));
      return;
    }
    try {
      const created = memberActions ? await memberActions.register(phoneInput, nameInput) : await posApi.registerMember(phoneInput, nameInput, true);
      onSelectMember(created);
      setShowRegisterForm(false);
      setStatusMsg(t('cdp.msg.registered'));
    } catch (e) {
      setStatusMsg((e as Error).message);
    }
  };

  // ------------------------------------------------------------------ 보조 모니터 전체 화면
  if (fullscreen) {
    const pressKey = (key: (typeof KEYPAD)[number]) => {
      if (key === 'OK') void handleLookupPhone();
      else if (key === '⌫') setPhoneInput((prev) => prev.slice(0, -1));
      else setPhoneInput((prev) => (prev.length >= 15 ? prev : prev + key));
    };
    return (
      <FullscreenScale>
        {(layoutHeight) =>
          items.length === 0 ? (
            // 대기 상태: 광고 슬라이드가 화면을 채운다
            <div className="relative w-full" style={{ height: layoutHeight, backgroundColor: activeSlide?.bg || '#0f172a' }}>
              {activeSlide?.type === 'image' && activeSlide.imageUrl && (
                <img src={resolvePosMediaUrl(activeSlide.imageUrl) ?? ''} alt="" className="absolute inset-0 w-full h-full object-cover opacity-70" />
              )}
              {slideVideo('absolute inset-0 w-full h-full object-cover')}
              <div className="absolute inset-x-0 bottom-0 p-8 bg-black/60 space-y-2">
                {activeSlide && <div className="text-4xl font-black whitespace-pre-line leading-snug">{activeSlide.text}</div>}
                {activeSlide?.caption && <div className="text-xl text-emerald-300 font-bold">{activeSlide.caption}</div>}
                <div className={activeSlide ? 'text-lg text-slate-200 font-semibold' : 'text-4xl font-black text-center py-10'}>{idleMessage}</div>
              </div>
            </div>
          ) : (
            // 주문·결제 진행 상태: 왼쪽 주문 내용과 금액, 오른쪽 회원 확인(숫자 키패드)
            <div className={`grid gap-6 p-6 ${memberEnabled ? 'grid-cols-2' : 'grid-cols-1'}`} style={{ height: layoutHeight }}>
              <div className="flex flex-col min-h-0">
                <div className="flex items-baseline justify-between">
                  <span className="text-2xl font-extrabold text-indigo-300 truncate pr-3">{storeName}</span>
                  <span className="text-base text-slate-400 shrink-0">{t('cdp.itemsCount', { count: totalQty })}</span>
                </div>
                <div className="flex-1 min-h-0 overflow-hidden mt-4 space-y-2 text-xl">
                  {items.map((it, idx) => (
                    <div key={idx} className="flex justify-between gap-3">
                      <span className="truncate">
                        {it.name} × {it.qty}
                      </span>
                      <span className="font-mono shrink-0">
                        {currencySymbol} {it.amount.toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="pt-4 border-t border-slate-700 flex justify-between items-baseline">
                  <span className="text-xl text-slate-300">{t('cdp.amountDue')}</span>
                  <span className="text-5xl font-black text-emerald-400">
                    {currencySymbol} {bill.total.toLocaleString()}
                  </span>
                </div>
              </div>

              {memberEnabled && (
                <div className="rounded-2xl bg-slate-900 border border-emerald-500/30 p-5 flex flex-col gap-3 min-h-0">
                  <div className="flex items-center justify-between">
                    <span className="text-lg font-extrabold text-emerald-300">👤 {t('cdp.member.title')}</span>
                    {selectedMember && (
                      <button
                        type="button"
                        onClick={() => {
                          // 다른 번호로 다시 확인할 수 있게 입력을 비운다
                          setPhoneInput('');
                          setStatusMsg(null);
                          onSelectMember(null);
                        }}
                        className="px-3 py-1 rounded-lg bg-slate-800 text-sm text-rose-300 font-bold"
                      >
                        {t('cdp.member.change')}
                      </button>
                    )}
                  </div>

                  {selectedMember ? (
                    <div className="flex justify-between items-center bg-emerald-950/50 px-4 py-4 rounded-xl text-xl">
                      <span className="font-bold">
                        {selectedMember.name ? maskName(selectedMember.name) : t('cdp.member.guest')} ({maskPhone(selectedMember.phone)})
                      </span>
                      <span className="font-extrabold text-emerald-400">{t('cdp.member.points', { points: selectedMember.points.toLocaleString() })}</span>
                    </div>
                  ) : showRegisterForm ? (
                    <div className="space-y-3">
                      <div className="text-2xl font-mono font-bold text-center tracking-widest">{phoneInput}</div>
                      <div className="p-3 rounded-lg bg-slate-950 text-xs text-slate-400 leading-relaxed max-h-24 overflow-hidden">{consentText}</div>
                      <button
                        type="button"
                        onClick={() => setConsentChecked((prev) => !prev)}
                        className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-700 text-base font-bold text-left"
                      >
                        <span
                          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border ${consentChecked ? 'bg-emerald-500 border-emerald-500 text-slate-950' : 'border-slate-500'}`}
                        >
                          {consentChecked ? '✓' : ''}
                        </span>
                        <span>{t('cdp.member.consent')}</span>
                      </button>
                      <div className="grid grid-cols-3 gap-2">
                        <button type="button" onClick={() => setShowRegisterForm(false)} className="py-3 rounded-lg bg-slate-800 text-base font-bold text-slate-300">
                          {t('cdp.member.change')}
                        </button>
                        <button type="button" onClick={() => void handleCustomerSelfRegister()} className="col-span-2 py-3 rounded-lg bg-indigo-500 text-white text-base font-extrabold">
                          {t('cdp.member.register')}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="rounded-xl bg-slate-950 border border-slate-700 px-4 py-3 text-2xl font-mono font-bold tracking-widest text-center min-h-[3.25rem]">
                        {phoneInput || <span className="text-base font-sans font-semibold text-slate-500 tracking-normal">{t('cdp.member.phonePlaceholder')}</span>}
                      </div>
                      <div className="grid grid-cols-3 gap-2 flex-1 min-h-0">
                        {KEYPAD.map((key) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => pressKey(key)}
                            className={`rounded-xl text-2xl font-extrabold ${key === 'OK' ? 'bg-emerald-500 text-slate-950' : key === '⌫' ? 'bg-slate-700 text-slate-200' : 'bg-slate-800 text-slate-100'}`}
                          >
                            {key === 'OK' ? t('cdp.member.confirm') : key}
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {statusMsg && <div className="text-base text-amber-300 font-semibold">{statusMsg}</div>}
                </div>
              )}
            </div>
          )
        }
      </FullscreenScale>
    );
  }

  // ------------------------------------------------------------------ 계산대 창 안의 미리보기 패널
  return (
    <div className="fixed bottom-5 left-5 z-40 w-[420px] rounded-2xl bg-slate-950 border-2 border-indigo-500/80 shadow-2xl overflow-hidden text-slate-100">
      <div className="px-4 py-2 bg-indigo-600 flex items-center justify-between text-xs font-extrabold">
        <span>{tp('cdp.preview.title', lang)}</span>
        <button type="button" onClick={onClose} className="text-white/80 hover:text-white">
          {tp('cdp.preview.fold', lang)}
        </button>
      </div>

      {/* 대기 상태: 16:9 고객화면 광고 슬라이드 자동 순환 */}
      {items.length === 0 ? (
        <div className="p-3 space-y-2">
          {activeSlide ? (
            <div
              style={{ backgroundColor: activeSlide.bg || '#0f172a' }}
              className="relative aspect-video rounded-xl overflow-hidden flex flex-col justify-end p-4"
            >
              {activeSlide.type === 'image' && activeSlide.imageUrl && (
                <img
                  src={resolvePosMediaUrl(activeSlide.imageUrl) ?? ''}
                  alt=""
                  className="absolute inset-0 w-full h-full object-cover opacity-60"
                />
              )}
              {slideVideo('absolute inset-0 w-full h-full object-cover')}
              {(activeSlide.text || activeSlide.caption) && (
                <div className="relative z-10 bg-black/55 backdrop-blur-xs rounded-xl p-3 space-y-1">
                  <div className="text-sm font-black whitespace-pre-line leading-snug">{activeSlide.text}</div>
                  {activeSlide.caption && <div className="text-[11px] text-emerald-300 font-bold">{activeSlide.caption}</div>}
                </div>
              )}
              {slides.length > 1 && (
                <div className="absolute top-2.5 right-2.5 z-10 flex gap-1">
                  {slides.map((s, i) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSlideIdx(i)}
                      className={`h-1.5 rounded-full transition-all ${
                        i === slideIdx % slides.length ? 'w-5 bg-emerald-400' : 'w-1.5 bg-white/50'
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="py-8 text-center text-sm text-slate-300 font-medium">{idleMessage}</div>
          )}
          {activeSlide && idleMessage && (
            <div className="px-2 py-1 text-center text-[11px] text-slate-400 font-semibold truncate">{idleMessage}</div>
          )}
        </div>
      ) : (
        /* 주문·결제 진행 상태: 장바구니 + 금액 + 손님 직접 회원 조회·가입 */
        <div className="p-4 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-indigo-300">{storeName}</span>
            <span className="text-slate-400">{t('cdp.itemsCount', { count: totalQty })}</span>
          </div>

          <div className="space-y-1 max-h-28 overflow-y-auto text-xs">
            {items.map((it, idx) => (
              <div key={idx} className="flex justify-between">
                <span className="truncate pr-2">
                  {it.name} × {it.qty}
                </span>
                <span className="font-mono">
                  {currencySymbol} {it.amount.toLocaleString()}
                </span>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-800 flex justify-between items-baseline">
            <span className="text-xs text-slate-400">{t('cdp.amountDue')}</span>
            <span className="text-xl font-black text-emerald-400">
              {currencySymbol} {bill.total.toLocaleString()}
            </span>
          </div>

          {memberEnabled && (
            <div className="p-3 rounded-xl bg-slate-900 border border-emerald-500/30 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-emerald-300">👤 {t('cdp.member.title')}</span>
                {selectedMember && (
                  <button
                    type="button"
                    onClick={() => onSelectMember(null)}
                    className="text-[11px] text-rose-400 underline"
                  >
                    {t('cdp.member.change')}
                  </button>
                )}
              </div>

              {selectedMember ? (
                <div className="flex justify-between items-center bg-emerald-950/50 px-3 py-2 rounded-lg">
                  <span className="font-bold">
                    {selectedMember.name ?? t('cdp.member.guest')} ({selectedMember.phone})
                  </span>
                  <span className="font-extrabold text-emerald-400">{t('cdp.member.points', { points: selectedMember.points.toLocaleString() })}</span>
                </div>
              ) : (
                <>
                  <div className="flex gap-1.5">
                    <input
                      type="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder={t('cdp.member.phonePlaceholder')}
                      className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => void handleLookupPhone()}
                      className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 font-extrabold"
                    >
                      {t('cdp.member.confirm')}
                    </button>
                  </div>

                  {showRegisterForm && (
                    <div className="space-y-2 pt-1.5 border-t border-slate-800">
                      <input
                        type="text"
                        value={nameInput}
                        onChange={(e) => setNameInput(e.target.value)}
                        placeholder={t('cdp.member.namePlaceholder')}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs"
                      />
                      <div className="p-2 rounded bg-slate-950 text-[10px] text-slate-400 leading-relaxed">
                        {consentText}
                      </div>
                      <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-200">
                        <input
                          type="checkbox"
                          checked={consentChecked}
                          onChange={(e) => setConsentChecked(e.target.checked)}
                        />
                        <span>{t('cdp.member.consent')}</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleCustomerSelfRegister()}
                        className="w-full py-1.5 rounded-lg bg-indigo-500 text-white font-extrabold"
                      >
                        {t('cdp.member.register')}
                      </button>
                    </div>
                  )}
                </>
              )}

              {statusMsg && <div className="text-[11px] text-amber-300 font-semibold">{statusMsg}</div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
