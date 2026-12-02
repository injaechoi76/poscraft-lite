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
  // 외부 주소(workers.dev) 화면에도 앱 기능이 붙어 있지만, 거기서 매장 LAN 주소로 바꾸면 https 화면이 http 허브를 못 부른다
  if (!plugin || window.location.hostname !== 'localhost') return { url: null, deviceIp: null };
  try {
    const r = await plugin.discoverHub({ timeoutMs: 1500 });
    return { url: r.url || null, deviceIp: r.deviceIp || null };
  } catch {
    return { url: null, deviceIp: null };
  }
}
