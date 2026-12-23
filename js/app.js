import { detectLang, loadLocale, makeTranslator } from './i18n.js';

// The active case is chosen from the library (cases/index.json) via the URL hash.
let CASE_ID = null;
let CASE_BASE = '';
let STORAGE_KEY = '';
let library = []; // [{ id, data, ct }]
let lang = 'sl';

const app = document.getElementById('app');
let t; // UI translator
let ct; // case translator
let caseData;
let state;
let timerId = null;

// ---------- helpers ----------

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const caseUrl = (path) => `${CASE_BASE}/${path}`;

function freshState() {
  return {
    phase: 'start',
    unlocked: 1,
    checkpointMisses: 0,
    tab: 'evidence',
    startedAt: null,
    finishedAt: null,
    opened: [],
    marks: {},
    notes: '',
    hintsUsed: 0,
    draft: {},
    answers: null,
  };
}

function loadState(key = STORAGE_KEY) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...freshState(), ...JSON.parse(raw) } : freshState();
  } catch {
    return freshState();
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function update(patch) {
  Object.assign(state, patch);
  saveState();
  render();
}

function elapsedMs() {
  if (!state.startedAt) return 0;
  return (state.finishedAt || Date.now()) - state.startedAt;
}

function formatTime(ms) {
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function difficultyDots(level, max = 5) {
  return Array.from({ length: max }, (_, i) => `<span class="dot${i < level ? ' on' : ''}"></span>`).join('');
}

/** Case string that may be absent: returns undefined instead of the key. */
function opt(key) {
  return ct.has(key) ? ct(key) : undefined;
}

function evidencePhase(ev) {
  return ev.phase || 1;
}

function visibleEvidence() {
  return caseData.evidence.filter((ev) => evidencePhase(ev) <= state.unlocked);
}

function evidenceNumber(ev) {
  return caseData.evidence.indexOf(ev) + 1;
}

function hintPhase(h) {
  return typeof h === 'object' ? h.phase || 1 : 1;
}

function hintId(h) {
  return typeof h === 'object' ? h.id : h;
}

/** "Who is in the picture" line under images, when the case names them. */
function peopleLine(ev) {
  const people = opt(`evidence.${ev.id}.people`);
  return people ? `<p class="people">👤 <span class="label">${esc(t('evidence.people'))}:</span> ${esc(people)}</p>` : '';
}

function suspectName(id) {
  return ct(`suspects.${id}.name`);
}

/** Image with a described placeholder shown until the real file exists. */
function mediaImage(src, alt, { label, timestamp, variant = '' } = {}) {
  return `
    <figure class="media ${variant}">
      <img src="${esc(caseUrl(src))}" alt="${esc(alt)}" data-fallback>
      <div class="media-placeholder" hidden>
        ${timestamp ? `<span class="media-stamp">${esc(timestamp)}</span>` : ''}
        <span class="media-missing">${esc(label || t('evidence.imageMissing'))}</span>
        <p>${esc(alt)}</p>
      </div>
    </figure>`;
}

function wireFallbacks(root) {
  root.querySelectorAll('img[data-fallback]').forEach((img) => {
    const fail = () => {
      img.hidden = true;
      img.nextElementSibling.hidden = false;
    };
    if (img.complete && img.naturalWidth === 0) fail();
    else img.addEventListener('error', fail, { once: true });
  });
  root.querySelectorAll('audio[data-fallback]').forEach((audio) => {
    audio.addEventListener('error', () => (audio.hidden = true), { once: true });
  });
  root.querySelectorAll('video[data-fallback]').forEach((video) => {
    const fail = () => {
      video.hidden = true;
      video.nextElementSibling.hidden = false;
    };
    const source = video.querySelector('source');
    if (source) source.addEventListener('error', fail, { once: true });
    video.addEventListener('error', fail, { once: true });
  });
}

function dialog({ text, ok, cancel = true }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'dialog-backdrop';
    wrap.innerHTML = `
      <div class="dialog" role="alertdialog" aria-modal="true">
        <p>${esc(text)}</p>
        <div class="dialog-actions">
          ${cancel ? '<button class="btn ghost" data-v="0">✕</button>' : ''}
          <button class="btn primary" data-v="1">${esc(ok || 'OK')}</button>
        </div>
      </div>`;
    wrap.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-v]');
      if (!btn && e.target !== wrap) return;
      wrap.remove();
      resolve(btn ? btn.dataset.v === '1' : false);
    });
    document.body.appendChild(wrap);
    wrap.querySelector('.btn.primary').focus();
  });
}

function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

// ---------- screens ----------

function caseStatus(entry) {
  const saved = loadState(`case:${entry.id}`);
  if (saved.phase === 'done' && saved.answers) {
    const correct = entry.data.questions.filter((q) => saved.answers[q.id] === q.answer).length;
    const rating = entry.data.ratings.find((r) => correct >= r.min).id;
    return { cls: 'done', text: t(`reveal.ratings.${rating}`) };
  }
  if (saved.startedAt) return { cls: 'progress', text: t('library.inProgress') };
  return { cls: 'new', text: t('library.new') };
}

