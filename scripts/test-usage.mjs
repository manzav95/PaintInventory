import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const events = [];
const window = new EventTarget();
const document = new EventTarget();
window.crypto = webcrypto;
const button = { isConnected: true, dataset: { testid: 'usage_quick_check!' }, closest: () => null };
document.querySelectorAll = () => [button];
document.closest = () => button;
let intersect;
window.IntersectionObserver = class {
  constructor(fn) { intersect = ratio => fn([{ target: button, intersectionRatio: ratio }]); }
  observe() {}
  disconnect() {}
};
const env = { EXPO_PUBLIC_POSTHOG_HOST: 'https://example.invalid', EXPO_PUBLIC_POSTHOG_KEY: 'fake' };
const source = readFileSync(new URL('../services/usage.web.js', import.meta.url), 'utf8');
const track = vm.runInNewContext(source.replace('export function', 'function') + '\ntrackScreen', {
  window, document, crypto: webcrypto, TextEncoder, performance, navigator: {}, process: { env },
  IntersectionObserver: window.IntersectionObserver,
  MutationObserver: class { observe() {} disconnect() {} },
  fetch: (_, options) => events.push(JSON.parse(options.body)),
});
const stop = track('sample-account', { screen: 'home' });
intersect(0.1);
intersect(0.8);
intersect(1);
document.dispatchEvent(new Event('click'));
document.hidden = true;
document.dispatchEvent(new Event('visibilitychange'));
document.hidden = false;
document.dispatchEvent(new Event('visibilitychange'));
window.dispatchEvent(new Event('pagehide'));
stop();
document.dispatchEvent(new Event('click'));
window.dispatchEvent(new Event('pagehide'));
await new Promise(resolve => setTimeout(resolve, 50));
assert.deepEqual(events.map(e => e.event), ['screen_viewed','control_seen','control_clicked','screen_hidden','screen_resumed','screen_hidden','page_exit','screen_left']);
assert.equal(events[2].properties.control, 'quick_check');
assert(!JSON.stringify(events).includes('sample-account'));
track('another-account', { screen: 'list' })();
await new Promise(resolve => setTimeout(resolve, 50));
assert.equal(events.length, 10);
assert.notEqual(events[0].distinct_id, events[8].distinct_id);
console.log('Usage checks passed');
