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
  /** 이전 이름·계정. 복제 가능하므로 기존 Worker 덮어쓰기나 삭제의 근거로 쓰지 않는다 */
  previousWorkerName: string | null;
  previousAccountId?: string | null;
  /** 배포별 독립 표시. 기존 Worker 의 소유권 증명으로 쓰지 않는다 */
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
  const account = accounts.result?.length === 1 ? accounts.result[0] : undefined;
  if (!account) {
    throw new CloudflareApiError('cf.noAccount', undefined, 400);
  }
  const accountPath = `/accounts/${account.id}`;

  // 2) 계정의 Worker 목록 · workers.dev 이름 → 쓸 이름 정하기 (계정 ID 자동)
  const scripts = await call<{ id: string; tags?: string[] | null }[]>('GET', `${accountPath}/workers/scripts`);
  if (!scripts.ok) fail('cf.step.listWorkers', scripts);
  const sub = await call<{ subdomain: string }>('GET', `${accountPath}/workers/subdomain`);
  if (!sub.ok && sub.status !== 404) fail('cf.step.subdomain', sub);
  const plan = planAccountSubdomain({
    accountName: account.name,
    currentSubdomain: sub.ok ? (sub.result?.subdomain ?? null) : null,
    scripts: scripts.result ?? [],
    storeId: input.workerName,
    storeTag: input.storeTag,
    previousWorkerName: input.previousAccountId === account.id ? input.previousWorkerName : null,
  });
  // 3) 같은 이름은 이전 설정이나 태그에 관계없이 덮어쓰지 않는다
  const existing = (scripts.result ?? []).find((s) => s.id === input.workerName);
  if (existing) {
    throw new CloudflareApiError('cf.workerExists', { name: input.workerName }, 409);
  }

  // 목록이 페이지로 나뉘거나 오래된 경우에도 대상 이름의 부재를 개별 조회로 확인한다.
  const target = await call<unknown>('GET', `${accountPath}/workers/scripts/${input.workerName}/settings`);
  if (target.ok) throw new CloudflareApiError('cf.workerExists', { name: input.workerName }, 409);
  if (target.status !== 404 || !/\(10007\)|\(10090\)/.test(target.errorText)) fail('cf.step.listWorkers', target);
  let accountSubdomain = plan.subdomain;
  if (plan.action === 'create') {
    // 계정 ID 를 먼저, 이미 남이 쓰는 이름이면 매장 ID 로
    let created = await call<{ subdomain: string }>('PUT', `${accountPath}/workers/subdomain`, { subdomain: plan.subdomain });
    if (!created.ok && plan.subdomain !== input.workerName) {
      created = await call<{ subdomain: string }>('PUT', `${accountPath}/workers/subdomain`, { subdomain: input.workerName });
      accountSubdomain = input.workerName;
    }
    if (!created.ok) fail('cf.step.subdomain', created);
    accountSubdomain = created.result?.subdomain ?? accountSubdomain;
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
  const uploaded = await upload(true);
  if (!uploaded.ok) fail('cf.step.upload', uploaded);

  // 5) workers.dev 주소로 공개
  const enabled = await call<unknown>('POST', `${accountPath}/workers/scripts/${input.workerName}/subdomain`, {
    enabled: true,
    previews_enabled: false,
  });
  if (!enabled.ok) fail('cf.step.enable', enabled);

  // 복제된 DB 의 이전 이름·허브 지문은 소유 증명이 아니다. 기존 Worker 는 자동 삭제하지 않는다.
  return { accountId: account.id, accountSubdomain, workerName: input.workerName, removedWorkers: [] };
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

/** 기존 계정 하위 도메인은 항상 보존하고, 없는 계정에서만 새 이름을 제안한다. */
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
  return { subdomain: current, currentSubdomain: current, loginId, action: 'keep' };
}

/** 토큰 방법: 붙여 넣은 토큰의 계정을 읽어 "생성될 주소"의 계정 ID 를 미리 알려 준다 (바꾸지 않고 읽기만) */
export async function inspectRelayAccount(apiToken: string, storeId: string, apiBase?: string, storeTag?: string | null): Promise<{ accountSubdomain: string; action: 'keep' | 'create' | 'rename' }> {
  const base = apiBase ?? CLOUDFLARE_API_BASE;
  const accounts = await cf<{ id: string; name: string }[]>(base, apiToken, 'GET', '/accounts');
  if (!accounts.ok) fail('cf.step.accounts', accounts);
  const account = accounts.result?.length === 1 ? accounts.result[0] : undefined;
  if (!account) throw new CloudflareApiError('cf.noAccount', undefined, 400);
  const scripts = await cf<{ id: string; tags?: string[] | null }[]>(base, apiToken, 'GET', `/accounts/${account.id}/workers/scripts`);
  if (!scripts.ok) fail('cf.step.listWorkers', scripts);
  const sub = await cf<{ subdomain: string }>(base, apiToken, 'GET', `/accounts/${account.id}/workers/subdomain`);
  if (!sub.ok && sub.status !== 404) fail('cf.step.subdomain', sub);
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
