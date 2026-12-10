import { useEffect, useState } from 'react';
import {
  CustomNetworkConfigSchema,
  ID_EDC_BANKS,
  ID_QRIS_PROVIDERS,
  IdEdcBankSchema,
  IdPaymentConfigSchema,
  KR_BANKS,
  KR_EASYPAY_WALLETS,
  KR_EXTERNAL_PREPAID_CHANNELS,
  KR_VAN_PROVIDERS,
  KrEasyPayConfigSchema,
  KrStorePaymentOptionsSchema,
  KrVanConfigSchema,
  LITE_NETWORK_DEFAULTS,
  PAYMENT_READY,
  coreLabel,
  getCountryProfile,
  isValidIpv4,
  resolveIdEdcBanks,
  suggestStaticIp,
  tableDisplayName,
  type IdEdcBank,
  type UiLang,
} from '@poscraft-lite/core';
import { FlagIcon } from './LangSelectBox';
import { ExternalAccessCard } from './ExternalAccessCard';
import { TabletSetupCard } from './TabletSetupCard';
import { DeviceKioskCard } from './DeviceKioskCard';
import { TwoPcSyncCard, useTwoPcStatus } from './TwoPcSyncCard';
import { QrCodeSvg } from './QrCodeSvg';
import { adminApi, type AdminBootstrapPayload, type NetworkInfoDto, type SalesReportDto } from './api';
import { t } from './i18n';


/** 사전 문구 안의 `**강조**` 부분만 굵게 그린다 (언어마다 어순이 달라 문장을 쪼개지 않고 한 키로 둔다) */
function Bold({ text }: { text: string }) {
  return (
    <>
      {text.split('**').map((seg, i) =>
        i % 2 === 1 ? (
          <strong key={i} className="text-slate-900">
            {seg}
          </strong>
        ) : (
          seg
        ),
      )}
    </>
  );
}

