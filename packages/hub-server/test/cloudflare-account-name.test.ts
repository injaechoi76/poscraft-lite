import { describe, expect, it } from 'vitest';
import { loginIdFromAccountName, planAccountSubdomain } from '../src/cloudflare-deploy.js';

// 주소 = 매장ID.계정ID.workers.dev — 계정 ID 는 로그인한 Cloudflare 계정 이름("<이메일>'s Account")에서 만든다
describe('account ID for the workers.dev address', () => {
  it('takes the e-mail name from the Cloudflare account name', () => {
    expect(loginIdFromAccountName("store-owner@example.com's Account")).toBe('store-owner');
    expect(loginIdFromAccountName("Kim.Store_01@naver.com's Account")).toBe('kim-store-01');
    expect(loginIdFromAccountName('My Company')).toBeNull();
    expect(loginIdFromAccountName("ab@x.com's Account")).toBeNull(); // 3자 미만
    expect(loginIdFromAccountName(`${'a'.repeat(40)}@x.com's Account`)).toBe('a'.repeat(30));
    expect(loginIdFromAccountName(null)).toBeNull();
  });

  const ours = (id: string) => ({ id, tags: ['poscraft-lite'] });
  const base = { accountName: "store-owner@example.com's Account", storeId: 'ktteok' };

  it('creates the account ID when the account has no workers.dev name (store ID if no account ID)', () => {
    expect(planAccountSubdomain({ ...base, currentSubdomain: null, scripts: [] })).toMatchObject({ subdomain: 'store-owner', action: 'create' });
    expect(planAccountSubdomain({ ...base, accountName: 'My Company', currentSubdomain: null, scripts: [] })).toMatchObject({ subdomain: 'ktteok', action: 'create' });
  });

  it('keeps an existing name when other Workers use it (their addresses would change)', () => {
    expect(planAccountSubdomain({ ...base, currentSubdomain: 'myname', scripts: [ours('ktteok'), { id: 'blog', tags: null }] })).toMatchObject({ subdomain: 'myname', action: 'keep' });
    expect(planAccountSubdomain({ ...base, currentSubdomain: 'blog', scripts: [{ id: 'blog', tags: [] }] })).toMatchObject({ action: 'keep' });
    // 같은 계정의 다른 매장 중계 주소도 지킨다
    expect(planAccountSubdomain({ ...base, currentSubdomain: 'myname', scripts: [{ id: 'store-b', tags: ['poscraft-lite', 'poscraft-store-hub-b'] }], storeTag: 'poscraft-store-hub-a' })).toMatchObject({ action: 'keep' });
    // 이미 계정 ID 면 그대로
    expect(planAccountSubdomain({ ...base, currentSubdomain: 'store-owner', scripts: [] })).toMatchObject({ action: 'keep' });
  });

  it('changes a leftover name to the account ID when the account has nothing else (Workers deleted, name stays)', () => {
    // 2026-11-30 실제: Worker 를 다 지웠는데 ktteok-semarang11 이름만 남아 매번 매장ID.ktteok-semarang11 이 됐다
    expect(planAccountSubdomain({ ...base, storeId: 'test', currentSubdomain: 'ktteok-semarang11', scripts: [] })).toMatchObject({ subdomain: 'store-owner', action: 'rename' });
    // 다시 눌렀을 때 지금 만들 매장 ID 의 Worker · 이 매장의 옛 Worker 만 있으면 마찬가지
    expect(
      planAccountSubdomain({
        ...base,
        storeId: 'test',
        currentSubdomain: 'ktteok-semarang11',
        scripts: [ours('test'), { id: 'old', tags: ['poscraft-lite', 'poscraft-store-hub-a'] }],
        storeTag: 'poscraft-store-hub-a',
      }),
    ).toMatchObject({ subdomain: 'store-owner', action: 'rename' });
  });

  it('fixes a name the old version made from the store ID (same as one of our relay Workers)', () => {
    expect(planAccountSubdomain({ ...base, currentSubdomain: 'ktteok-semarang11', scripts: [ours('ktteok-semarang11')] })).toMatchObject({
      subdomain: 'store-owner',
      currentSubdomain: 'ktteok-semarang11',
      action: 'rename',
    });
    // 계정 ID 를 못 만들면 그대로 둔다
    expect(planAccountSubdomain({ ...base, accountName: 'My Company', currentSubdomain: 'ktteok', scripts: [ours('ktteok')] })).toMatchObject({ action: 'keep' });
  });
});
