/* AI 단톡방 — 화면과 이벤트 */

import {
  AI_ORDER, AI_INFO, GEMINI_MODELS, HASA_MODELS, EXAONE_MODELS, FONT_SCALES,
  QUICK_ROOM_SUGGESTIONS, QUICK_PROMPTS,
  loadSettings, saveSettings, loadRooms, saveRooms, loadMessages, saveMessages, loadActive, saveActive,
  loadGlobalPrompt, saveGlobalPrompt,
  ATTACH_MAX_CHARS, DEFAULT_ATTACH_PROMPT, fmtChars, toSyncMessage, unwireMessage, splitAttachmentText,
  uid, newRoom, fmtTime, fmtDateTime, fmtDay, fmtShort, fileStamp, safeFileName,
  buildTranscriptMd, latestSummary, buildSummaryMd, escapeHtml, renderMarkdown, downloadText, stripImpersonation
} from './store.js';

import {
  availability, hasProxy, buildSystemPrompt, buildSummarySystemPrompt, buildHistory, buildSummaryInput,
  callAI, describeError, pingProxy, pullRooms, pushRooms, saveMdToDrive
} from './api.js';

const ICON = {
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="9" y="9" width="11" height="11"/><path d="M5 15V4h11"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>',
  clip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M20 11.5l-7.8 7.8a4.6 4.6 0 0 1-6.5-6.5l8-8a3 3 0 0 1 4.2 4.2l-7.8 7.8a1.5 1.5 0 0 1-2.1-2.1l7.1-7.1"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
};

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ATTACH_PREVIEW_CHARS = 700;

const state = {
  settings: loadSettings(),
  globalPrompt: loadGlobalPrompt(),
  rooms: loadRooms(),
  messages: loadMessages(),
  activeRoomId: loadActive(),
  isRunning: false,
  stopRequested: false,
  abortController: null,
  attachment: null,
  pending: [],
  editingRoomId: null,
  confirmRoomId: null,
  syncing: false,
  syncState: { kind: 'idle', error: '' },
  lastSyncAt: 0,
  toastTimer: null
};

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

/* ---------------------------------------------------------------- 시작 */

function init() {
  ensureRooms();
  applyTheme(currentTheme(), false);
  applyFontScale(state.settings.fontScale, false);
  bindEvents();
  renderAll(true);
  autoGrow();
  registerSW();
  if (hasProxy(state.settings)) syncNow();
  setInterval(() => {
    if (document.visibilityState === 'visible' && hasProxy(state.settings) && !state.isRunning && !state.syncing) syncNow();
  }, 20000);
  setInterval(updatePendingElapsed, 500);
  window.addEventListener('focus', () => {
    if (hasProxy(state.settings) && !state.isRunning && !state.syncing) syncNow();
  });
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

/* ---------------------------------------------------------------- 새로고침 */

function withTimeout(promise, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    setTimeout(() => finish(undefined), ms);
    Promise.resolve(promise).then(finish, () => finish(undefined));
  });
}

/* 새로고침 버튼: SW 업데이트 시도 → ai-room-* 정적 캐시 삭제 → 최신 버전으로 새로고침.
   localStorage(ai_room_* · airoom.* · 공통 지침 · 방/대화)는 건드리지 않는다.
   SW/CacheStorage 미지원 환경에서도 그대로 reload 된다. */
async function refreshApp() {
  const btn = $('#btnRefreshApp');
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }

  try {
    // 1) 등록된 서비스 워커가 있으면 업데이트 시도 (미지원/미등록이어도 조용히 넘어감)
    try {
      if ('serviceWorker' in navigator && navigator.serviceWorker) {
        const sw = navigator.serviceWorker;
        let regs = null;
        if (typeof sw.getRegistrations === 'function') regs = await withTimeout(sw.getRegistrations(), 800);
        if ((!regs || !regs.length) && typeof sw.getRegistration === 'function') {
          const one = await withTimeout(sw.getRegistration(), 800);
          if (one) regs = [one];
        }
        if (regs && regs.length) {
          await Promise.all(regs.map((reg) => (reg && typeof reg.update === 'function' ? withTimeout(reg.update(), 2500) : null)));
        }
      }
    } catch (_) {}

    // 2) 이 앱의 정적 자산 캐시(ai-room-*)만 삭제 — 다른 캐시와 localStorage는 그대로 둔다
    try {
      if (typeof caches !== 'undefined' && caches && typeof caches.keys === 'function') {
        const keys = await withTimeout(caches.keys(), 1500);
        const mine = (Array.isArray(keys) ? keys : []).filter((k) => String(k).indexOf('ai-room-') === 0);
        await Promise.all(mine.map((k) => (typeof caches.delete === 'function' ? withTimeout(caches.delete(k), 1500) : null)));
      }
    } catch (_) {}
  } finally {
    // 3) 최신 버전으로 즉시 다시 로드
    window.location.reload();
  }
}

/* ---------------------------------------------------------------- 방 상태 */

function visibleRooms() {
  return state.rooms.filter((r) => !r.deleted);
}
function activeRoom() {
  return visibleRooms().find((r) => r.id === state.activeRoomId) || null;
}
function roomById(id) {
  return state.rooms.find((r) => r.id === id) || null;
}

function ensureRooms() {
  if (!visibleRooms().length) {
    const r = newRoom('자유 토론', '');
    r.auto = true; // 아직 아무것도 안 한 자동 방 — 첫 동기화 때 원격 방이 있으면 이쪽을 버린다
    r.dirty = true;
    state.rooms.push(r);
    state.messages[r.id] = state.messages[r.id] || [];
    state.activeRoomId = r.id;
    persistRooms(); persistMessages(); saveActive(r.id);
  }
  if (!activeRoom()) {
    state.activeRoomId = visibleRooms()[0].id;
    saveActive(state.activeRoomId);
  }
}

function persistRooms() { saveRooms(state.rooms); }
function persistMessages() { saveMessages(state.messages); }

/* ---------------------------------------------------------------- 글자 크기 */

