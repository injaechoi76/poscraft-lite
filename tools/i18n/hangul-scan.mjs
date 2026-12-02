// 화면 소스에 사전을 거치지 않고 박힌 한국어 문구를 찾는다 (다국어 완결성 자동 검사).
//
// TypeScript 구문 트리로 문자열·템플릿·JSX 글자만 본다 — 주석은 보지 않는다.
// 다음은 건너뛴다:
//   - console.* 안의 문자열 (개발자용 기록)
//   - 같은 줄에 `i18n-ignore` 가 적힌 문구, 또는 `i18n-ignore-start` ~ `i18n-ignore-end` 사이
//     (예: 허브 없이 여는 데모 화면의 견본 상품명처럼 "데이터"인 것 — 이유를 같이 적는다)
//
// 명령줄: node tools/i18n/hangul-scan.mjs apps/table-order/src [더 많은 폴더…]  → 남은 문구 목록 (0개면 종료 코드 0)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const HANGUL = /[가-힣ㄱ-ㆎ]/;

/** 폴더 아래 .ts/.tsx 파일 (사전 파일 · 선언 파일 · 테스트 제외) */
export function listSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'i18n') continue;
      out.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.d\.ts$/.test(entry.name) && !/(^|[.-])i18n\.ts$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** 파일 하나에서 박힌 한국어 문구를 찾는다 → [{ line, text }] */
export function scanFile(file) {
  const source = fs.readFileSync(file, 'utf8');
  const lines = source.split(/\r?\n/);
  const ignored = new Set();
  let inRegion = false;
  lines.forEach((l, i) => {
    if (l.includes('i18n-ignore-start')) inRegion = true;
    if (inRegion || l.includes('i18n-ignore')) ignored.add(i + 1);
    if (l.includes('i18n-ignore-end')) inRegion = false;
  });
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const insideConsole = (node) => {
    for (let n = node.parent; n; n = n.parent) {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression) && n.expression.expression.text === 'console') return true;
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return true;
    }
    return false;
  };
  const visit = (node) => {
    let text = null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) text = node.text;
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) text = node.text;
    else if (ts.isJsxText(node)) text = node.getText(sf);
    if (text && HANGUL.test(text) && !insideConsole(node)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (!ignored.has(line)) found.push({ line, text: text.replace(/\s+/g, ' ').trim().slice(0, 60) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** 여러 폴더를 훑어 { 파일: [{line,text}] } (문구가 남은 파일만) */
export function scanDirs(dirs) {
  const result = {};
  for (const dir of dirs) {
    for (const file of listSourceFiles(dir)) {
      const hits = scanFile(file);
      if (hits.length > 0) result[file] = hits;
    }
  }
  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const dirs = process.argv.slice(2);
  const result = scanDirs(dirs);
  let total = 0;
  for (const [file, hits] of Object.entries(result)) {
    total += hits.length;
    console.log(`${path.relative(process.cwd(), file)} (${hits.length})`);
    for (const h of hits.slice(0, 200)) console.log(`  ${h.line}: ${h.text}`);
  }
  console.log(`\n박힌 한국어 문구: ${total}개`);
  process.exit(total === 0 ? 0 : 1);
}
