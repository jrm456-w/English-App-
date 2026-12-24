/* Clean hash-based router for Reading & Listening Studio.
   Primary routes: #/home, #/library, #/vocab, #/profile
   Secondary routes: #/quiz, #/import, #/read/:id */
import { cancelAllAudio } from './speech.js';

const routes = [];
let notFound = null;

export function route(pattern, handler) {
  const parts = pattern.split('/').filter(Boolean);
  routes.push({ parts, handler });
}

export function setNotFound(fn) {
  notFound = fn;
}

export function navigate(path) {
  const target = path.startsWith('/') ? path : '/' + path;
  if (location.hash === '#' + target) handle();
  else location.hash = target;
}

const histStack = [];
let prevPath = null;
let goingBack = false;

export function goBack(fallback = '/home') {
  if (histStack.length) {
    goingBack = true;
    navigate(histStack.pop());
  } else {
    navigate(fallback);
  }
}

function match(hashPath) {
  const cleanPath = String(hashPath || '').split('?')[0];
  const segs = cleanPath.split('/').filter(Boolean);
  for (const r of routes) {
    if (r.parts.length !== segs.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < r.parts.length; i++) {
      if (r.parts[i].startsWith(':')) params[r.parts[i].slice(1)] = decodeURIComponent(segs[i]);
      else if (r.parts[i] !== segs[i]) { ok = false; break; }
    }
    if (ok) return { handler: r.handler, params };
  }
  return null;
}

export function handle() {
  const rawHash = location.hash.replace(/^#/, '');
  const hashPath = rawHash || '/home';
  cancelAllAudio();

  if (!goingBack && prevPath !== null && prevPath !== hashPath) {
    histStack.push(prevPath);
    if (histStack.length > 50) histStack.shift();
  }
  goingBack = false;
  prevPath = hashPath;

  const m = match(hashPath);
  const view = document.getElementById('view');
  if (view) view.scrollTop = 0;
  window.scrollTo(0, 0);

  if (m) m.handler(m.params, view);
  else if (notFound) notFound(view);

  updateActiveNav(hashPath);
}

function updateActiveNav(hashPath) {
  const cleanPath = String(hashPath || '').split('?')[0];
  const top = cleanPath.split('/').filter(Boolean)[0] || 'home';
  const tabMap = {
    home: 'home',
    quiz: 'home',
    library: 'library',
    read: 'library',
    import: 'library',
    stories: 'library',
    story: 'library',
    vocab: 'vocab',
    notebook: 'vocab',
    dictionary: 'vocab',
    profile: 'profile',
    progress: 'profile',
    settings: 'profile'
  };
  const active = tabMap[top] || 'home';
  document.querySelectorAll('.nav__item').forEach((node) => {
    const isActive = node.dataset.route === active;
    node.classList.toggle('is-active', isActive);
    if (isActive) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  });
}

export function startRouter() {
  window.addEventListener('hashchange', handle);
  handle();
}
