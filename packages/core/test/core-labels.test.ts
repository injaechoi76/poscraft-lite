import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  CORE_LABEL_I18N,
  ID_QRIS_PROVIDERS,
  IdPaymentConfigSchema,
  KR_VAN_PROVIDERS,
  KrStorePaymentOptionsSchema,
  KrVanConfigSchema,
  coreLabel,
  evaluateTablePaymentModules,
  listCountryProfiles,
  type UiLang,
} from '../src/index.js';
// @ts-expect-error — 저장소 도구(.mjs)는 타입 선언이 없다
import { scanFile } from '../../../tools/i18n/hangul-scan.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '../src');
const LABEL_SOURCES = ['payments.ts', 'store-policies.ts', 'countries.ts'] as const;
const HANGUL = /[가-힣ㄱ-ㆎ]/;
const FOREIGN: readonly Exclude<UiLang, 'ko'>[] = ['en', 'id', 'zh', 'ja'];

type RegionKind = 'label' | 'data' | null;

/** 줄마다 표시 구역 종류 — `i18n-ignore-start core-label` = 라벨 구역, 그 밖의 `i18n-ignore(-start)` = 데이터 구역 (스캐너와 같은 줄 규칙) */
function regionKinds(source: string): RegionKind[] {
  const kinds: RegionKind[] = [null];
  let cur: RegionKind = null;
  for (const line of source.split(/\r?\n/)) {
    if (line.includes('i18n-ignore-start')) cur = line.includes('core-label') ? 'label' : 'data';
    kinds.push(cur ?? (line.includes('i18n-ignore') ? 'data' : null));
    if (line.includes('i18n-ignore-end')) cur = null;
  }
  return kinds;
}

const propName = (p: ts.ObjectLiteralElementLike): string | null =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null;

/** `{ ko: '…', en: '…' }` 처럼 다른 언어 값이 같이 있는 객체의 ko 값 */
function isKoOfMultiLangObject(node: ts.Node): boolean {
  const pa = node.parent;
  if (!pa || !ts.isPropertyAssignment(pa) || pa.initializer !== node || propName(pa) !== 'ko') return false;
  const obj = pa.parent;
  return ts.isObjectLiteralExpression(obj) && obj.properties.some((p) => FOREIGN.includes(propName(p) as never));
}

/** `code: '{매장명}'` 같은 식별자 값 (출력 양식 치환 코드는 양식 안에 그대로 적어야 해서 번역하지 않는다) */
function isCodeValue(node: ts.Node): boolean {
  const pa = node.parent;
  return !!pa && ts.isPropertyAssignment(pa) && pa.initializer === node && propName(pa) === 'code';
}

function insideConsole(node: ts.Node): boolean {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'console') return true;
  }
  return false;
}

interface Found {
  file: string;
  line: number;
  text: string;
}

