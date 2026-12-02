// 매장주 Cloudflare 계정에 중계 Worker 를 자동으로 올린다 (REST API 만 사용 — wrangler 불필요).
// API 토큰은 호출하는 동안만 메모리에 있고 어디에도 저장하지 않는다.
import { LocalizedError, ltext, type ServerTextKey, type TextVars } from '@poscraft-lite/core';
import { RELAY_WORKER_MAIN_MODULE, RELAY_WORKER_SCRIPT } from './relay-worker-script.js';

export const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
/** 우리가 올린 Worker 임을 표시 — 매장주 계정의 다른 Worker 를 덮어쓰지 않기 위한 확인용 */
export const RELAY_WORKER_TAG = 'poscraft-lite';
/** workers.dev 서브도메인 한 칸: 소문자·숫자·하이픈, 3~30자, 하이픈으로 시작/끝 불가 */
export const STORE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/;

export interface CloudflareDeployInput {
  apiToken: string;
  /** Worker 이름 = 주소의 첫 칸 */
  workerName: string;
  relaySecret: string;
  /** 이 허브가 예전에 올린 Worker 이름 · 계정 (같은 이름이면 다시 올려도 되고, 이름이 바뀌면 같은 계정의 옛 것을 지운다) */
  previousWorkerName: string | null;
  previousAccountId?: string | null;
  /** 이 매장(허브) 표시 — Worker 태그로 붙여, 매장 ID 를 바꿔 다시 만들 때 이 매장의 옛 Worker 만 골라 지운다 */
  storeTag?: string | null;
  apiBase?: string;
}

export interface CloudflareDeployResult {
  accountId: string;
  accountSubdomain: string;
  workerName: string;
  /** 정리한 이 매장의 옛 Worker 이름 */
  removedWorkers: string[];
}

/** Cloudflare API 실패 (문구는 요청 언어로 번역된다) */
export class CloudflareApiError extends LocalizedError {
  constructor(
    key: ServerTextKey,
    vars: TextVars | undefined,
    readonly status: number,
  ) {
    super(key, vars);
    this.name = 'CloudflareApiError';
  }
}

interface CfEnvelope<T> {
  success: boolean;
  result: T;
  errors?: { code?: number; message?: string }[];
}

async function cf<T>(
  base: string,
  token: string,
  method: string,
  path: string,
  body?: FormData | Record<string, unknown>,
): Promise<{ ok: boolean; status: number; result: T | null; errorText: string }> {
  const isForm = body instanceof FormData;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body && !isForm ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  let envelope: CfEnvelope<T> | null = null;
  try {
    envelope = (await res.json()) as CfEnvelope<T>;
  } catch {
    envelope = null;
  }
  const errorText = (envelope?.errors ?? []).map((e) => `${e.message ?? ''}${e.code ? ` (${e.code})` : ''}`).join('; ');
  // 204(본문 없음)는 성공이다 — workers.dev 계정 이름 지우기가 이렇게 답한다 (2026-11-30 실제 계정에서 확인)
  return { ok: res.status === 204 || (res.ok && envelope?.success === true), status: res.status, result: envelope?.result ?? null, errorText };
}

function fail(step: ServerTextKey, r: { status: number; errorText: string }): never {
  const authProblem = r.status === 401 || r.status === 403;
  throw new CloudflareApiError(
    authProblem ? 'cf.failedAuth' : 'cf.failed',
    { step: ltext(step), status: r.status, detail: r.errorText ? `: ${r.errorText}` : '' },
    r.status,
  );
}

