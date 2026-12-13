import { beforeEach, expect, it, vi } from 'vitest';
import { LITE_NETWORK_DEFAULTS } from '@poscraft-lite/core';

const memory = new Map<string, string>();
const native = { credentialSuspend: vi.fn(async () => {}), credentialClear: vi.fn(async () => {}), credentialLogin: vi.fn() };
const flags = vi.hoisted(() => ({ play: false }));
vi.mock('../../../tools/android/owner/flavor', () => ({ get PLAY() { return flags.play; }, displayHub: (s: string) => s }));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  flags.play = false;
  memory.clear();
  memory.set('poscraft_lite_owner_session', 'test-session');
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) };
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('location', { protocol: 'http:', hostname: 'localhost', origin: 'http://localhost', search: '', pathname: '/' });
  vi.stubGlobal('window', { localStorage: storage, location, Capacitor: { Plugins: { PosCraftOwner: native } } });
  vi.stubGlobal('fetch', vi.fn());
});

it('revokes the captured Play LAN token after delayed hub verification', async () => {
  flags.play = true;
  let done!: (value: Response) => void;
  vi.mocked(fetch).mockImplementation((url) => {
    if (String(url).endsWith('/api/discover')) return new Promise(resolve => { done = resolve; });
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
  const { ownerApi } = await import('./api');
  const pending = ownerApi.logout();
  expect(memory.has('poscraft_lite_owner_session')).toBe(false);
  memory.set(LITE_NETWORK_DEFAULTS.PINNED_HUB_STORAGE_KEY, JSON.stringify({
    fixedHubUrl: ownerApi.getHubUrl(), hubUid: 'test-hub', storeCode: 'TEST',
    macAddresses: [], mdnsHostname: 'poscraft-main.local',
  }));
  done(new Response(JSON.stringify({
    magic: LITE_NETWORK_DEFAULTS.DISCOVERY_MAGIC, country: 'KR', version: '0.1.5', storeName: 'Test', storeCode: 'TEST',
    mainPosUrl: ownerApi.getHubUrl(), adminUrl: null, kdsRolesAvailable: [], timestamp: new Date().toISOString(),
    hubUid: 'test-hub', role: 'ALL_IN_ONE', hubUrl: ownerApi.getHubUrl(), port: 4110,
  })));
  await pending;
  expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/api/auth/logout') &&
    (init?.headers as Record<string, string>)?.authorization === 'Bearer test-session')).toBe(true);
});

it('clears the local session before an offline logout completes', async () => {
  let done!: (value: Response) => void;
  vi.mocked(fetch).mockImplementation(() => new Promise(resolve => { done = resolve; }));
  const { ownerApi } = await import('./api');
  const pending = ownerApi.logout();
  expect(memory.has('poscraft_lite_owner_session')).toBe(false);
  expect(native.credentialSuspend).toHaveBeenCalledOnce();
  done(new Response('{}', { status: 200 }));
  await pending;
});

it('ignores old biometric user records and records from a different site', async () => {
  const { ownerApi } = await import('./api');
  memory.set('poscraft_lite_owner_bio_user', JSON.stringify({ name: 'old record' }));
  expect(ownerApi.getSavedBiometricUser()).toBeNull();
  memory.set('poscraft_lite_owner_bio_user', JSON.stringify({ site: 'https://other.invalid', account: 'test', user: { name: 'test' } }));
  expect(ownerApi.getSavedBiometricUser()).toBeNull();
  await expect(ownerApi.loginBiometric('Test')).rejects.toThrow('PASSWORD_LOGIN_REQUIRED');
  expect(native.credentialLogin).not.toHaveBeenCalled();
});
