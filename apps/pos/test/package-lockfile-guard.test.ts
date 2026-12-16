import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findUnlockedPackages, lockedPackages, withInjectWorkspacePackages } from '../../../tools/lockfile-guard.mjs';

// 설치 파일에 들어가는 외부 패키지는 pnpm-lock.yaml 에 적힌 버전이어야 한다.
// v0.1.11 포장 때 `pnpm deploy --legacy`(node-linker=hoisted)가 잠금 파일을 읽지 않고 그날 나온 fastq 1.20.4 를 골랐다(잠금 파일은 1.20.3).
const root = new URL('../../../', import.meta.url);
const realLock = readFileSync(new URL('pnpm-lock.yaml', root), 'utf8');
const pack = readFileSync(new URL('tools/package-desktop.mjs', root), 'utf8');

const LOCK = [
  "lockfileVersion: '9.0'",
  '',
  'settings:',
  '  autoInstallPeers: true',
  '  excludeLinksFromLockfile: false',
  '',
  'importers:',
  '',
  '  apps/pos:',
  '    dependencies:',
  '      fastify:',
  '        specifier: ^5.0.0',
  '        version: 5.6.2',
  '',
  'packages:',
  '',
  "  '@fastify/ajv-compiler@4.0.8':",
  '    resolution: {integrity: sha512-x}',
  '',
  '  fastq@1.20.3:',
  '    resolution: {integrity: sha512-y}',
  '',
  '  fastify@5.6.2:',
  '    resolution: {integrity: sha512-z}',
  '',
  'snapshots:',
  '',
  '  only-in-snapshots@9.9.9: {}',
  '',
].join('\n');

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
/** node_modules 흉내: { 'fastq': '1.20.3', 'fastify/node_modules/fastq': '1.20.4' } */
const tree = (pkgs: Record<string, string>) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lock-guard-'));
  dirs.push(dir);
  const nm = path.join(dir, 'node_modules');
  for (const [rel, version] of Object.entries(pkgs)) {
    const at = path.join(nm, ...rel.split('/'));
    mkdirSync(at, { recursive: true });
    const name = rel.split('/node_modules/').pop()!;
    writeFileSync(path.join(at, 'package.json'), JSON.stringify({ name, version }));
  }
  return nm;
};

describe('잠금 파일 가드 — 펼친 node_modules 의 외부 패키지 = pnpm-lock.yaml', () => {
  it('packages 절의 이름@버전만 읽는다 (scope 따옴표 포함, importers · snapshots 는 아님)', () => {
    expect([...lockedPackages(LOCK)].sort()).toEqual(['@fastify/ajv-compiler@4.0.8', 'fastify@5.6.2', 'fastq@1.20.3']);
  });

  it('CRLF 잠금 파일도 같게 읽는다', () => {
    expect([...lockedPackages(LOCK.replace(/\n/g, '\r\n'))].sort()).toEqual([...lockedPackages(LOCK)].sort());
  });

  it('잠금 파일에 없는 버전이 끼면 잡는다 — 맨 위 · 안쪽 node_modules 모두', () => {
    const nm = tree({ fastq: '1.20.4', fastify: '5.6.2', 'fastify/node_modules/fastq': '1.20.5', '@fastify/ajv-compiler': '4.0.8' });
    expect(findUnlockedPackages(nm, LOCK).map((p) => p.id).sort()).toEqual(['fastq@1.20.4', 'fastq@1.20.5']);
  });

  it('모두 잠금 파일 버전이면 빈 목록 — 작업공간 패키지 · .pnpm · .bin 은 보지 않는다', () => {
    const nm = tree({ fastq: '1.20.3', fastify: '5.6.2', '@fastify/ajv-compiler': '4.0.8', '@poscraft-lite/core': '0.1.11', '.pnpm/whatever': '0.0.0', '.bin/x': '0.0.0' });
    expect(findUnlockedPackages(nm, LOCK, { workspace: ['@poscraft-lite/core'] })).toEqual([]);
  });

  it('실제 pnpm-lock.yaml: fastq 1.20.3 은 통과, v0.1.11 첫 포장의 1.20.4 는 잡는다', () => {
    expect(findUnlockedPackages(tree({ fastq: '1.20.3' }), realLock)).toEqual([]);
    expect(findUnlockedPackages(tree({ fastq: '1.20.4' }), realLock).map((p) => p.id)).toEqual(['fastq@1.20.4']);
  });

  it('잠금 파일 deploy 용 설정 한 줄 — settings 안에 넣고 줄 끝(CRLF · LF)을 따른다, 이미 있으면 거절', () => {
    const lf = withInjectWorkspacePackages(LOCK);
    expect(lf).toContain('  excludeLinksFromLockfile: false\n  injectWorkspacePackages: true\n');
    expect(lf.replace('  injectWorkspacePackages: true\n', '')).toBe(LOCK);
    const crlf = withInjectWorkspacePackages(LOCK.replace(/\n/g, '\r\n'));
    expect(crlf).toContain('  excludeLinksFromLockfile: false\r\n  injectWorkspacePackages: true\r\n');
    expect(() => withInjectWorkspacePackages(lf)).toThrow();
    expect(() => withInjectWorkspacePackages(realLock)).not.toThrow();
  });
});

describe('package-desktop 이 잠금 파일대로 펼친다', () => {
  it('--legacy deploy 를 쓰지 않는다 (hoisted + legacy 는 잠금 파일을 읽지 않는다)', () => {
    expect(pack).not.toMatch(/'--legacy'/);
    expect(pack).toMatch(/'--config\.inject-workspace-packages=true'/);
  });

  it('펼친 뒤 가드를 돌리고, 잠금 파일은 deploy 가 끝나면 원래 바이트로 되돌린다', () => {
    expect(pack).toMatch(/findUnlockedPackages\(/);
    expect(pack).toMatch(/finally\s*\{[^}]*writeFileSync\(LOCKFILE, lockText\)/);
  });

  it('Ctrl+C 로 deploy 가 멈춰도 finally 가 돈다 (SIGINT 를 deploy 동안 붙잡음) — 남은 줄은 지우는 법을 알린다', () => {
    // Windows 에서 실험해 보니: 리스너가 없으면 Ctrl+C 에 부모가 바로 죽어(0xC000013A) finally 가 돌지 않았다
    const hold = pack.indexOf("process.on('SIGINT'");
    expect(hold).toBeGreaterThan(-1);
    expect(hold).toBeLessThan(pack.indexOf("'deploy', '--prod'"));
    expect(pack).toMatch(/finally\s*\{[^}]*writeFileSync\(LOCKFILE, lockText\);[^}]*process\.off\('SIGINT'/);
    expect(() => withInjectWorkspacePackages(withInjectWorkspacePackages(LOCK))).toThrow(/injectWorkspacePackages: true` 한 줄만 지우고/);
  });

  it('날짜 우회(minimum_release_age)로 풀지 않는다', () => {
    expect(pack).not.toMatch(/minimum[_-]release[_-]age/i);
  });
});
