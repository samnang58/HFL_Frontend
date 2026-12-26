import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createCustomerPortalAuth,
    CUSTOMER_TOKEN_KEY,
} from '../src/services/customerPortalAuth.mjs';

const STAFF_KEY = 'hfl_auth_token';

function setup(handler) {
    const values = new Map([
        [STAFF_KEY, 'synthetic-staff-token'],
    ]);

    const calls = [];

    const storage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key),
    };

    const auth = createCustomerPortalAuth({
        apiUrl: '/api/v1',
        storage,
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            return handler(url, options);
        },
    });

    return { auth, storage, calls, values };
}

function response(data, status = 200) {
    return new Response(
        JSON.stringify({
            success: status >= 200 && status < 300,
            data,
        }),
        {
            status,
            headers: {
                'Content-Type': 'application/json',
            },
        }
    );
}

const customer = {
    id: 1,
    customer_id: 'SYNTHETIC-CUSTOMER',
    username: 'test-customer',
    full_name: 'Synthetic Customer',
};

test('login uses the customer endpoint without staff credentials', async () => {
    const { auth, storage, calls, values } = setup(() =>
        response({
            token: 'synthetic-customer-token',
            customer,
        })
    );

    const result = await auth.login(' test-customer ', 'test-only-password');

    assert.deepEqual(result, customer);
    assert.equal(calls[0].url, '/api/v1/customer/login');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers.Authorization, undefined);
    assert.equal(calls[0].options.credentials, 'omit');
    assert.deepEqual(JSON.parse(calls[0].options.body), {
        username: 'test-customer',
        password: 'test-only-password',
    });

    assert.equal(
        storage.getItem(CUSTOMER_TOKEN_KEY),
        'synthetic-customer-token'
    );

    assert.equal(storage.getItem(STAFF_KEY), 'synthetic-staff-token');
    assert.equal(values.size, 2);
    assert.ok(!JSON.stringify([...values]).includes('test-only-password'));
});

test('invalid login does not create a customer session', async () => {
    const { auth, storage } = setup(() => response(null, 401));

    await assert.rejects(
        auth.login('invalid', 'invalid'),
        error => error.status === 401
    );

    assert.equal(storage.getItem(CUSTOMER_TOKEN_KEY), null);
    assert.equal(storage.getItem(STAFF_KEY), 'synthetic-staff-token');
});

test('me uses the customer token instead of the staff token', async () => {
    const { auth, storage, calls } = setup(() => response(customer));

    storage.setItem(CUSTOMER_TOKEN_KEY, 'synthetic-customer-token');

    assert.deepEqual(await auth.me(), customer);
    assert.equal(calls[0].url, '/api/v1/customer/me');
    assert.equal(
        calls[0].options.headers.Authorization,
        'Bearer synthetic-customer-token'
    );
});

test('no customer token means no authenticated customer', async () => {
    const { auth, calls } = setup(() => {
        throw new Error('Unexpected network request');
    });

    assert.equal(await auth.me(), null);
    assert.equal(calls.length, 0);
});

for (const status of [401, 403]) {
    test(`customer ${status} clears only the customer token`, async () => {
        const { auth, storage } = setup(() => response(null, status));

        storage.setItem(CUSTOMER_TOKEN_KEY, 'expired-customer-token');

        await assert.rejects(
            auth.me(),
            error => error.status === status
        );

        assert.equal(storage.getItem(CUSTOMER_TOKEN_KEY), null);
        assert.equal(storage.getItem(STAFF_KEY), 'synthetic-staff-token');
    });
}

test('logout calls the customer API and preserves staff session', async () => {
    const { auth, storage, calls } = setup(() => response(null));

    storage.setItem(CUSTOMER_TOKEN_KEY, 'synthetic-customer-token');

    await auth.logout();

    assert.equal(calls[0].url, '/api/v1/customer/logout');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(
        calls[0].options.headers.Authorization,
        'Bearer synthetic-customer-token'
    );

    assert.equal(storage.getItem(CUSTOMER_TOKEN_KEY), null);
    assert.equal(storage.getItem(STAFF_KEY), 'synthetic-staff-token');
});