function applyFontScale(scale, persist) {
  const n = Number(scale);
  const safe = FONT_SCALES.includes(n) ? n : 100;
  state.settings.fontScale = safe;
  document.documentElement.style.setProperty('--scale', String(safe / 100));
  $$('#fontSeg .fs-btn').forEach((b) => {
    const on = Number(b.dataset.scale) === safe;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (persist !== false) saveSettings(state.settings);
}

/* ---------------------------------------------------------------- 테마 (다크 ↔ 라이트) */

const THEME_KEY = 'airoom.theme';

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function applyTheme(theme, persist) {
  const t = theme === 'light' ? 'light' : 'dark';
  const isLight = t === 'light';
  document.documentElement.setAttribute('data-theme', t);
  const btn = $('#themeToggle');
  if (btn) {
    btn.setAttribute('aria-label', isLight ? '다크 모드로 전환' : '라이트 모드로 전환');
    btn.setAttribute('title', isLight ? '다크 모드' : '라이트 모드');
    btn.setAttribute('aria-pressed', isLight ? 'true' : 'false');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', isLight ? '#eef1f6' : '#070b14');
  if (persist !== false) {
    try { localStorage.setItem(THEME_KEY, t); } catch (_) {}
  }
}

function toggleTheme() {
  applyTheme(currentTheme() === 'light' ? 'dark' : 'light', true);
}

/* ---------------------------------------------------------------- 렌더 */

function renderAll(forceScroll) {
  renderRoomHeader();
  renderSideRooms();
  renderAiChips();
  renderMessages(!!forceScroll);
  renderRoomListModal();
  renderAttachBar();
  updateComposerState();
  updateSyncBadge();
  updateSideFoot();
}

function renderRoomHeader() {
  const room = activeRoom();
  $('#roomNameLabel').textContent = room ? room.name : '방 없음';
  document.title = room ? `${room.name} · AI 단톡방` : 'AI 단톡방';
  const topic = $('#roomTopic');
  if (topic) {
    if (room && room.topic && room.topic.trim()) { topic.hidden = false; topic.textContent = room.topic.trim(); }
    else { topic.hidden = true; topic.textContent = ''; }
  }
}

function roomMeta(room) {
  const n = (state.messages[room.id] || []).filter((m) => m.role !== 'note').length;
  return `대화 ${n} · ${fmtShort(room.updatedAt)}`;
}

function renderSideRooms() {
  const ul = $('#sideRooms');
  if (!ul) return;
  ul.innerHTML = '';
  const list = visibleRooms().slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const room of list) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'side-room' + (room.id === state.activeRoomId ? ' on' : '');
    btn.dataset.room = room.id;
    btn.innerHTML = `<span class="side-room-name">${escapeHtml(room.name)}</span><span class="side-room-meta">${escapeHtml(roomMeta(room))}</span>`;
    li.appendChild(btn);
    ul.appendChild(li);
  }
}

function renderAiChips() {
  const wrap = $('#aiRow');
  if (!wrap) return;
  const room = activeRoom();
  wrap.innerHTML = '';
  if (room) {
    for (const id of AI_ORDER) {
      const info = AI_INFO[id];
      const on = !room.participants || room.participants[id] !== false;
      const st = availability(id, state.settings);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ai-chip ai-' + id + (on ? ' on' : '');
      btn.dataset.ai = id;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.title = st === 'ready'
        ? `${info.name} · ${info.roleName} (누르면 켜기/끄기)`
        : st === 'nokey'
          ? `${info.name} 키가 없어요 — 설정에서 입력`
          : `${info.name}은 Apps Script 웹앱 URL을 넣으면 불러요`;
      btn.innerHTML = `<span class="ai-dot ${st}"></span><span class="ai-chip-name">${info.name}</span><span class="ai-chip-role">${info.roleName}</span>`;
      wrap.appendChild(btn);
    }
  }
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.id = 'syncBadge';
  badge.className = 'syncbadge';
  badge.setAttribute('aria-label', '동기화 상태');
  wrap.appendChild(badge);
}

function attachBadgeHtml(file) {
  if (!file) return '';
  const bits = [`${file.name || '첨부'} · ${fmtChars(file.chars)}자`];
  if (Number(file.total) > 1) bits.push(`${Number(file.part) || 1}/${Number(file.total)}부`);
  if (file.truncated) bits.push(`앞 ${fmtChars(ATTACH_MAX_CHARS)}자만 전달`);
  if (file.syncCut) bits.push('동기화된 일부');
  const label = `[첨부: ${bits.join(' · ')}]`;
  const src = String(file.text == null ? '' : file.text);
  const preview = src.length > ATTACH_PREVIEW_CHARS
    ? src.slice(0, ATTACH_PREVIEW_CHARS) + `\n… (앞 ${fmtChars(ATTACH_PREVIEW_CHARS)}자 미리보기 · 파일 본문 ${fmtChars(src.length)}자)`
    : src;
  return `<details class="attach-box"><summary class="attach-badge">${escapeHtml(label)}</summary>`
    + `<pre class="attach-preview">${escapeHtml(preview)}</pre></details>`;
}

function messageNode(m) {
  const el = document.createElement('div');
  el.dataset.id = m.id || '';
  if (m.role === 'user') {
    el.className = 'msg msg-user';
    el.innerHTML = `<div class="msg-head"><span class="msg-who">나</span><span class="msg-time">${fmtTime(m.ts)}</span></div>`
      + (String(m.text || '').trim() ? `<div class="msg-body">${escapeHtml(m.text).replace(/\n/g, '<br>')}</div>` : '')
      + attachBadgeHtml(m.file);
  } else if (m.role === 'ai' || m.role === 'summary') {
    const info = AI_INFO[m.ai] || { name: m.ai || 'AI', roleName: '' };
    el.className = 'msg ' + (m.role === 'summary' ? 'msg-summary' : 'msg-ai' + (m.ai ? ' ai-' + m.ai : ''));
    const who = m.role === 'summary' ? '핵심 요약' : info.name;
    const role = m.role === 'summary' ? `서기 · ${info.name}` : info.roleName;
    const meta = m.meta && m.meta.model
      ? `${m.meta.model}${m.meta.ms ? ' · ' + (m.meta.ms / 1000).toFixed(1) + '초' : ''}`
      : '';
    el.innerHTML = `<div class="msg-head">`
      + `<span class="msg-who">${escapeHtml(who)}</span>`
      + `<span class="msg-role">${escapeHtml(role)}</span>`
      + `<span class="msg-time">${fmtTime(m.ts)}</span>`
      + `<button type="button" class="icon-btn sm msg-copy" data-copy="${escapeHtml(m.id || '')}" aria-label="복사" title="복사">${ICON.copy}</button>`
      + `</div>`
      + `<div class="msg-body">${renderMarkdown(m.text)}</div>`
      + (meta ? `<div class="msg-foot">${escapeHtml(meta)}</div>` : '');
  } else {
    el.className = 'msg msg-note';
    el.textContent = m.text || '';
  }
  return el;
}

function pendingNode(p) {
  const info = AI_INFO[p.ai] || { name: p.ai, roleName: '' };
  const el = document.createElement('div');
  el.className = 'msg msg-ai ai-' + p.ai + ' is-pending';
  el.dataset.pending = p.ai;
  el.innerHTML = `<div class="msg-head">`
    + `<span class="msg-who">${escapeHtml(p.label || info.name)}</span>`
    + `<span class="msg-role">${escapeHtml(p.role || info.roleName)}</span>`
    + `<span class="msg-time pending-elapsed">0:00</span>`
    + `</div><div class="msg-body">${escapeHtml(p.waitText || '생각 중…')}</div>`;
  return el;
}

function updatePendingElapsed() {
  if (!state.pending.length) return;
  const now = Date.now();
  $$('.pending-elapsed').forEach((el) => {
    const host = el.closest('[data-pending]');
    if (!host) return;
    const p = state.pending.find((x) => x.ai === host.dataset.pending);
    if (!p) return;
    const s = Math.max(0, Math.floor((now - p.startedAt) / 1000));
    el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  });
}

function emptyStateHtml(room) {
  const suggest = QUICK_PROMPTS.map((p) => {
    const label = p.length > 28 ? p.slice(0, 28) + '…' : p;
    return `<button type="button" data-suggest="${escapeHtml(p)}">${escapeHtml(label)}</button>`;
  }).join('');
  return `<div class="empty">`
    + `<div class="empty-title">${escapeHtml(room ? room.name : 'AI 단톡방')}</div>`
    + `<p>아래에 주제나 메시지를 보내면 켜둔 AI들이 제미나이 → HASA → 엑사원 순서로 차례로 답해요.<br>@제미나이 · @HASA · @엑사원 처럼 이름을 부르면 그 AI만 답해요.</p>`
    + `<div class="empty-chips">${suggest}</div>`
    + `</div>`;
}

function renderMessages(forceScroll) {
  const wrap = $('#chatwrap');
  const chat = $('#chat');
  if (!chat || !wrap) return;
  const room = activeRoom();
  const msgs = room ? (state.messages[room.id] || []) : [];
  const nearBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 140;

  if (!msgs.length && !state.pending.length) {
    chat.innerHTML = emptyStateHtml(room);
    return;
  }

  chat.innerHTML = '';
  let lastDay = '';
  for (const m of msgs) {
    const day = fmtDay(m.ts);
    if (day !== lastDay) {
      const sep = document.createElement('div');
      sep.className = 'daysep';
      sep.textContent = day;
      chat.appendChild(sep);
      lastDay = day;
    }
    chat.appendChild(messageNode(m));
  }
  for (const p of state.pending) chat.appendChild(pendingNode(p));

  if (nearBottom || forceScroll) wrap.scrollTop = wrap.scrollHeight;
}

function renderRoomListModal() {
  const box = $('#roomListModal');
  if (!box) return;
  box.innerHTML = '';
  const list = visibleRooms().slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const room of list) {
    const item = document.createElement('div');
    item.className = 'roomitem';
    item.dataset.id = room.id;
    if (state.editingRoomId === room.id) {
      item.innerHTML = `<div class="roomitem-edit">`
        + `<label class="field"><span>방 이름</span><input type="text" class="edit-name" maxlength="60" value="${escapeHtml(room.name)}" autocomplete="off"></label>`
        + `<label class="field"><span>주제·시스템 프롬프트 (선택)</span><textarea class="edit-topic" rows="2">${escapeHtml(room.topic || '')}</textarea></label>`
        + `<div class="row"><button type="button" class="btn primary sm" data-act="save-edit">저장</button>`
        + `<button type="button" class="btn sm" data-act="cancel-edit">취소</button></div></div>`;
    } else if (state.confirmRoomId === room.id) {
      item.innerHTML = `<div class="roomitem-confirm">`
        + `<span>‘${escapeHtml(room.name)}’ 방을 지울까요? 대화도 함께 지워져요.</span>`
        + `<button type="button" class="btn danger sm" data-act="confirm-del">지우기</button>`
        + `<button type="button" class="btn sm" data-act="cancel-del">취소</button></div>`;
    } else {
      const active = room.id === state.activeRoomId;
      item.innerHTML = `<div class="roomitem-top">`
        + `<button type="button" class="roomitem-main" data-act="open" title="${active ? '지금 보고 있는 방' : '이 방으로 전환'}">`
        + `<span class="roomitem-name">${escapeHtml(room.name)}${active ? ' · 지금' : ''}</span>`
        + `<span class="roomitem-meta">${escapeHtml(roomMeta(room))}</span></button>`
        + `<button type="button" class="icon-btn" data-act="edit" aria-label="방 편집" title="방 이름·주제 편집">${ICON.pencil}</button>`
        + `<button type="button" class="icon-btn danger" data-act="del" aria-label="방 삭제" title="방 삭제">${ICON.trash}</button></div>`;
    }
    box.appendChild(item);
  }

  const q = $('#quickRooms');
  if (q) {
    q.innerHTML = '';
    const names = new Set(visibleRooms().map((r) => r.name));
    for (const name of QUICK_ROOM_SUGGESTIONS) {
      if (names.has(name)) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn sm ghost';
      b.dataset.quickRoom = name;
      b.textContent = name;
      q.appendChild(b);
    }
    if (!q.children.length) q.innerHTML = '<span class="note-line">제안한 방이 모두 있어요</span>';
  }
}