function renderLibrary() {
  app.innerHTML = `
    <section class="screen library">
      <h1 class="library-title">${esc(t('library.title'))}</h1>
      <p class="muted center">${esc(t('library.lead'))}</p>
      <ul class="case-list">
        ${library
          .map((entry) => {
            const st = caseStatus(entry);
            return `
          <li>
            <a class="case-card status-${st.cls}" href="#${esc(entry.id)}">
              <span class="case-num">${esc(t('start.caseLabel', { number: entry.data.number }))}</span>
              <strong>${esc(entry.ct('title'))}</strong>
              <span class="tagline">${esc(entry.ct('tagline'))}</span>
              <span class="case-meta">
                <span class="dots" aria-label="${entry.data.difficulty}/5">${difficultyDots(entry.data.difficulty)}</span>
                <span>⏱ ${esc(t('start.duration', { minutes: entry.data.estimatedMinutes }))}</span>
              </span>
              <span class="case-status">${esc(st.text)}</span>
            </a>
          </li>`;
          })
          .join('')}
      </ul>
    </section>`;
}

function renderStart() {
  const inProgress = state.phase !== 'start' || state.startedAt;
  app.innerHTML = `
    <section class="screen start">
      <div class="folder">
        <div class="folder-tab">${esc(t('start.caseLabel', { number: caseData.number }))}</div>
        <div class="folder-body">
          <p class="stamp">${esc(t('start.free'))}</p>
          <h1>${esc(ct('title'))}</h1>
          <p class="tagline">${esc(ct('tagline'))}</p>
          <dl class="meta">
            <div><dt>${esc(t('start.difficulty'))}</dt><dd class="dots" aria-label="${caseData.difficulty}/5">${difficultyDots(caseData.difficulty)}</dd></div>
            <div><dt>⏱</dt><dd>${esc(t('start.duration', { minutes: caseData.estimatedMinutes }))}</dd></div>
          </dl>
          <button class="btn primary big" data-action="begin">${esc(inProgress ? t('start.continue') : t('start.begin'))}</button>
          ${inProgress ? `<button class="btn ghost" data-action="restart">${esc(t('start.restart'))}</button>` : ''}
        </div>
      </div>
      <a class="btn ghost back-library" href="#">← ${esc(t('library.all'))}</a>
    </section>`;
}

function renderIntro() {
  app.innerHTML = `
    <section class="screen intro">
      <h2>${esc(t('intro.title'))}</h2>
      <div class="paper">
        ${ct('intro').map((p) => `<p>${esc(p)}</p>`).join('')}
      </div>
      <div class="victim-card">
        ${mediaImage(caseData.victim.portrait, ct('victim.name'), { variant: 'portrait' })}
        <div>
          <span class="label">${esc(t('intro.victim'))}</span>
          <strong>${esc(ct('victim.name'))}, ${esc(ct('victim.age'))}</strong>
          <span>${esc(ct('victim.role'))}</span>
        </div>
      </div>
      <p class="muted center">${esc(t('intro.timerNote'))}</p>
      <button class="btn primary big" data-action="open-file">${esc(t('intro.openFile'))}</button>
    </section>`;
}

function evidenceCards(items) {
  return `
    <ul class="evidence-grid">
      ${items
        .map((ev) => {
          const opened = state.opened.includes(ev.id);
          return `
          <li>
            <button class="evidence-card type-${ev.type}${opened ? ' opened' : ''}" data-action="open-evidence" data-id="${ev.id}">
              <span class="ev-num">${esc(t('evidence.number', { n: evidenceNumber(ev) }))}</span>
              <span class="ev-icon" aria-hidden="true">${typeIcon(ev.type)}</span>
              <strong>${esc(ct(`evidence.${ev.id}.title`))}</strong>
              <span class="ev-short">${esc(ct(`evidence.${ev.id}.short`))}</span>
              ${opened ? `<span class="ev-opened">✓ ${esc(t('evidence.opened'))}</span>` : ''}
            </button>
          </li>`;
        })
        .join('')}
    </ul>`;
}

function renderCheckpoint() {
  const cp = caseData.checkpoint;
  if (state.unlocked > 1) {
    return `<div class="checkpoint solved"><span class="label">✓ ${esc(ct('checkpoint.title'))}</span><p>${esc(ct('checkpoint.solved'))}</p></div>`;
  }
  return `
    <form class="checkpoint" data-form="checkpoint">
      <span class="label">🔒 ${esc(ct('checkpoint.title'))}</span>
      <p>${esc(ct('checkpoint.lead'))}</p>
      <fieldset>
        <legend>${esc(ct('checkpoint.label'))}</legend>
        ${cp.options
          .map(
            (o) => `
          <label class="choice">
            <input type="radio" name="checkpoint" value="${o}">
            <span>${esc(ct(`checkpoint.options.${o}`))}</span>
          </label>`
          )
          .join('')}
      </fieldset>
      <button type="submit" class="btn primary">${esc(t('checkpoint.submit'))}</button>
      ${state.checkpointMisses ? `<p class="muted small">${esc(t('checkpoint.misses', { n: state.checkpointMisses }))}</p>` : ''}
    </form>`;
}

