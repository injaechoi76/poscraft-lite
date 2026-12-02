import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveRendererIndexHtml } from '../src/main/renderer-entry.js';

const mainDir = path.join('C:', 'app', 'pos', 'dist', 'main');
const posIndex = path.join('C:', 'app', 'pos', 'dist', 'renderer', 'index.html');
const packagedKdsIndex = path.join('C:', 'app', 'pos', 'dist', 'kds-renderer', 'index.html');
const monorepoKdsIndex = path.join('C:', 'app', 'kds', 'dist', 'index.html');

describe('Electron 역할별 렌더러 진입 파일 결정', () => {
  it('계산대 역할(ALL_IN_ONE · MAIN_POS_ONLY · ADMIN_DB_ONLY · SUB_POS)은 POS 렌더러를 띄운다', () => {
    for (const role of ['ALL_IN_ONE', 'MAIN_POS_ONLY', 'ADMIN_DB_ONLY', 'SUB_POS']) {
      expect(resolveRendererIndexHtml(role, mainDir, () => true)).toBe(posIndex);
    }
  });

  it('KDS 4종 역할은 POS 화면이 아니라 KDS 렌더러를 띄운다 (설치본 배치 우선)', () => {
    for (const role of ['KDS_PREP', 'KDS_SERVE', 'KDS_PICKUP', 'KDS_MONITOR']) {
      expect(resolveRendererIndexHtml(role, mainDir, () => true)).toBe(packagedKdsIndex);
    }
  });

  it('설치본 배치(dist/kds-renderer)가 없으면 모노레포 빌드 산출물(apps/kds/dist)을 쓴다', () => {
    expect(resolveRendererIndexHtml('KDS_PREP', mainDir, (p) => p === monorepoKdsIndex)).toBe(monorepoKdsIndex);
  });

  it('설치본(resources 폴더가 있음)이면 resources/web/kds 의 KDS 화면을 가장 먼저 쓴다', () => {
    const resourcesDir = path.join('C:', 'Program Files', 'POSCraft-Lite', 'resources');
    const resourcesKds = path.join(resourcesDir, 'web', 'kds', 'index.html');
    expect(resolveRendererIndexHtml('KDS_SERVE', mainDir, () => true, resourcesDir)).toBe(resourcesKds);
    expect(resolveRendererIndexHtml('KDS_SERVE', mainDir, (p) => p === monorepoKdsIndex, resourcesDir)).toBe(monorepoKdsIndex);
    // 계산대 역할은 resources 와 상관없이 프로그램 안의 계산대 화면
    expect(resolveRendererIndexHtml('ALL_IN_ONE', mainDir, () => true, resourcesDir)).toBe(posIndex);
  });

  it('KDS 렌더러를 어디서도 찾지 못하면 POS 화면으로 대체하지 않고 null 을 돌려준다', () => {
    expect(resolveRendererIndexHtml('KDS_PREP', mainDir, (p) => p === posIndex)).toBeNull();
  });
});