function updateComposerState() {
  const input = $('#input');
  const send = $('#sendBtn');
  const stop = $('#btnStop');
  if (send) {
    send.hidden = state.isRunning;
    send.disabled = state.isRunning || (!input.value.trim() && !state.attachment);
  }
  if (stop) stop.hidden = !state.isRunning;
  const sum = $('#summaryBtn');
  if (sum) sum.disabled = state.isRunning;
}

/* ---------------------------------------------------------------- 실행 상태 · 중지 */

function beginRun() {
  state.isRunning = true;
  state.stopRequested = false;
  state.abortController = new AbortController();
  updateComposerState();
}

function endRun() {
  state.isRunning = false;
  state.stopRequested = false;
  state.abortController = null;
  state.pending = [];
  setStatus('');
  updateComposerState();
}

function stopRunning() {
  if (!state.isRunning) return;
  state.stopRequested = true;
  const ctrl = state.abortController;
  if (ctrl) { try { ctrl.abort(); } catch (_) {} }
}

function isAbortError(err) {
  if (!err) return false;
  const code = String(err.code || '');
  return code === 'ABORTED' || err.name === 'AbortError';
}

function currentSignal() {
  return state.abortController ? state.abortController.signal : undefined;
}

const STOP_NOTE = '사용자가 답변을 중지했어요.';

