import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** 계산대 프로그램이 허브를 띄울 때 설치본 버전(app.getVersion())을 넘긴다 — 안 넘기면 /api/health 가 프로그램 버전과 달라질 수 있다 */
describe('계산대가 허브에 프로그램 버전을 넘긴다', () => {
  it('startLiteHubServer 호출에 version: app.getVersion() 이 있다', () => {
    const main = fs.readFileSync(path.resolve(import.meta.dirname, '../src/main/index.ts'), 'utf8');
    const call = main.slice(main.indexOf('await startLiteHubServer({'));
    const args = call.slice(0, call.indexOf('});'));
    expect(args).toMatch(/\bversion:\s*app\.getVersion\(\)/);
  });
});
