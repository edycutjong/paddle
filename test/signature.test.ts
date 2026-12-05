import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sign, signedUrl, validWebhook, validHandshake } from '../src/signature.ts';

const TOKEN = 'test-auth-token';
const BASE = 'https://paddle.example';

test('a webhook signed for the public URL validates; tampered params or URL do not', () => {
  const url = signedUrl(BASE, '/voice');
  const params = { CallSid: 'CA' + '0'.repeat(32), From: 'client:x' };
  const sig = sign(TOKEN, url, params);
  assert.ok(validWebhook(TOKEN, sig, url, params));
  assert.ok(!validWebhook(TOKEN, sig, url, { ...params, From: 'client:y' }));
  assert.ok(!validWebhook(TOKEN, sig, 'http://paddle.example/voice', params), 'internal http scheme must not validate');
  assert.ok(!validWebhook('other-token', sig, url, params));
  assert.ok(!validWebhook(TOKEN, undefined, url, params));
});

test('the WebSocket handshake validates against the wss URL (and its https twin), with the query', () => {
  const sig = sign(TOKEN, 'wss://paddle.example/relay', {});
  assert.ok(validHandshake(TOKEN, sig, BASE, '/relay'));
  const sig2 = sign(TOKEN, 'https://paddle.example/relay?x=1', {});
  assert.ok(validHandshake(TOKEN, sig2, BASE, '/relay?x=1'));
  assert.ok(!validHandshake(TOKEN, sig2, BASE, '/relay?x=2'));
  assert.ok(!validHandshake(TOKEN, 'forged', BASE, '/relay'));
  assert.ok(!validHandshake(TOKEN, undefined, BASE, '/relay'));
});
