// APK(Capacitor) 안에서만 쓰는 매장 허브 자동 찾기.
// 브라우저로 연 화면은 주소창의 IP 로 같은 공유기 대역을 훑지만, APK 는 화면 주소가 localhost 라 자기 IP 를 모른다.
// 그래서 네이티브(PosCraftNative)가 허브의 자동 찾기 신호(UDP 41234)에 물어 허브 주소와 이 기기의 IP 를 알려 준다.
interface NativeHubResult {
  url?: string | null;
  deviceIp?: string | null;
}

/** 허브 주소(찾으면)와 이 기기의 공유기 IP. 브라우저에서 열었거나 찾지 못하면 null */
export async function discoverHubNative(): Promise<{ url: string | null; deviceIp: string | null }> {
  const plugin = (window as unknown as { Capacitor?: { Plugins?: { PosCraftNative?: { discoverHub(o: { timeoutMs: number }): Promise<NativeHubResult> } } } })
    .Capacitor?.Plugins?.PosCraftNative;
  if (!plugin) return { url: null, deviceIp: null };
  try {
    const r = await plugin.discoverHub({ timeoutMs: 1500 });
    return { url: r.url || null, deviceIp: r.deviceIp || null };
  } catch {
    return { url: null, deviceIp: null };
  }
}

/**
 * 화면 방향을 관리자 웹의 방향 설정대로 맞춘다 (가로 · 세로 · 자동 = 기기 설정대로). 브라우저 · 예전 앱이면 아무 일도 하지 않는다.
 * 태블릿 설치 때 자동 회전을 꺼 두므로, 세로로 세워 쓰는 매장은 [세로]를 골라야 화면이 세로로 선다.
 */
export function applyScreenOrientation(mode: 'AUTO' | 'PORTRAIT' | 'LANDSCAPE'): void {
  const plugin = (window as unknown as { Capacitor?: { Plugins?: { PosCraftNative?: { setOrientation?(o: { mode: string }): Promise<void> } } } })
    .Capacitor?.Plugins?.PosCraftNative;
  void plugin?.setOrientation?.({ mode })?.catch(() => undefined);
}

/**
 * 관리자 웹 "태블릿 설치"가 앱을 켤 때 넘긴 값(KDS 역할 · 테이블 · 계산대 주소)을 한 번 받아 이 기기 저장소에 둔다.
 * 화면을 그리기 전에 부른다. 브라우저 · 예전 앱이면 아무 일도 하지 않는다.
 */
export async function takeLaunchSetup(): Promise<{ kdsRole?: string; tableId?: string; hub?: string }> {
  const plugin = (window as unknown as { Capacitor?: { Plugins?: { PosCraftNative?: { takeLaunchSetup?(): Promise<Record<string, string>> } } } })
    .Capacitor?.Plugins?.PosCraftNative;
  if (!plugin?.takeLaunchSetup) return {};
  try {
    const r = await plugin.takeLaunchSetup();
    return { kdsRole: r.poscraft_kds_role, tableId: r.poscraft_table_id, hub: r.poscraft_hub };
  } catch {
    return {};
  }
}