/** 라벨 원문 파일에서 데이터 구역 밖의 한국어 문자열 · 한국어가 든 템플릿을 모은다 */
function collect(file: string): { literals: Found[]; templates: Found[] } {
  const source = fs.readFileSync(path.join(SRC, file), 'utf8');
  const kinds = regionKinds(source);
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const literals: Found[] = [];
  const templates: Found[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const line = lineOf(node);
      if (HANGUL.test(node.text) && kinds[line] !== 'data' && !insideConsole(node) && !isKoOfMultiLangObject(node) && !isCodeValue(node)) {
        literals.push({ file, line, text: node.text });
      }
    } else if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)];
      const line = lineOf(node);
      if (parts.some((p) => HANGUL.test(p)) && kinds[line] !== 'data' && !insideConsole(node)) {
        templates.push({ file, line, text: node.getText(sf) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { literals, templates };
}

const collected = LABEL_SOURCES.map(collect);
const allLiterals = collected.flatMap((c) => c.literals);
const allTemplates = collected.flatMap((c) => c.templates);

function expectTranslated(values: Iterable<string>): void {
  const bad: string[] = [];
  for (const v of values) {
    for (const lang of FOREIGN) {
      const out = coreLabel(v, lang);
      if (HANGUL.test(out)) bad.push(`${lang}: ${v}`);
    }
  }
  expect(bad).toEqual([]);
}

describe('코어 공용 라벨 번역표 (CORE_LABEL_I18N)', () => {
  it('payments · store-policies · countries 의 한국어 라벨 문자열은 모두 번역표에 있다 (데이터 구역 · 다국어 객체의 ko 값 · code 식별자 제외)', () => {
    expect(allLiterals.length).toBeGreaterThan(250);
    const missing = allLiterals.filter((f) => !CORE_LABEL_I18N[f.text]).map((f) => `${f.file}:${f.line} ${f.text}`);
    expect(missing).toEqual([]);
  });

  it('번역표의 모든 항목은 en · id · zh · ja 네 언어가 비어 있지 않고 한글이 섞이지 않는다', () => {
    const issues: string[] = [];
    for (const [ko, tr] of Object.entries(CORE_LABEL_I18N)) {
      if (!HANGUL.test(ko)) issues.push(`키에 한글이 없음: ${ko}`);
      for (const lang of FOREIGN) {
        const v = tr[lang];
        if (!v || !v.trim()) issues.push(`[${ko}].${lang} 비어 있음`);
        else if (HANGUL.test(v)) issues.push(`[${ko}].${lang} 한글 섞임: ${v}`);
      }
    }
    expect(issues).toEqual([]);
  });

  it('한국어가 든 템플릿 문구는 아래 목록뿐이다 (새로 생기면 만들어지는 값 검사를 같이 추가한다)', () => {
    expect(allTemplates.map((t) => `${t.file}: ${t.text}`)).toEqual([
      'countries.ts: `${r.name} 식당·카페 외세 프로필 (${r.exemptNote}). 서비스차지 ${sc}%, 최저단위 Rp100(${roundMode}).`',
    ]);
  });

  it('모든 국가 프로필의 세금 프로필 이름 · 설명 · 세금 식별번호 명칭은 네 언어로 바뀐다 (지역 데이터로 만든 문장 포함)', () => {
    const values: string[] = [];
    for (const profile of listCountryProfiles()) {
      values.push(profile.taxIdLabel);
      for (const p of profile.taxPresets) values.push(p.name, p.description);
    }
    expect(values.length).toBeGreaterThan(80);
    expectTranslated(values);
    // 지역 이름이 끼워진 이름도 실제로 바뀐다
    const common = listCountryProfiles().flatMap((c) => c.taxPresets).find((p) => p.id === 'ID_PBJT10_SC5_EXCL')!;
    expect(coreLabel(common.name, 'en')).toBe('Indonesia · Common (all regions) · PBJT 10% · SC 5%');
  });

  it('테이블오더 결제 모듈 판정 문구는 알려진 공급사 · 연결 방식 조합 전부에서 네 언어로 바뀐다', () => {
    const values: string[] = [];
    const conns = KrVanConfigSchema.shape.connectionType.removeDefault().options;
    const prepaid = KrStorePaymentOptionsSchema.shape.tableOrderPrepaidMode.removeDefault().options;
    for (const v of KR_VAN_PROVIDERS) {
      for (const connectionType of conns) {
        for (const tableOrderPrepaidMode of prepaid) {
          const cap = evaluateTablePaymentModules('KR', JSON.stringify({ krVan: { provider: v.code, connectionType }, krOpts: { tableOrderPrepaidMode } }));
          for (const m of [cap.qris, cap.qr, cap.card]) values.push(m.moduleLabel, m.reasonIfLocked);
        }
      }
    }
    for (const q of ID_QRIS_PROVIDERS) {
      for (const edcMode of IdPaymentConfigSchema.shape.edcMode.removeDefault().options) {
        const cap = evaluateTablePaymentModules('ID', JSON.stringify({ idPay: { qrisProvider: q.code, edcMode } }));
        for (const m of [cap.qris, cap.qr, cap.card]) values.push(m.moduleLabel, m.reasonIfLocked);
      }
    }
    expectTranslated(new Set(values));
    expect(coreLabel('테이블 카드 결제 준비 중', 'en')).toBe('Table card payment coming soon');
  });

  it('coreLabel 은 ko 면 원문, 표에 없으면 원문, 표에 있으면 그 언어 값을 준다', () => {
    expect(coreLabel('카카오페이', 'ko')).toBe('카카오페이');
    expect(coreLabel('카카오페이', 'en')).toBe('KakaoPay');
    expect(coreLabel('신한카드', 'ja')).toBe('新韓カード');
    expect(coreLabel('인기', 'id')).toBe('Populer');
    expect(coreLabel('번역표에 없는 문구', 'en')).toBe('번역표에 없는 문구');
  });

  it('한글 문구 검사(hangul-scan)는 세 라벨 원문 파일에서 0건을 보고한다', () => {
    for (const file of LABEL_SOURCES) {
      expect(scanFile(path.join(SRC, file)), file).toEqual([]);
    }
  });
});
