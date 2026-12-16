// 잠금 파일 가드 — 펼친 node_modules 의 외부 패키지가 pnpm-lock.yaml 에 적힌 이름@버전인지 확인한다.
// v0.1.11 포장 때 `pnpm deploy --legacy`(node-linker=hoisted)가 잠금 파일을 읽지 않고 그날 나온 fastq 1.20.4 를 골랐다(잠금 파일 1.20.3).
// tools/package-desktop.mjs 가 쓰고, 시험은 apps/pos/test/package-lockfile-guard.test.ts.
import fs from 'node:fs';
import path from 'node:path';

/** pnpm-lock.yaml(v9) 의 packages 절에 적힌 '이름@버전' 모음 */
export function lockedPackages(lockText) {
  const out = new Set();
  let inPackages = false;
  for (const line of lockText.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inPackages = line === 'packages:';
      continue;
    }
    const m = inPackages && /^ {2}(?:'([^']+)'|([^\s'][^\s]*)):\s*$/.exec(line);
    if (m) out.add(m[1] ?? m[2]);
  }
  return out;
}

/** node_modules 안(안쪽 node_modules 포함)의 패키지 { name, version, dir } */
export function installedPackages(nodeModulesDir) {
  const out = [];
  const visit = (nm) => {
    if (!fs.existsSync(nm)) return;
    for (const entry of fs.readdirSync(nm)) {
      if (entry.startsWith('.')) continue; // .bin · .pnpm(가상 저장소 기록) · .modules.yaml
      const dirs = entry.startsWith('@') ? fs.readdirSync(path.join(nm, entry)).map((n) => path.join(nm, entry, n)) : [path.join(nm, entry)];
      for (const dir of dirs) {
        const manifest = path.join(dir, 'package.json');
        if (!fs.existsSync(manifest)) continue;
        const { name, version } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        out.push({ name, version, dir });
        visit(path.join(dir, 'node_modules'));
      }
    }
  };
  visit(nodeModulesDir);
  return out;
}

/** 잠금 파일에 없는 외부 패키지 (작업공간 패키지 이름은 빼고 본다) */
export function findUnlockedPackages(nodeModulesDir, lockText, { workspace = [] } = {}) {
  const locked = lockedPackages(lockText);
  return installedPackages(nodeModulesDir)
    .filter((p) => !workspace.includes(p.name))
    .map((p) => ({ ...p, id: `${p.name}@${p.version}` }))
    .filter((p) => !locked.has(p.id));
}

/**
 * 잠금 파일 deploy 용: settings 에 `injectWorkspacePackages: true` 한 줄을 넣은 잠금 파일 글.
 * pnpm 10 의 잠금 파일 deploy 는 inject-workspace-packages=true 를 요구하고, 펼친 폴더의 frozen 설치가
 * 그 값을 잠금 파일 settings 와 대조한다(다르면 ERR_PNPM_LOCKFILE_CONFIG_MISMATCH). 패키지 목록은 바꾸지 않는다.
 */
export function withInjectWorkspacePackages(lockText) {
  if (/^ {2}injectWorkspacePackages:/m.test(lockText)) {
    throw new Error('pnpm-lock.yaml 에 injectWorkspacePackages 가 이미 있습니다 — 지난 포장이 중간에 멈춰 남은 줄이면 settings 의 `  injectWorkspacePackages: true` 한 줄만 지우고 다시 실행하세요');
  }
  const next = lockText.replace(/^(settings:\r?\n(?: {2}\S.*\r?\n)*? {2}excludeLinksFromLockfile: \S+)(\r?\n)/m, '$1$2  injectWorkspacePackages: true$2');
  if (next === lockText) throw new Error('pnpm-lock.yaml 의 settings 절을 찾지 못했습니다');
  return next;
}