/* ---------------------------------------------------------------- 첨부 파일 */

function attachChipLabel(a) {
  if (!a) return '';
  let s = `${a.name} · ${fmtChars(a.chars)}자`;
  if (Number(a.total) > 1) s += ` · ${a.total}부 분할 전송`;
  if (a.truncated) s += ` (앞 ${fmtChars(ATTACH_MAX_CHARS)}자만)`;
  return s;
}

function renderAttachBar() {
  const bar = $('#attachBar');
  const textEl = $('#attachChipText');
  if (!bar || !textEl) return;
  const a = state.attachment;
  if (!a) { bar.hidden = true; textEl.textContent = ''; return; }
  bar.hidden = false;
  textEl.textContent = attachChipLabel(a);
  const del = $('#attachRemove');
  if (del) del.title = `‘${a.name}’ 첨부 제거`;
}

function clearAttachment() {
  state.attachment = null;
  renderAttachBar();
  updateComposerState();
}

function readFileBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('파일을 읽지 못했어요'));
    reader.readAsArrayBuffer(file);
  });
}

/** UTF-8(엄격)으로 먼저 읽고, 실패하면 EUC-KR(CP949)로 복원한다 */
function decodeBuffer(buf) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch (_) {
    return { text: new TextDecoder('euc-kr').decode(buf), encoding: 'euc-kr' };
  }
}

function shortLabel(name, max) {
  const s = String(name || '');
  const lim = max || 24;
  return s.length > lim ? s.slice(0, lim) + '…' : s;
}

async function handleFilePicked(file) {
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) { toast('파일이 너무 커요 (최대 5MB).', true); return; }
  try {
    const buf = await readFileBuffer(file);
    const decoded = decodeBuffer(buf);
    let text = String(decoded.text || '').replace(/^\uFEFF/, '');
    if (!text.trim()) { toast('빈 파일이에요. 글자가 들어 있는 텍스트 파일을 골라 주세요.', true); return; }
    const originalChars = text.length;
    const truncated = originalChars > ATTACH_MAX_CHARS;
    if (truncated) text = text.slice(0, ATTACH_MAX_CHARS);
    const chunks = splitAttachmentText(text).chunks;
    const total = chunks.length;
    if (total > 1) {
      toast(`‘${shortLabel(file.name)}’ 첨부 · ${fmtChars(originalChars)}자 · ${total}부 분할 전송${truncated ? ` (앞 ${fmtChars(ATTACH_MAX_CHARS)}자만)` : ''}`);
    } else if (truncated) {
      toast(`‘${shortLabel(file.name)}’ 파일이 커서 앞 ${fmtChars(ATTACH_MAX_CHARS)}자만 붙였어요 (원본 ${fmtChars(originalChars)}자).`);
    } else {
      toast(`‘${shortLabel(file.name)}’ 첨부 · ${fmtChars(originalChars)}자`);
    }
    state.attachment = {
      name: file.name || '첨부',
      chars: originalChars,
      originalChars,
      text,
      chunks,
      total,
      truncated,
      encoding: decoded.encoding
    };
    renderAttachBar();
    updateComposerState();
    const input = $('#input');
    if (input) input.focus();
  } catch (err) {
    toast('파일을 읽지 못했어요.', true);
  }
}

function setStatus(text) {
  const box = $('#statusLine');
  const t = $('#statusText');
  if (!box || !t) return;
  if (text) { t.textContent = text; box.hidden = false; }
  else { t.textContent = ''; box.hidden = true; }
}

function updateSyncBadge() {
  const el = $('#syncBadge');
  if (!el) return;
  const hasP = hasProxy(state.settings);
  el.classList.toggle('err', state.syncState.kind === 'error');
  if (!hasP) {
    el.textContent = '로컬 저장';
    el.title = '이 기기에만 저장돼요. 설정에서 Apps Script URL을 넣으면 PC·폰 동기화';
    return;
  }
  if (state.syncing || state.syncState.kind === 'syncing') {
    el.textContent = '동기화 중…';
    el.title = '동기화 중…';
    return;
  }
  if (state.syncState.kind === 'error') {
    el.textContent = '동기화 오류';
    el.title = state.syncState.error || '동기화 오류 — 눌러서 다시 시도';
    return;
  }
  if (state.lastSyncAt) {
    el.textContent = `동기화 ${fmtTime(state.lastSyncAt)}`;
    el.title = `마지막 동기화 ${fmtDateTime(state.lastSyncAt)} — 눌러서 지금 동기화`;
    return;
  }
  el.textContent = '동기화 대기';
  el.title = '눌러서 지금 동기화';
}

function updateSideFoot() {
  const f = $('#sideFoot');
  if (!f) return;
  if (hasProxy(state.settings)) {
    f.textContent = state.lastSyncAt ? `PC·폰 동기화 · 마지막 ${fmtShort(state.lastSyncAt)}` : 'PC·폰 동기화 준비됨';
  } else {
    f.textContent = '이 기기에만 저장 · v1.0';
  }
}

/* ---------------------------------------------------------------- 메시지 추가 */

function addMessage(roomId, partial) {
  const m = { id: uid('m'), ts: Date.now(), ...partial };
  if (!state.messages[roomId]) state.messages[roomId] = [];
  state.messages[roomId].push(m);
  const room = roomById(roomId);
  if (room) {
    room.updatedAt = m.ts;
    room.dirty = true;
    room.auto = false;
    persistRooms();
  }
  persistMessages();
  return m;
}

function parseMentions(text) {
  const rules = [
    ['gemini', /@(제미나이|gemini)/i],
    ['hasa', /@(하사|hasa)/i],
    ['exaone', /@(엑사원|exaone)/i]
  ];
  const hit = AI_ORDER.filter((id) => rules.find((r) => r[0] === id)[1].test(text));
  if (hit.length) return hit;
  return null;
}

/* ---------------------------------------------------------------- 보내기 · 토론 */

function splitFileMeta(att, chunk, part, total, groupId) {
  return {
    name: att.name,
    chars: att.chars,
    originalChars: att.originalChars,
    text: chunk,
    truncated: !!att.truncated,
    part,
    total,
    groupId
  };
}