export async function deployRelayWorker(input: CloudflareDeployInput): Promise<CloudflareDeployResult> {
  const base = input.apiBase ?? CLOUDFLARE_API_BASE;
  const call = <T>(method: string, path: string, body?: FormData | Record<string, unknown>) =>
    cf<T>(base, input.apiToken, method, path, body);

  // 1) 토큰이 볼 수 있는 계정
  const accounts = await call<{ id: string; name: string }[]>('GET', '/accounts');
  if (!accounts.ok) fail('cf.step.accounts', accounts);
  const account = accounts.result?.[0];
  if (!account) {
    throw new CloudflareApiError('cf.noAccount', undefined, 400);
  }
  const accountPath = `/accounts/${account.id}`;

  // 2) 계정의 Worker 목록 · workers.dev 이름 → 쓸 이름 정하기 (계정 ID 자동)
  const scripts = await call<{ id: string; tags?: string[] | null }[]>('GET', `${accountPath}/workers/scripts`);
  if (!scripts.ok) fail('cf.step.listWorkers', scripts);
  const sub = await call<{ subdomain: string }>('GET', `${accountPath}/workers/subdomain`);
  const plan = planAccountSubdomain({
    accountName: account.name,
    currentSubdomain: sub.ok ? (sub.result?.subdomain ?? null) : null,
    scripts: scripts.result ?? [],
    storeId: input.workerName,
    storeTag: input.storeTag,
    previousWorkerName: input.previousAccountId === account.id ? input.previousWorkerName : null,
  });
  let accountSubdomain = plan.subdomain;
  if (plan.action === 'rename') {
    // 계정 이름을 계정 ID 로 맞춘다. Cloudflare 는 있는 이름을 덮어쓰지 않으므로(409 · 10036 "already has an associated subdomain")
    // 지우고 새로 만든다. 새 이름을 못 만들면(이미 남이 쓰는 이름 등) 예전 이름을 되살리고 알린다 — 조용히 넘어가지 않는다
    const removed = await call<unknown>('DELETE', `${accountPath}/workers/subdomain`);
    if (!removed.ok) fail('cf.step.subdomainRename', removed);
    const renamed = await call<{ subdomain: string }>('PUT', `${accountPath}/workers/subdomain`, { subdomain: plan.subdomain });
    if (!renamed.ok) {
      await call<unknown>('PUT', `${accountPath}/workers/subdomain`, { subdomain: plan.currentSubdomain });
      fail('cf.step.subdomainRename', renamed);
    }
    accountSubdomain = renamed.result?.subdomain ?? plan.subdomain;
  } else if (plan.action === 'create') {
    // 계정 ID 를 먼저, 이미 남이 쓰는 이름이면 매장 ID 로
    let created = await call<{ subdomain: string }>('PUT', `${accountPath}/workers/subdomain`, { subdomain: plan.subdomain });
    if (!created.ok && plan.subdomain !== input.workerName) {
      created = await call<{ subdomain: string }>('PUT', `${accountPath}/workers/subdomain`, { subdomain: input.workerName });
      accountSubdomain = input.workerName;
    }
    if (!created.ok) fail('cf.step.subdomain', created);
    accountSubdomain = created.result?.subdomain ?? accountSubdomain;
  }

  // 3) 같은 이름의 Worker 가 이미 있고 우리가 올린 것이 아니면 덮어쓰지 않는다
  const existing = (scripts.result ?? []).find((s) => s.id === input.workerName);
  if (existing && input.previousWorkerName !== input.workerName && !(existing.tags ?? []).includes(RELAY_WORKER_TAG)) {
    throw new CloudflareApiError('cf.workerExists', { name: input.workerName }, 409);
  }

  // 4) 스크립트 업로드 (Durable Object + 허브 연결 비밀)
  const upload = async (withMigration: boolean) => {
    const metadata = {
      main_module: RELAY_WORKER_MAIN_MODULE,
      compatibility_date: '2026-06-01',
      tags: [RELAY_WORKER_TAG, ...(input.storeTag ? [input.storeTag] : [])],
      bindings: [
        { type: 'durable_object_namespace', name: 'RELAY', class_name: 'HubRelay' },
        { type: 'secret_text', name: 'RELAY_SECRET', text: input.relaySecret },
      ],
      // 무료 플랜은 SQLite 기반 Durable Object 만 쓸 수 있다
      ...(withMigration ? { migrations: { new_tag: 'v1', new_sqlite_classes: ['HubRelay'] } } : {}),
    };
    const form = new FormData();
    form.set('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.set(
      RELAY_WORKER_MAIN_MODULE,
      new Blob([RELAY_WORKER_SCRIPT], { type: 'application/javascript+module' }),
      RELAY_WORKER_MAIN_MODULE,
    );
    return call<unknown>('PUT', `${accountPath}/workers/scripts/${input.workerName}`, form);
  };
  let uploaded = await upload(!existing);
  if (!uploaded.ok && /migration/i.test(uploaded.errorText)) {
    // 이미 올라가 있던 Worker(마이그레이션 적용됨) 또는 그 반대 — 반대 설정으로 한 번 더
    uploaded = await upload(Boolean(existing));
  }
  if (!uploaded.ok) fail('cf.step.upload', uploaded);

  // 5) workers.dev 주소로 공개
  const enabled = await call<unknown>('POST', `${accountPath}/workers/scripts/${input.workerName}/subdomain`, {
    enabled: true,
    previews_enabled: false,
  });
  if (!enabled.ok) fail('cf.step.enable', enabled);

  // 6) 이 매장이 예전에 올린 중계 Worker 정리 (매장 ID 를 바꿔 다시 만든 경우).
  //    지우는 것: 이 매장 표시(storeTag)가 붙은 것 + 직전에 쓰던 Worker(같은 계정 · POSCraft 표시). 같은 계정의 다른 매장 주소는 건드리지 않는다.
  //    실패해도 새 주소는 이미 동작하므로 무시한다.
  const stale = (scripts.result ?? []).filter(
    (s) =>
      s.id !== input.workerName &&
      (s.tags ?? []).includes(RELAY_WORKER_TAG) &&
      ((input.storeTag && (s.tags ?? []).includes(input.storeTag)) ||
        (s.id === input.previousWorkerName && input.previousAccountId === account.id)),
  );
  const removed: string[] = [];
  for (const s of stale) {
    const del = await call<unknown>('DELETE', `${accountPath}/workers/scripts/${encodeURIComponent(s.id)}?force=true`);
    if (del.ok) removed.push(s.id);
  }

  return { accountId: account.id, accountSubdomain, workerName: input.workerName, removedWorkers: removed };
}

