import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSqliteD1Adapter } from '../scripts/sqlite-d1-adapter.mjs';
import { onRequest } from '../functions/api/messages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = path.resolve(__dirname, '../migrations/0001_init.sql');

function createTestEnv(overrides = {}) {
  const db = createSqliteD1Adapter(':memory:', MIGRATION_PATH);
  return {
    db,
    env: {
      DB: db,
      RATE_LIMIT_SALT: 'test-salt-value-123456',
      ...overrides,
    },
  };
}

function makeRequest(url, options = {}) {
  return new Request(url, options);
}

function postJson(body, headers = {}) {
  return makeRequest('https://steve.example/api/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.10',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('GET returns newest 50 chronologically, supports ?after cursor + 204, validates after, omits ip_hash', async () => {
  const { db, env } = createTestEnv();
  try {
    // Seed 55 messages directly
    for (let i = 1; i <= 55; i++) {
      await db
        .prepare('INSERT INTO messages (username, body, ip_hash, created_at) VALUES (?, ?, ?, ?)')
        .bind(`user_${i}`, `msg ${i}`, `hash_${i}`, 1700000000000 + i * 1000)
        .run();
    }

    const resInit = await onRequest({
      request: makeRequest('https://steve.example/api/messages'),
      env,
    });
    assert.equal(resInit.status, 200);
    assert.equal(resInit.headers.get('Cache-Control'), 'no-store');
    const initJson = await resInit.json();
    assert.equal(initJson.messages.length, 50);
    assert.equal(initJson.messages[0].id, 6);
    assert.equal(initJson.messages[49].id, 55);
    assert.equal('ip_hash' in initJson.messages[0], false);

    // Incremental ?after=53 -> returns 54, 55
    const resAfter = await onRequest({
      request: makeRequest('https://steve.example/api/messages?after=53'),
      env,
    });
    assert.equal(resAfter.status, 200);
    const afterJson = await resAfter.json();
    assert.deepEqual(
      afterJson.messages.map((m) => m.id),
      [54, 55],
    );

    // Incremental ?after=55 -> 204 No Content
    const resEmpty = await onRequest({
      request: makeRequest('https://steve.example/api/messages?after=55'),
      env,
    });
    assert.equal(resEmpty.status, 204);
    assert.equal(resEmpty.headers.get('Cache-Control'), 'no-store');

    // Invalid ?after -> 400
    for (const bad of ['-1', 'abc', '1.5', '']) {
      const resBad = await onRequest({
        request: makeRequest(`https://steve.example/api/messages?after=${encodeURIComponent(bad)}`),
        env,
      });
      assert.equal(resBad.status, 400, `Expected 400 for after=${JSON.stringify(bad)}`);
    }
  } finally {
    db.close();
  }
});

test('POST validates content-type, payload size, JSON, moderation, method, and preserves original text', async () => {
  const { db, env } = createTestEnv();
  try {
    // 405 on unsupported method
    const resPut = await onRequest({
      request: makeRequest('https://steve.example/api/messages', { method: 'PUT' }),
      env,
    });
    assert.equal(resPut.status, 405);
    assert.equal(resPut.headers.get('Allow'), 'GET, POST');

    // 415 on non-JSON
    const res415 = await onRequest({
      request: makeRequest('https://steve.example/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'CF-Connecting-IP': '203.0.113.10' },
        body: '{"username":"Steve","body":"hi"}',
      }),
      env,
    });
    assert.equal(res415.status, 415);

    // 413 on > 2KB body
    const bigBody = JSON.stringify({ username: 'Steve', body: 'x'.repeat(2500) });
    const res413 = await onRequest({
      request: postJson(bigBody),
      env,
    });
    assert.equal(res413.status, 413);

    // 400 on malformed JSON
    const resBadJson = await onRequest({
      request: postJson('{not valid json'),
      env,
    });
    assert.equal(resBadJson.status, 400);

    // 400 on link
    const resLink = await onRequest({
      request: postJson({ username: 'Steve', body: 'check example.com' }),
      env,
    });
    assert.equal(resLink.status, 400);
    const linkJson = await resLink.json();
    assert.equal(linkJson.code, 'LINK_BLOCKED');

    // 201 on valid POST preserving original normalized text
    const resOk = await onRequest({
      request: postJson({ username: '  Night_Runner  ', body: '  Justice   For Steve !  ' }),
      env,
    });
    assert.equal(resOk.status, 201);
    const okJson = await resOk.json();
    assert.equal(okJson.message.username, 'Night_Runner');
    assert.equal(okJson.message.body, 'Justice For Steve !');
    assert.equal('ip_hash' in okJson.message, false);
    assert.equal(typeof okJson.message.created_at, 'number');
  } finally {
    db.close();
  }
});

test('Atomic rate limiting: 10 concurrent POSTs from one IP yield exactly 1x 201 and 9x 429', async () => {
  const { db, env } = createTestEnv();
  try {
    const requests = Array.from({ length: 10 }, (_, i) =>
      onRequest({
        request: postJson({ username: 'V_77', body: `Justice for Steve #${i}` }),
        env,
      }),
    );
    const responses = await Promise.all(requests);
    const statuses = responses.map((r) => r.status);
    const count201 = statuses.filter((s) => s === 201).length;
    const count429 = statuses.filter((s) => s === 429).length;

    assert.equal(count201, 1);
    assert.equal(count429, 9);

    const first429 = responses.find((r) => r.status === 429);
    const retryAfter = Number(first429.headers.get('Retry-After'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1);
  } finally {
    db.close();
  }
});

test('Rate limiting enforces 30s duplicate guard, 8/60s rolling window, IPv6 /64 grouping, and ignores XFF in prod', async () => {
  const { db, env } = createTestEnv();
  try {
    // 1. Spoofed X-Forwarded-For ignored in production (same CF-Connecting-IP)
    const r1 = await onRequest({
      request: postJson(
        { username: 'Netrunner', body: 'Message one' },
        { 'CF-Connecting-IP': '198.51.100.5', 'X-Forwarded-For': '1.1.1.1' },
      ),
      env,
    });
    assert.equal(r1.status, 201);

    const r2 = await onRequest({
      request: postJson(
        { username: 'Netrunner', body: 'Message two' },
        { 'CF-Connecting-IP': '198.51.100.5', 'X-Forwarded-For': '2.2.2.2' },
      ),
      env,
    });
    assert.equal(r2.status, 429);

    // 2. IPv6 /64 grouping: two addresses in same /64 share rate limit
    const v6a = await onRequest({
      request: postJson(
        { username: 'V6User', body: 'Hello from v6 a' },
        { 'CF-Connecting-IP': '2001:db8:85a3:1::1' },
      ),
      env,
    });
    assert.equal(v6a.status, 201);

    const v6b = await onRequest({
      request: postJson(
        { username: 'V6User', body: 'Hello from v6 b' },
        { 'CF-Connecting-IP': '2001:0db8:85a3:0001::ffff' },
      ),
      env,
    });
    assert.equal(v6b.status, 429);

    // 3. 30s duplicate guard (simulate 5s elapsed by backdating previous message)
    const now = Date.now();
    await db
      .prepare('UPDATE messages SET created_at = ? WHERE body = ?')
      .bind(now - 5000, 'Message one')
      .run();

    const rDup = await onRequest({
      request: postJson(
        { username: 'Netrunner', body: 'Message one' },
        { 'CF-Connecting-IP': '198.51.100.5' },
      ),
      env,
    });
    assert.equal(rDup.status, 429);

    // 4. 8 messages per 60s rolling window
    // Seed 8 messages spaced 4s apart in the last 40s for a fresh IP
    const freshIp = '203.0.113.99';
    const seedRes = await onRequest({
      request: postJson(
        { username: 'FloodTest', body: 'seed 0' },
        { 'CF-Connecting-IP': freshIp },
      ),
      env,
    });
    assert.equal(seedRes.status, 201);
    const seedRow = await db.prepare('SELECT ip_hash FROM messages WHERE body = ?').bind('seed 0').first();
    await db
      .prepare('UPDATE messages SET created_at = ? WHERE body = ?')
      .bind(now - 45000, 'seed 0')
      .run();

    for (let i = 1; i < 8; i++) {
      await db
        .prepare('INSERT INTO messages (username, body, ip_hash, created_at) VALUES (?, ?, ?, ?)')
        .bind('FloodTest', `seed ${i}`, seedRow.ip_hash, now - 45000 + i * 4000)
        .run();
    }

    const r9th = await onRequest({
      request: postJson(
        { username: 'FloodTest', body: 'ninth message' },
        { 'CF-Connecting-IP': freshIp },
      ),
      env,
    });
    assert.equal(r9th.status, 429);
    assert.ok(Number(r9th.headers.get('Retry-After')) >= 1);
  } finally {
    db.close();
  }
});

test('Missing RATE_LIMIT_SALT fails closed with 500', async () => {
  const { db, env } = createTestEnv({ RATE_LIMIT_SALT: '' });
  try {
    const res = await onRequest({
      request: postJson({ username: 'Steve', body: 'Hello' }),
      env,
    });
    assert.equal(res.status, 500);
  } finally {
    db.close();
  }
});