async function runAiTurn(room, ai, statusText, waitText) {
  setStatus(statusText);
  state.pending = [{
    ai,
    startedAt: Date.now(),
    waitText: waitText || (ai === 'exaone' ? '생각 중… (엑사원은 추론이 길면 조금 오래 걸려요)' : '생각 중…')
  }];
  renderMessages(true);
  try {
    const history = buildHistory(room, state.messages[room.id] || []);
    const res = await callAI({
      provider: ai,
      settings: state.settings,
      system: buildSystemPrompt(room, ai, state.globalPrompt),
      messages: history,
      signal: currentSignal()
    });
    state.pending = [];
    // 1인 2역 방지 필터 — 다른 AI 이름표를 달고 대신 쓴 부분은 잘라 내고 저장한다
    const cleaned = stripImpersonation(res.text, ai);
    if (cleaned) {
      addMessage(room.id, { role: 'ai', ai, text: cleaned, meta: { model: res.model, ms: res.ms } });
    } else {
      addMessage(room.id, { role: 'note', text: `${AI_INFO[ai].name} 응답이 다른 AI 이름표만 남아 있어 비웠어요.` });
    }
    renderMessages(true);
  } catch (err) {
    state.pending = [];
    if (isAbortError(err) || state.stopRequested) { renderMessages(true); return; }
    addMessage(room.id, { role: 'note', text: describeError(ai, err) });
    renderMessages(true);
  }
}

async function sendToAIs(room, targets, mentioned) {
  let idx = 0;
  for (const ai of targets) {
    if (state.stopRequested) break;
    idx++;
    const info = AI_INFO[ai];
    const st = mentioned
      ? `${info.name} 답변 중…`
      : `전체 토론 중 · ${idx}/${targets.length} ${info.name}${ai === 'exaone' ? ' (추론이 길면 오래 걸려요)' : ''}`;
    await runAiTurn(room, ai, st);
  }
}

/* 긴 파일 자동 분할 전송 — 1/N부부터 N/N부까지 순서대로 보낸다 */
async function sendSplitFile(room, att, chunks, typed, targets) {
  const total = chunks.length;
  const groupId = uid('g');
  for (let part = 1; part <= total; part++) {
    if (state.stopRequested) break;
    const isLast = part === total;
    addMessage(room.id, {
      role: 'user',
      text: isLast ? (typed || DEFAULT_ATTACH_PROMPT) : `${part}/${total}부 먼저 읽어 두세요.`,
      file: splitFileMeta(att, chunks[part - 1], part, total, groupId)
    });
    renderMessages(true);
    for (const ai of targets) {
      if (state.stopRequested) break;
      const info = AI_INFO[ai];
      const st = `파일 ${part}/${total}부 읽는 중 · ${info.name}${ai === 'exaone' ? ' (추론이 길면 오래 걸려요)' : ''}`;
      await runAiTurn(room, ai, st, `파일 ${part}/${total}부 읽는 중…`);
    }
  }
}

async function handleSend() {
  if (state.isRunning) return;
  const input = $('#input');
  const typed = input.value.trim();
  const att = state.attachment;
  if (!typed && !att) return;
  const room = activeRoom();
  if (!room) return;

  const text = typed || DEFAULT_ATTACH_PROMPT;
  input.value = '';
  state.attachment = null;
  renderAttachBar();
  autoGrow();
  updateComposerState();

  const mentioned = parseMentions(text);
  const targets = mentioned || AI_ORDER.filter((id) => !room.participants || room.participants[id] !== false);
  const chunks = att ? (Array.isArray(att.chunks) && att.chunks.length ? att.chunks : [att.text]) : [];
  const total = chunks.length;
  const isSplit = !!(att && total > 1);

  if (!att) {
    addMessage(room.id, { role: 'user', text });
    renderMessages(true);
  } else if (!isSplit) {
    addMessage(room.id, {
      role: 'user', text,
      file: {
        name: att.name,
        chars: att.chars,
        originalChars: att.originalChars,
        text: att.text,
        truncated: !!att.truncated
      }
    });
    renderMessages(true);
  }

  if (!targets.length) {
    if (isSplit) {
      addMessage(room.id, {
        role: 'user', text: `${1}/${total}부 먼저 읽어 두세요.`,
        file: splitFileMeta(att, chunks[0], 1, total, uid('g'))
      });
      renderMessages(true);
    }
    addMessage(room.id, { role: 'note', text: '켜둔 AI가 없어요. 위 AI 칩을 눌러 켜 주세요.' });
    renderMessages(true);
    scheduleSync();
    return;
  }

  beginRun();
  let stopped = false;
  try {
    if (isSplit) await sendSplitFile(room, att, chunks, typed, targets);
    else await sendToAIs(room, targets, mentioned);
  } finally {
    stopped = state.stopRequested;
    state.pending = [];
    if (stopped) addMessage(room.id, { role: 'note', text: STOP_NOTE });
    endRun();
    renderMessages(true);
    scheduleSync();
  }
}

/* ---------------------------------------------------------------- 핵심 요약 */

async function runSummary() {
  if (state.isRunning) return;
  const room = activeRoom();
  if (!room) return;
  const msgs = state.messages[room.id] || [];
  const talk = msgs.filter((m) => m.role === 'user' || m.role === 'ai');
  if (!talk.length) { toast('요약할 대화가 아직 없어요.', true); return; }

  const order = ['exaone', 'gemini', 'hasa'];
  const provider = order.find((id) => availability(id, state.settings) === 'ready');
  if (!provider) { toast('요약할 AI가 없어요. 설정에서 키나 Apps Script URL을 넣어 주세요.', true); return; }
  const info = AI_INFO[provider];

  beginRun();
  setStatus(`핵심 요약 중… (${info.name})`);
  state.pending = [{ ai: provider, startedAt: Date.now(), label: '핵심 요약', role: `서기 · ${info.name}`, waitText: '대화를 정리하는 중…' }];
  renderMessages(true);

  let stopped = false;
  try {
    const res = await callAI({
      provider,
      settings: state.settings,
      system: buildSummarySystemPrompt(room, state.globalPrompt),
      messages: [{ role: 'user', content: '아래 AI 단톡방 대화를 정해진 형식으로 요약해 주세요.\n\n' + buildSummaryInput(msgs) }],
      signal: currentSignal()
    });
    state.pending = [];
    addMessage(room.id, { role: 'summary', ai: provider, text: res.text, meta: { model: res.model, ms: res.ms } });
    toast('핵심 요약을 만들었어요.');
  } catch (err) {
    state.pending = [];
    if (isAbortError(err) || state.stopRequested) {
      stopped = true;
    } else {
      addMessage(room.id, { role: 'note', text: '요약 실패 — ' + describeError(provider, err) });
    }
  } finally {
    stopped = stopped || state.stopRequested;
    state.pending = [];
    if (stopped) addMessage(room.id, { role: 'note', text: STOP_NOTE });
    endRun();
    renderMessages(true);
    scheduleSync();
  }
}