test('logout failure still clears local customer session', async () => {
    const { auth, storage } = setup(() => {
        throw new Error('Synthetic network failure');
    });

    storage.setItem(CUSTOMER_TOKEN_KEY, 'synthetic-customer-token');

    await assert.rejects(auth.logout(), /Synthetic network failure/);

    assert.equal(storage.getItem(CUSTOMER_TOKEN_KEY), null);
    assert.equal(storage.getItem(STAFF_KEY), 'synthetic-staff-token');
});

test('malformed login response cannot establish a session', async () => {
    const { auth, storage } = setup(() =>
        response({ token: 'synthetic-token', customer: null })
    );

    await assert.rejects(
        auth.login('test-customer', 'test-only-password'),
        /Invalid customer account response/
    );

    assert.equal(storage.getItem(CUSTOMER_TOKEN_KEY), null);
});

test('rate limiting does not create a session', async () => {
    const { auth, storage } = setup(() => response(null, 429));

    await assert.rejects(
        auth.login('test-customer', 'test-only-password'),
        error => error.status === 429
    );

    assert.equal(storage.getItem(CUSTOMER_TOKEN_KEY), null);
});

const LINK_CODE = '0123456789ABCDEF01234567';
const futureExpiry = () => new Date(Date.now() + 300000).toISOString();

test('Telegram linking requires a customer session, never a staff token', async () => {
    const { auth, calls } = setup(() => {
        throw new Error('Unexpected request');
    });
    await assert.rejects(auth.createTelegramLinkCode(), /Customer session is required/);
    assert.equal(calls.length, 0);
});

test('Telegram link code uses customer authentication and exposes only expected fields', async () => {
    const expiry = futureExpiry();
    const { auth, storage, calls, values } = setup(() =>
        response({ code: LINK_CODE, expires_at: expiry, unexpected: 'ignored' })
    );
    storage.setItem(CUSTOMER_TOKEN_KEY, 'synthetic-customer-token');
    assert.deepEqual(await auth.createTelegramLinkCode(), { code: LINK_CODE, expires_at: expiry });
    assert.equal(calls[0].url, '/api/v1/customer/telegram/link-code');
    assert.equal(calls[0].options.method, 'POST');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer synthetic-customer-token');
    assert.equal(calls[0].options.cache, 'no-store');
    assert.equal(calls[0].options.body, undefined);
    assert.ok(!JSON.stringify([...values]).includes(LINK_CODE));
    assert.equal(storage.getItem(STAFF_KEY), 'synthetic-staff-token');
});

test('Telegram code rejects malformed, expired, and non-string responses', async () => {
    const invalid = [
        { code: [LINK_CODE], expires_at: futureExpiry() },
        { code: LINK_CODE + '\n', expires_at: futureExpiry() },
        { code: LINK_CODE.toLowerCase(), expires_at: futureExpiry() },
        { code: LINK_CODE, expires_at: 'invalid' },
        { code: LINK_CODE, expires_at: new Date(Date.now() - 60000).toISOString() },
    ];
    for (const data of invalid) {
        const { auth, storage } = setup(() => response(data));
        storage.setItem(CUSTOMER_TOKEN_KEY, 'synthetic-customer-token');
        await assert.rejects(auth.createTelegramLinkCode(), /Invalid linking code or expired session/);
    }
});

test('Telegram code from a superseded customer session is rejected', async () => {
    let finish;
    const { auth, storage } = setup(() => new Promise(resolve => { finish = resolve; }));
    storage.setItem(CUSTOMER_TOKEN_KEY, 'first-synthetic-customer-token');
    const pending = auth.createTelegramLinkCode();
    storage.setItem(CUSTOMER_TOKEN_KEY, 'second-synthetic-customer-token');
    finish(response({ code: LINK_CODE, expires_at: futureExpiry() }));
    await assert.rejects(pending, /Invalid linking code or expired session/);
});

test('Telegram rate limit is reported without retrying', async () => {
    const { auth, storage, calls } = setup(() => response(null, 429));
    storage.setItem(CUSTOMER_TOKEN_KEY, 'synthetic-customer-token');
    await assert.rejects(auth.createTelegramLinkCode(), error => error.status === 429);
    assert.equal(calls.length, 1);
});