function renderEvidenceList() {
  const phase1 = caseData.evidence.filter((ev) => evidencePhase(ev) === 1);
  if (!caseData.checkpoint) return `<h2>${esc(t('evidence.title'))}</h2>${evidenceCards(phase1)}`;
  const phase2 = caseData.evidence.filter((ev) => evidencePhase(ev) === 2);
  return `
    <h2>${esc(t('evidence.title'))}</h2>
    ${evidenceCards(phase1)}
    ${renderCheckpoint()}
    ${state.unlocked > 1 ? `<h2 class="phase-title">${esc(ct('checkpoint.phase2Title'))}</h2>${evidenceCards(phase2)}` : ''}`;
}

function typeIcon(type) {
  return (
    {
      document: '📄',
      receipt: '🧾',
      image: '📷',
      messages: '💬',
      phones: '📱',
      statements: '🗂',
      video: '🎞',
      floorplan: '🗺',
      calllog: '📞',
      audio: '🎙',
      email: '✉️',
      social: '📱',
      table: '📋',
    }[type] || '📁'
  );
}

function renderNotebook() {
  const statuses = ['none', 'suspect', 'cleared'];
  return `
    <h2>${esc(t('notebook.title'))}</h2>
    <p class="muted">${esc(t('notebook.lead'))}</p>
    <ul class="suspects">
      ${caseData.suspects
        .map((s) => {
          const mark = state.marks[s.id] || 'none';
          return `
          <li class="suspect mark-${mark}">
            ${mediaImage(s.portrait, suspectName(s.id), { variant: 'portrait' })}
            <div class="suspect-body">
              <strong>${esc(suspectName(s.id))} (${esc(ct(`suspects.${s.id}.age`))})</strong>
              <span class="role">${esc(ct(`suspects.${s.id}.role`))}</span>
              <p><span class="label">${esc(t('notebook.suspicious'))}:</span> ${esc(ct(`suspects.${s.id}.why`))}</p>
              <div class="segmented" role="radiogroup" aria-label="${esc(suspectName(s.id))}">
                ${statuses
                  .map(
                    (st) =>
                      `<button role="radio" aria-checked="${mark === st}" class="${mark === st ? 'on' : ''} seg-${st}" data-action="mark" data-id="${s.id}" data-status="${st}">${esc(t(`notebook.status.${st}`))}</button>`
                  )
                  .join('')}
              </div>
            </div>
          </li>`;
        })
        .join('')}
    </ul>
    <label class="notes">
      <span class="label">${esc(t('notebook.notesLabel'))}</span>
      <textarea id="notes" rows="7" placeholder="${esc(t('notebook.notesPlaceholder'))}">${esc(state.notes)}</textarea>
    </label>`;
}

function renderHints() {
  return `
    <h2>${esc(t('hints.title'))}</h2>
    <p class="muted">${esc(t('hints.lead'))}</p>
    <ol class="hints">
      ${caseData.hints
        .map((h, i) => {
          const n = i + 1;
          if (i < state.hintsUsed) {
            return `<li class="hint open"><span class="label">${esc(t('hints.hint', { n }))}</span><p>${esc(ct(`hints.${hintId(h)}`))}</p></li>`;
          }
          if (hintPhase(h) > state.unlocked) {
            return `<li class="hint locked"><span class="muted small">🔒 ${esc(t('hints.phaseLocked', { n }))}</span></li>`;
          }
          const next = i === state.hintsUsed;
          return `<li class="hint locked">
            <button class="btn ${next ? 'secondary' : 'ghost'}" data-action="hint" data-n="${n}" ${next ? '' : 'disabled'}>🔒 ${esc(t('hints.reveal', { n }))}</button>
            ${next ? '' : `<span class="muted small">${esc(t('hints.locked'))}</span>`}
          </li>`;
        })
        .join('')}
    </ol>`;
}

function optionLabel(question, option) {
  return question.id === 'who' ? suspectName(option) : ct(`questions.${question.id}.options.${option}`);
}

function renderAccuse() {
  if (caseData.checkpoint && state.unlocked < 2) {
    return `<h2>${esc(t('accuse.title'))}</h2><p class="muted">🔒 ${esc(t('checkpoint.accuseLocked'))}</p>`;
  }
  return `
    <h2>${esc(t('accuse.title'))}</h2>
    <p class="muted">${esc(t('accuse.lead'))}</p>
    <form class="accuse" data-form="accuse">
      ${caseData.questions
        .map(
          (q, qi) => `
        <fieldset>
          <legend>${qi + 1}. ${esc(ct(`questions.${q.id}.label`))}</legend>
          ${q.options
            .map(
              (opt) => `
            <label class="choice">
              <input type="radio" name="${q.id}" value="${opt}" ${state.draft[q.id] === opt ? 'checked' : ''}>
              <span>${esc(optionLabel(q, opt))}</span>
            </label>`
            )
            .join('')}
        </fieldset>`
        )
        .join('')}
      <button type="submit" class="btn danger big">${esc(t('accuse.submit'))}</button>
    </form>`;
}

