import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tableSetSignature } from '../src/table-layout-sync.js';

const base = [
  { tableId: 'T01', label: '1', zoneName: 'Hall', posX: 0, posY: 0 },
  { tableId: 'T02', label: '2', zoneName: 'Hall', posX: 1, posY: 0 },
];

describe('테이블 목록 표시 — 저장하지 않은 배치를 덮을지 판단', () => {
  it('방송으로 다시 읽어 순서 · 자리만 다르면 같다 (주문 · 결제 · KDS 방송이 와도 배치를 덮지 않는다)', () => {
    const reread = [{ ...base[1]!, posX: 5 }, { ...base[0]!, posY: 3 }];
    expect(tableSetSignature(reread)).toBe(tableSetSignature(base));
  });

  it('다른 곳에서 테이블을 더하거나 지우거나 번호 · 구역을 바꾸면 달라진다 (그때만 알림)', () => {
    const sig = tableSetSignature(base);
    expect(tableSetSignature([...base, { tableId: 'T03', label: '3', zoneName: 'Hall', posX: 2, posY: 0 }])).not.toBe(sig);
    expect(tableSetSignature([base[0]!])).not.toBe(sig);
    expect(tableSetSignature([base[0]!, { ...base[1]!, label: '9' }])).not.toBe(sig);
    expect(tableSetSignature([base[0]!, { ...base[1]!, zoneName: 'Terrace' }])).not.toBe(sig);
  });
});

describe('테이블 배치 화면이 이 표시로 배치를 지킨다', () => {
  const src = readFileSync(new URL('../src/TableFloorAndOrderConfig.tsx', import.meta.url), 'utf8');
  it('저장하지 않은 배치가 있으면 다시 읽은 목록으로 덮지 않는다', () => {
    expect(src).toMatch(/if \(layoutDirty\) \{[\s\S]{0,200}tableSetSignature\(boot\.tables\)/);
  });
  it('[새 구역] · [테이블 삭제]는 저장하지 않은 배치를 먼저 저장한다', () => {
    const saveFirst = src.match(/if \(layoutDirty && !\(await handleSaveFloorLayout\(\)\)\) return;/g) ?? [];
    expect(saveFirst.length).toBeGreaterThanOrEqual(2);
  });
});