// ============================================================================
// 1. 장비 · 결제 · 매장설정 (오늘 현황 바로 아래 2번째 핵심 메뉴)
// ============================================================================
export function SettingsSection({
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
  const s = boot.settings;
  const profile = getCountryProfile(s.country);
  const isKr = s.country === 'KR';
  // 2-PC 역할 (관리자 PC 에서는 사장님앱 외부 접속 카드 대신 안내를 보여 준다)
  const [twoPc] = useTwoPcStatus(10_000);

  const [storeName, setStoreName] = useState(s.storeName);
  const [bizNo, setBizNo] = useState(s.bizNo);
  const [phone, setPhone] = useState(s.phone);
  const [address, setAddress] = useState(s.address);
  const [cdpIdleMessage, setCdpIdleMessage] = useState(s.cdpIdleMessage);
  const [netInfo, setNetInfo] = useState<NetworkInfoDto | null>(null);

  const parsedPayCfg = (() => {
    try {
      return JSON.parse(s.paymentConfigJson || '{}') as Record<string, unknown>;
    } catch {
      return {};
    }
  })();

  const [krPayTab, setKrPayTab] = useState<'VAN' | 'PG' | 'EASYPAY'>('VAN');
  const [idPayTab, setIdPayTab] = useState<'QRIS_PG' | 'BANK_EDC'>('QRIS_PG');

  // 지금 실제로 동작하는 결제 연결은 수기뿐이다(PAYMENT_READY). 예전에 고른 연동 값은 화면을 열 때 수기로 돌려, 저장하면 수기로 남는다.
  const [krVan, setKrVan] = useState(() => {
    const v = KrVanConfigSchema.parse(parsedPayCfg.krVan ?? {});
    return PAYMENT_READY.krVanConnection.includes(v.connectionType) ? v : { ...v, connectionType: 'MANUAL' as const };
  });
  const [krOpts, setKrOpts] = useState(() => {
    const o = KrStorePaymentOptionsSchema.parse(parsedPayCfg.krOpts ?? {});
    return PAYMENT_READY.krTableOrderPrepaid.includes(o.tableOrderPrepaidMode) ? o : { ...o, tableOrderPrepaidMode: 'OFF' as const };
  });
  const [krEasyPay, setKrEasyPay] = useState(() => KrEasyPayConfigSchema.parse(parsedPayCfg.krEasyPay ?? {}));
  const [idPay, setIdPay] = useState(() => {
    const p = IdPaymentConfigSchema.parse(
      parsedPayCfg.idPay ?? {
        qrisProvider: parsedPayCfg.idQrisProvider ?? 'QRIS_MANUAL',
        edcMode: parsedPayCfg.idEdcMode ?? 'MANUAL',
      },
    );
    return {
      ...p,
      qrisProvider: PAYMENT_READY.idQrisProvider.includes(p.qrisProvider) ? p.qrisProvider : 'QRIS_MANUAL',
      edcMode: PAYMENT_READY.idEdcConnection.includes(p.edcMode) ? p.edcMode : ('MANUAL' as const),
      // 은행별 EDC: 예전 설정(켠 은행 목록)이 있으면 그것으로 시작. 아직 열리지 않은 연결 방식은 수기로 되돌린다
      edcBanks: resolveIdEdcBanks(p).map((b) =>
        PAYMENT_READY.idEdcConnection.includes(b.connection) ? b : { ...b, connection: 'MANUAL' as const },
      ),
    };
  });
  const [customNet, setCustomNet] = useState(() => CustomNetworkConfigSchema.parse(parsedPayCfg.customNet ?? {}));

  useEffect(() => {
    void adminApi
      .getNetworkInfo()
      .then((info) => {
        setNetInfo(info);
        setCustomNet((prev) => {
          if (prev.ipAddress && isValidIpv4(prev.ipAddress)) return prev;
          const baseIp = info.currentIp ?? info.lanIps[0] ?? '192.168.0.10';
          // 기본값: .10 강제 치환 대신 현재 내 PC에 할당된 실제 IP 그대로 세팅 (변경 시에도 동일하게 Fixed 처리)
          const suggested = suggestStaticIp(baseIp, prev.role, { preserveCurrentHost: true });
          return {
            ...prev,
            ipAddress: suggested.currentIp,
            subnetMask: info.subnetMask || '255.255.255.0',
            prefixLength: info.prefixLength ?? 24,
            gateway: info.suggestedGateway || suggested.suggestedGateway,
            dnsPrimary: info.dnsServers?.[0] ?? '8.8.8.8',
            dnsSecondary: info.dnsServers?.[1] ?? '1.1.1.1',
            interfaceAlias: prev.interfaceAlias || info.adapters?.[0]?.interfaceName || '',
          };
        });
      })
      .catch(() => {});
  }, []);


  const selectedVanDef = KR_VAN_PROVIDERS.find((v) => v.code === krVan.provider) ?? KR_VAN_PROVIDERS[0]!;
  const isKrManualVan = krVan.provider === 'KR_MANUAL' || krVan.connectionType === 'MANUAL';
  const selectedIdQrisDef = ID_QRIS_PROVIDERS.find((p) => p.code === idPay.qrisProvider) ?? ID_QRIS_PROVIDERS[0]!;


  const toggleEasyPayWallet = (code: string) => {
    setKrEasyPay((prev) => {
      const exists = prev.enabledWallets.includes(code);
      return {
        ...prev,
        enabledWallets: exists ? prev.enabledWallets.filter((c) => c !== code) : [...prev.enabledWallets, code],
      };
    });
  };

  const toggleExternalChannel = (code: string) => {
    setKrOpts((prev) => {
      const exists = prev.externalPrepaidChannels.includes(code);
      return {
        ...prev,
        externalPrepaidChannels: exists
          ? prev.externalPrepaidChannels.filter((c) => c !== code)
          : [...prev.externalPrepaidChannels, code],
      };
    });
  };

  /**
   * 은행 EDC 목록 바꾸기 (원본 POS 와 같이 등록한 은행만 한 줄씩) — 카탈로그 순서로 두고,
   * enabledEdcBanks 도 함께 맞춰 예전 판독과 어긋나지 않게 한다.
   */
  const setIdEdcBanks = (next: (banks: IdEdcBank[]) => IdEdcBank[]) => {
    setIdPay((prev) => {
      const edcBanks = resolveIdEdcBanks({ ...prev, edcBanks: next(prev.edcBanks) });
      return { ...prev, edcBanks, enabledEdcBanks: edcBanks.filter((b) => b.enabled).map((b) => b.code) };
    });
  };
  const updateIdEdcBank = (code: string, patch: Partial<IdEdcBank>) =>
    setIdEdcBanks((banks) => banks.map((b) => (b.code === code ? { ...b, ...patch } : b)));
  const [settingsTab, setSettingsTab] = useState<'BASIC' | 'PAY' | 'SERVER'>('BASIC');
  const [edcAddCode, setEdcAddCode] = useState('');
  const addIdEdcBank = () => {
    if (!edcAddCode) return;
    setIdEdcBanks((banks) => (banks.some((b) => b.code === edcAddCode) ? banks : [...banks, IdEdcBankSchema.parse({ code: edcAddCode })]));
    setEdcAddCode('');
  };

  const psRoleArg =
    customNet.role === 'MAIN_POS_ONLY' ? 'MainPos' : customNet.role === 'ADMIN_DB_ONLY' ? 'AdminDb' : 'AllInOne';
  const dnsCombined = [customNet.dnsPrimary.trim(), customNet.dnsSecondary.trim()].filter(Boolean).join(',');
  const psApplyCommand = [
    'powershell -ExecutionPolicy Bypass -File tools/setup-network.ps1',
    `-Role ${psRoleArg}`,
    customNet.ipAddress.trim() ? `-CustomIp "${customNet.ipAddress.trim()}"` : '',
    customNet.subnetMask.trim() ? `-SubnetMask "${customNet.subnetMask.trim()}"` : '',
    customNet.gateway.trim() ? `-Gateway "${customNet.gateway.trim()}"` : '',
    dnsCombined ? `-DnsServers "${dnsCombined}"` : '',
    customNet.interfaceAlias.trim() ? `-InterfaceAlias "${customNet.interfaceAlias.trim()}"` : '',
    '-Apply',
  ]
    .filter(Boolean)
    .join(' ');

  const psResetDhcpCommand = [
    'powershell -ExecutionPolicy Bypass -File tools/setup-network.ps1',
    customNet.interfaceAlias.trim() ? `-InterfaceAlias "${customNet.interfaceAlias.trim()}"` : '',
    '-ResetDhcp -Apply',
  ]
    .filter(Boolean)
    .join(' ');

  const psRebindRouterCommand = [
    'powershell -ExecutionPolicy Bypass -File tools/setup-network.ps1',
    `-Role ${psRoleArg}`,
    customNet.interfaceAlias.trim() ? `-InterfaceAlias "${customNet.interfaceAlias.trim()}"` : '',
    '-RebindNewNetwork -Apply',
  ]
    .filter(Boolean)
    .join(' ');

  const effectiveInstallHost =
    customNet.ipAddress && isValidIpv4(customNet.ipAddress)
      ? customNet.ipAddress.trim()
      : (netInfo?.currentIp ?? netInfo?.suggestedMainPosIp ?? '192.168.0.10');
  const dynamicInstallUrl = `http://${effectiveInstallHost}:${netInfo?.port ?? LITE_NETWORK_DEFAULTS.MAIN_POS_PORT}/install`;

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(t('set.cmdCopied', lang, { label }));
    } catch {
      onToast(t('set.clipboardUnsupported', lang));
    }
  };

  const saveStoreProfile = async () => {
    try {
      await saveStoreProfileNow();
    } catch (e) {
      // 허브가 거절한 이유(2-PC 메인 읽기 전용 · 입력 오류 등)를 그대로 보여 준다
      onToast((e as Error).message);
    }
  };

  const saveStoreProfileNow = async () => {
    await adminApi.patchSettings({
      storeName,
      bizNo,
      phone,
      address,
      cdpIdleMessage,
      paymentConfigJson: JSON.stringify({
        // 한국 PG 는 원본 POS 에도 없는 설정이고 고를 칸도 없다 — 고르지 않은 PG 업체를 저장하지 않는다
        krVan,
        krOpts,
        krEasyPay,
        idPay,
        customNet,
      }),
    });
    const refreshedNet = await adminApi.getNetworkInfo().catch(() => null);
    if (refreshedNet) setNetInfo(refreshedNet);
    onChanged();
    onToast(t('set.profileSaved', lang));
  };

  // 네트워크 구성은 PC 마다 따로인 값 — 2-PC 로 연결된 메인 PC 에서도 이 버튼으로 저장된다 (매장 설정 전체 저장은 읽기 전용)
  const saveNetworkOnly = async () => {
    try {
      await adminApi.saveNetworkConfig(customNet);
    } catch (e) {
      onToast((e as Error).message);
      return;
    }
    const refreshedNet = await adminApi.getNetworkInfo().catch(() => null);
    if (refreshedNet) setNetInfo(refreshedNet);
    onChanged();
    onToast(t('set.netSaved', lang));
  };

  const quickToggle = async (patch: Parameters<typeof adminApi.patchSettings>[0], label: string) => {
    try {
      await adminApi.patchSettings(patch);
    } catch (e) {
      onToast((e as Error).message);
      return;
    }
    onChanged();
    onToast(t('set.quickApplied', lang, { label }));
  };

  return (
    <div className="space-y-6">
      {/* 매장 설정은 탭 3개로 나눈다 (2026-11-29 사용자 지정) — [모두 저장]은 세 탭 모두에서 보인다 */}
      <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1">
        {(
          [
            { id: 'BASIC', label: t('set.tabBasic', lang) },
            { id: 'PAY', label: t('set.tabPayment', lang) },
            { id: 'SERVER', label: t('set.tabServer', lang) },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSettingsTab(tab.id)}
            className={`px-4 py-2 rounded-lg text-sm font-extrabold transition ${
              settingsTab === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {settingsTab === 'BASIC' && (
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
        <h2 className="text-base font-extrabold">{t('set.basicTitle', lang)}</h2>

        <div className="grid grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.storeName', lang)}</label>
            <input
              type="text"
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">{coreLabel(profile.taxIdLabel, lang)}</label>
            <input
              type="text"
              value={bizNo}
              onChange={(e) => setBizNo(e.target.value)}
              placeholder={isKr ? '123-45-67890' : 'NPWPD'}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.storePhone', lang)}</label>
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.storeAddress', lang)}</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="text-xs font-bold text-slate-600">{t('set.countryTaxRoundTitle', lang)}</div>
            <div className="flex gap-2">
              {(['KR', 'ID'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => void quickToggle({ country: c }, t('set.lblCountry', lang, { c }))}
                  className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold ${
                    s.country === c ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-300'
                  }`}
                >
                  <FlagIcon code={c === 'KR' ? 'ko' : 'id'} height={14} />
                  <span>{c === 'KR' ? t('set.countryKr', lang) : t('set.countryId', lang)}</span>
                </button>
              ))}
            </div>
            <select
              value={s.taxPresetId}
              onChange={(e) => void quickToggle({ taxPresetId: e.target.value }, t('set.lblTaxPreset', lang))}
              className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-semibold"
            >
              {boot.taxPresets.map((tp) => (
                <option key={tp.id} value={tp.id}>
                  {coreLabel(tp.name, lang)}
                </option>
              ))}
            </select>

            {/* 테이블(매장 식사) 주문 안의 포장 품목에 봉사료를 붙일지 (기본 끔 — 원본 규칙: 포장 요율 0%) */}
            <label className="flex items-start justify-between gap-3 p-3 rounded-xl bg-white border border-slate-300">
              <span>
                <span className="block text-xs font-bold text-slate-800">{t('set.takeoutSc', lang)}</span>
                <span className="block text-[11px] text-slate-500">
                  {t((boot.taxPresets.find((tp) => tp.id === s.taxPresetId)?.serviceCharge?.rateBp ?? 0) > 0 ? 'set.takeoutScHint' : 'set.takeoutScNoSc', lang)}
                </span>
              </span>
              <input
                type="checkbox"
                checked={Boolean(s.takeoutServiceCharge)}
                onChange={(e) => void quickToggle({ takeoutServiceCharge: e.target.checked }, t('set.takeoutSc', lang))}
                className="mt-0.5 h-5 w-5 accent-emerald-600 shrink-0"
              />
            </label>

            {isKr ? (
              <div className="pt-1 space-y-1">
                <label className="block text-xs font-bold text-slate-700">{t('set.vatRoundingMode', lang)}</label>
                <select
                  value={krOpts.vatRoundingMode}
                  onChange={(e) =>
                    setKrOpts((o) => ({ ...o, vatRoundingMode: e.target.value as 'FLOOR' | 'ROUND_HALF_UP' }))
                  }
                  className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-bold"
                >
                  <option value="FLOOR">{t('set.vatFloor', lang)}</option>
                  <option value="ROUND_HALF_UP">{t('set.vatRoundHalfUp', lang)}</option>
                </select>
                <div className="text-[11px] text-slate-500">
                  {krOpts.vatRoundingMode === 'FLOOR'
                    ? t('set.vatFloorExample', lang)
                    : t('set.vatRoundExample', lang)}
                </div>
              </div>
            ) : (
              <div className="pt-1 space-y-1">
                <label className="block text-xs font-bold text-slate-700">
                  {t('set.idRoundingMode', lang)}
                </label>
                <select
                  value={idPay.idRoundingMode}
                  onChange={(e) =>
                    setIdPay((p) => ({ ...p, idRoundingMode: e.target.value as 'DOWN' | 'NEAREST' | 'UP' }))
                  }
                  className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-bold"
                >
                  <option value="DOWN">{t('set.idRoundDown', lang)}</option>
                  <option value="NEAREST">{t('set.idRoundNearest', lang)}</option>
                  <option value="UP">{t('set.idRoundUp', lang)}</option>
                </select>
                <div className="text-[11px] text-slate-500">
                  {idPay.idRoundingMode === 'DOWN'
                    ? t('set.idRoundDownExample', lang)
                    : idPay.idRoundingMode === 'NEAREST'
                      ? t('set.idRoundNearestExample', lang)
                      : t('set.idRoundUpExample', lang)}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="text-xs font-bold text-slate-600">{t('set.opModeTestTitle', lang)}</div>
              <div className="flex gap-2">
                {(['POSTPAID', 'PREPAID'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => void quickToggle({ operationMode: m }, t('set.lblOpMode', lang))}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-bold ${
                      s.operationMode === m ? 'bg-emerald-600 text-white' : 'bg-white border border-slate-300'
                    }`}
                  >
                    {m === 'POSTPAID' ? t('set.modePostpaid', lang) : t('set.modePrepaid', lang)}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 pt-1">
                <span className="text-xs font-semibold text-slate-500">{t('set.payTestLabel', lang)}</span>
                {(['OFF', 'SIMULATED', 'SANDBOX'] as const).map((tm) => (
                  <button
                    key={tm}
                    type="button"
                    onClick={() => void quickToggle({ paymentTestMode: tm }, t('set.lblPayTest', lang, { tm }))}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                      s.paymentTestMode === tm
                        ? tm === 'OFF'
                          ? 'bg-slate-900 text-white'
                          : 'bg-amber-500 text-slate-950'
                        : 'bg-white border border-slate-300 text-slate-600'
                    }`}
                  >
                    {tm === 'OFF' ? t('set.testOff', lang) : tm === 'SIMULATED' ? t('set.testSimulated', lang) : t('set.testSandbox', lang)}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
              <div>
                <div className="text-sm font-bold">{t('set.memberEnable', lang)}</div>
                <div className="text-xs text-slate-500">{t('set.memberEnableHint', lang)}</div>
              </div>
              <input
                type="checkbox"
                checked={s.memberEnabled}
                onChange={(e) => void quickToggle({ memberEnabled: e.target.checked }, t('set.lblMember', lang))}
                className="h-5 w-5 accent-emerald-600"
              />
            </div>

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-bold">{t('set.cdpTitle', lang)}</div>
                  <div className="text-xs text-slate-500">{t('set.cdpHint', lang)}</div>
                </div>
                <input
                  type="checkbox"
                  checked={s.cdpEnabled}
                  onChange={(e) => void quickToggle({ cdpEnabled: e.target.checked }, t('set.lblCdp', lang))}
                  className="h-5 w-5 accent-emerald-600"
                />
              </div>
              {s.cdpEnabled && (
                <input
                  type="text"
                  value={cdpIdleMessage}
                  onChange={(e) => setCdpIdleMessage(e.target.value)}
                  placeholder={t('set.cdpIdlePlaceholder', lang)}
                  className="w-full rounded-lg bg-white border border-slate-300 px-2.5 py-1 text-xs"
                />
              )}
            </div>
          </div>
        </div>
      </div>

      )}

      {settingsTab === 'PAY' && (isKr ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <h3 className="text-base font-extrabold">{t('set.krPayTitle', lang)}</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('set.krPayHint', lang)}
              </p>
              <p className="text-xs text-amber-700 font-semibold mt-1">{t('set.payManualOnlyNote', lang)}</p>
            </div>
            <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
              {(
                [
                  { id: 'VAN', label: `💳 ${t('set.tabVan', lang)}` },
                  { id: 'PG', label: `🌐 ${t('set.tabPg', lang)}` },
                  { id: 'EASYPAY', label: `📱 ${t('set.tabEasyPay', lang)}` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setKrPayTab(tab.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-extrabold transition ${
                    krPayTab === tab.id ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {krPayTab === 'VAN' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.vanSelect', lang)}</label>
                  <select
                    value={krVan.provider}
                    onChange={(e) => {
                      const nextCode = e.target.value;
                      const found = KR_VAN_PROVIDERS.find((v) => v.code === nextCode);
                      // VAN 사는 기록용(결제 줄 · 리포트)이다. 연결은 연동 드라이버가 생길 때까지 수기
                      setKrVan((v) => ({
                        ...v,
                        provider: nextCode,
                        connectionType: 'MANUAL',
                        port: found?.defaultLocalPort ?? v.port,
                        dupGuardSec: found?.duplicateGuardSec ?? 0,
                      }));
                    }}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
                  >
                    {KR_VAN_PROVIDERS.map((v) => (
                      <option key={v.code} value={v.code}>
                        {coreLabel(v.name, lang)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.vanConnType', lang)}</label>
                  <select
                    value={krVan.provider === 'KR_MANUAL' ? 'MANUAL' : krVan.connectionType}
                    disabled={krVan.provider === 'KR_MANUAL'}
                    onChange={(e) =>
                      setKrVan((v) => ({
                        ...v,
                        connectionType: e.target.value as typeof v.connectionType,
                        host: e.target.value === 'CAT_LAN' && v.host === '127.0.0.1' ? '192.168.0.60' : e.target.value.startsWith('AGENT') ? '127.0.0.1' : v.host,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold disabled:bg-slate-100"
                  >
                    <option value="AGENT_HTTP_WS" disabled>
                      {t('set.conn.agentHttpWs', lang)}
                      {` (${t('set.comingSoon', lang)})`}
                    </option>
                    <option value="AGENT_TCP" disabled>
                      {t('set.conn.agentTcp', lang)}
                      {` (${t('set.comingSoon', lang)})`}
                    </option>
                    <option value="CAT_LAN" disabled>
                      {t('set.conn.catLan', lang)}
                      {` (${t('set.comingSoon', lang)})`}
                    </option>
                    <option value="CAT_SERIAL" disabled>
                      {t('set.conn.catSerial', lang)}
                      {` (${t('set.comingSoon', lang)})`}
                    </option>
                    <option value="DLL_BRIDGE" disabled>
                      {t('set.conn.dll', lang)}
                      {` (${t('set.comingSoon', lang)})`}
                    </option>
                    <option value="MANUAL">{t('set.conn.manual', lang)}</option>
                  </select>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <span className="font-extrabold text-indigo-950">{coreLabel(selectedVanDef.name, lang)}</span>
                  <span className="text-indigo-800 ml-2">{t('set.vanRecommended', lang, { hint: coreLabel(selectedVanDef.agentHint, lang) })}</span>
                </div>
                <div className="flex items-center gap-2">
                  {selectedVanDef.defaultLocalPort && !isKrManualVan && (
                    <span className="px-2 py-0.5 rounded-md bg-indigo-600 text-white font-bold text-[11px]">
                      {t('set.defaultPort', lang, { port: selectedVanDef.defaultLocalPort })}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const ping = await adminApi.pingPaymentTerminal();
                        onToast(ping.message);
                      } catch (e) {
                        onToast((e as Error).message);
                      }
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white border border-indigo-300 text-indigo-900 font-extrabold text-[11px] hover:bg-indigo-100"
                  >
                    🔌 {t('set.pingTerminal', lang)}
                  </button>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-3 gap-3 items-start">
                <div className="text-xs text-slate-600 leading-relaxed">
                  <div className="font-extrabold text-slate-800 mb-0.5">{t('set.manualVanTitle', lang)}</div>
                  {t('set.manualVanDesc', lang)}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.noSignLimit', lang)}</label>
                  <input
                    type="number"
                    value={krVan.noSignLimitKrw}
                    onChange={(e) => setKrVan((v) => ({ ...v, noSignLimitKrw: Number(e.target.value) || 50000 }))}
                    className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.cashReceiptMandatoryMin', lang)}</label>
                  <input
                    type="number"
                    value={krVan.cashReceiptMandatoryMinKrw}
                    onChange={(e) =>
                      setKrVan((v) => ({ ...v, cashReceiptMandatoryMinKrw: Number(e.target.value) || 100000 }))
                    }
                    className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-bold"
                  />
                </div>
                {/* 수기 기록 카드 결제의 승인번호 필수 여부 (기본 필수 — 끄면 빈칸은 비워 저장, 지어내지 않는다) */}
                <label className="col-span-3 flex items-start gap-2 text-xs font-bold text-slate-700">
                  <input
                    type="checkbox"
                    checked={krVan.requireApprovalNo}
                    onChange={(e) => setKrVan((v) => ({ ...v, requireApprovalNo: e.target.checked }))}
                    className="h-4 w-4 mt-0.5 accent-indigo-600"
                  />
                  <span>
                    {t('set.krRequireApproval', lang)}
                    <span className="block font-normal text-slate-500">{t('set.krRequireApprovalHint', lang)}</span>
                  </span>
                </label>
              </div>
            </div>
          )}

          {krPayTab === 'PG' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    {t('set.tableOrderPrepaidMode', lang)}
                  </label>
                  <select
                    value={krOpts.tableOrderPrepaidMode}
                    onChange={(e) =>
                      setKrOpts((o) => ({
                        ...o,
                        tableOrderPrepaidMode: e.target.value as typeof o.tableOrderPrepaidMode,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
                  >
                    <option value="OFF">{t('set.prepaidOff', lang)}</option>
                    <option value="PG_DYNAMIC_QR" disabled>
                      {t('set.prepaidPg', lang)}
                      {` (${t('set.comingSoon', lang)})`}
                    </option>
                    <option value="VAN_READER" disabled>
                      {t('set.prepaidVanReader', lang)}
                      {` (${t('set.comingSoon', lang)})`}
                    </option>
                  </select>
                </div>

              </div>

              {krOpts.tableOrderPrepaidMode === 'OFF' && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
                  <div className="font-extrabold text-slate-800 mb-1">
                    {t('set.postpaidModeTitle', lang)}
                  </div>
                    {t('set.postpaidModeDesc', lang)}
                </div>
              )}

              <div className="grid grid-cols-3 gap-3 items-start pt-1">
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    {t('set.externalChannels', lang)}
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {KR_EXTERNAL_PREPAID_CHANNELS.map((ch) => {
                      const active = krOpts.externalPrepaidChannels.includes(ch.code);
                      return (
                        <button
                          key={ch.code}
                          type="button"
                          onClick={() => toggleExternalChannel(ch.code)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition ${
                            active
                              ? 'bg-emerald-600 text-white border-emerald-600'
                              : 'bg-white text-slate-500 border-slate-300'
                          }`}
                        >
                          {active ? '✓ ' : ''}
                          {coreLabel(ch.name, lang)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {krPayTab === 'EASYPAY' && (
            <div className="space-y-4">
              <div>
                <div className="text-xs font-bold text-slate-600 mb-2">
                  {t('set.easyPayPick', lang)}
                </div>
                <div className="grid grid-cols-5 gap-2">
                  {KR_EASYPAY_WALLETS.map((w) => {
                    const enabled = krEasyPay.enabledWallets.includes(w.code);
                    return (
                      <button
                        key={w.code}
                        type="button"
                        onClick={() => toggleEasyPayWallet(w.code)}
                        className={`text-left p-2.5 rounded-xl border transition ${
                          enabled
                            ? 'bg-indigo-50 border-indigo-500 text-indigo-950 shadow-2xs'
                            : 'bg-white border-slate-200 text-slate-400'
                        }`}
                      >
                        <div className="text-xs font-extrabold flex items-center justify-between">
                          <span>{coreLabel(w.name, lang)}</span>
                          <span>{enabled ? 'ON' : 'OFF'}</span>
                        </div>
                        <div className="text-[10px] mt-0.5 line-clamp-1 opacity-80">{coreLabel(w.note, lang)}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-4 gap-3 pt-1">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 mb-1">
                    {t('set.onnuriPaperMin', lang)}
                  </label>
                  <input
                    type="number"
                    value={krOpts.onnuriPaperMinUsagePct}
                    onChange={(e) => setKrOpts((o) => ({ ...o, onnuriPaperMinUsagePct: Number(e.target.value) || 60 }))}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
                  />
                </div>
              </div>

                <div className="grid grid-cols-3 gap-3 p-3.5 rounded-xl bg-emerald-50/50 border border-emerald-200">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">{t('set.depositBank', lang)}</label>
                    <select
                      value={krEasyPay.transferBankCode}
                      onChange={(e) => setKrEasyPay((p) => ({ ...p, transferBankCode: e.target.value }))}
                      className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-bold"
                    >
                      {KR_BANKS.map((b) => (
                        <option key={b.code} value={b.code}>
                          {coreLabel(b.name, lang)} ({b.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">{t('set.accountNo', lang)}</label>
                    <input
                      type="text"
                      value={krEasyPay.transferAccountNo}
                      onChange={(e) => setKrEasyPay((p) => ({ ...p, transferAccountNo: e.target.value }))}
                      placeholder={t('set.accountNoPlaceholder', lang)}
                      className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">{t('set.accountHolder', lang)}</label>
                    <input
                      type="text"
                      value={krEasyPay.transferAccountHolder}
                      onChange={(e) => setKrEasyPay((p) => ({ ...p, transferAccountHolder: e.target.value }))}
                      placeholder={t('set.accountHolderPlaceholder', lang)}
                      className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs"
                    />
                  </div>
                </div>
            </div>
          )}
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <h3 className="text-base font-extrabold">{t('set.idPayTitle', lang)}</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {t('set.idPayHint', lang)}
              </p>
              <p className="text-xs text-amber-700 font-semibold mt-1">{t('set.payManualOnlyNote', lang)}</p>
            </div>
            <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
              {(
                [
                  { id: 'QRIS_PG', label: `📱 ${t('set.tabQrisPg', lang)}` },
                  { id: 'BANK_EDC', label: `💳 ${t('set.tabBankEdc', lang)}` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setIdPayTab(tab.id)}
                  className={`px-3.5 py-2 rounded-lg text-xs font-extrabold transition ${
                    idPayTab === tab.id ? 'bg-slate-900 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {idPayTab === 'QRIS_PG' && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.qrisProviderSelect', lang)}</label>
                <select
                  value={idPay.qrisProvider}
                  onChange={(e) => setIdPay((p) => ({ ...p, qrisProvider: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
                >
                  {ID_QRIS_PROVIDERS.map((p) => (
                    <option key={p.code} value={p.code} disabled={!PAYMENT_READY.idQrisProvider.includes(p.code)}>
                      {coreLabel(p.name, lang)}
                      {PAYMENT_READY.idQrisProvider.includes(p.code) ? '' : ` (${t('set.comingSoon', lang)})`}
                    </option>
                  ))}
                </select>
              </div>

              {/* NMID 는 QRIS 방식과 상관없이 결제 창 · 영수증에 찍힌다 (원본 POS 는 매장 정보 화면) */}
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">{t('set.receiptNmidOpt', lang)}</label>
                <input
                  type="text"
                  value={idPay.nmid}
                  onChange={(e) => setIdPay((p) => ({ ...p, nmid: e.target.value }))}
                  placeholder="ID10200..."
                  className="w-full rounded-xl bg-white border border-slate-300 px-3 py-2 text-xs font-mono"
                />
              </div>

              {selectedIdQrisDef.kind === 'MANUAL' && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <div className="text-xs text-slate-600 leading-relaxed">
                    <div className="font-extrabold text-slate-800 mb-0.5">{t('set.qrisManualTitle', lang)}</div>
                    {t('set.qrisManualDesc', lang)}
                  </div>
                  <label className="flex items-center gap-2 text-xs font-bold text-slate-700">
                    <input
                      type="checkbox"
                      checked={idPay.qrisRequireRef}
                      onChange={(e) => setIdPay((p) => ({ ...p, qrisRequireRef: e.target.checked }))}
                      className="h-4 w-4 accent-indigo-600"
                    />
                    {t('set.qrisRequireRef', lang)}
                  </label>
                </div>
              )}
            </div>
          )}

          {idPayTab === 'BANK_EDC' && (
            <div className="space-y-3">
              <p className="text-xs text-slate-500 leading-relaxed">{t('set.edcListHint', lang)}</p>
              {idPay.edcBanks.length === 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs font-bold text-amber-900">{t('set.edcEmpty', lang)}</div>
              )}
              {idPay.edcBanks.map((row) => {
                const def = ID_EDC_BANKS.find((b) => b.code === row.code);
                const inputCls = 'w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-mono';
                return (
                  <div key={row.code} className={`p-3 rounded-xl border border-slate-200 space-y-2 ${row.enabled ? 'bg-white' : 'bg-slate-50'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-extrabold text-slate-900">
                        {coreLabel(def?.name ?? row.code, lang)}
                        {!row.enabled && <span className="ml-2 text-[11px] font-bold text-slate-500">{t('set.edcOff', lang)}</span>}
                      </div>
                      <div className="flex items-center gap-3">
                        <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                          <input
                            type="checkbox"
                            checked={row.enabled}
                            onChange={(e) => updateIdEdcBank(row.code, { enabled: e.target.checked })}
                            className="h-4 w-4 accent-indigo-600"
                          />
                          {t('set.edcBankUse', lang)}
                        </label>
                        <button
                          type="button"
                          onClick={() => setIdEdcBanks((banks) => banks.filter((b) => b.code !== row.code))}
                          className="px-2.5 py-1 rounded-md bg-white border border-slate-300 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                        >
                          {t('set.edcRemove', lang)}
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-12 gap-2 items-end">
                      <label className="col-span-4 block">
                        <span className="text-[11px] font-semibold text-slate-500">{t('set.edcConnection', lang)}</span>
                        <select
                          value={row.connection}
                          onChange={(e) => updateIdEdcBank(row.code, { connection: e.target.value as IdEdcBank['connection'] })}
                          className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-bold"
                        >
                          <option value="MANUAL">{t('set.edcManual', lang)}</option>
                          <option value="ECR_LAN" disabled>
                            {`${t('set.edcEcrLan', lang)} (${t('set.comingSoon', lang)})`}
                          </option>
                          <option value="ECR_SERIAL" disabled>
                            {`${t('set.edcEcrSerial', lang)} (${t('set.comingSoon', lang)})`}
                          </option>
                        </select>
                      </label>
                      <label className="col-span-2 block">
                        <span className="text-[11px] font-semibold text-slate-500">MID</span>
                        <input type="text" value={row.mid} onChange={(e) => updateIdEdcBank(row.code, { mid: e.target.value })} className={inputCls} />
                      </label>
                      <label className="col-span-2 block">
                        <span className="text-[11px] font-semibold text-slate-500">TID</span>
                        <input type="text" value={row.tid} onChange={(e) => updateIdEdcBank(row.code, { tid: e.target.value })} className={inputCls} />
                      </label>
                      <label className="col-span-4 flex items-center gap-1.5 text-xs font-bold text-slate-700 pb-1.5">
                        <input
                          type="checkbox"
                          checked={row.requireApprovalNo}
                          onChange={(e) => updateIdEdcBank(row.code, { requireApprovalNo: e.target.checked })}
                          className="h-4 w-4 accent-indigo-600"
                        />
                        {t('set.edcRequireApproval', lang)}
                      </label>
                      <label className="col-span-6 block">
                        <span className="text-[11px] font-semibold text-slate-500">{t('set.edcPosNos', lang)}</span>
                        <input
                          type="text"
                          value={row.posNos}
                          onChange={(e) => updateIdEdcBank(row.code, { posNos: e.target.value.replace(/[^0-9,\s]/g, '') })}
                          placeholder={t('set.edcPosNosPh', lang)}
                          className={inputCls}
                        />
                      </label>
                      <label className="col-span-6 block">
                        <span className="text-[11px] font-semibold text-slate-500">{t('set.edcDefaultPosNos', lang)}</span>
                        <input
                          type="text"
                          value={row.defaultPosNos}
                          onChange={(e) => updateIdEdcBank(row.code, { defaultPosNos: e.target.value.replace(/[^0-9,*\s]/g, '') })}
                          placeholder={t('set.edcDefaultPosNosPh', lang)}
                          className={inputCls}
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
              <div className="flex items-center gap-2">
                <select value={edcAddCode} onChange={(e) => setEdcAddCode(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-2 text-xs font-bold">
                  <option value="">{t('set.edcAddPick', lang)}</option>
                  {(['NATIONAL', 'REGIONAL', 'OTHER'] as const).map((g) => (
                    <optgroup
                      key={g}
                      label={t(g === 'NATIONAL' ? 'set.edcGroupNational' : g === 'REGIONAL' ? 'set.edcGroupRegional' : 'set.edcGroupOther', lang)}
                    >
                      {ID_EDC_BANKS.filter((b) => b.group === g && !idPay.edcBanks.some((x) => x.code === b.code)).map((b) => (
                        <option key={b.code} value={b.code}>
                          {coreLabel(b.name, lang)}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!edcAddCode}
                  onClick={addIdEdcBank}
                  className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-extrabold"
                >
                  + {t('set.edcAdd', lang)}
                </button>
              </div>
            </div>
          )}
        </div>
      ))}

      {settingsTab === 'SERVER' && (
      <>
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs grid grid-cols-12 gap-6 items-start">
        <div className="col-span-8 space-y-3.5">
          <div>
            <h3 className="text-base font-extrabold">
              {t('set.netTitle', lang)}
            </h3>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
              <Bold text={t('set.netIntro', lang)} />
            </p>
          </div>

          {netInfo?.subnetChangedWarning && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 font-semibold flex items-center justify-between gap-3">
              <span>⚠️ {netInfo.subnetChangedWarning}</span>
              <button
                type="button"
                onClick={() => void copyText(psRebindRouterCommand, t('set.cmdRebind', lang))}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 font-extrabold"
              >
                {t('set.copyRebindCmd', lang)}
              </button>
            </div>
          )}

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-3 gap-2 text-xs">
            <div>
              <span className="text-slate-500 font-semibold block text-[11px]">{t('set.hubUidLabel', lang)}</span>
              <code className="font-bold text-indigo-700">{netInfo?.hubUid ?? t('set.hubUidAuto', lang)}</code>
            </div>
            <div>
              <span className="text-slate-500 font-semibold block text-[11px]">{t('set.mainMac', lang)}</span>
              <code className="font-bold text-slate-800">
                {netInfo?.macAddresses && netInfo.macAddresses.length > 0 ? netInfo.macAddresses.join(', ') : t('set.detecting', lang)}
              </code>
            </div>
            <div>
              <span className="text-slate-500 font-semibold block text-[11px]">{t('set.mdnsDomain', lang)}</span>
              <code className="font-bold text-emerald-700">
                http://{netInfo?.mdnsHostname ?? 'poscraft-main.local'}:{netInfo?.port ?? 4110}
              </code>
            </div>
          </div>

          {netInfo?.adapters && netInfo.adapters.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-bold text-slate-500">{t('set.loadDetectedIp', lang)}</span>
              {netInfo.adapters.map((ad) => (
                <button
                  key={`${ad.interfaceName}-${ad.ipAddress}`}
                  type="button"
                  onClick={() => {
                    setCustomNet((prev) => ({
                      ...prev,
                      ipAddress: ad.ipAddress,
                      subnetMask: ad.subnetMask,
                      prefixLength: ad.prefixLength,
                      gateway: ad.suggestedGateway,
                      interfaceAlias: ad.interfaceName,
                    }));
                  }}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-bold text-slate-700"
                >
                  {ad.interfaceName}: {ad.ipAddress} {ad.macAddress ? `(${ad.macAddress})` : ''}
                </button>
              ))}
            </div>
          )}

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">{t('set.netRole', lang)}</label>
              <select
                value={customNet.role}
                onChange={(e) => {
                  const nextRole = e.target.value as typeof customNet.role;
                  setCustomNet((prev) => ({ ...prev, role: nextRole }));
                }}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                <option value="ALL_IN_ONE">{t('set.roleAllInOne', lang)}</option>
                <option value="MAIN_POS_ONLY">{t('set.roleMainPos', lang)}</option>
                <option value="ADMIN_DB_ONLY">{t('set.roleAdminDb', lang)}</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                {t('set.fixedIpLabel', lang)}
              </label>
              <input
                type="text"
                value={customNet.ipAddress}
                onChange={(e) => setCustomNet((prev) => ({ ...prev, ipAddress: e.target.value }))}
                placeholder={t('set.fixedIpPlaceholder', lang)}
                className={`w-full rounded-xl border px-3 py-2 text-xs font-mono font-bold ${
                  !customNet.ipAddress || isValidIpv4(customNet.ipAddress)
                    ? 'border-slate-300'
                    : 'border-rose-400 bg-rose-50/40'
                }`}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                {t('set.subnetMask', lang)}
              </label>
              <input
                type="text"
                value={customNet.subnetMask}
                onChange={(e) => setCustomNet((prev) => ({ ...prev, subnetMask: e.target.value }))}
                placeholder={t('set.subnetPlaceholder', lang)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">{t('set.gateway', lang)}</label>
              <input
                type="text"
                value={customNet.gateway}
                onChange={(e) => setCustomNet((prev) => ({ ...prev, gateway: e.target.value }))}
                placeholder={t('set.gatewayPlaceholder', lang)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">{t('set.dnsServers', lang)}</label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={customNet.dnsPrimary}
                  onChange={(e) => setCustomNet((prev) => ({ ...prev, dnsPrimary: e.target.value }))}
                  placeholder="8.8.8.8"
                  className="w-1/2 rounded-xl border border-slate-300 px-2.5 py-2 text-xs font-mono"
                />
                <input
                  type="text"
                  value={customNet.dnsSecondary}
                  onChange={(e) => setCustomNet((prev) => ({ ...prev, dnsSecondary: e.target.value }))}
                  placeholder="1.1.1.1"
                  className="w-1/2 rounded-xl border border-slate-300 px-2.5 py-2 text-xs font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                {t('set.adapterName', lang)}
              </label>
              <input
                type="text"
                value={customNet.interfaceAlias}
                onChange={(e) => setCustomNet((prev) => ({ ...prev, interfaceAlias: e.target.value }))}
                placeholder={t('set.adapterPlaceholder', lang)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="p-3 rounded-xl bg-slate-900 text-emerald-300 font-mono text-[11px] break-all">
              {psApplyCommand}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void saveNetworkOnly()}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
              >
                💾 {t('set.netSaveBtn', lang)}
              </button>
              <button
                type="button"
                onClick={() => void copyText(psApplyCommand, t('set.cmdFixedIp', lang))}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold"
              >
                📋 {t('set.copyFixedIpCmd', lang)}
              </button>
              <button
                type="button"
                onClick={() => void copyText(psRebindRouterCommand, t('set.cmdRebind', lang))}
                className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-300 text-xs font-bold"
              >
                🔁 {t('set.rebindBtn', lang)}
              </button>
              <button
                type="button"
                onClick={() => void copyText(psResetDhcpCommand, t('set.cmdDhcpReset', lang))}
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 text-xs font-bold"
              >
                🔄 {t('set.dhcpResetBtn', lang)}
              </button>
            </div>
          </div>
        </div>

        <div className="col-span-4 flex flex-col items-center justify-center p-4 rounded-2xl bg-slate-50 border border-slate-200">
          {/* /install 페이지가 서버 지문(hubUid/MAC)을 직접 붙여 주므로 QR 에는 쿼리 없는 짧은 주소만 담는다 */}
          <QrCodeSvg value={(netInfo?.installPageUrl ?? dynamicInstallUrl).split('?')[0]!} size={136} fallbackText={t('net.qrTooLong', lang)} />
          <span className="text-xs font-bold text-slate-700 mt-2.5">{t('set.tabletApkInstall', lang)}</span>
          <code className="text-[10px] text-slate-500 mt-1 break-all text-center">{dynamicInstallUrl}</code>
        </div>
      </div>

      <TwoPcSyncCard lang={lang} onToast={onToast} onChanged={onChanged} />

      {/* 2-PC 관리자 PC: 사장님앱 외부 접속은 기기들이 붙는 메인 계산대에서 설정한다 */}
      {twoPc?.role === 'ADMIN_DB_ONLY' ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 text-xs font-bold text-slate-600">🌐 {t('tpc.extOnMain', lang)}</div>
      ) : (
        <>
          <ExternalAccessCard lang={lang} onToast={onToast} />
          <TabletSetupCard lang={lang} tables={boot.tables} onToast={onToast} />
          <DeviceKioskCard lang={lang} boot={boot} onToast={onToast} />
        </>
      )}
      </>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void saveStoreProfile()}
          className="px-6 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-extrabold shadow"
        >
          {t('set.saveAll', lang)}
        </button>
      </div>
    </div>
  );
}

// ============================================================================
// 2. 매출 · 마감 · 세무 리포트 (원본 POS 14개 분석 탭 완전체)
// ============================================================================
type ReportTabId =
  | 'PERIOD'
  | 'TENDER'
  | 'ABC'
  | 'CATEGORY'
  | 'TIME_DOW'
  | 'SERVICE_TYPE'
  | 'CHANNEL'
  | 'DISCOUNT'
  | 'EMPLOYEE'
  | 'POS'
  | 'RECEIPTS'
  | 'CANCEL_REFUND'
  | 'CLOSING_CASH'
  | 'TAX';

const WEEKDAY_KEYS = ['rpt.dowSun', 'rpt.dowMon', 'rpt.dowTue', 'rpt.dowWed', 'rpt.dowThu', 'rpt.dowFri', 'rpt.dowSat'] as const;

const reportTabs = (lang: UiLang): { id: ReportTabId; label: string }[] => [
  { id: 'PERIOD', label: t('rpt.tabPeriod', lang) },
  { id: 'TENDER', label: t('rpt.tabTender', lang) },
  { id: 'ABC', label: t('rpt.tabAbc', lang) },
  { id: 'CATEGORY', label: t('rpt.tabCategory', lang) },
  { id: 'TIME_DOW', label: t('rpt.tabTimeDow', lang) },
  { id: 'SERVICE_TYPE', label: t('rpt.tabServiceType', lang) },
  { id: 'CHANNEL', label: t('rpt.tabChannel', lang) },
  { id: 'DISCOUNT', label: t('rpt.tabDiscount', lang) },
  { id: 'EMPLOYEE', label: t('rpt.tabEmployee', lang) },
  { id: 'POS', label: 'POS' },
  { id: 'RECEIPTS', label: t('rpt.tabReceipts', lang) },
  { id: 'CANCEL_REFUND', label: t('rpt.tabCancelRefund', lang) },
  { id: 'CLOSING_CASH', label: t('rpt.tabClosingCash', lang) },
  { id: 'TAX', label: t('rpt.tabTax', lang) },
];

function formatYmdOffset(daysOffset: number): string {
  const d = new Date(Date.now() + daysOffset * 86_400_000);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}

export function ReportsSection({ boot, lang }: { boot: AdminBootstrapPayload; lang: UiLang }) {
  const profile = getCountryProfile(boot.settings.country);
  const todayStr = formatYmdOffset(0);
  const [fromDate, setFromDate] = useState(todayStr.slice(0, 6) + '01');
  const [toDate, setToDate] = useState(todayStr);
  const [activeTab, setActiveTab] = useState<ReportTabId>('PERIOD');
  const [showUnsold, setShowUnsold] = useState(false);
  const [report, setReport] = useState<SalesReportDto | null>(null);
  const [receiptModal, setReceiptModal] = useState<Awaited<ReturnType<typeof adminApi.getReceiptDetail>> | null>(null);

  const loadReport = async (f = fromDate, to = toDate) => {
    const data = await adminApi.getSalesReport(f, to);
    setReport(data);
  };

  useEffect(() => {
    void loadReport(fromDate, toDate);
  }, []);

  const applyQuickRange = (days: 'TODAY' | 'YESTERDAY' | '7D' | '30D' | 'MONTH') => {
    const f =
      days === 'TODAY'
        ? todayStr
        : days === 'YESTERDAY'
          ? formatYmdOffset(-1)
          : days === '7D'
            ? formatYmdOffset(-6)
            : days === '30D'
              ? formatYmdOffset(-29)
              : todayStr.slice(0, 6) + '01';
    const to = days === 'YESTERDAY' ? formatYmdOffset(-1) : todayStr;
    setFromDate(f);
    setToDate(to);
    void loadReport(f, to);
  };

  const exportCsv = () => {
    if (!report) return;
    const rows: string[][] = [
      [t('rpt.csvKind', lang), t('rpt.csvDateItem', lang), t('rpt.csvDetail', lang), t('rpt.csvCountQty', lang), t('rpt.csvTotal', lang), t('rpt.csvRefund', lang), t('rpt.csvNet', lang), t('rpt.csvTax', lang)],
      ...report.byDay.map((d) => [
        t('rpt.tabPeriod', lang),
        d.saleDate,
        '-',
        String(d.receiptCount),
        String(d.grossSales),
        String(d.refundTotal),
        String(d.netSales),
        String(d.taxAmount),
      ]),
      ...report.byProduct.map((p) => [
        t('rpt.csvMenuAbc', lang, { grade: p.abcGrade }),
        p.productName,
        p.categoryName,
        String(p.qty),
        String(p.netAmount),
        String(p.refundedQty),
        String(p.netAmount),
        `${p.sharePct}%`,
      ]),
      ...report.taxReport.map((tx) => [
        t('rpt.csvTaxMonthly', lang),
        tx.yearMonth,
        t('rpt.csvCashReceipts', lang, { n: tx.cashReceiptCount }),
        String(tx.receiptCount),
        String(tx.taxableSupply),
        String(tx.refundedAmount),
        String(tx.netAmount),
        String(tx.taxAmount),
      ]),
    ];
    const csvText =
      '\uFEFF' + rows.map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `poscraft-lite-14reports-${fromDate}-${toDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sym = profile.currencySymbol;

  return (
    <div className="space-y-5">
      {/* 기간 선택 + 빠른 버튼 + CSV 내보내기 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex gap-1 bg-slate-100 p-1 rounded-xl">
            {(
              [
                ['TODAY', t('rpt.today', lang)],
                ['YESTERDAY', t('rpt.yesterday', lang)],
                ['7D', t('rpt.days7', lang)],
                ['30D', t('rpt.days30', lang)],
                ['MONTH', t('rpt.thisMonth', lang)],
              ] as const
            ).map(([k, lb]) => (
              <button
                key={k}
                type="button"
                onClick={() => applyQuickRange(k)}
                className="px-2.5 py-1 rounded-lg hover:bg-white font-bold text-slate-700"
              >
                {lb}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-24 rounded-xl border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
          />
          <span>~</span>
          <input
            type="text"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-24 rounded-xl border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
          />
          <button
            type="button"
            onClick={() => void loadReport()}
            className="px-4 py-1.5 rounded-xl bg-slate-900 text-white font-extrabold"
          >
            {t('rpt.query', lang)}
          </button>
        </div>

        <button
          type="button"
          onClick={exportCsv}
          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
        >
          📥 {t('rpt.csvDownload', lang)}
        </button>
      </div>

      {report && (
        <>
          {/* 요약 카드 7장 */}
          <div className="grid grid-cols-7 gap-3">
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
              <div className="text-[11px] text-slate-500">{t('rpt.netSales', lang)}</div>
              <div className="text-base font-black text-emerald-600 mt-0.5">
                {sym} {report.summary.netSales.toLocaleString()}
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
              <div className="text-[11px] text-slate-500">{t('rpt.grossSales', lang)}</div>
              <div className="text-base font-extrabold mt-0.5">
                {sym} {report.summary.grossSales.toLocaleString()}
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
              <div className="text-[11px] text-slate-500">{t('rpt.refundCount', lang, { n: report.summary.refundCount })}</div>
              <div className="text-base font-extrabold text-rose-600 mt-0.5">
                {report.summary.refundTotal > 0 ? `-${sym} ${report.summary.refundTotal.toLocaleString()}` : `${sym} 0`}
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
              <div className="text-[11px] text-slate-500">{boot.settings.country === 'ID' ? t('rpt.netPbjt', lang) : t('rpt.netVat', lang)}</div>
              <div className="text-base font-extrabold mt-0.5">
                {sym} {report.summary.taxNet.toLocaleString()}
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
              <div className="text-[11px] text-slate-500">{t('rpt.serviceCharge', lang)}</div>
              <div className="text-base font-extrabold mt-0.5">
                {sym} {report.summary.serviceChargeNet.toLocaleString()}
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
              <div className="text-[11px] text-slate-500">{t('rpt.receiptsAvgTicket', lang)}</div>
              <div className="text-base font-extrabold mt-0.5">
                {t('rpt.nReceipts', lang, { n: report.summary.receiptCount })} ({sym}
                {report.summary.averageTicket.toLocaleString()})
              </div>
            </div>
            <div className="bg-white rounded-2xl border border-slate-200 p-3.5">
              <div className="text-[11px] text-slate-500">{t('rpt.discountVoid', lang)}</div>
              <div className="text-base font-extrabold text-amber-700 mt-0.5">
                {sym} {(report.summary.discountTotal + report.summary.voidAmount).toLocaleString()}
              </div>
            </div>
          </div>

          {/* 14개 분석 탭 바 */}
          <div className="flex flex-wrap gap-1.5 bg-white p-2 rounded-2xl border border-slate-200 shadow-2xs">
            {reportTabs(lang).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition ${
                  activeTab === tab.id ? 'bg-slate-900 text-white shadow' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* 1. 기간별 */}
          {activeTab === 'PERIOD' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
              <h3 className="text-sm font-extrabold">{t('rpt.periodTitle', lang)}</h3>
              <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 text-left">
                    <th className="py-2">{t('rpt.thBizDate', lang)}</th>
                    <th>{t('rpt.thReceipts', lang)}</th>
                    <th className="text-right">{t('rpt.thGross', lang)}</th>
                    <th className="text-right">{t('rpt.thDiscount', lang)}</th>
                    <th className="text-right">{t('rpt.thRefund', lang)}</th>
                    <th className="text-right">{t('rpt.thTax', lang)}</th>
                    <th className="text-right">{t('rpt.netSales', lang)}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.byDay.map((d) => (
                    <tr key={d.saleDate}>
                      <td className="py-2.5 font-mono font-bold">{d.saleDate}</td>
                      <td>{t('rpt.nReceipts', lang, { n: d.receiptCount })}</td>
                      <td className="text-right">{sym} {d.grossSales.toLocaleString()}</td>
                      <td className="text-right text-amber-700">
                        {d.discountTotal > 0 ? `-${sym} ${d.discountTotal.toLocaleString()}` : `${sym} 0`}
                      </td>
                      <td className="text-right text-rose-600">
                        {d.refundTotal > 0 ? `-${sym} ${d.refundTotal.toLocaleString()}` : `${sym} 0`}
                      </td>
                      <td className="text-right">{sym} {d.taxAmount.toLocaleString()}</td>
                      <td className="text-right font-extrabold text-emerald-700">{sym} {d.netSales.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}

          {/* 2. 결제수단 & 매입사 */}
          {activeTab === 'TENDER' && (
            <div className="grid grid-cols-2 gap-5">
              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('rpt.tenderTitle', lang)}</h3>
                {report.byTender.map((tn) => (
                  <div key={tn.tenderKind} className="p-3 rounded-xl bg-slate-50 flex justify-between text-xs">
                    <span className="font-extrabold">{tn.tenderKind} ({t('rpt.nTxns', lang, { n: tn.count })})</span>
                    <span>
                      {t('rpt.approved', lang)} {sym}{tn.amount.toLocaleString()} / {t('rpt.thRefund', lang)}{' '}
                      {tn.refundAmount > 0 ? `-${sym}${tn.refundAmount.toLocaleString()}` : `${sym}0`} →{' '}
                      <b className="text-emerald-700">{t('rpt.netShort', lang)} {sym}{tn.netAmount.toLocaleString()}</b>
                    </span>
                  </div>
                ))}
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('rpt.acquirerTitle', lang)}</h3>
                {report.byAcquirer.map((a, idx) => (
                  <div key={idx} className="p-3 rounded-xl bg-slate-50 flex justify-between text-xs">
                    <span className="font-bold">[{a.tenderKind}] {a.acquirerCode} ({t('rpt.nTxns', lang, { n: a.count })})</span>
                    <span className="font-extrabold">{sym} {a.amount.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3. 메뉴 · ABC 분석 */}
          {activeTab === 'ABC' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold">{t('rpt.abcTitle', lang)}</h3>
                <button
                  type="button"
                  onClick={() => setShowUnsold(!showUnsold)}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 text-xs font-bold"
                >
                  {showUnsold ? t('rpt.showSold', lang) : t('rpt.showUnsold', lang, { n: report.unsoldProducts.length })}
                </button>
              </div>
              {!showUnsold ? (
                <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 text-left">
                      <th className="py-2">{t('rpt.thGrade', lang)}</th>
                      <th>{t('rpt.thCodeName', lang)}</th>
                      <th>{t('rpt.tabCategory', lang)}</th>
                      <th className="text-right">{t('rpt.thNetQty', lang)}</th>
                      <th className="text-right">{t('rpt.netSales', lang)}</th>
                      <th className="text-right">{t('rpt.thShareCum', lang)}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {report.byProduct.map((p) => (
                      <tr key={p.productId}>
                        <td className="py-2">
                          <span
                            className={`px-2 py-0.5 rounded font-black ${
                              p.abcGrade === 'A'
                                ? 'bg-emerald-100 text-emerald-800'
                                : p.abcGrade === 'B'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {p.abcGrade}
                          </span>
                        </td>
                        <td className="font-bold">
                          <span className="font-mono text-slate-400 mr-1.5">{p.code}</span>
                          {p.productName}
                        </td>
                        <td className="text-slate-500">{p.categoryName}</td>
                        <td className="text-right font-bold">{t('rpt.nQty', lang, { n: p.qty })}</td>
                        <td className="text-right font-extrabold">{sym} {p.netAmount.toLocaleString()}</td>
                        <td className="text-right font-mono">{p.sharePct}% ({t('rpt.cumulative', lang)} {p.cumSharePct}%)</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              ) : (
                <div className="grid grid-cols-4 gap-2 max-h-96 overflow-y-auto">
                  {report.unsoldProducts.map((u) => (
                    <div key={u.productId} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                      <div className="font-bold">{u.productName}</div>
                      <div className="text-[11px] text-slate-500">{u.categoryName} · {sym}{u.price.toLocaleString()}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 4. 분류별 */}
          {activeTab === 'CATEGORY' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
              <h3 className="text-sm font-extrabold">{t('rpt.categoryTitle', lang)}</h3>
              {report.byCategory.map((c) => (
                <div key={c.categoryId} className="space-y-1 text-xs">
                  <div className="flex justify-between font-bold">
                    <span>{c.categoryName} ({t('rpt.nQty', lang, { n: c.qty })})</span>
                    <span>{sym} {c.netAmount.toLocaleString()} ({c.sharePct}%)</span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                    <div style={{ width: `${Math.min(100, c.sharePct)}%` }} className="h-full bg-emerald-500" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 5. 시간 · 요일 */}
          {activeTab === 'TIME_DOW' && (
            <div className="grid grid-cols-12 gap-5">
              <div className="col-span-8 bg-white rounded-2xl border border-slate-200 p-6 space-y-2">
                <h3 className="text-sm font-extrabold mb-2">{t('rpt.hourTitle', lang)}</h3>
                <div className="grid grid-cols-6 gap-2 text-xs">
                  {report.byHour.map((h) => (
                    <div key={h.hour} className={`p-2.5 rounded-xl border ${h.netSales > 0 ? 'bg-emerald-50 border-emerald-300' : 'bg-slate-50 border-slate-100'}`}>
                      <div className="font-mono font-bold text-slate-500">{t('rpt.hourReceipts', lang, { hh: String(h.hour).padStart(2, '0'), n: h.receiptCount })}</div>
                      <div className="font-extrabold mt-0.5">{sym}{h.netSales.toLocaleString()}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="col-span-4 bg-white rounded-2xl border border-slate-200 p-6 space-y-2">
                <h3 className="text-sm font-extrabold mb-2">{t('rpt.weekdayTitle', lang)}</h3>
                {report.byWeekday.map((w) => (
                  <div key={w.dow} className="p-3 rounded-xl bg-slate-50 flex justify-between text-xs">
                    <span className="font-bold">{t(WEEKDAY_KEYS[w.dow]!, lang)} ({t('rpt.nReceipts', lang, { n: w.receiptCount })})</span>
                    <span className="font-extrabold">{sym} {w.netSales.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 6, 7, 9, 10: 주문유형 / 채널 / 사원 / POS 공통 표 */}
          {(activeTab === 'SERVICE_TYPE' || activeTab === 'CHANNEL' || activeTab === 'EMPLOYEE' || activeTab === 'POS') && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
              <h3 className="text-sm font-extrabold">
                {activeTab === 'SERVICE_TYPE'
                  ? t('rpt.serviceTypeTitle', lang)
                  : activeTab === 'CHANNEL'
                    ? t('rpt.channelTitle', lang)
                    : activeTab === 'EMPLOYEE'
                      ? t('rpt.employeeTitle', lang)
                      : t('rpt.posTitle', lang)}
              </h3>
              {(activeTab === 'SERVICE_TYPE'
                ? report.byServiceType
                : activeTab === 'CHANNEL'
                  ? report.byChannel
                  : activeTab === 'EMPLOYEE'
                    ? report.byEmployee
                    : report.byPos
              ).map((row) => (
                <div key={row.key} className="p-3.5 rounded-xl bg-slate-50 flex justify-between items-center text-xs">
                  <span className="font-extrabold text-sm">{row.key} ({t('rpt.nReceipts', lang, { n: row.receiptCount })})</span>
                  <span>
                    {t('rpt.thGross', lang)} {sym}{row.grossSales.toLocaleString()} / {t('rpt.thRefund', lang)}{' '}
                    {row.refundTotal > 0 ? `-${sym}${row.refundTotal.toLocaleString()}` : `${sym}0`} →{' '}
                    <b className="text-emerald-700 text-sm">{t('rpt.netSales', lang)} {sym}{row.netSales.toLocaleString()}</b>
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* 8. 할인 */}
          {activeTab === 'DISCOUNT' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
              <h3 className="text-sm font-extrabold">{t('rpt.discountTitle', lang)}</h3>
              {report.byDiscount.map((d) => (
                <div key={d.kind} className="p-4 rounded-xl bg-slate-50 flex justify-between items-center text-xs">
                  <span className="font-extrabold">{t(d.kind === 'ORDER_DISCOUNT' ? 'rpt.discOrder' : d.kind === 'LINE_DISCOUNT' ? 'rpt.discLine' : 'rpt.discComp', lang)} ({t('rpt.nCases', lang, { n: d.count })})</span>
                  <span className="text-sm font-black text-amber-700">{sym} {d.amount.toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}

          {/* 11. 영수증 조회 */}
          {activeTab === 'RECEIPTS' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
              <h3 className="text-sm font-extrabold">{t('rpt.receiptsTitle', lang)}</h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl max-h-96 overflow-y-auto">
                {report.receipts.map((r) => (
                  <div
                    key={r.receiptId}
                    onClick={async () => {
                      const d = await adminApi.getReceiptDetail(r.receiptId);
                      setReceiptModal(d);
                    }}
                    className="p-3.5 flex items-center justify-between text-xs hover:bg-slate-50 cursor-pointer"
                  >
                    <div className="space-x-2">
                      <span className="font-mono font-bold">{r.saleDate} #{r.receiptNo}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 font-bold">{r.channel}</span>
                      <span>{r.tableLabel != null ? tableDisplayName(r.tableLabel, lang) : (r.callNo ? t('rpt.callNo', lang, { n: r.callNo }) : r.serviceType)}</span>
                      <span className="text-slate-400">{t('rpt.cashierPrefix', lang)} {r.cashierName}</span>
                    </div>
                    <div className="space-x-3">
                      <span className="font-extrabold text-sm">{sym} {r.totalAmount.toLocaleString()}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full font-bold ${
                          r.status === 'PAID' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-700'
                        }`}
                      >
                        {r.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 12. 취소 · 반품 */}
          {activeTab === 'CANCEL_REFUND' && (
            <div className="grid grid-cols-2 gap-5">
              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('rpt.refundLogTitle', lang, { n: report.cancelAndRefunds.refunds.length })}</h3>
                {report.cancelAndRefunds.refunds.map((rf) => (
                  <div key={rf.refundId} className="p-3 rounded-xl bg-rose-50/50 border border-rose-200 text-xs flex justify-between">
                    <div>
                      <div className="font-bold">{t('rpt.receiptNoReason', lang, { no: rf.receiptNo, reason: rf.reason })}</div>
                      <div className="text-[11px] text-slate-500">{rf.employeeName} · {rf.refundedAt.slice(0, 16).replace('T', ' ')}</div>
                      {(rf.cardCancelAmount ?? 0) > 0 && (
                        <div className="text-[11px] text-sky-700">
                          {t('rpt.refundCardReapproval', lang, {
                            cancel: `${sym} ${(rf.cardCancelAmount ?? 0).toLocaleString()}`,
                            reapproval: `${sym} ${(rf.cardReapprovalAmount ?? 0).toLocaleString()}`,
                          })}
                        </div>
                      )}
                    </div>
                    <div className="font-extrabold text-rose-600">-{sym} {rf.amount.toLocaleString()}</div>
                  </div>
                ))}
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('rpt.voidLogTitle', lang, { n: report.cancelAndRefunds.voidLines.length })}</h3>
                {report.cancelAndRefunds.voidLines.map((vl) => (
                  <div key={vl.lineId} className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs flex justify-between">
                    <div>
                      <div className="font-bold">{vl.productName} × {vl.qty}</div>
                      <div className="text-[11px] text-slate-500">{vl.saleDate} · {vl.cancelReason}</div>
                    </div>
                    <div className="font-bold text-slate-700">{sym} {vl.amount.toLocaleString()}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 13. 정산 · 시재 */}
          {activeTab === 'CLOSING_CASH' && (
            <div className="grid grid-cols-2 gap-5">
              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('rpt.closingTitle', lang)}</h3>
                {report.closingHistory.map((c) => (
                  <div key={c.saleDate} className="p-3 rounded-xl bg-slate-50 flex justify-between text-xs">
                    <div>
                      <span className="font-mono font-bold mr-2">{c.saleDate}</span>
                      <span className="px-2 py-0.5 rounded bg-slate-200 font-bold">{c.status}</span>
                    </div>
                    <div>
                      {t('rpt.openCash', lang)} {sym}{c.openCash.toLocaleString()} / {t('rpt.overShort', lang)}{' '}
                      <b className={(c.overShort ?? 0) === 0 ? 'text-emerald-600' : 'text-rose-600'}>
                        {sym}{(c.overShort ?? 0).toLocaleString()}
                      </b>
                    </div>
                  </div>
                ))}
              </div>
              <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
                <h3 className="text-sm font-extrabold">{t('rpt.cashIoTitle', lang, { n: report.cashIoRows.length })}</h3>
                {report.cashIoRows.map((io) => (
                  <div key={io.ioId} className="p-3 rounded-xl bg-slate-50 flex justify-between text-xs">
                    <span>
                      <b className={io.ioType === 'IN' ? 'text-emerald-700' : 'text-amber-700'}>
                        [{io.ioType === 'IN' ? t('rpt.cashIn', lang) : t('rpt.cashOut', lang)}]
                      </b>{' '}
                      {io.accountName} — {io.reason}
                    </span>
                    <span className="font-extrabold">{sym} {io.amount.toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 14. 세무 자료 */}
          {activeTab === 'TAX' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
              <div>
                <h3 className="text-sm font-extrabold">
                  {boot.settings.country === 'ID'
                    ? `🇮🇩 ${t('rpt.taxTitleId', lang)}`
                    : `🇰🇷 ${t('rpt.taxTitleKr', lang)}`}
                </h3>
                <p className="text-xs text-slate-500">{t('rpt.taxNote', lang)}</p>
              </div>
              <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 text-left">
                    <th className="py-2">{t('rpt.thTaxMonth', lang)}</th>
                    <th>{t('rpt.thReceipts', lang)}</th>
                    <th className="text-right">{boot.settings.country === 'ID' ? t('rpt.thDpp', lang) : t('rpt.thTaxableSupply', lang)}</th>
                    <th className="text-right">{t('rpt.thTaxFree', lang)}</th>
                    <th className="text-right">{boot.settings.country === 'ID' ? t('rpt.thServiceCharge', lang) : t('rpt.thCashReceiptIssued', lang)}</th>
                    <th className="text-right">{boot.settings.country === 'ID' ? t('rpt.thPbjt', lang) : t('rpt.thVat', lang)}</th>
                    <th className="text-right">{t('rpt.thNetTotal', lang)}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.taxReport.map((tx) => (
                    <tr key={tx.yearMonth}>
                      <td className="py-2.5 font-mono font-bold">{tx.yearMonth}</td>
                      <td>{t('rpt.nReceipts', lang, { n: tx.receiptCount })}</td>
                      <td className="text-right">{sym} {tx.taxableSupply.toLocaleString()}</td>
                      <td className="text-right">{sym} {tx.taxFreeAmount.toLocaleString()}</td>
                      <td className="text-right">
                        {boot.settings.country === 'ID'
                          ? `${sym} ${tx.serviceCharge.toLocaleString()}`
                          : `${sym} ${tx.cashReceiptAmount.toLocaleString()} (${t('rpt.nCases', lang, { n: tx.cashReceiptCount })})`}
                      </td>
                      <td className="text-right font-bold text-indigo-700">{sym} {tx.taxAmount.toLocaleString()}</td>
                      <td className="text-right font-extrabold text-emerald-700">{sym} {tx.netAmount.toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* 영수증 상세 모달 */}
      {receiptModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-2xl text-xs">
            <div className="flex justify-between items-center border-b pb-3">
              <h4 className="text-sm font-extrabold">
                {t('rpt.receiptNoDate', lang, { no: receiptModal.receipt.receiptNo, date: receiptModal.receipt.saleDate })}
              </h4>
              <button type="button" onClick={() => setReceiptModal(null)} className="px-2.5 py-1 rounded bg-slate-100 font-bold">
                {t('main.close', lang)}
              </button>
            </div>
            <div className="space-y-1.5">
              {receiptModal.lines.map((l) => (
                <div key={l.lineId} className="flex justify-between">
                  <span>
                    {l.productName} × {l.qty} {l.refundedQty > 0 ? `(${t('rpt.returned', lang, { n: l.refundedQty })})` : ''}
                  </span>
                  <span className="font-bold">{sym} {((l.unitPrice + l.optionExtraPrice) * l.qty).toLocaleString()}</span>
                </div>
              ))}
            </div>
            <div className="border-t pt-2 space-y-1">
              {receiptModal.payments.map((p) => (
                <div key={p.paymentId} className="flex justify-between text-slate-600">
                  <span>
                    {p.tenderKind} {p.acquirerCode ? `(${p.acquirerCode})` : ''}
                  </span>
                  <span className="font-bold">{sym} {p.amount.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 3. 자동 백업(15일/30일 경과 자동 삭제 · 영업마감 시 자동 실행) & POSCraft 사장님앱 연동 안내
// ============================================================================
export function BackupRemoteSection({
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
  const s = boot.settings;
  const [backupDir, setBackupDir] = useState(s.backupDir ?? './backup');
  const [lastBackupResult, setLastBackupResult] = useState<{ backupFile: string; prunedFiles: string[] } | null>(null);

  const handleSetRetention = async (days: 15 | 30) => {
    await adminApi.patchSettings({ backupRetentionDays: days, backupDir });
    onChanged();
    onToast(t('bak.retentionSet', lang, { period: days === 15 ? t('bak.period15', lang) : t('bak.period30', lang) }));
  };

  const handleRunBackupNow = async () => {
    try {
      await adminApi.patchSettings({ backupDir });
      const res = await adminApi.runBackupNow();
      setLastBackupResult(res);
      onToast(t('bak.runDone', lang));
    } catch (e) {
      // 실패를 숨기지 않는다 (폴더 권한 · USB 빠짐 · 디스크 부족 등)
      onToast(t('bak.runFailed', lang, { msg: (e as Error).message }));
    } finally {
      onChanged();
    }
  };
  const lb = boot.lastBackup ?? null;

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-extrabold">{t('bak.title', lang)}</h3>
            <p className="text-xs text-slate-500">
              {t('bak.desc', lang)}
            </p>
          </div>
          <div className="flex gap-2">
            {([15, 30] as const).map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => void handleSetRetention(days)}
                className={`px-4 py-2 rounded-xl text-xs font-extrabold ${
                  s.backupRetentionDays === days ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                {days === 15 ? t('bak.keep15', lang) : t('bak.keep30', lang)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex gap-3">
          <input
            type="text"
            value={backupDir}
            onChange={(e) => setBackupDir(e.target.value)}
            className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-mono"
          />
          <button
            type="button"
            onClick={() => void handleRunBackupNow()}
            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold"
          >
            💾 {t('bak.runNow', lang)}
          </button>
        </div>

        {/* 마지막 백업 결과 — 실패면 빨갛게 남긴다 */}
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold ${
            !lb ? 'bg-slate-50 border-slate-200 text-slate-600' : lb.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-rose-50 border-rose-300 text-rose-800'
          }`}
        >
          {!lb
            ? t('bak.lastNone', lang)
            : lb.ok
              ? t('bak.lastOk', lang, { time: new Date(lb.at).toLocaleString(), kind: t(lb.kind === 'AUTO' ? 'bak.kindAuto' : 'bak.kindManual', lang), file: lb.backupFile ?? '' })
              : t('bak.lastFail', lang, { time: new Date(lb.at).toLocaleString(), kind: t(lb.kind === 'AUTO' ? 'bak.kindAuto' : 'bak.kindManual', lang), msg: lb.error ?? '' })}
        </div>

        {lastBackupResult && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-1">
            <div className="font-bold text-emerald-900">{t('bak.createdFile', lang, { file: lastBackupResult.backupFile })}</div>
            <div className="text-emerald-700">{t('bak.prunedCount', lang, { n: lastBackupResult.prunedFiles.length })}</div>
          </div>
        )}
      </div>

      <div className="bg-slate-900 text-slate-100 rounded-2xl p-6 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-extrabold text-emerald-400">📱 {t('bak.ownerAppTitle', lang)}</h3>
          <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[11px] font-bold">
            {t('bak.ownerAppBadge', lang)}
          </span>
        </div>
        <p className="text-xs text-slate-300 leading-relaxed">
          <Bold text={t('bak.ownerAppDesc', lang)} />
        </p>
      </div>
    </div>
  );
}
