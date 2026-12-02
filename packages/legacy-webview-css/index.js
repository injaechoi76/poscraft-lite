// Tailwind v4 가 내는 CSS 를 구형 Android 시스템 WebView(Chrome 83)에서도 쓰이게 내리는 빌드 단계.
//
// 왜 필요한가: Tailwind v4 는 Chrome 111+ 를 전제로 @layer · oklch() · :where() · @property 등을 쓴다.
// 매장 태블릿 중에는 시스템 WebView 가 83 에 고정된(업데이트 불가) 기종이 있고, APK(Capacitor)는 그 엔진으로 돈다.
// 구형 엔진은 모르는 문법이 든 규칙을 "통째로" 버리므로 화면 스타일이 전부 사라진다.
//
// 순서: pre(레이어 폴리필 전에 해야 하는 것) → postcss-preset-env(chrome 83) → post(폴리필 뒤 보정)
// Vite 의 css.postcss.plugins 에 넣으면 @tailwindcss/vite 출력 뒤에 실행된다.
import postcss from 'postcss';
import presetEnv from 'postcss-preset-env';
import selectorParser from 'postcss-selector-parser';

export const LEGACY_WEBVIEW_TARGET = 'chrome83';
const BROWSERS = 'chrome 83';

function insideSupports(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'atrule' && p.name === 'supports') return true;
  }
  return false;
}

/** 선택자 목록의 각 항목에서 :where(a,b) 를 a / b 로 펼친다 (명시도는 올라간다 — Tailwind v3 와 같은 수준) */
function unwrapWhere(selector) {
  let list = [selector];
  for (let guard = 0; guard < 20; guard++) {
    let changed = false;
    const next = [];
    for (const sel of list) {
      const ast = selectorParser().astSync(sel);
      for (const one of ast.nodes) {
        let target = null;
        one.walkPseudos((p) => {
          if (!target && p.value === ':where') target = p;
        });
        if (!target) {
          next.push(String(one).trim());
          continue;
        }
        changed = true;
        // :where 가 속한 복합 선택자의 범위 (앞뒤 결합자 사이)
        const parent = target.parent;
        const idx = parent.index(target);
        let start = idx;
        while (start > 0 && parent.at(start - 1).type !== 'combinator') start--;
        let end = idx;
        while (end < parent.length - 1 && parent.at(end + 1).type !== 'combinator') end++;
        const alone = start === idx && end === idx;
        for (const inner of target.nodes) {
          const innerStr = String(inner).trim();
          const complex = inner.some((n) => n.type === 'combinator');
          const startsWithTag = inner.first && (inner.first.type === 'tag' || inner.first.type === 'universal');
          if ((complex && !alone) || (startsWithTag && start !== idx)) {
            // 조용히 틀린 CSS 를 내느니 빌드를 멈춘다 — Tailwind 가 새 형태를 내기 시작했다는 신호다
            throw new Error(`legacy-webview-css: :where() 를 안전하게 펼칠 수 없는 선택자입니다: ${sel}`);
          }
          const clone = one.clone();
          let t = null;
          clone.walkPseudos((p) => {
            if (!t && p.value === ':where') t = p;
          });
          t.replaceWith(selectorParser.string({ value: innerStr }));
          next.push(String(clone).trim());
        }
      }
    }
    list = next;
    if (!changed) break;
  }
  return [...new Set(list)].join(',');
}

/** 1단계: 레이어 폴리필 전에 해야 하는 것 */
function legacyPre() {
  return {
    postcssPlugin: 'legacy-webview-pre',
    Once(root) {
      // (a) Tailwind 는 --tw-* 초기값 폴백을 "@layer properties 안의 @supports(구형 Safari/Firefox 판별식)"에 넣는다.
      //     Chrome 83 은 @property 도 없고 그 판별식에도 걸리지 않으므로, @supports 를 벗겨 초기값을 무조건 준다.
      root.walkAtRules('layer', (layer) => {
        if (layer.params.trim() !== 'properties') return;
        layer.walkAtRules('supports', (sup) => {
          sup.replaceWith(sup.nodes);
        });
      });
      // (b) :where(...) 펼치기 — Chrome 88 미만은 :where 가 든 규칙 전체를 버린다
      root.walkRules((rule) => {
        if (rule.selector.includes(':where(')) rule.selector = unwrapWhere(rule.selector);
      });
    },
  };
}
legacyPre.postcss = true;