function renderPlay() {
  const tabs = ['evidence', 'notebook', 'hints', 'accuse'];
  const icons = { evidence: '📁', notebook: '📝', hints: '💡', accuse: '⚖️' };
  const body = { evidence: renderEvidenceList, notebook: renderNotebook, hints: renderHints, accuse: renderAccuse }[state.tab]();
  app.innerHTML = `
    <header class="topbar">
      <button class="icon-btn" data-action="home" aria-label="${esc(t('app.name'))}">←</button>
      <span class="case-title">${esc(ct('title'))}</span>
      <span class="timer" id="timer">⏱ ${formatTime(elapsedMs())}</span>
    </header>
    <main class="screen play">${body}</main>
    <nav class="tabbar">
      ${tabs
        .map(
          (tab) => `<button class="${state.tab === tab ? 'on' : ''}" data-action="tab" data-tab="${tab}">
            <span aria-hidden="true">${icons[tab]}</span>${esc(t(`tabs.${tab}`))}${tab === 'hints' && state.hintsUsed ? ` <small>${state.hintsUsed}</small>` : ''}
          </button>`
        )
        .join('')}
    </nav>`;
  startTimer();
}

// ---------- evidence viewer ----------

// Never leave the viewer blank: if content and code are out of sync, ask for a reload.
function safeEvidenceBody(ev) {
  try {
    return renderEvidenceBody(ev);
  } catch (err) {
    console.error('Evidence render failed', ev.id, err);
    return `<div class="empty-state"><p>${esc(t('evidence.loadError'))}</p>
      <button class="btn primary" type="button" onclick="location.reload()">${esc(t('evidence.reload'))}</button></div>`;
  }
}