/** "store-owner@example.com's Account" → "store-owner" (Cloudflare 가 처음 workers.dev 이름을 정해 주는 방식과 같다). 못 만들면 null */
export function loginIdFromAccountName(name: string | undefined | null): string | null {
  const local = /^\s*([^@\s]+)@/.exec(name ?? '')?.[1];
  if (!local) return null;
  const id = local
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/g, '');
  return STORE_ID_PATTERN.test(id) ? id : null;
}

/**
 * 주소 둘째 칸(계정 workers.dev 이름) 정하기 — 주소는 매장ID.계정ID.workers.dev 를 목표로 한다:
 *  - 이름이 없으면 계정 ID(없으면 매장 ID)로 만든다
 *  - 이름이 계정 ID 와 다르면, 계정에 이 매장 것 말고 다른 Worker 가 없을 때 계정 ID 로 바꾼다.
 *    Cloudflare 에는 이 이름을 지우는 기능이 없어서, Worker 를 다 지워도 예전 이름이 남는다(2026-11-30 실제 계정에서 확인).
 *    다른 Worker(블로그 · 다른 매장 주소 등)가 있으면 그 주소까지 바뀌므로 그대로 둔다.
 *  - 예전 프로그램이 매장 ID 로 잘못 만든 이름(이 계정의 POSCraft Worker 이름과 같음)도 계정 ID 로 바꾼다
 * 매장주가 [로그인] · [주소 만들기]를 누를 때만 불린다 — 설치만 했을 때는 Cloudflare 에 아무것도 만들지 않는다.
 */
export function planAccountSubdomain(input: {
  accountName: string | undefined | null;
  currentSubdomain: string | null;
  scripts: { id: string; tags?: string[] | null }[];
  storeId: string;
  /** 이 매장 것으로 보는 Worker: 이 매장 표시(태그) · 직전에 쓰던 이름 */
  storeTag?: string | null;
  previousWorkerName?: string | null;
}): { subdomain: string; currentSubdomain: string | null; loginId: string | null; action: 'keep' | 'create' | 'rename' } {
  const loginId = loginIdFromAccountName(input.accountName);
  const current = input.currentSubdomain;
  if (!current) return { subdomain: loginId ?? input.storeId, currentSubdomain: null, loginId, action: 'create' };
  if (!loginId || loginId === current) return { subdomain: current, currentSubdomain: current, loginId, action: 'keep' };
  const ours = (s: { tags?: string[] | null }) => (s.tags ?? []).includes(RELAY_WORKER_TAG);
  const thisStore = (s: { id: string; tags?: string[] | null }) =>
    s.id === input.storeId || (ours(s) && ((input.storeTag && (s.tags ?? []).includes(input.storeTag)) || s.id === input.previousWorkerName));
  const madeByOldVersion = input.scripts.some((s) => s.id === current && ours(s));
  if (madeByOldVersion || input.scripts.every(thisStore)) return { subdomain: loginId, currentSubdomain: current, loginId, action: 'rename' };
  return { subdomain: current, currentSubdomain: current, loginId, action: 'keep' };
}

/** 토큰 방법: 붙여 넣은 토큰의 계정을 읽어 "생성될 주소"의 계정 ID 를 미리 알려 준다 (바꾸지 않고 읽기만) */
export async function inspectRelayAccount(apiToken: string, storeId: string, apiBase?: string, storeTag?: string | null): Promise<{ accountSubdomain: string; action: 'keep' | 'create' | 'rename' }> {
  const base = apiBase ?? CLOUDFLARE_API_BASE;
  const accounts = await cf<{ id: string; name: string }[]>(base, apiToken, 'GET', '/accounts');
  if (!accounts.ok) fail('cf.step.accounts', accounts);
  const account = accounts.result?.[0];
  if (!account) throw new CloudflareApiError('cf.noAccount', undefined, 400);
  const scripts = await cf<{ id: string; tags?: string[] | null }[]>(base, apiToken, 'GET', `/accounts/${account.id}/workers/scripts`);
  if (!scripts.ok) fail('cf.step.listWorkers', scripts);
  const sub = await cf<{ subdomain: string }>(base, apiToken, 'GET', `/accounts/${account.id}/workers/subdomain`);
  const plan = planAccountSubdomain({
    accountName: account.name,
    currentSubdomain: sub.ok ? (sub.result?.subdomain ?? null) : null,
    scripts: scripts.result ?? [],
    storeId,
    storeTag,
  });
  return { accountSubdomain: plan.subdomain, action: plan.action };
}

/** 매장주가 권한이 미리 채워진 토큰 생성 화면을 열 수 있는 주소 (workers.dev 주소 만들기에 필요한 Workers 스크립트 편집 권한만) */
export function buildApiTokenTemplateUrl(): string {
  const permissions = JSON.stringify([{ key: 'workers_scripts', type: 'edit' }]);
  return `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(permissions)}&name=${encodeURIComponent('POSCraft Lite')}&accountId=*`;
}