/** 3단계: 레이어 폴리필 뒤 보정 */
function legacyPost() {
  return {
    postcssPlugin: 'legacy-webview-post',
    Once(root) {
      // (c) translate / scale / rotate 개별 속성(Chrome 104+) → 그 속성을 모르는 엔진에만 transform 대체
      root.walkRules((rule) => {
        if (insideSupports(rule)) return;
        const found = {};
        rule.each((d) => {
          if (d.type === 'decl' && ['translate', 'scale', 'rotate'].includes(d.prop)) found[d.prop] = d;
        });
        if (Object.keys(found).length === 0) return;
        const extra = [];
        if (found.scale) {
          // --tw-scale-x: 95% → 숫자 변수 (구형 scale() 은 % 를 못 받는다)
          rule.each((d) => {
            if (d.type === 'decl' && /^--tw-scale-[xy]$/.test(d.prop)) {
              const v = d.value.trim();
              extra.push(postcss.decl({ prop: d.prop.replace('--tw-', '--twc-'), value: v.endsWith('%') ? String(parseFloat(v) / 100) : v }));
            }
          });
        }
        if (found.rotate) extra.push(postcss.decl({ prop: '--twc-rotate', value: found.rotate.value }));
        extra.push(
          postcss.decl({
            prop: 'transform',
            value:
              'translate(var(--tw-translate-x,0),var(--tw-translate-y,0)) rotate(var(--twc-rotate,0deg)) scale(var(--twc-scale-x,1),var(--twc-scale-y,1))',
          }),
        );
        const fallback = postcss.atRule({ name: 'supports', params: 'not (translate:0)' });
        fallback.append(postcss.rule({ selector: rule.selector }).append(extra));
        rule.after(fallback);
      });

      // (d) flex gap(Chrome 84+) 대체 여백. Chrome 84 에서 flex gap 과 무접두 appearance 가 함께 들어왔으므로
      //     "@supports not (appearance:none)" 을 Chromium 83 이하 판별식으로 쓴다. 최신 엔진은 이 블록을 읽지 않는다.
      const rules = [];
      root.walkRules((rule) => {
        if (insideSupports(rule)) return;
        rule.each((d) => {
          if (d.type !== 'decl' || d.prop !== 'gap') return;
          const m = /^(\.(?:[\w-]|\\.)+)/.exec(rule.selector);
          if (!m) return;
          const cls = m[1];
          const tail = rule.selector.slice(cls.length);
          const media = rule.parent?.type === 'atrule' && rule.parent.name === 'media' ? rule.parent : null;
          const wrap = (r) => (media ? postcss.atRule({ name: 'media', params: media.params }).append(r) : r);
          const one = (sel, prop) => wrap(postcss.rule({ selector: sel }).append(postcss.decl({ prop, value: d.value })));
          for (const disp of ['.flex', '.inline-flex']) {
            rules.push(one(`${disp}${cls}:not(.flex-col):not(.flex-wrap)${tail}>*+*`, 'margin-left'));
            rules.push(one(`${disp}.flex-col${cls}${tail}>*+*`, 'margin-top'));
            // 줄바꿈(flex-wrap)은 음수 여백 없이 근사 — 자식의 오른쪽·아래 여백
            rules.push(
              wrap(
                postcss
                  .rule({ selector: `${disp}.flex-wrap${cls}${tail}>*` })
                  .append(postcss.decl({ prop: 'margin-right', value: d.value }), postcss.decl({ prop: 'margin-bottom', value: d.value })),
              ),
            );
          }
        });
      });
      // (e) 구형 Chromium 은 <button> 의 기본 스타일이 align-items:flex-start 라서, 버튼을 flex/grid 컨테이너로 쓰면
      //     자식이 버튼 폭을 채우지 못한다(카드형 버튼 안의 가격·담기 줄이 왼쪽에 뭉침).
      //     items-* 를 직접 주지 않은 버튼만 최신 엔진의 기본값(stretch)으로 맞춘다.
      rules.push(
        postcss
          .rule({ selector: ['flex', 'inline-flex', 'grid'].map((c) => `button.${c}:not([class*="items-"])`).join(',') })
          .append(postcss.decl({ prop: 'align-items', value: 'stretch' })),
      );
      root.append(postcss.atRule({ name: 'supports', params: 'not (appearance:none)' }).append(rules));
    },
  };
}
legacyPost.postcss = true;

/**
 * 세 단계를 "반드시 이 순서로, 앞 단계가 끝난 뒤" 돌리는 플러그인 하나.
 * PostCSS 는 한 번의 처리에서 여러 플러그인의 방문자를 섞어 실행하므로, 플러그인 3개를 나란히 넣으면
 * 3단계가 만든 규칙을 2단계(자동 접두사 등)가 다시 고쳐 쓴다 — 예: "@supports not (appearance:none)" 이
 * "-webkit-appearance" 가 붙은 조건으로 바뀌어 Chrome 83 에서 거짓이 된다. 그래서 단계마다 따로 처리한다.
 */
function legacyWebviewCss() {
  return {
    postcssPlugin: 'legacy-webview-css',
    async Once(root, { result }) {
      const opts = { from: result.opts.from, map: false };
      const stages = [[legacyPre()], [presetEnv({ browsers: BROWSERS, stage: 0, preserve: false })], [legacyPost()]];
      let current = root.clone();
      for (const plugins of stages) {
        const staged = await postcss(plugins).process(current, opts);
        for (const warning of staged.warnings()) result.warn(String(warning));
        current = staged.root;
      }
      root.removeAll();
      root.append(current.nodes);
    },
  };
}
legacyWebviewCss.postcss = true;

/** Vite `css.postcss.plugins` 에 넣는 플러그인 묶음 */
export function legacyWebviewCssPlugins() {
  return [legacyWebviewCss()];
}

/** CSS 문자열 하나를 내린다 (테스트·점검용) */
export async function downlevelCss(css) {
  const result = await postcss(legacyWebviewCssPlugins()).process(css, { from: undefined });
  return { css: result.css, warnings: result.warnings().map(String) };
}

/** 태블릿 APK 대상 앱(kds · table-order · owner-app)의 Vite 설정에 펼쳐 넣는 조각 */
export function legacyWebviewViteConfig() {
  return {
    css: { postcss: { plugins: legacyWebviewCssPlugins() } },
    // JS 문법(예: ??=)과 CSS 압축 결과도 같은 하한으로 맞춘다
    build: { target: LEGACY_WEBVIEW_TARGET, cssTarget: LEGACY_WEBVIEW_TARGET },
  };
}
