import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backupSettings, restoredSettings } from '../db.js';

const settings = {
  rangeLevel: 'dar', theme: 'koyu',
  notify: { sub: 'cihaz' }, cloud: { code: 'GIZLI' },
  share: { id: 'kanal', key: 'anahtar', on: true }, widget: { id: 'w', key: 'wk' }, partner: { id: 'p', key: 'pk' },
};

test('indirilen yedekte paylaşım anahtarları yok, bulut yedeğinde var', () => {
  const file = backupSettings(settings, { secrets: false });
  assert.deepEqual(Object.keys(file).sort(), ['rangeLevel', 'theme']);
  const cloud = backupSettings(settings);
  assert.ok(cloud.share && cloud.widget && cloud.partner);
  assert.equal(cloud.notify, undefined);
  assert.equal(cloud.cloud, undefined);
});

test('anahtarsız dosya geri yüklenince bu cihazdaki paylaşım silinmiyor', () => {
  const current = { ...settings, theme: 'acik' };
  const out = restoredSettings(current, { rangeLevel: 'standart', theme: 'koyu' });
  assert.equal(out.theme, 'koyu');
  assert.equal(out.rangeLevel, 'standart');
  assert.deepEqual(out.share, settings.share);
  assert.deepEqual(out.notify, settings.notify);
  assert.equal(out.onboarded, true);
  // Bulut yedeği anahtar taşıyorsa onlar geçerli
  const other = restoredSettings(current, { share: { id: 'yeni', key: 'k2' }, notify: { sub: 'baska' } });
  assert.equal(other.share.id, 'yeni');
  assert.deepEqual(other.notify, settings.notify);
});
