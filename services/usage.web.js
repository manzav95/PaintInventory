const token = process.env.EXPO_PUBLIC_POSTHOG_KEY;
const endpoint = process.env.EXPO_PUBLIC_POSTHOG_HOST;
const selector = '[data-testid^="usage_"][data-testid$="!"]';

async function accountId(name) {
  const input = new TextEncoder().encode('inventory:' + name.trim());
  const hash = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export function trackScreen(name, context) {
  if (!token || !endpoint?.startsWith('https://') || !window.crypto?.subtle ||
      navigator.globalPrivacyControl || navigator.doNotTrack === '1') return;

  const identity = accountId(name);
  const view_id = crypto.randomUUID();
  const seen = new Set();
  let started;
  let elapsed = 0;
  let active = false;
  let viewed = false;
  const duration = () => Math.round(elapsed + (active ? performance.now() - started : 0));

  function send(event, details = {}) {
    const timestamp = new Date().toISOString();
    identity.then(distinct_id => fetch(endpoint.replace(/\/$/, '') + '/i/v0/e/', {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      body: JSON.stringify({
        api_key: token, distinct_id, event, timestamp,
        properties: { ...context, view_id, $ip: null, ...details },
      }),
    })).catch(() => {}); // Analytics must never interrupt inventory work.
  }

  function record(node, clicked = false) {
    if (!active || !node || !node.isConnected || node.closest('[aria-disabled="true"]')) return;
    const control = node.dataset.testid.slice(6, -1);
    if (!seen.has(control)) {
      seen.add(control);
      send('control_seen', { control });
    }
    if (clicked) send('control_clicked', { control, visible_ms: duration() });
  }

  const click = e => record(e.target.closest?.(selector), true);
  const observer = window.IntersectionObserver && new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.intersectionRatio >= 0.5) record(entry.target);
    }
  }, { threshold: 0.5 });

  function observe(root) {
    if (!observer || !root.querySelectorAll) return;
    if (root.matches?.(selector)) observer.observe(root);
    root.querySelectorAll(selector).forEach(node => observer.observe(node));
  }
  const changes = new MutationObserver(records => {
    for (const change of records) change.addedNodes.forEach(observe);
  });

  function resume() {
    if (active || document.hidden) return;
    active = true;
    started = performance.now();
    send(viewed ? 'screen_resumed' : 'screen_viewed');
    viewed = true;
    if (context.screen === 'home') {
      observe(document);
      changes.observe(document.body, { childList: true, subtree: true });
      document.addEventListener('click', click, true);
    }
  }
  function pause() {
    if (!active) return;
    elapsed = duration();
    active = false;
    changes.disconnect();
    observer?.disconnect();
    document.removeEventListener('click', click, true);
    send('screen_hidden', { visible_ms: elapsed });
  }
  const visibility = () => document.hidden ? pause() : resume();
  const leave = () => {
    pause();
    if (viewed) send('page_exit', { visible_ms: elapsed });
  };
  resume();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', resume);
  return () => {
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('pageshow', resume);
    changes.disconnect();
    observer?.disconnect();
    document.removeEventListener('click', click, true);
    if (viewed) send('screen_left', { visible_ms: duration() });
    active = false;
  };
}
