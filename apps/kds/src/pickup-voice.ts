// 픽업 호출 안내 음성 (2026-12-02 사용자 결정: 기기 음성 엔진 · 픽업 화면 언어 하나로 읽는다).
//
//   - KDS 앱(안드로이드): 네이티브 PosCraftNative.speak — 기기의 음성 엔진(Google 음성 등)으로 읽는다.
//     안드로이드 WebView 에는 speechSynthesis 가 없어(원본 POS 2026-11-11 확인) 브라우저 음성으로는 소리가 나지 않았다.
//   - KDS-PC(Electron) · 브라우저: speechSynthesis (Windows 음성 등).
//   - 녹음 파일은 넣지 않는다 — 원본의 Microsoft 음성(edge-tts) 파일은 MIT 공개 배포와 맞지 않는다.
//   그 언어 음성이 기기에 없으면 읽지 못하고 'unavailable' 을 돌려준다(화면이 알린다).

type SpeakResult = 'native' | 'browser' | 'unavailable';

interface NativeVoice {
  speak?(o: { text: string; lang: string }): Promise<{ ok: boolean }>;
  ttsStatus?(o: { lang: string }): Promise<{ available: boolean; engine: string | null }>;
}

const nativeVoice = (): NativeVoice | null => {
  const plugin = (window as unknown as { Capacitor?: { Plugins?: { PosCraftNative?: NativeVoice } } }).Capacitor?.Plugins?.PosCraftNative;
  return plugin?.speak ? plugin : null;
};

/** 언어(BCP-47)에 맞는 읽기 목소리를 고른다. 같은 지역 > 같은 언어 > 없음 */
function pickBrowserVoice(bcp47: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  const want = bcp47.toLowerCase().replace('_', '-');
  const prefix = want.split('-')[0];
  const norm = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace('_', '-');
  return voices.find((v) => norm(v) === want) ?? voices.find((v) => norm(v).split('-')[0] === prefix) ?? null;
}

const hasBrowserSpeech = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

// 브라우저는 읽기 목소리 목록을 비동기로 채운다 — 미리 한 번 불러 두고, 채워지면 다시 읽는다
try {
  if (hasBrowserSpeech()) {
    window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', () => window.speechSynthesis.getVoices());
  }
} catch {
  // ignore
}

/** 목소리 목록이 비어 있으면 잠깐 기다린다 (처음 켠 직후) */
async function browserVoicesReady(): Promise<void> {
  if (window.speechSynthesis.getVoices().length > 0) return;
  await new Promise<void>((resolve) => {
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      window.speechSynthesis.removeEventListener?.('voiceschanged', once);
      resolve();
    };
    window.speechSynthesis.addEventListener?.('voiceschanged', once);
    setTimeout(once, 400);
  });
}

/** 글을 그 언어로 읽는다. 어느 길로 읽었는지, 또는 읽을 수 없는지 */
export async function speakText(text: string, bcp47: string): Promise<SpeakResult> {
  const native = nativeVoice();
  if (native?.speak) {
    try {
      await native.speak({ text, lang: bcp47 });
      return 'native';
    } catch {
      return 'unavailable';
    }
  }
  if (!hasBrowserSpeech()) return 'unavailable';
  try {
    // 동시에 여러 번호가 끝나면 오래된 안내가 수십 초 밀리지 않도록 대기열을 비우고 최신 번호를 읽는다
    if (window.speechSynthesis.pending) window.speechSynthesis.cancel();
    await browserVoicesReady();
    const voice = pickBrowserVoice(bcp47);
    if (!voice) return 'unavailable';
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = bcp47;
    utter.voice = voice;
    window.speechSynthesis.speak(utter);
    return 'browser';
  } catch {
    return 'unavailable';
  }
}

/** 이 기기에서 그 언어를 읽을 수 있는지 (음성 시험 · 언어를 바꿨을 때 알림용) */
export async function voiceAvailable(bcp47: string): Promise<boolean> {
  const native = nativeVoice();
  if (native?.ttsStatus) {
    try {
      return (await native.ttsStatus({ lang: bcp47 })).available;
    } catch {
      return false;
    }
  }
  if (native?.speak) return true;
  if (!hasBrowserSpeech()) return false;
  await browserVoicesReady();
  return pickBrowserVoice(bcp47) !== null;
}
