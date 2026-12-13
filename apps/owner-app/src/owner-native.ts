// APK 사장님앱 전용 기능(PosCraftOwner 네이티브 플러그인)을 부르는 얇은 층. 브라우저에서는 모두 "없음"으로 답한다.
//   - 지문 잠금: 지문 · 얼굴 · 기기 잠금(PIN/패턴)으로 확인
//   - 승인 요청 알림: 로그인 동안 백그라운드에서 매장 계산대의 실시간 연결을 유지하다가 승인 요청이 오면 휴대폰 알림
// 원본 POS 사장님앱의 흐름(로그인 때 켜기 → 다음 실행부터 지문으로 자동 진입 · 3분 넘게 뒤로 가 있으면 다시 잠금)을 따른다.

export interface WatchTexts {
  ongoingTitle: string;
  ongoingBody: string;
  alertTitle: string;
  alertBody: string;
  channelOngoing: string;
  channelAlert: string;
}

interface OwnerPlugin {
  credentialEnroll(o: { site: string; account: string; password: string; title: string }): Promise<void>;
  credentialLogin(o: { site: string; account: string; title: string }): Promise<{ owner: unknown; sessionToken: string }>;
  credentialClear(): Promise<void>;
  credentialSuspend(): Promise<void>;
  biometricAvailable(): Promise<{ available: boolean }>;
  biometricVerify(o: { title: string; subtitle: string }): Promise<{ ok: boolean; error?: string }>;
  startWatch(o: { wsUrl: string; cookieUrl: string | null; userAgent: string; texts: WatchTexts }): Promise<{ started: boolean; notifications: boolean }>;
  stopWatch(): Promise<void>;
  probeRelay(o: { url: string; userAgent: string }): Promise<{ status: number }>;
  takeLaunchLink?(): Promise<{ url?: string }>;
}

const plugin = (): OwnerPlugin | null =>
  (window as unknown as { Capacitor?: { Plugins?: { PosCraftOwner?: OwnerPlugin } } }).Capacitor?.Plugins?.PosCraftOwner ?? null;

export async function enrollCredential(site: string, account: string, password: string, title: string) {
  const native = plugin();
  if (!native) throw Error('BIOMETRIC_UNAVAILABLE');
  await native.credentialEnroll({ site, account, password, title });
}
export async function loginCredential(site: string, account: string, title: string) {
  const native = plugin();
  if (!native) throw Error('BIOMETRIC_UNAVAILABLE');
  return native.credentialLogin({ site, account, title });
}
export async function clearCredentials() { await plugin()?.credentialClear(); }
export async function suspendCredential() { await plugin()?.credentialSuspend(); }

/** 이 휴대폰에서 지문(또는 기기 잠금) 확인을 쓸 수 있는가 */
export async function biometricAvailable(): Promise<boolean> {
  const p = plugin();
  if (!p) return false;
  return p.biometricAvailable().then(
    (r) => r.available,
    () => false,
  );
}

/** 지문 확인 창을 띄운다. 통과하면 true */
export async function verifyBiometric(title: string, subtitle: string): Promise<boolean> {
  const p = plugin();
  if (!p) return false;
  return p.biometricVerify({ title, subtitle }).then(
    (r) => r.ok,
    () => false,
  );
}

/** 승인 요청 알림 켜기: 지금 연결한 허브(LAN 이면 ws://, 외부 주소면 wss:// + 기기 등록 쿠키) */
export async function startApprovalWatch(hubUrl: string, texts: WatchTexts): Promise<void> {
  const p = plugin();
  if (!p) return;
  const base = hubUrl.replace(/\/+$/, '');
  await p
    .startWatch({
      wsUrl: `${base.replace(/^http/, 'ws')}/ws`,
      cookieUrl: base.startsWith('https://') ? base : null,
      userAgent: navigator.userAgent,
      texts,
    })
    .catch(() => {});
}

/**
 * 외부 주소에 이 휴대폰이 등록돼 있는지 (앱에 저장된 기기 등록 쿠키로 /api/discover 를 불러 본다).
 * 200 등록됨 · 401 미등록 · 503 계산대 꺼짐 · -1 인터넷 안 됨 · null 앱 기능 없음(브라우저)
 */
export async function probeRelay(origin: string): Promise<number | null> {
  const p = plugin();
  if (!p) return null;
  return p.probeRelay({ url: `${origin}/api/discover`, userAgent: navigator.userAgent }).then(
    (r) => r.status,
    () => -1,
  );
}

/**
 * 등록 링크로 앱이 열렸으면 그 링크 (한 번만). 앱이 켜져 있을 때 온 링크는 네이티브가 첫 화면을 ?pairLink= 로 다시 열어 준다.
 * 관리자 웹 등록 QR → 휴대폰 브라우저 → 등록 화면의 "사장님앱에서 열기"(intent 링크) → 여기
 */
export async function takeLaunchLink(): Promise<string | null> {
  const fromQuery = new URLSearchParams(window.location.search).get('pairLink');
  if (fromQuery) {
    window.history.replaceState(null, '', window.location.pathname);
    return fromQuery;
  }
  const p = plugin();
  if (!p?.takeLaunchLink) return null;
  return p.takeLaunchLink().then(
    (r) => r.url ?? null,
    () => null,
  );
}

export async function stopApprovalWatch(): Promise<void> {
  await plugin()?.stopWatch().catch(() => {});
}
