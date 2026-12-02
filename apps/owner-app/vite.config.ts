import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { legacyWebviewViteConfig } from '@poscraft-lite/legacy-webview-css';

// Android APK 로 나가는 앱: 시스템 WebView 가 Chrome 83 에 고정된 태블릿에서도 화면이 깨지지 않게 CSS·JS 를 내린다
const legacyWebview = legacyWebviewViteConfig();

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  css: legacyWebview.css,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    ...legacyWebview.build,
  },
});
