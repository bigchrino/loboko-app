'use strict';

const page = new URL(window.location.href);
const flow = document.documentElement.dataset.flow;
const link = document.getElementById('return');
const message = document.getElementById('message');
const code = page.searchParams.get('code');
const params = page.search ? page.searchParams : new URLSearchParams(page.hash.slice(1));
const errorKeys = new Set(['error', 'error_code', 'error_description']);
const receivedError = [...params.keys()].length > 0 &&
  [...params.keys()].every(key => errorKeys.has(key));

history.replaceState(null, '', page.pathname);

if (flow === 'email' || flow === 'google') {
  const target = new URL(flow === 'google'
    ? 'com.cmb.loboko.dev://auth-callback/google/'
    : 'com.cmb.loboko.dev://auth-callback/');
  if (!page.hash && page.searchParams.size === 1 && /^[A-Za-z0-9_-]{1,256}$/.test(code ?? '')) {
    target.searchParams.set('code', code);
  } else if (receivedError) {
    target.searchParams.set('error', 'access_denied');
  }
  if (target.search) {
    link.href = target.href;
    link.hidden = false;
  } else {
    message.textContent = 'Ce lien est invalide ou expiré. Recommencez depuis LOBOKO.';
  }
}