/* ---------------------------------------------------------------- 방 관리 */

function createRoom(name, topic) {
  const cleanName = String(name || '').trim().slice(0, 60);
  if (!cleanName) { toast('방 이름을 넣어 주세요.', true); $('#newRoomName')?.focus(); return; }
  const room = newRoom(cleanName, topic);
  state.rooms.push(room);
  state.messages[room.id] = [];
  state.activeRoomId = room.id;
  persistRooms(); persistMessages(); saveActive(room.id);
  const n = $('#newRoomName'); if (n) n.value = '';
  const t = $('#newRoomTopic'); if (t) t.value = '';
  state.editingRoomId = null; state.confirmRoomId = null;
  closeModal('roomsModal');
  renderAll(true);
  $('#input').focus();
  scheduleSync();
  toast(`‘${room.name}’ 방을 만들었어요.`);
}

function switchRoom(id) {
  if (!roomById(id)) return;
  state.activeRoomId = id;
  state.editingRoomId = null; state.confirmRoomId = null;
  saveActive(id);
  closeModal('roomsModal');
  renderAll(true);
  $('#input').focus();
}

function deleteRoom(id) {
  const room = roomById(id);
  if (!room) return;
  room.deleted = true;
  room.updatedAt = Date.now();
  room.dirty = true;
  state.confirmRoomId = null;
  if (state.activeRoomId === id) {
    const rest = visibleRooms().filter((r) => r.id !== id);
    state.activeRoomId = rest.length ? rest[0].id : '';
    saveActive(state.activeRoomId);
  }
  ensureRooms();
  persistRooms();
  renderAll(true);
  scheduleSync();
  toast('방을 지웠어요.');
}

function toggleParticipant(ai) {
  const room = activeRoom();
  if (!room) return;
  const on = !room.participants || room.participants[ai] !== false;
  room.participants = { ...(room.participants || {}), [ai]: !on };
  room.updatedAt = Date.now();
  room.dirty = true;
  room.auto = false;
  persistRooms();
  renderAiChips();
  updateSyncBadge();
  scheduleSync();
}

/* ---------------------------------------------------------------- 동기화 */

let syncTimer = null;

function scheduleSync() {
  if (!hasProxy(state.settings)) { updateSyncBadge(); updateSideFoot(); return; }
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { syncNow(); }, 900);
}

async function syncNow() {
  const url = String(state.settings.proxyUrl || '').trim();
  if (!url || state.syncing) return;
  state.syncing = true;
  state.syncState = { ...state.syncState, kind: 'syncing' };
  updateSyncBadge();
  try {
    const remote = await pullRooms(url);
    mergeRemote(remote);
    const dirty = state.rooms.filter((r) => r.dirty);
    if (dirty.length) {
      const payload = dirty.map((r) => ({
        id: r.id, name: r.name, topic: r.topic, participants: r.participants || {},
        createdAt: r.createdAt, updatedAt: r.updatedAt, deleted: !!r.deleted,
        messages: (state.messages[r.id] || []).map(toSyncMessage)
      }));
      await pushRooms(url, payload);
      dirty.forEach((r) => { r.dirty = false; });
      persistRooms();
    }
    state.lastSyncAt = Date.now();
    state.syncState = { kind: 'ok', error: '' };
  } catch (err) {
    state.syncState = { kind: 'error', error: (err && err.message) || String(err) };
  } finally {
    state.syncing = false;
    updateSyncBadge();
    updateSideFoot();
  }
}

function mergeRemote(remoteRooms) {
  let changed = false;
  const remoteLive = (remoteRooms || []).filter((r) => r && r.id && !r.deleted);
  if (remoteLive.length) {
    // 이 기기에서 처음 열어 자동으로 만든 빈 기본 방은 원격 방이 있으면 버린다
    const before = state.rooms.length;
    state.rooms = state.rooms.filter((r) => !(r.auto && !r.deleted && ((state.messages[r.id] || []).length === 0)));
    if (state.rooms.length !== before) changed = true;
  }
  for (const rr of remoteRooms || []) {
    if (!rr || !rr.id) continue;
    const local = state.rooms.find((r) => r.id === rr.id);
    const rMsgs = Array.isArray(rr.messages)
      ? rr.messages.slice().sort((a, b) => (a.ts || 0) - (b.ts || 0)).map(unwireMessage)
      : [];
    if (!local) {
      state.rooms.push({
        id: rr.id,
        name: rr.name || '방',
        topic: rr.topic || '',
        participants: rr.participants && Object.keys(rr.participants).length ? rr.participants : { gemini: true, hasa: true, exaone: true },
        createdAt: Number(rr.createdAt) || Date.now(),
        updatedAt: Number(rr.updatedAt) || Date.now(),
        deleted: !!rr.deleted,
        dirty: false
      });
      state.messages[rr.id] = rMsgs;
      changed = true;
      continue;
    }
    const list = state.messages[rr.id] || (state.messages[rr.id] = []);
    const seen = new Set(list.map((m) => m.id));
    let added = 0;
    for (const m of rMsgs) {
      if (m && m.id && !seen.has(m.id)) { list.push(m); seen.add(m.id); added++; }
    }
    if (added) {
      list.sort((a, b) => (a.ts || 0) - (b.ts || 0));
      changed = true;
    }
    const remoteSeen = new Set(rMsgs.map((m) => m.id));
    const localOnly = list.some((m) => !remoteSeen.has(m.id));

    if ((Number(rr.updatedAt) || 0) > (Number(local.updatedAt) || 0)) {
      local.name = rr.name || local.name;
      local.topic = rr.topic != null ? rr.topic : local.topic;
      local.participants = rr.participants && Object.keys(rr.participants).length ? rr.participants : local.participants;
      local.deleted = !!rr.deleted;
      local.updatedAt = Number(rr.updatedAt);
      local.dirty = localOnly || added > 0;
      changed = true;
    } else if (added || localOnly) {
      local.dirty = true;
      local.updatedAt = Math.max(Number(local.updatedAt) || 0, Date.now());
    }
  }
  if (changed) {
    persistRooms();
    persistMessages();
    ensureRooms();
    renderAll();
  }
}

/* ---------------------------------------------------------------- 설정 */

function fillSelect(el, items, current) {
  el.innerHTML = '';
  const list = items.slice();
  if (current && !list.some((i) => i.id === current)) list.unshift({ id: current, label: current });
  for (const it of list) {
    const o = document.createElement('option');
    o.value = it.id;
    o.textContent = it.label;
    el.appendChild(o);
  }
  if (current) el.value = current;
}

