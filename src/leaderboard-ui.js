// ---------- leaderboard UI ----------
// Self-mounting, like mobile.js. Builds a full-screen leaderboard overlay, a
// "LEADERBOARD" button on the title, and a claim panel on the game-over screen.
// If the backend isn't configured (leaderboardEnabled === false) this does
// nothing at all — the game looks and plays exactly as before.
//
// All controls placed inside #title / #gameover stop event propagation so the
// screens' click-to-start / tap-to-restart handlers don't fire underneath
// (same concern the .rm-toggle buttons handle in main.js).

import {
  leaderboardEnabled, onIdentity, getIdentity, setDisplayName,
  submitScore, requestEmailOtp, verifyEmailOtp, fetchTopScores,
} from './net.js';
import { pixelTextCanvas, PAL } from './textures.js';

// swallow bubbling so a tap on our UI never reaches the screen underneath
function seal(el) {
  for (const ev of ['click', 'pointerdown', 'mousedown', 'touchstart']) {
    el.addEventListener(ev, (e) => e.stopPropagation());
  }
}
function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
}
const esc = (s) => String(s == null ? '' : s);

let overlay, listEl, youEl, closeReturn = null;
let lastRun = null; // the run just finished, for the game-over claim flow

export function initLeaderboardUI() {
  if (!leaderboardEnabled) return; // feature off: build nothing

  // ----- full-screen leaderboard overlay -----
  overlay = h('div', 'screen hidden');
  overlay.id = 'leaderboard';
  const art = h('div'); art.id = 'lb-art';
  art.appendChild(pixelTextCanvas('LEADERBOARD', 7, PAL.yellow));
  listEl = h('div'); listEl.id = 'lb-list';
  youEl = h('div'); youEl.id = 'lb-you';
  const back = h('button', 'lb-btn', 'BACK');
  back.addEventListener('click', closeLeaderboard);
  overlay.append(art, listEl, youEl, back);
  document.body.appendChild(overlay);
  seal(overlay);

  // ----- title button -----
  const title = document.getElementById('title');
  if (title) {
    const btn = h('button', 'lb-btn lb-title-btn', 'LEADERBOARD');
    btn.type = 'button';
    seal(btn);
    btn.addEventListener('click', () => openLeaderboard(title));
    title.appendChild(btn);
  }

  // ----- game-over claim block -----
  const gameover = document.getElementById('gameover');
  if (gameover) {
    const claim = h('div'); claim.id = 'go-claim';
    seal(claim);
    gameover.appendChild(claim);
  }

  // re-render whichever surfaces are visible whenever identity changes
  onIdentity(() => {
    if (overlay && !overlay.classList.contains('hidden')) renderYou(youEl, 'SAVE NAME');
    renderGameOverClaim();
  });
}

// ---------- leaderboard overlay ----------
async function openLeaderboard(returnTo) {
  closeReturn = returnTo || null;
  overlay.classList.remove('hidden');
  renderYou(youEl, 'SAVE NAME');
  listEl.innerHTML = '<div class="lb-empty">Loading…</div>';
  const rows = await fetchTopScores(100);
  renderList(rows);
}
function closeLeaderboard() { overlay.classList.add('hidden'); }

function renderList(rows) {
  listEl.innerHTML = '';
  if (!rows.length) {
    listEl.appendChild(h('div', 'lb-empty', 'No scores yet — be the first!'));
    return;
  }
  const me = getIdentity();
  rows.forEach((r, i) => {
    const row = h('div', 'lb-row');
    if (me.displayName && r.display_name === me.displayName) row.classList.add('lb-me');
    row.appendChild(h('span', 'lb-rank', `${i + 1}`));
    const name = h('span', 'lb-name', esc(r.display_name));
    if (r.verified) { const b = h('span', 'lb-badge', '✓'); b.title = 'Verified'; name.appendChild(b); }
    row.appendChild(name);
    row.appendChild(h('span', 'lb-wave', `W${r.wave ?? '-'}`));
    row.appendChild(h('span', 'lb-score', `${r.score}`));
    listEl.appendChild(row);
  });
}

