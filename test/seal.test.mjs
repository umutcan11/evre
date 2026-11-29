import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { aeadEncrypt, aeadDecrypt, b64u, fromB64u, utf8, fromUtf8, sealJson, openJson } from '../seal.js';

test('RFC 8439 2.8.2 örnek vektörü', () => {
  const key = Uint8Array.from(Buffer.from('808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f', 'hex'));
  const nonce = Uint8Array.from(Buffer.from('070000004041424344454647', 'hex'));
  const aad = Uint8Array.from(Buffer.from('50515253c0c1c2c3c4c5c6c7', 'hex'));
  const pt = utf8("Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.");
  const out = aeadEncrypt(key, nonce, pt, aad);
  assert.equal(Buffer.from(out.subarray(out.length - 16)).toString('hex'), '1ae10b594f09e26a7e902ecbd0600691');
  assert.equal(Buffer.from(out.subarray(0, 16)).toString('hex'), 'd31a8d34648e60db7b86afbc53ef7ec2');
  assert.deepEqual(aeadDecrypt(key, nonce, out, aad), pt);
});

test('Node crypto ile aynı sonuç, farklı uzunluklar', () => {
  for (const len of [0, 1, 15, 16, 17, 63, 64, 65, 200, 1000]) {
    const key = crypto.randomBytes(32), nonce = crypto.randomBytes(12), pt = crypto.randomBytes(len);
    const c = crypto.createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
    const expected = Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
    const ours = aeadEncrypt(new Uint8Array(key), new Uint8Array(nonce), new Uint8Array(pt));
    assert.equal(Buffer.from(ours).toString('hex'), expected.toString('hex'), `uzunluk ${len}`);
  }
});

test('değiştirilmiş veri reddediliyor', () => {
  const key = new Uint8Array(crypto.randomBytes(32)), nonce = new Uint8Array(crypto.randomBytes(12));
  const out = aeadEncrypt(key, nonce, utf8('merhaba'));
  out[0] ^= 1;
  assert.throws(() => aeadDecrypt(key, nonce, out));
});

test('base64url ve utf8 gidip geliyor', () => {
  for (let n = 0; n < 40; n++) {
    const b = new Uint8Array(crypto.randomBytes(n));
    assert.deepEqual(fromB64u(b64u(b)), b);
    assert.equal(b64u(b), Buffer.from(b).toString('base64url'));
  }
  const s = 'Şevkatli notlar: ğüşıöç İ 🌙';
  assert.equal(fromUtf8(utf8(s)), s);
  assert.deepEqual(utf8(s), new Uint8Array(Buffer.from(s, 'utf8')));
});

test('JSON mühürle ve aç', () => {
  const key = new Uint8Array(crypto.randomBytes(32));
  const box = sealJson(key, { gün: 12, not: 'İyi misin?' }, new Uint8Array(crypto.randomBytes(12)));
  assert.deepEqual(openJson(key, box), { gün: 12, not: 'İyi misin?' });
});