function refreshKeyDots() {
  const map = [['gemini', '#setGeminiKey', '#keyDotGemini'], ['hasa', '#setHasaKey', '#keyDotHasa'], ['exaone', '#setExaoneKey', '#keyDotExaone']];
  for (const [, inputSel, dotSel] of map) {
    const dot = $(dotSel);
    if (!dot) continue;
    dot.className = 'ai-dot' + ($(inputSel).value.trim() ? ' ready' : '');
  }
}

function openSettings() {
  const s = state.settings;
  $('#setGlobalPrompt').value = state.globalPrompt || '';
  $('#setGeminiKey').value = s.keys.gemini || '';
  $('#setHasaKey').value = s.keys.hasa || '';
  $('#setExaoneKey').value = s.keys.exaone || '';
  fillSelect($('#setGeminiModel'), GEMINI_MODELS, s.models.gemini);
  fillSelect($('#setHasaModel'), HASA_MODELS, s.models.hasa);
  $('#setExaoneEffort').value = s.exaoneEffort || 'low';
  $('#setProxyUrl').value = s.proxyUrl || '';
  refreshKeyDots();
  const box = $('#pingResult');
  box.hidden = true; box.textContent = ''; box.className = 'ping-result';
  openModal('settingsModal');
}

function normalizeProxy(v) {
  let u = String(v || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return u;
}

function saveSettingsFromModal() {
  const proxyUrl = normalizeProxy($('#setProxyUrl').value);
  if (proxyUrl && !/^https?:\/\//i.test(proxyUrl)) {
    toast('웹앱 URL을 확인해 주세요.', true);
    return;
  }
  const next = {
    ...state.settings,
    keys: {
      gemini: $('#setGeminiKey').value.trim(),
      hasa: $('#setHasaKey').value.trim(),
      exaone: $('#setExaoneKey').value.trim()
    },
    models: {
      gemini: $('#setGeminiModel').value || AI_INFO.gemini.defaultModel,
      hasa: $('#setHasaModel').value || AI_INFO.hasa.defaultModel,
      exaone: 'k-exaone'
    },
    exaoneEffort: $('#setExaoneEffort').value || 'low',
    proxyUrl
  };
  const proxyChanged = next.proxyUrl !== state.settings.proxyUrl;
  state.globalPrompt = saveGlobalPrompt($('#setGlobalPrompt').value);
  state.settings = next;
  saveSettings(next);
  closeModal('settingsModal');
  renderAll();
  toast('설정을 저장했어요.');
  if (next.proxyUrl) syncNow();
  else if (proxyChanged) { state.syncState = { kind: 'idle', error: '' }; state.lastSyncAt = 0; updateSyncBadge(); updateSideFoot(); }
}

async function doPing() {
  const box = $('#pingResult');
  const url = normalizeProxy($('#setProxyUrl').value);
  if (!url) {
    box.hidden = false; box.className = 'ping-result err'; box.textContent = 'URL을 먼저 넣어 주세요.';
    return;
  }
  box.hidden = false; box.className = 'ping-result'; box.textContent = '연결 확인 중…';
  try {
    const d = await pingProxy(url);
    const t = d.time ? new Date(d.time).getTime() : Date.now();
    box.className = 'ping-result ok';
    box.textContent = `연결됐어요 · ai-room v${d.version || '?'} · ${fmtDateTime(t)}`;
  } catch (err) {
    box.className = 'ping-result err';
    box.textContent = '연결 실패: ' + ((err && err.message) || err) + ' — 배포 액세스가 "모든 사용자"인지 확인해 주세요.';
  }
}

async function copyCodeGs() {
  try {
    const res = await fetch('./backend/Code.gs', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    await copyText(text);
    toast('Code.gs를 복사했어요. Apps Script 편집기에 붙여넣으세요.');
  } catch (err) {
    toast('복사하지 못했어요. "Code.gs 열기"로 파일을 열어 복사해 주세요.', true);
  }
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch (_) { /* 아래 대체 경로 */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.top = '0';
  ta.style.left = '0';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
  ta.remove();
  if (!ok) throw new Error('copy failed');
}

/* ---------------------------------------------------------------- .md 저장 */

function openMdModal() {
  const room = activeRoom();
  if (!room) return;
  const msgs = state.messages[room.id] || [];
  const sum = latestSummary(msgs);
  const n = msgs.filter((m) => m.role !== 'note').length;
  $('#mdDesc').textContent = `방: ${room.name} · 대화 ${n}개${sum ? ' · 요약 있음' : ' · 요약 없음'}`;
  const hasP = hasProxy(state.settings);
  const drive = $('#mdDrive');
  drive.disabled = !hasP;
  drive.checked = hasP;
  $('#mdDriveHint').textContent = hasP ? '' : '(Apps Script URL을 넣어야 돼요)';
  $('#mdDownSummary').disabled = !sum;
  const result = $('#mdResult');
  result.hidden = true; result.textContent = '';
  openModal('mdModal');
}

async function exportMd(kind) {
  const room = activeRoom();
  if (!room) return;
  const msgs = state.messages[room.id] || [];
  let text, fname;
  if (kind === 'summary') {
    const sum = latestSummary(msgs);
    if (!sum) { toast('요약이 아직 없어요. 먼저 [핵심 요약]을 눌러 주세요.', true); return; }
    text = buildSummaryMd(room, sum);
    fname = `${safeFileName(room.name)}-요약-${fileStamp()}.md`;
  } else {
    text = buildTranscriptMd(room, msgs);
    fname = `${safeFileName(room.name)}-대화-${fileStamp()}.md`;
  }
  downloadText(fname, text);

  const result = $('#mdResult');
  result.hidden = false;
  result.textContent = `${fname} 다운로드 시작`;

  if ($('#mdDrive').checked) {
    if (!hasProxy(state.settings)) { toast('드라이브 저장은 Apps Script URL을 넣은 뒤에 돼요.', true); return; }
    try {
      result.textContent = `${fname} 다운로드 시작 · 드라이브 저장 중…`;
      const d = await saveMdToDrive(String(state.settings.proxyUrl).trim(), fname, text);
      result.innerHTML = `${escapeHtml(fname)} 다운로드 시작 · <a href="${escapeHtml(d.url)}" target="_blank" rel="noopener">드라이브에서 열기</a>`;
      toast('드라이브 AI단톡방 폴더에 저장했어요.');
    } catch (err) {
      result.textContent = `${fname} 다운로드 시작 · 드라이브 저장 실패: ${(err && err.message) || err}`;
      toast('드라이브 저장 실패: ' + ((err && err.message) || err), true);
    }
  }
}

/* ---------------------------------------------------------------- 모달 · 토스트 */

function openModal(id) {
  const m = document.getElementById(id);
  if (m) m.hidden = false;
}
function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.hidden = true;
}
function closeAnyModal() {
  const open = $$('.modal-backdrop').find((m) => !m.hidden);
  if (open) closeModal(open.id);
  return !!open;
}

function toast(text, isErr) {
  const el = $('#toast');
  if (!el) return;
  el.hidden = false;
  el.className = 'toast' + (isErr ? ' err' : '');
  el.textContent = text;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { el.hidden = true; }, isErr ? 4200 : 2600);
}

function autoGrow() {
  const el = $('#input');
  if (!el) return;
  const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const max = rootPx * 9;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, max) + 'px';
}

