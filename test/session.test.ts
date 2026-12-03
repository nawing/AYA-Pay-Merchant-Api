import {afterEach, describe, expect, setSystemTime, test} from 'bun:test';
import {AYAPayMerchantApi, sessionIdFor, type SharedRedis} from '../dist/esm/index.js';

const memoryRedis = (): SharedRedis & {store: Map<string, string>} => {
  const store = new Map<string, string>();
  return {
    store,
    get: async key => store.get(key) ?? null,
    set: async (key, value, ...args) => {
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    },
    del: async key => store.delete(key)
  };
};

/**
 * Fake AYA: every login issues a new API token and, like AYA, ends the previous session.
 * `kickAfterLogin` simulates another, non-sharing client logging in right after ours.
 */
const fakeAya = (options: {kickAfterLogins?: number} = {}) => {
  let loginCount = 0;
  let liveToken = '';
  let kicksLeft = options.kickAfterLogins ?? 0;
  const calls: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), {status: 200});

  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/token')) {
      calls.push('token');
      return json({access_token: 'key-token', expires_in: 3600});
    }
    if (path.endsWith('/merchant/login')) {
      calls.push('login');
      liveToken = `api-${++loginCount}`;
      if (kicksLeft-- > 0) {
        const ours = liveToken;
        liveToken = `someone-else-${loginCount}`;
        return json({token: {token: ours, expiredAt: new Date(Date.now() + 600_000).toISOString()}});
      }
      return json({token: {token: liveToken, expiredAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString()}});
    }
    calls.push('requestQR');
    const auth = (init.headers as Record<string, string>).Authorization;
    if (auth !== `Bearer ${liveToken}`) {
      return json({err: 8013, message: 'Your session has expired, please login again.'});
    }
    return json({err: 200, message: 'Success', data: {qrdata: 'QR', referenceNumber: 'REF'}});
  }) as typeof fetch;

  return {calls, setLive: (token: string) => (liveToken = token)};
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const client = (redis?: SharedRedis, overrides: Partial<{baseUrl: string; prefixUrl: string; phone: string}> = {}) =>
  AYAPayMerchantApi({
    baseUrl: overrides.baseUrl ?? 'https://aya.example',
    prefixUrl: overrides.prefixUrl ?? 'merchant',
    consumerKey: 'ck',
    consumerSecret: 'cs',
    decryptionKey: '0123456789abcdef0123456789abcdef',
    phone: overrides.phone ?? '09123456789',
    password: 'pw',
    redis
  });

const qr = {externalTransactionId: 'O1', currency: 'MMK', amount: 1000, externalAdditionalData: '', serviceCode: 'x', MMQR: true, timelimit: 15};

describe('shared session name', () => {
  test('is the same for one AYA account however its settings are written', () => {
    const id = sessionIdFor('ck', '09123456789');
    expect(sessionIdFor('ck', '959123456789')).toBe(id);
    expect(sessionIdFor('ck', '+95 9 123 456 789')).toBe(id);
    expect(sessionIdFor(' ck ', '09123456789')).toBe(id);
  });

  test('differs for another account', () => {
    expect(sessionIdFor('ck', '09123456780')).not.toBe(sessionIdFor('ck', '09123456789'));
    expect(sessionIdFor('other', '09123456789')).not.toBe(sessionIdFor('ck', '09123456789'));
  });

  test('two services with differently written URLs and phone share one login', async () => {
    const aya = fakeAya();
    const redis = memoryRedis();
    await client(redis, {baseUrl: 'https://aya.example'}).requestQR(qr);
    await client(redis, {phone: '959123456789'}).requestQR(qr);
    expect(aya.calls.filter(c => c === 'login')).toHaveLength(1);
  });
});

describe('session expired (8013)', () => {
  test('a stale shared session is not reused forever: the client logs in itself and succeeds', async () => {
    const aya = fakeAya();
    const redis = memoryRedis();
    const api = client(redis);
    await api.requestQR(qr); // login #1, published to Redis

    // Session killed elsewhere; Redis still holds the dead token under a different value
    aya.setLive('nobody');
    const [key] = [...redis.store.keys()].filter(k => k.includes(':session:'));
    const shared = JSON.parse(redis.store.get(key)!);
    redis.store.set(key, JSON.stringify({...shared, apiToken: 'stale-from-redis'}));

    const res = await api.requestQR(qr);
    expect(res.err).toBe(200);
  });

  test('another client logging in right after our re-login: the third round still succeeds', async () => {
    fakeAya({kickAfterLogins: 2});
    const res = await client(memoryRedis()).requestQR(qr);
    expect(res.err).toBe(200);
  });
});

describe('token reuse (no needless /token or login)', () => {
  afterEach(() => setSystemTime());
  const count = (calls: string[], name: string) => calls.filter(c => c === name).length;

  test('many calls, including concurrent ones, use one /token and one login', async () => {
    const aya = fakeAya();
    const api = client();
    await Promise.all([api.requestQR(qr), api.requestQR(qr), api.requestQR(qr)]);
    for (let i = 0; i < 5; i++) await api.requestQR(qr);
    expect(count(aya.calls, 'token')).toBe(1);
    expect(count(aya.calls, 'login')).toBe(1);
  });

  test('still cached 30 minutes later', async () => {
    const aya = fakeAya();
    const api = client();
    await api.requestQR(qr);
    setSystemTime(new Date(Date.now() + 30 * 60_000));
    await api.requestQR(qr);
    expect(count(aya.calls, 'token')).toBe(1);
    expect(count(aya.calls, 'login')).toBe(1);
  });

  test('after the key token expires (1h) only /token is called again, not login', async () => {
    const aya = fakeAya();
    const api = client();
    await api.requestQR(qr);
    setSystemTime(new Date(Date.now() + 61 * 60_000));
    const res = await api.requestQR(qr);
    expect(res.err).toBe(200);
    expect(count(aya.calls, 'token')).toBe(2);
    expect(count(aya.calls, 'login')).toBe(1);
  });

  test('a second service sharing Redis after the key token expired does not log in again', async () => {
    const aya = fakeAya();
    const redis = memoryRedis();
    await client(redis).requestQR(qr);
    setSystemTime(new Date(Date.now() + 61 * 60_000));
    await client(redis).requestQR(qr);
    await client(redis).requestQR(qr);
    expect(count(aya.calls, 'token')).toBe(2);
    expect(count(aya.calls, 'login')).toBe(1);
  });
});
