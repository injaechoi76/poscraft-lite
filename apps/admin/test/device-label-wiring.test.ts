import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 관리자 웹 기기 목록 · 기기 카드 · 태블릿 찾기가 이름표(KDS (PREP)) · 기기 종류 코드(KDS_PC)를 그대로 보이지 않는다.
// 화면(DOM) 시험 환경이 없어 소스에서 확인한다 — 실제 화면은 검증 허브 브라우저로 확인
const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');

describe('관리자 웹 기기 이름 표시', () => {
  it('오늘 현황 기기 목록: 역할 이름 · 기기 종류 이름', () => {
    const s = src('CatalogTablesStaffSections.tsx');
    expect(s).not.toMatch(/\{d\.label\} \(\{d\.deviceKind\}\)/);
    expect(s).toMatch(/deviceDisplayName\(d, lang\)/);
    expect(s).toMatch(/deviceKindName\(d\.deviceKind, lang\)/);
  });
  it('기기별 잠금 카드 · 태블릿 찾기: 역할 이름', () => {
    expect(src('DeviceKioskCard.tsx')).not.toMatch(/\{row\.label\}/);
    expect(src('DeviceKioskCard.tsx')).toMatch(/deviceDisplayName\(row, lang\)/);
    expect(src('TabletSetupCard.tsx')).toMatch(/deviceDisplayName\(d, lang\)/);
  });
});