function renderEvidenceBody(ev) {
  const k = (key) => ct(`evidence.${ev.id}.${key}`);
  switch (ev.type) {
    case 'document':
      return `
        <article class="doc-paper">
          <header>
            <span>${esc(k('agency'))}</span>
            <span>${esc(k('caseNo'))} · ${esc(k('date'))}</span>
          </header>
          <h3>${esc(k('title'))}</h3>
          <dl>${k('fields').map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>
          <h4>${esc(t('evidence.findings'))}</h4>
          <ol>${k('findings').map((f) => `<li>${esc(f)}</li>`).join('')}</ol>
          <footer><span>${esc(t('evidence.signed'))}: ${esc(k('signature'))}</span><span>${esc(t('evidence.page'))}</span></footer>
        </article>`;
    case 'receipt':
      return `
        <article class="receipt">
          <p class="center strong">${esc(k('venue'))}</p>
          <p class="center">${esc(k('event'))}<br>${esc(k('date'))}</p>
          <hr>
          <table>
            <thead><tr>${k('columns').map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
            <tbody>${k('lines')
              .map((l) => `<tr><td>${esc(l.time)}</td><td>${esc(l.who)}</td><td>${esc(l.item)}</td><td>${esc(l.service)}</td></tr>`)
              .join('')}</tbody>
          </table>
          <hr>
          <p class="center small">${esc(k('footer'))}</p>
        </article>`;
    case 'image':
      return `${mediaImage(ev.src, k('alt'), { timestamp: k('timestamp'), variant: ev.variant || (ev.id === 'cloakroom-cctv' ? 'cctv' : 'photo') })}
        ${peopleLine(ev)}
        <p class="caption">${esc(k('caption'))}</p>`;
    case 'video':
      return `
        <div class="video-wrap">
          <video controls playsinline preload="metadata" poster="${esc(caseUrl(ev.poster || ''))}" data-fallback>
            <source src="${esc(caseUrl(ev.src))}" type="video/mp4">
          </video>
          <div class="video-fallback" hidden>
            ${mediaImage(ev.poster, k('alt'), { timestamp: k('timestamp'), label: t('evidence.videoMissing'), variant: 'photo' })}
          </div>
        </div>
        ${peopleLine(ev)}
        <p class="caption">${esc(k('caption'))}</p>`;
    case 'messages':
      return `
        <div class="phone">
          <div class="phone-notch"></div>
          ${k('threads')
            .map(
              (th) => `
            <section class="thread">
              <h4>${esc(th.contact)}</h4>
              ${th.messages
                .map(
                  (m) => `
                <div class="bubble ${m.from === 'me' ? 'me' : 'them'}">
                  <p>${esc(m.text)}</p>
                  <span class="bubble-meta">${esc(m.time)}${m.status ? ` · ${esc(m.status)}` : ''}</span>
                </div>`
                )
                .join('')}
            </section>`
            )
            .join('')}
        </div>`;
    case 'statements':
      return `
        <article class="doc-paper transcript">
          <header><span>${esc(k('header'))}</span></header>
          <h3>${esc(k('title'))}</h3>
          ${k('entries')
            .map((e) => `<section><h4>${esc(e.name)} <small>(${esc(e.role)})</small></h4><p>“${esc(e.text)}”</p></section>`)
            .join('')}
        </article>`;
    case 'phones': {
      const phones = k('phones');
      const initial = (name) => esc(String(name).replace(/[^\p{L}\p{N}]/gu, '').charAt(0).toUpperCase() || '#');
      const bubbles = (th) =>
        th.messages
          .map(
            (m) => `
            <div class="bubble ${m.from === 'me' ? 'me' : 'them'}">
              <p>${esc(m.text)}</p>
              <span class="bubble-meta">${esc(m.time)}${m.status ? ` · ${esc(m.status)}` : ''}</span>
            </div>`
          )
          .join('');
      // Inbox first, like a real phone: newest conversation on top.
      const inbox = (ph, pi) => {
        const rows = ph.threads
          .map((th, ti) => ({ th, ti, last: th.messages[th.messages.length - 1] }))
          .sort((a, b) => b.last.time.localeCompare(a.last.time));
        return `
          <ul class="inbox" data-inbox>
            ${rows
              .map(
                ({ th, ti, last }) => `
              <li><button type="button" data-viewer="thread" data-phone-i="${pi}" data-thread="${ti}">
                <span class="avatar">${initial(th.contact)}</span>
                <span class="inbox-main">
                  <span class="inbox-top"><strong>${esc(th.contact)}</strong><time>${esc(last.time)}</time></span>
                  <span class="inbox-preview">${last.from === 'me' ? esc(k('you')) + ': ' : ''}${esc(last.text)}</span>
                </span>
              </button></li>`
              )
              .join('')}
          </ul>`;
      };
      const threads = (ph, pi) =>
        ph.threads
          .map(
            (th, ti) => `
          <section class="thread" data-thread-view="${ti}" hidden>
            <header class="thread-head">
              <button type="button" class="thread-back" data-viewer="inbox" data-phone-i="${pi}" aria-label="${esc(k('back'))}">‹ ${esc(k('back'))}</button>
              <span class="avatar small">${initial(th.contact)}</span>
              <strong>${esc(th.contact)}</strong>
            </header>
            ${bubbles(th)}
          </section>`
          )
          .join('');
      return `
        <div class="phone-picker" role="tablist" aria-label="${esc(k('pick'))}">
          ${phones
            .map(
              (ph, i) =>
                `<button role="tab" class="skin-${ph.skin}${i ? '' : ' on'}" aria-selected="${!i}" data-viewer="phone" data-index="${i}">${esc(ph.owner)}</button>`
            )
            .join('')}
        </div>
        ${phones
          .map(
            (ph, i) => `
          <div class="phone skin-${ph.skin}" data-phone="${i}" ${i ? 'hidden' : ''}>
            <div class="phone-notch"></div>
            <h4 class="phone-title" data-phone-title>📱 ${esc(ph.owner)} · ${esc(k('messagesApp'))}</h4>
            ${inbox(ph, i)}
            ${threads(ph, i)}
          </div>`
          )
          .join('')}`;
    }
    case 'floorplan':
      return renderFloorPlan(ev, k);
    case 'table': {
      const notes = opt(`evidence.${ev.id}.notes`);
      return `
        <article class="doc-paper table-doc">
          <header><span>${esc(k('header'))}</span><span>${esc(opt(`evidence.${ev.id}.meta`) || '')}</span></header>
          <h3>${esc(k('title'))}</h3>
          ${ev.src ? mediaImage(ev.src, k('alt'), { variant: ev.variant || 'photo' }) : ''}
          <div class="scroll">
            <table>
              <thead><tr>${k('columns').map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
              <tbody>${k('rows').map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>
          </div>
          ${notes ? `<ul class="table-notes">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
        </article>`;
    }
    case 'calllog': {
      const dirs = k('directions');
      const arrows = { out: '↗', in: '↙', missed: '✕' };
      return `
        <div class="phone">
          <div class="phone-notch"></div>
          <h4 class="phone-title">${esc(k('owner'))}</h4>
          <ul class="calls">
            ${k('calls')
              .map(
                (c) => `
              <li class="call ${c.dir}">
                <span class="call-dir" aria-label="${esc(dirs[c.dir])}">${arrows[c.dir]}</span>
                <span class="call-main"><strong>${esc(c.contact)}</strong><small>${esc(dirs[c.dir])}${c.duration ? ` · ${esc(c.duration)}` : ''}</small></span>
                <time>${esc(c.time)}</time>
              </li>`
              )
              .join('')}
          </ul>
        </div>`;
    }
    case 'audio':
      return `
        <div class="voicemail">
          <p class="vm-meta">${esc(k('meta'))}</p>
          <div class="vm-head">
            <strong>${esc(k('from'))}</strong>
            <span>${esc(k('time'))} · ${esc(k('duration'))}</span>
          </div>
          <div class="vm-player">
            <audio controls preload="metadata" src="${esc(caseUrl(ev.src))}" data-fallback></audio>
            <div class="vm-wave" aria-hidden="true">${Array.from({ length: 48 }, (_, i) => `<i style="height:${20 + Math.round(70 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.45)))}%"></i>`).join('')}</div>
          </div>
          <h4>${esc(k('transcriptTitle'))}</h4>
          <ol class="vm-lines">
            ${k('lines')
              .map(
                (l) => `<li class="${l.who ? '' : 'sound'}"><time>${esc(l.t)}</time><p>${l.who ? `<b>${esc(l.who)}:</b> ` : ''}${esc(l.text)}</p></li>`
              )
              .join('')}
          </ol>
        </div>`;
    case 'email': {
      const lb = k('labels');
      const reply = opt(`evidence.${ev.id}.reply`);
      const rows = opt(`evidence.${ev.id}.rows`);
      return `
        <article class="email">
          <h3>${esc(k('subject'))}</h3>
          <dl class="email-head">
            <dt>${esc(lb.from)}</dt><dd>${esc(k('from'))}</dd>
            <dt>${esc(lb.to)}</dt><dd>${esc(k('to'))}</dd>
            <dt>${esc(lb.date)}</dt><dd>${esc(k('date'))}</dd>
          </dl>
          ${k('body').map((p) => `<p>${esc(p)}</p>`).join('')}
          ${rows ? `<div class="attachment">
            <span class="label">📎 ${esc(lb.attachment)}</span>
            <div class="scroll">
              <table>
                <thead><tr>${k('columns').map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
                <tbody>${k('rows').map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody>
              </table>
            </div>
            <p class="strong">${esc(k('total'))}</p>
          </div>` : ''}
          ${opt(`evidence.${ev.id}.status`) ? `<p class="email-status">${esc(k('status'))}</p>` : ''}
          ${reply ? `<section class="email-reply">
            <span class="label">${esc(lb.reply)} · ${esc(reply.from)} · ${esc(reply.date)}</span>
            ${reply.body.map((p) => `<p>${esc(p)}</p>`).join('')}
          </section>` : ''}
        </article>`;
    }
    case 'social':
      return `
        <div class="story">
          <div class="story-bars"><i></i></div>
          <div class="story-head">
            <span class="story-avatar" aria-hidden="true">${esc(String(k('username')).charAt(0).toUpperCase())}</span>
            <strong>${esc(k('username'))}</strong>
            <span>${esc(k('time'))}</span>
          </div>
          <span class="story-loc">📍 ${esc(k('location'))}</span>
          ${mediaImage(ev.src, k('alt'), { variant: 'story-media' })}
          <p class="story-text">${esc(k('text'))}</p>
        </div>
        ${peopleLine(ev)}
        <p class="caption">${esc(k('caption'))}</p>`;
    default:
      return '';
  }
}

function renderFloorPlan(ev, k) {
  const names = k('rooms');
  const label = (room) => {
    const lines = names[room.id].split('\n');
    const cx = room.x + room.w / 2;
    const cy = (room.labelY ?? room.y + room.h / 2) - ((lines.length - 1) * 11) / 2;
    const size = room.kind === 'marker' ? 8 : 11;
    const y = room.kind === 'marker' ? room.y - 4 : cy + 4;
    return `<text x="${cx}" y="${y}" font-size="${size}" text-anchor="middle">${lines
      .map((ln, i) => `<tspan x="${cx}" dy="${i ? 11 : 0}">${esc(ln)}</tspan>`)
      .join('')}</text>`;
  };
  const shapes = ev.rooms
    .map(
      (r) => `
      <g class="fp-${r.kind}${r.highlight ? ' fp-hl' : ''}">
        <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${r.kind === 'marker' ? 2 : 3}"/>
        ${r.cam ? `<circle class="fp-cam" cx="${r.x + r.w - 9}" cy="${r.y + 9}" r="4"/>` : ''}
        ${label(r)}
      </g>`
    )
    .join('');
  const doors = ev.doors.map(([x, y]) => `<rect class="fp-door" x="${x - 6}" y="${y - 3}" width="12" height="6" rx="1"/>`).join('');
  return `
    <article class="doc-paper floorplan">
      <header><span>${esc(k('header'))}</span></header>
      <h3>${esc(k('title'))}</h3>
      <svg viewBox="${ev.viewBox}" role="img" aria-label="${esc(k('title'))}">${shapes}${doors}</svg>
      <ul>${k('notes').map((n) => `<li>${esc(n)}</li>`).join('')}</ul>
    </article>`;
}

function openEvidence(id) {
  const list = visibleEvidence();
  const index = list.findIndex((e) => e.id === id);
  const ev = list[index];
  if (!ev) return;
  if (!state.opened.includes(id)) {
    state.opened.push(id);
    saveState();
  }
  closeViewer();
  const viewer = document.createElement('div');
  viewer.className = 'viewer';
  viewer.setAttribute('role', 'dialog');
  viewer.setAttribute('aria-modal', 'true');
  const prev = list[index - 1];
  const next = list[index + 1];
  viewer.innerHTML = `
    <header class="viewer-bar">
      <span>${esc(t('evidence.number', { n: evidenceNumber(ev) }))} · ${esc(ct(`evidence.${id}.title`))}</span>
      <button class="icon-btn" data-viewer="close" aria-label="${esc(t('evidence.close'))}">✕</button>
    </header>
    <div class="viewer-body type-${ev.type}">${safeEvidenceBody(ev)}</div>
    <footer class="viewer-nav">
      <button class="btn ghost" data-viewer="go" data-id="${prev ? prev.id : ''}" ${prev ? '' : 'disabled'}>← ${esc(t('evidence.prev'))}</button>
      <button class="btn ghost" data-viewer="go" data-id="${next ? next.id : ''}" ${next ? '' : 'disabled'}>${esc(t('evidence.next'))} →</button>
    </footer>`;
  viewer.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-viewer]');
    if (!btn) return;
    if (btn.dataset.viewer === 'phone') {
      const i = btn.dataset.index;
      viewer.querySelectorAll('[data-viewer="phone"]').forEach((b) => {
        const on = b.dataset.index === i;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', on);
      });
      viewer.querySelectorAll('[data-phone]').forEach((ph) => {
        ph.hidden = ph.dataset.phone !== i;
        showInbox(ph);
      });
      return;
    }
    if (btn.dataset.viewer === 'thread' || btn.dataset.viewer === 'inbox') {
      const ph = viewer.querySelector(`[data-phone="${btn.dataset.phoneI}"]`);
      if (btn.dataset.viewer === 'inbox') showInbox(ph);
      else {
        ph.querySelector('[data-inbox]').hidden = true;
        ph.querySelector('[data-phone-title]').hidden = true;
        ph.querySelectorAll('[data-thread-view]').forEach((th) => (th.hidden = th.dataset.threadView !== btn.dataset.thread));
        ph.querySelector('.thread-back').focus();
      }
      viewer.querySelector('.viewer-body').scrollTop = 0;
      return;
    }
    if (btn.dataset.viewer === 'close') {
      closeViewer();
      render();
    } else if (btn.dataset.id) openEvidence(btn.dataset.id);
  });
  document.body.appendChild(viewer);
  document.body.classList.add('no-scroll');
  wireFallbacks(viewer);
  viewer.querySelector('[data-viewer="close"]').focus();
}

function showInbox(ph) {
  ph.querySelector('[data-inbox]').hidden = false;
  ph.querySelector('[data-phone-title]').hidden = false;
  ph.querySelectorAll('[data-thread-view]').forEach((th) => (th.hidden = true));
}

function closeViewer() {
  document.querySelector('.viewer')?.remove();
  document.body.classList.remove('no-scroll');
}

// ---------- reveal ----------

function scoreAnswers() {
  return caseData.questions.filter((q) => state.answers[q.id] === q.answer).length;
}

function ratingId(correct) {
  return caseData.ratings.find((r) => correct >= r.min).id;
}

function renderReveal() {
  const correct = scoreAnswers();
  const total = caseData.questions.length;
  const rating = ratingId(correct);
  app.innerHTML = `
    <section class="screen reveal">
      <h2>${esc(t('reveal.title'))}</h2>
      <div class="verdict rating-${rating}">
        <span class="verdict-stamp">${esc(t(`reveal.ratings.${rating}`))}</span>
        <dl class="stats">
          <div><dt>${esc(t('reveal.correct'))}</dt><dd>${esc(t('reveal.score', { correct, total }))}</dd></div>
          <div><dt>${esc(t('reveal.time'))}</dt><dd>${formatTime(elapsedMs())}</dd></div>
          <div><dt>${esc(t('reveal.hintsUsed'))}</dt><dd>${state.hintsUsed ? `${state.hintsUsed}/${caseData.hints.length}` : esc(t('reveal.noHints'))}</dd></div>
          ${caseData.checkpoint ? `<div><dt>${esc(t('reveal.checkpointMisses'))}</dt><dd>${state.checkpointMisses}</dd></div>` : ''}
        </dl>
      </div>
      <ol class="answers">
        ${caseData.questions
          .map((q) => {
            const ok = state.answers[q.id] === q.answer;
            return `
            <li class="${ok ? 'ok' : 'bad'}">
              <strong>${esc(ct(`questions.${q.id}.label`))}</strong>
              <span>${esc(t('reveal.yourAnswer'))}: ${esc(optionLabel(q, state.answers[q.id]))} <b>${ok ? '✓' : '✕'}</b></span>
              ${ok ? '' : `<span class="right">${esc(t('reveal.correctAnswer'))}: ${esc(optionLabel(q, q.answer))}</span>`}
            </li>`;
          })
          .join('')}
      </ol>
      <div class="paper">
        <p class="strong">${esc(ct('solution.summary'))}</p>
        <h3>${esc(t('reveal.reconstruction'))}</h3>
        <ol class="timeline">
          ${ct('solution.reconstruction').map((r) => `<li><time>${esc(r.time)}</time><span>${esc(r.text)}</span></li>`).join('')}
        </ol>
        <h3>${esc(ct('solution.contradictionsTitle'))}</h3>
        <ol>${ct('solution.contradictions').map((c) => `<li>${esc(c)}</li>`).join('')}</ol>
        <h3>${esc(ct('solution.redHerringsTitle'))}</h3>
        <ul>${ct('solution.redHerrings').map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      </div>
      <button class="btn primary big" data-action="share">${esc(t('reveal.share'))}</button>
      ${renderNextCase()}
      <button class="btn ghost" data-action="restart">${esc(t('reveal.playAgain'))}</button>
    </section>`;
}

function renderNextCase() {
  const next = caseData.next && library.find((c) => c.id === caseData.next);
  if (next) {
    return `
      <a class="next-case available" href="#${esc(next.id)}">
        <span class="label">${esc(t('reveal.next'))} · ${esc(t('start.caseLabel', { number: next.data.number }))}</span>
        <strong>${esc(next.ct('title'))}</strong>
        <p>${esc(next.ct('tagline'))}</p>
        <span class="btn primary">${esc(t('reveal.playNext'))} →</span>
      </a>`;
  }
  const title = opt('next.title');
  if (!title) return '';
  return `
    <div class="next-case">
      <span class="label">${esc(t('reveal.next'))} · ${esc(t('reveal.comingSoon'))}</span>
      <strong>${esc(title)}</strong>
      <p>${esc(ct('next.text'))}</p>
    </div>`;
}

async function shareResult() {
  const correct = scoreAnswers();
  const text = t('reveal.shareText', {
    title: ct('title'),
    rating: t(`reveal.ratings.${ratingId(correct)}`),
    correct,
    total: caseData.questions.length,
    time: formatTime(elapsedMs()),
    hints: state.hintsUsed,
    maxHints: caseData.hints.length,
  });
  const url = location.origin + location.pathname;
  if (navigator.share) {
    try {
      await navigator.share({ text, url });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast(t('reveal.shared'));
  } catch {
    await dialog({ text: `${text} ${url}`, cancel: false });
  }
}

// ---------- timer ----------

function startTimer() {
  stopTimer();
  timerId = setInterval(() => {
    const el = document.getElementById('timer');
    if (el) el.textContent = `⏱ ${formatTime(elapsedMs())}`;
  }, 1000);
}

function stopTimer() {
  if (timerId) clearInterval(timerId);
  timerId = null;
}

// ---------- routing ----------

let showStart = true;

function render() {
  stopTimer();
  if (!CASE_ID) renderLibrary();
  else if (showStart) renderStart();
  else if (state.phase === 'intro') renderIntro();
  else if (state.phase === 'play') renderPlay();
  else if (state.phase === 'done') renderReveal();
  else renderStart();
  wireFallbacks(app);
  window.scrollTo(0, 0);
}

app.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const { action } = btn.dataset;
  switch (action) {
    case 'begin':
      showStart = false;
      if (state.phase === 'start') update({ phase: 'intro' });
      else render();
      break;
    case 'restart':
      if (await dialog({ text: t('start.restartConfirm'), ok: t('start.restart') })) {
        state = freshState();
        saveState();
        showStart = true;
        render();
      }
      break;
    case 'open-file':
      update({ phase: 'play', startedAt: state.startedAt || Date.now() });
      break;
    case 'home':
      showStart = true;
      render();
      break;
    case 'tab':
      update({ tab: btn.dataset.tab });
      break;
    case 'open-evidence':
      openEvidence(btn.dataset.id);
      break;
    case 'mark':
      update({ marks: { ...state.marks, [btn.dataset.id]: btn.dataset.status } });
      break;
    case 'hint': {
      const n = Number(btn.dataset.n);
      if (n !== state.hintsUsed + 1) break;
      if (await dialog({ text: t('hints.confirm', { n }), ok: t('hints.reveal', { n }) })) update({ hintsUsed: n });
      break;
    }
    case 'share':
      shareResult();
      break;
  }
});

app.addEventListener('input', (e) => {
  if (e.target.id === 'notes') {
    state.notes = e.target.value;
    saveState();
  }
});

app.addEventListener('change', (e) => {
  if (e.target.matches('form[data-form="accuse"] input[type="radio"]')) {
    state.draft = { ...state.draft, [e.target.name]: e.target.value };
    saveState();
  }
});

app.addEventListener('submit', async (e) => {
  if (e.target.matches('form[data-form="checkpoint"]')) {
    e.preventDefault();
    const choice = new FormData(e.target).get('checkpoint');
    if (!choice) {
      toast(t('checkpoint.pick'));
      return;
    }
    if (choice === caseData.checkpoint.answer) {
      update({ unlocked: 2 });
      await dialog({ text: ct('checkpoint.unlockedText'), ok: t('checkpoint.continue'), cancel: false });
      document.querySelector('.phase-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      update({ checkpointMisses: state.checkpointMisses + 1 });
      toast(t('checkpoint.wrong'));
    }
    return;
  }
  if (!e.target.matches('form[data-form="accuse"]')) return;
  e.preventDefault();
  const complete = caseData.questions.every((q) => state.draft[q.id]);
  if (!complete) {
    toast(t('accuse.incomplete'));
    return;
  }
  if (await dialog({ text: t('accuse.confirm'), ok: t('accuse.submit') })) {
    update({ answers: { ...state.draft }, finishedAt: Date.now(), phase: 'done' });
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.querySelector('.viewer')) {
    closeViewer();
    render();
  }
});

// ---------- boot ----------

async function loadLibrary() {
  const index = await fetch('cases/index.json', { cache: 'no-cache' }).then((r) => r.json());
  library = await Promise.all(
    index.cases.map(async (id) => {
      const [strings, data] = await Promise.all([
        loadLocale(`cases/${id}/locales`, lang),
        fetch(`cases/${id}/case.json`, { cache: 'no-cache' }).then((r) => r.json()),
      ]);
      return { id, data, ct: makeTranslator(strings) };
    })
  );
}

function selectCase(id) {
  const entry = library.find((c) => c.id === id);
  closeViewer();
  if (!entry) {
    CASE_ID = null;
    document.title = t('app.name');
  } else {
    CASE_ID = id;
    CASE_BASE = `cases/${id}`;
    STORAGE_KEY = `case:${id}`;
    ct = entry.ct;
    caseData = entry.data;
    state = loadState();
    showStart = true;
    document.title = `${ct('title')} · ${t('app.name')}`;
  }
  render();
}

window.addEventListener('hashchange', () => selectCase(decodeURIComponent(location.hash.slice(1))));

async function boot() {
  lang = detectLang();
  document.documentElement.lang = lang;
  try {
    t = makeTranslator(await loadLocale('locales', lang));
    await loadLibrary();
    selectCase(decodeURIComponent(location.hash.slice(1)));
  } catch (err) {
    console.error(err);
    app.innerHTML = `<p class="error">Error: ${esc(err.message)}</p>`;
  }
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW registration failed', err));
    // Reload once when a new service worker takes over, so old code never runs with new content.
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) { reloaded = true; location.reload(); }
    });
  });
}

boot();
