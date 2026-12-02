import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 테이블오더는 손님이 없는 동안 종일 대기 화면을 띄워 둔다. 거기에 끝없이 도는 애니메이션이 하나라도 있으면
 * 화면 전체를 매 프레임 다시 그려, rk3566 태블릿에서 CPU 를 1.5코어쯤 계속 썼다 (2026-12-01 실기기 측정:
 * "화면을 터치" 배지의 animate-pulse 를 끄자 거의 0 이 됐다).
 */
describe('테이블오더 화면 — 끝없이 도는 애니메이션 없음', () => {
  it('화면 소스에 반복 애니메이션 클래스(animate-pulse · spin · ping · bounce)가 없다', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../src/main.tsx'), 'utf8');
    expect(src.match(/animate-(pulse|spin|ping|bounce)/g) ?? []).toEqual([]);
  });
});
