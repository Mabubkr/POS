/** تحويل الأخطاء إلى Sentry: صيغة الحدث، والإيقاف خارج الخادم الفعلي */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildEnvelope, sendToSentry } from '../src/platform/sentry';

describe('Sentry', () => {
  it('الحدث: نوع الخطأ ورسالته، والتجميع بتوقيعنا، والمصدر وسم', () => {
    const env = buildEnvelope({ source: 'CASHIER', message: 'TypeError: x is null', path: 'sales', signature: 'abc', companyId: 'c1', version: '1.2' }, 'https://k@o1.ingest.de.sentry.io/9');
    const [header, item, event] = env.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(header.dsn, 'https://k@o1.ingest.de.sentry.io/9');
    assert.equal(item.type, 'event');
    assert.equal(event.platform, 'dart');
    assert.deepEqual(event.exception.values[0], { type: 'TypeError', value: 'x is null' });
    assert.deepEqual(event.fingerprint, ['abc']);
    assert.equal(event.tags.source, 'CASHIER');
    assert.equal(event.release, '1.2');
  });

  it('لا يُرسل شيء خارج الخادم الفعلي', () => {
    const calls: unknown[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (...a: unknown[]) => { calls.push(a); return new Response(''); }) as typeof fetch;
    try {
      sendToSentry({ source: 'SERVER', message: 'boom', signature: 's1' });
      assert.equal(calls.length, 0, 'NODE_ENV ليس production في الاختبارات');
    } finally {
      globalThis.fetch = orig;
    }
  });
});