// ---------- identity / claim widget ----------
// Renders into a container. `primaryLabel` is the button shown when no name is
// set yet ("SAVE NAME" in the overlay, "POST MY SCORE" on game over).
function renderYou(container, primaryLabel) {
  if (!container) return;
  const id = getIdentity();
  container.innerHTML = '';

  if (!id.displayName) {
    const wrap = h('div', 'lb-claim');
    wrap.appendChild(h('div', 'lb-hint', 'Enter a name to join the leaderboard'));
    const input = h('input', 'lb-input');
    input.type = 'text'; input.maxLength = 24; input.placeholder = 'YOUR NAME';
    input.setAttribute('autocomplete', 'off');
    const go = h('button', 'lb-btn', primaryLabel);
    go.addEventListener('click', async () => {
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      go.disabled = true; go.textContent = '…';
      await setDisplayName(name);      // upserts profile + flushes any pending runs
      // identity change triggers re-render via onIdentity
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
    wrap.append(input, go);
    container.appendChild(wrap);
    return;
  }

  // has a name — show status + (optional) email verification
  const wrap = h('div', 'lb-claim');
  const status = h('div', 'lb-status');
  status.append(h('span', 'lb-youname', id.displayName));
  status.append(h('span', id.verified ? 'lb-tag lb-verified' : 'lb-tag lb-guest',
    id.verified ? 'VERIFIED ✓' : 'GUEST'));
  wrap.appendChild(status);

  if (!id.verified) {
    wrap.appendChild(buildEmailFlow());
  }
  container.appendChild(wrap);
}

// small email → code → verify state machine
function buildEmailFlow() {
  const box = h('div', 'lb-email');
  box.appendChild(h('div', 'lb-hint', 'Add an email to secure your name across devices (optional)'));
  const emailIn = h('input', 'lb-input');
  emailIn.type = 'email'; emailIn.placeholder = 'you@example.com';
  emailIn.setAttribute('inputmode', 'email'); emailIn.setAttribute('autocomplete', 'off');
  const sendBtn = h('button', 'lb-btn', 'SEND CODE');
  const msg = h('div', 'lb-msg');

  const codeRow = h('div', 'lb-coderow hidden');
  const codeIn = h('input', 'lb-input');
  codeIn.type = 'text'; codeIn.placeholder = '6-DIGIT CODE';
  codeIn.setAttribute('inputmode', 'numeric'); codeIn.maxLength = 8;
  const verifyBtn = h('button', 'lb-btn', 'VERIFY');
  codeRow.append(codeIn, verifyBtn);

  sendBtn.addEventListener('click', async () => {
    const email = emailIn.value.trim();
    if (!email) { emailIn.focus(); return; }
    sendBtn.disabled = true; sendBtn.textContent = '…'; msg.textContent = '';
    const r = await requestEmailOtp(email);
    sendBtn.disabled = false; sendBtn.textContent = 'RESEND';
    if (r.ok) { codeRow.classList.remove('hidden'); msg.textContent = 'Code sent — check your email.'; codeIn.focus(); }
    else { msg.textContent = r.error || 'Could not send code.'; }
  });
  verifyBtn.addEventListener('click', async () => {
    const email = emailIn.value.trim(), code = codeIn.value.trim();
    if (!code) { codeIn.focus(); return; }
    verifyBtn.disabled = true; verifyBtn.textContent = '…';
    const r = await verifyEmailOtp(email, code);
    if (r.ok) { msg.textContent = 'Verified!'; /* identity change re-renders */ }
    else { verifyBtn.disabled = false; verifyBtn.textContent = 'VERIFY'; msg.textContent = r.error || 'Wrong code.'; }
  });

  box.append(emailIn, sendBtn, codeRow, msg);
  return box;
}

// ---------- game over ----------
// Called from main.gameOver(). Records the run and shows the claim panel.
export function leaderboardGameOver(run) {
  if (!leaderboardEnabled) return;
  lastRun = run;
  submitScore(run); // posts now if a name exists, otherwise queues for after claim
  renderGameOverClaim();
}

function renderGameOverClaim() {
  const claim = document.getElementById('go-claim');
  if (!claim) return;
  const id = getIdentity();
  claim.innerHTML = '';

  const inner = h('div', 'go-claim-inner');
  if (!id.displayName) {
    inner.appendChild(h('div', 'lb-hint', 'Loved your run? Put it on the leaderboard:'));
    const you = h('div');
    renderYou(you, 'POST MY SCORE');
    inner.appendChild(you);
  } else {
    inner.appendChild(h('div', 'lb-posted', `Posted as ${id.displayName}${id.verified ? ' ✓' : ''}`));
    if (!id.verified) {
      const you = h('div');
      renderYou(you, 'SAVE NAME');
      inner.appendChild(you);
    }
  }
  const view = h('button', 'lb-btn', 'VIEW LEADERBOARD');
  view.addEventListener('click', () => openLeaderboard(document.getElementById('gameover')));
  inner.appendChild(view);
  claim.appendChild(inner);
}