/* ---------------------------------------------------------------- 이벤트 */

function bindEvents() {
  // 글자 크기
  $('#fontSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.fs-btn');
    if (btn) applyFontScale(Number(btn.dataset.scale), true);
  });

  // 상단 버튼
  $('#themeToggle').addEventListener('click', toggleTheme);
  $('#settingsBtn').addEventListener('click', openSettings);
  $('#btnRefreshApp').addEventListener('click', refreshApp);
  $('#roomSelectBtn').addEventListener('click', () => { state.editingRoomId = null; state.confirmRoomId = null; renderRoomListModal(); openModal('roomsModal'); });
  $('#sideNewRoomBtn').addEventListener('click', () => { state.editingRoomId = null; state.confirmRoomId = null; renderRoomListModal(); openModal('roomsModal'); $('#newRoomName').focus(); });
  $('#summaryBtn').addEventListener('click', runSummary);
  $('#mdBtn').addEventListener('click', openMdModal);

  // AI 칩 · 동기화 배지
  $('#aiRow').addEventListener('click', (e) => {
    if (e.target.closest('#syncBadge')) {
      if (hasProxy(state.settings)) syncNow(); else openSettings();
      return;
    }
    const chip = e.target.closest('.ai-chip');
    if (chip && chip.dataset.ai) toggleParticipant(chip.dataset.ai);
  });

  // 사이드바 방 목록
  $('#sideRooms').addEventListener('click', (e) => {
    const btn = e.target.closest('.side-room');
    if (btn) switchRoom(btn.dataset.room);
  });

  // 방 모달
  $('#roomListModal').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const item = btn.closest('.roomitem');
    const id = item && item.dataset.id;
    const room = roomById(id);
    if (!room) return;
    const act = btn.dataset.act;
    if (act === 'open') switchRoom(id);
    else if (act === 'edit') {
      state.editingRoomId = id; state.confirmRoomId = null;
      renderRoomListModal();
      const inp = document.querySelector(`.roomitem[data-id="${id}"] .edit-name`);
      if (inp) { inp.focus(); inp.select(); }
    } else if (act === 'cancel-edit') { state.editingRoomId = null; renderRoomListModal(); }
    else if (act === 'save-edit') {
      const nameEl = item.querySelector('.edit-name');
      const topicEl = item.querySelector('.edit-topic');
      const name = (nameEl && nameEl.value || '').trim();
      if (!name) { toast('방 이름을 넣어 주세요.', true); if (nameEl) nameEl.focus(); return; }
      room.name = name.slice(0, 60);
      room.topic = (topicEl && topicEl.value || '').trim().slice(0, 4000);
      room.updatedAt = Date.now();
      room.dirty = true;
      room.auto = false;
      persistRooms();
      state.editingRoomId = null;
      renderAll();
      scheduleSync();
      toast('방을 수정했어요.');
    } else if (act === 'del') { state.confirmRoomId = id; state.editingRoomId = null; renderRoomListModal(); }
    else if (act === 'cancel-del') { state.confirmRoomId = null; renderRoomListModal(); }
    else if (act === 'confirm-del') deleteRoom(id);
  });

  // 빠른 시작 방
  $('#quickRooms').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quick-room]');
    if (btn) createRoom(btn.dataset.quickRoom, '');
  });

  // 새 방 만들기
  $('#newRoomCreate').addEventListener('click', () => createRoom($('#newRoomName').value, $('#newRoomTopic').value));
  $('#newRoomName').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); createRoom($('#newRoomName').value, $('#newRoomTopic').value); }
  });

  // 대화창 클릭(복사 · 추천 프롬프트)
  $('#chat').addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      const id = copyBtn.dataset.copy;
      let found = null;
      for (const list of Object.values(state.messages)) {
        const f = (list || []).find((m) => m.id === id);
        if (f) { found = f; break; }
      }
      if (!found) return;
      try { await copyText(found.text || ''); toast('복사했어요.'); }
      catch (_) { toast('복사하지 못했어요.', true); }
      return;
    }
    const sug = e.target.closest('[data-suggest]');
    if (sug) {
      const input = $('#input');
      input.value = sug.dataset.suggest;
      input.focus();
      autoGrow();
      updateComposerState();
    }
  });

  // 첨부 파일
  $('#attachBtn').addEventListener('click', () => $('#fileInput').click());
  $('#attachRemove').addEventListener('click', () => { clearAttachment(); $('#input').focus(); });
  $('#fileInput').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) handleFilePicked(f);
  });

  // 입력
  const input = $('#input');
  input.addEventListener('input', () => { autoGrow(); updateComposerState(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSend();
    }
  });
  $('#sendBtn').addEventListener('click', handleSend);
  $('#btnStop').addEventListener('click', stopRunning);

  // 설정 모달
  ['#setGeminiKey', '#setHasaKey', '#setExaoneKey'].forEach((sel) => $(sel).addEventListener('input', refreshKeyDots));
  $('#saveSettingsBtn').addEventListener('click', saveSettingsFromModal);
  $('#pingBtn').addEventListener('click', doPing);
  $('#copyGsBtn').addEventListener('click', copyCodeGs);

  // .md 모달
  $('#mdDownAll').addEventListener('click', () => exportMd('all'));
  $('#mdDownSummary').addEventListener('click', () => exportMd('summary'));

  // 모달 닫기 (X 버튼 · 바깥 클릭 · Esc)
  $$('[data-close]').forEach((btn) => btn.addEventListener('click', () => closeModal(btn.dataset.close)));
  $$('.modal-backdrop').forEach((b) => b.addEventListener('click', (e) => { if (e.target === b) closeModal(b.id); }));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAnyModal(); });
}

/* ---------------------------------------------------------------- 출발 */

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
