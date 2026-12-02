import type { AcceptedPlugin } from 'postcss';

/** 지원 하한: Android 시스템 WebView / Chrome 83 */
export const LEGACY_WEBVIEW_TARGET: 'chrome83';

/** Vite `css.postcss.plugins` 에 넣는 플러그인 묶음 (Tailwind v4 출력 뒤에 실행된다) */
export function legacyWebviewCssPlugins(): AcceptedPlugin[];

/** CSS 문자열 하나를 내린다 (테스트·점검용) */
export function downlevelCss(css: string): Promise<{ css: string; warnings: string[] }>;

/** 태블릿 APK 대상 앱의 Vite 설정에 펼쳐 넣는 조각 */
export function legacyWebviewViteConfig(): {
  css: { postcss: { plugins: AcceptedPlugin[] } };
  build: { target: 'chrome83'; cssTarget: 'chrome83' };
};
