import { describe, expect, it } from 'vitest';
import { downlevelCss, legacyWebviewViteConfig } from '../index.js';

// Tailwind v4 가 실제로 내는 형태를 줄인 표본 (apps/table-order 빌드 CSS 에서 추림)
const TAILWIND_V4_SAMPLE = `
@layer properties {
  @supports ((-webkit-hyphens: none) and (not (margin-trim: inline))) or ((-moz-orient: inline) and (not (color: rgb(from red r g b)))) {
    *, ::before, ::after, ::backdrop { --tw-translate-x: 0; --tw-translate-y: 0; --tw-shadow: 0 0 #0000; }
  }
}
@layer theme, base, components, utilities;
@layer theme {
  :root, :host { --color-emerald-500: oklch(69.6% 0.17 162.48); --spacing: 0.25rem; }
}
@layer base {
  *, ::after, ::before { box-sizing: border-box; border: 0 solid; }
}
@layer utilities {
  .flex { display: flex; }
  .flex-col { flex-direction: column; }
  .gap-2 { gap: calc(var(--spacing) * 2); }
  .bg-emerald-500 { background-color: var(--color-emerald-500); }
  .px-4 { padding-inline: calc(var(--spacing) * 4); }
  .inset-0 { inset: calc(var(--spacing) * 0); }
  :where(.space-y-2 > :not(:last-child)) { margin-block-end: calc(var(--spacing) * 2); }
  .-translate-x-1\\/2 { --tw-translate-x: calc(calc(1 / 2 * 100%) * -1); translate: var(--tw-translate-x) var(--tw-translate-y); }
}
@property --tw-translate-x { syntax: "*"; inherits: false; initial-value: 0; }
`;

/** @supports 블록 밖(= 구형 엔진이 실제로 읽는 부분)만 남긴다 */
function outsideSupports(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const at = css.indexOf('@supports', i);
    if (at < 0) return out + css.slice(i);
    out += css.slice(i, at);
    let depth = 0;
    let j = css.indexOf('{', at);
    for (; j < css.length; j++) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}' && --depth === 0) break;
    }
    i = j + 1;
  }
  return out;
}

describe('Tailwind v4 CSS → Chrome/WebView 83 다운레벨', () => {
  it('구형 엔진이 규칙을 통째로 버리게 만드는 문법이 @supports 밖에 남지 않는다', async () => {
    const { css } = await downlevelCss(TAILWIND_V4_SAMPLE);
    const plain = outsideSupports(css);
    expect(plain).not.toMatch(/@layer\b/); // Chrome 99+
    expect(plain).not.toMatch(/oklch\(/); // Chrome 111+
    expect(plain).not.toMatch(/:where\(/); // Chrome 88+
    expect(plain).not.toMatch(/:is\(/); // Chrome 88+
    expect(plain).not.toMatch(/padding-inline|margin-block-end/); // Chrome 87+
    expect(plain).not.toMatch(/\binset\s*:/); // Chrome 87+
    // 색은 실제 색 값으로 계산돼 있어야 한다
    expect(plain).toMatch(/--color-emerald-500:\s*(#[0-9a-f]{3,8}|rgb\()/i);
    expect(plain).toMatch(/padding-left/);
    expect(plain).toMatch(/margin-bottom/);
  });

  it('--tw-* 초기값이 모든 엔진에 무조건 적용된다 (@property 가 없는 Chrome 85 미만 대비)', async () => {
    const { css } = await downlevelCss(TAILWIND_V4_SAMPLE);
    expect(css).not.toMatch(/-webkit-hyphens/);
    expect(outsideSupports(css)).toMatch(/--tw-shadow:\s*0 0 #0000/);
  });

  it('개별 변환 속성(translate, Chrome 104+)에는 transform 대체 규칙이 붙는다', async () => {
    const { css } = await downlevelCss(TAILWIND_V4_SAMPLE);
    expect(css).toMatch(/@supports not \(translate:\s*0\)/);
    expect(css).toMatch(/transform:\s*translate\(var\(--tw-translate-x,\s*0\)/);
  });

  it('flex gap(Chrome 84+) 대신 쓸 자식 여백 규칙이 Chrome 83 이하에서만 켜지도록 들어간다', async () => {
    const { css } = await downlevelCss(TAILWIND_V4_SAMPLE);
    const fallback = /@supports not \(appearance:\s*none\)\s*\{([\s\S]*)\}\s*$/.exec(css.trim())?.[1] ?? '';
    expect(fallback).toMatch(/\.flex\.gap-2[^{]*>\s*\*\s*\+\s*\*[^{]*\{\s*margin-left/);
    expect(fallback).toMatch(/\.flex\.flex-col\.gap-2[^{]*>\s*\*\s*\+\s*\*[^{]*\{\s*margin-top/);
    // 판별식에 -webkit-appearance 가 섞이면 Chrome 83 에서 거짓이 되어 대체 규칙이 꺼진다 (자동 접두사 처리가 건드리면 안 됨)
    expect(css).not.toMatch(/-webkit-appearance/);
    // 원래 gap 선언은 그대로 남아 최신 엔진은 계속 gap 을 쓴다
    expect(outsideSupports(css)).toMatch(/\bgap:/);
  });

  it('flex/grid 로 쓰는 <button> 은 Chrome 83 에서도 자식이 폭을 채운다 (구형 엔진의 버튼 기본값 align-items:flex-start 보정)', async () => {
    const { css } = await downlevelCss(TAILWIND_V4_SAMPLE);
    const fallback = /@supports not \(appearance:\s*none\)\s*\{([\s\S]*)\}\s*$/.exec(css.trim())?.[1] ?? '';
    expect(fallback).toMatch(/button\.flex:not\(\[class\*=["']?items-["']?\]\)[^{]*\{\s*align-items:\s*stretch/);
    // items-* 를 직접 지정한 버튼은 건드리지 않는다
    expect(fallback).not.toMatch(/button\.flex\s*[,{]/);
  });

  it('Vite 설정 조각은 JS·CSS 타깃을 chrome83 으로 내린다', () => {
    const cfg = legacyWebviewViteConfig();
    expect(cfg.build).toEqual({ target: 'chrome83', cssTarget: 'chrome83' });
    expect(cfg.css.postcss.plugins).toHaveLength(1);
  });
});
