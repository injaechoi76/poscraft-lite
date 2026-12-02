import {
  IdPaymentConfigSchema,
  KrVanConfigSchema,
  LocalizedError,
  PAYMENT_READY,
  resolveIdEdcBanks,
  serverText,
  type PaymentTestMode,
  type TenderKind,
  type UiLang,
} from '@poscraft-lite/core';

export interface TerminalAuthorizeInput {
  country: string;
  paymentTestMode: PaymentTestMode | string;
  paymentConfigJson: string;
  tenderKind: TenderKind;
  amount: number;
  taxAmount?: number;
  installmentMonths?: number;
  cashReceiptType?: 'INCOME' | 'EXPENSE' | 'SELF' | null;
  cashReceiptIdNo?: string | null;
  providerOverride?: string | null;
  /** 결과 message 의 언어 (기본 한국어). 실패는 LocalizedError 로 던져 허브가 요청 언어로 바꾼다 */
  lang?: UiLang;
}

export interface TerminalAuthorizeResult {
  ok: boolean;
  /** SIMULATED: 결제 테스트 모드의 모의 승인(T 로 시작) · MANUAL: 단말기에서 승인하고 직원이 승인번호를 넣는다 */
  mode: 'SIMULATED' | 'MANUAL';
  provider: string;
  /** 모의 승인만 값이 있다. 실매장 수기 모드는 null — 지어낸 승인번호를 돌려주지 않는다 */
  approvalNo: string | null;
  maskedCardNo: string | null;
  acquirerCode: string | null;
  message: string;
  durationMs: number;
}

export interface TerminalPingResult {
  ok: boolean;
  mode: string;
  target: string;
  provider: string;
  durationMs: number;
  message: string;
}

export async function pingPaymentTerminalHardware(params: {
  country: string;
  paymentTestMode: PaymentTestMode | string;
  paymentConfigJson: string;
  /** 결과 message 의 언어 (기본 한국어) */
  lang?: UiLang;
}): Promise<TerminalPingResult> {
  const lang = params.lang ?? 'ko';
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(params.paymentConfigJson || '{}') as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const isKr = params.country.toUpperCase() === 'KR';
  const krVan = KrVanConfigSchema.parse(raw.krVan ?? {});
  const idPay = IdPaymentConfigSchema.parse(raw.idPay ?? {});
  // 인니 카드 단말은 은행마다 연결 방식이 따로다 — 켠 은행 가운데 수기가 아닌 것이 있으면 그 방식을 알린다
  const idBanks = resolveIdEdcBanks(idPay).filter((b) => b.enabled);
  const idBank = idBanks.find((b) => !PAYMENT_READY.idEdcConnection.includes(b.connection)) ?? idBanks[0] ?? null;
  const provider = isKr ? krVan.provider : (idBank?.code ?? 'EDC');
  const connection = isKr ? krVan.connectionType : (idBank?.connection ?? 'MANUAL');
  const ready = isKr ? PAYMENT_READY.krVanConnection : PAYMENT_READY.idEdcConnection;

  if (params.paymentTestMode !== 'OFF') {
    return { ok: true, mode: 'SIMULATED', target: provider, provider, durationMs: 0, message: serverText('pay.simulated', lang, { mode: params.paymentTestMode }) };
  }
  // 수기: 단말기와 통신하지 않는다 — 단말기에서 승인하고 승인번호를 계산대에 넣는 방식이라는 것을 그대로 알려 준다
  if (ready.includes(connection) || (isKr && krVan.provider === 'KR_MANUAL')) {
    return { ok: true, mode: 'MANUAL', target: serverText('pay.manualTarget', lang), provider, durationMs: 0, message: serverText('pay.manualMode', lang) };
  }
  // 연동형: 포트가 열려 있어도 결제할 수 있는 것이 아니므로 "연결됨"이라고 하지 않는다
  return { ok: false, mode: connection, target: connection, provider, durationMs: 0, message: serverText('pay.integrationNotReady', lang, { mode: connection }) };
}

export async function authorizePaymentHardware(input: TerminalAuthorizeInput): Promise<TerminalAuthorizeResult> {
  const started = Date.now();
  const lang = input.lang ?? 'ko';
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(input.paymentConfigJson || '{}') as Record<string, unknown>;
  } catch {
    raw = {};
  }

  const isKr = input.country.toUpperCase() === 'KR';
  const krVan = KrVanConfigSchema.parse(raw.krVan ?? {});
  const idPay = IdPaymentConfigSchema.parse(raw.idPay ?? {});
  // 인니: 카드는 고른 은행 EDC(없으면 'EDC'), QRIS 는 QRIS 방식
  const idBank = isKr ? null : (resolveIdEdcBanks(idPay).find((b) => b.code === input.providerOverride) ?? null);
  const provider = input.providerOverride || (isKr ? krVan.provider : input.tenderKind === 'CARD' ? 'EDC' : idPay.qrisProvider);

  // 1) 결제 테스트 모드(SIMULATED / SANDBOX): 모의 승인. 값은 T 로 시작하고 영수증 · 결제는 테스트로 표시되어 정식 매출과 갈린다
  if (input.paymentTestMode !== 'OFF') {
    return {
      ok: true,
      mode: 'SIMULATED',
      provider,
      approvalNo: `T${String(Math.floor(1000000 + Math.random() * 8999999))}`,
      maskedCardNo: input.tenderKind === 'CARD' ? 'TEST ****-****-****-1234' : null,
      acquirerCode: null,
      message: serverText('pay.simulated', lang, { mode: input.paymentTestMode }),
      durationMs: Date.now() - started,
    };
  }

  // 2) 실매장 · 수기: 단말기에서 승인하고, 직원이 단말기 영수증의 승인번호를 계산대에 넣는다 (여기서 승인번호를 만들지 않는다)
  const connection = isKr ? krVan.connectionType : (idBank?.connection ?? 'MANUAL');
  const ready = isKr ? PAYMENT_READY.krVanConnection : PAYMENT_READY.idEdcConnection;
  if (ready.includes(connection) || (isKr && krVan.provider === 'KR_MANUAL')) {
    return {
      ok: true,
      mode: 'MANUAL',
      provider,
      approvalNo: null,
      maskedCardNo: null,
      acquirerCode: null,
      message: serverText('pay.manualEnterApproval', lang),
      durationMs: Date.now() - started,
    };
  }

  // 3) 연동형(VAN 에이전트 · CAT · DLL · 은행 ECR): 업체 규격서 · 인증으로 만든 드라이버가 아직 없다 — 지어낸 통신으로 승인하지 않는다
  throw new LocalizedError('pay.integrationNotReady', { mode: connection });
}
