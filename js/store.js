/* AI 단톡방 — 저장소(localStorage) · 상수 · 내보내기 도우미 */

export const AI_ORDER = ['gemini', 'hasa', 'exaone'];

export const AI_INFO = {
  gemini: {
    id: 'gemini',
    name: '제미나이',
    roleName: '창의·확장',
    roleDesc: '아이디어를 과감하게 확장하고 새로운 관점과 가능성을 제시한다. 다른 발언을 이어받아 더 크게 키운다.',
    defaultModel: 'gemini-3.1-flash-lite',
    providerLabel: 'Google Gemini',
    direct: true
  },
  hasa: {
    id: 'hasa',
    name: 'HASA',
    roleName: '다각적 검토',
    roleDesc: '여러 각도에서 허점·위험·반론·대안을 점검한다. 근거가 약한 주장은 짚는다.',
    defaultModel: 'gpt-oss-120b',
    providerLabel: '공공 AI Hub · Open AI Service Hub',
    direct: false
  },
  exaone: {
    id: 'exaone',
    name: '엑사원',
    roleName: '논리·서기',
    roleDesc: '논리적으로 정리하고 쟁점·결론·할 일을 간결하게 기록한다. 요약과 문서화를 맡는다.',
    defaultModel: 'k-exaone',
    providerLabel: 'LG AI Research K-EXAONE',
    direct: false
  }
};

export const GEMINI_MODELS = [
  { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (빠름 · 기본)' },
  { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite' },
  { id: 'gemini-3-flash-preview', label: 'gemini-3-flash-preview' },
  { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash' }
];

export const HASA_MODELS = [
  { id: 'gpt-oss-120b', label: 'gpt-oss-120b (기본)' },
  { id: 'qwen3-next-80b', label: 'qwen3-next-80b' },
  { id: 'exaone-4.0-32b', label: 'exaone-4.0-32b' },
  { id: 'gemma-4-31b', label: 'gemma-4-31b' }
];

export const EXAONE_MODELS = [{ id: 'k-exaone', label: 'k-exaone' }];

/* ---------------------------------------------------------------- 1인 2역(다른 AI 이름표) 방지 필터 */

/** 화자 머리말로 쓰이는 AI 이름·별칭(영문 대소문자 무시) */
const SPEAKER_ALIASES = {
  gemini: ['제미나이', '제미', 'gemini'],
  hasa: ['hasa', '하사'],
  exaone: ['엑사원', 'exaone', 'k-exaone']
};

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SPEAKER_ALIAS_LIST = [];
for (const id of Object.keys(SPEAKER_ALIASES)) {
  for (const alias of SPEAKER_ALIASES[id]) SPEAKER_ALIAS_LIST.push({ alias: alias.toLowerCase(), id });
}
SPEAKER_ALIAS_LIST.sort((a, b) => b.alias.length - a.alias.length);
const SPEAKER_ALIAS_ALT = SPEAKER_ALIAS_LIST.map((x) => escapeRegExp(x.alias)).join('|');

/* 화자 머리말: `[HASA]` `[hasa]` `[엑사원]` `**[제미나이]**` `[HASA · 다각적 검토]` …
   닫는 괄호(와 굵게 표시) 뒤에 공백·줄끝이 와야 머리말로 본다.
   `**[HASA]**나`, `[제미나이]님은`처럼 조사가 바로 붙으면 문장 속 호칭이므로 건드리지 않는다. */
const SPEAKER_TAG_SRC =
  `(?:\\*\\*|__)?[ \\t]*\\[[ \\t]*(${SPEAKER_ALIAS_ALT})[ \\t]*(?:[·/:\\-—][^\\]\\n]{0,24})?\\][ \\t]*(?:\\*\\*|__)?(?=[ \\t]*(?:[:\\-—]|\\s|$))`;

/* 이름표 뒤에 붙는 콜론·공백까지 함께 걷어 낸다 */
const SPEAKER_HEADER_TAIL = `[ \\t]*(?:[:\\-—][ \\t]*)?`;

const LEADING_SPEAKER_TAG_RE = new RegExp(`^[ \\t]*${SPEAKER_TAG_SRC}${SPEAKER_HEADER_TAIL}`, 'i');

/* 줄 머리 화자 머리말 — 앞에 `---` 같은 구분선이 있어도 함께 잡는다(빈 줄 허용) */
const LINE_SPEAKER_TAG_RE = new RegExp(
  `(?:^|\\n)[ \\t]*(?:(?:[-*_][ \\t]*){3,}\\n(?:[ \\t]*\\n)*[ \\t]*)?(?:#{1,4}[ \\t]*)?${SPEAKER_TAG_SRC}${SPEAKER_HEADER_TAIL}`,
  'gi'
);

function speakerOwner(alias) {
  const key = String(alias || '').trim().toLowerCase();
  const hit = SPEAKER_ALIAS_LIST.find((x) => x.alias === key);
  return hit ? hit.id : '';
}

/**
 * AI 응답에서 1인 2역(다른 AI 이름표를 달고 대신 말하는 부분)을 걷어낸다.
 * - 맨 앞에 붙은 화자 이름표(본인 이름표 중복 포함)는 떼어 낸다.
 * - 줄 머리(또는 `---` 구분선 뒤)에 다른 AI 이름표가 나오면 그 지점부터 뒤를 잘라 버린다.
 * - 같은 AI 이름표가 줄 머리에 또 나오면 이름표만 지우고 내용은 이어 붙인다.
 * - 문장 속 호칭(`제미나이가 말한 것처럼`, `**[HASA]**나 …`)은 그대로 둔다.
 */
export function stripImpersonation(text, aiId) {
  let s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  if (!s.trim()) return '';
  const self = AI_INFO[aiId] ? aiId : '';

  // 1) 맨 앞 화자 이름표 제거
  const lead = s.match(LEADING_SPEAKER_TAG_RE);
  if (lead) {
    s = s.slice(lead[0].length).replace(/^[ \t]+/, '').replace(/^\n+/, '');
    if (!s.trim()) return '';
  }

  // 2) 줄 머리 화자 머리말 처리
  let out = '';
  let last = 0;
  let cut = false;
  LINE_SPEAKER_TAG_RE.lastIndex = 0;
  let m;
  while ((m = LINE_SPEAKER_TAG_RE.exec(s))) {
    const owner = speakerOwner(m[1]);
    if (self && owner && owner !== self) {
      out += s.slice(last, m.index);
      cut = true;
      break;
    }
    if (owner && self && owner === self) {
      out += s.slice(last, m.index);
      out += m[0].startsWith('\n') ? '\n' : '';
      last = m.index + m[0].length;
    }
  }
  if (!cut) out += s.slice(last);

  // 3) 잘라 낸 자리에 남은 구분선·공백 정리
  return out
    .replace(/\s+$/, '')
    .replace(/(?:\n+[ \t]*(?:[-*_][ \t]*){3,}[ \t]*)+\s*$/, '')
    .trim();
}

export const FONT_SCALES = [100, 110, 120, 130];

export const QUICK_ROOM_SUGGESTIONS = ['소설 리메이크', '성장앱 검수', '자유 토론'];

export const QUICK_PROMPTS = [
  '앱 이름 후보를 각자 관점에서 3개씩 제안해 줘.',
  '이 문장을 다듬고 다각도로 검토해 줘: ',
  '오늘 할 일을 우선순위로 나눠 줘.'
];

const KEY = {
  settings: 'airoom.settings.v1',
  rooms: 'airoom.rooms.v1',
  msgs: 'airoom.msgs.v1',
  active: 'airoom.active.v1'
};

/* 모든 방 공통 지침(전역 시스템 프롬프트) — 이 브라우저에만 저장. 코드·저장소에 넣지 않는다. */
export const GLOBAL_PROMPT_KEY = 'ai_room_global_prompt';
export const GLOBAL_PROMPT_MAX = 4000;

/* 첨부 파일 — 45,000자(CHUNK_SIZE) 이하는 한 번에, 초과하면 줄바꿈 경계를 우선해 자동 분할 전송한다.
   안전상한: 최대 500,000자 · 최대 12조각. 시트 동기화는 셀 50,000자 제한 아래 45,000자로 방어 */
export const CHUNK_SIZE = 45000;
export const ATTACH_MAX_CHARS = 500000;
export const ATTACH_MAX_CHUNKS = 12;
export const ATTACH_SYNC_MAX_CHARS = 45000;
export const ATTACH_MARKER = '\n[[ai-room:file]]';
export const DEFAULT_ATTACH_PROMPT = '첨부 파일을 읽고 의견을 말해 줘.';

/** 파일 본문을 CHUNK_SIZE 이하 조각으로 나눈다. 줄바꿈(\n) 경계를 우선하고, 없으면 그대로 자른다. */
export function splitAttachmentText(text, size = CHUNK_SIZE, maxChunks = ATTACH_MAX_CHUNKS) {
  const s = String(text == null ? '' : text);
  const limit = Math.max(1, Number(size) || CHUNK_SIZE);
  const cap = Math.max(1, Number(maxChunks) || ATTACH_MAX_CHUNKS);
  const chunks = [];
  let pos = 0;
  while (pos < s.length && chunks.length < cap) {
    let end = Math.min(pos + limit, s.length);
    if (end < s.length) {
      const nl = s.lastIndexOf('\n', end - 1);
      if (nl >= pos + Math.floor(limit / 2)) end = nl + 1;
    }
    // 서로게이트 쌍(이모지 등) 중간에서 자르지 않는다
    if (end < s.length) {
      const code = s.charCodeAt(end - 1);
      if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
    }
    if (end <= pos) end = Math.min(pos + limit, s.length);
    chunks.push(s.slice(pos, end));
    pos = end;
  }
  return { chunks, remaining: s.length - pos };
}

/** 분할 전송 조각에 AI에게 붙여 주는 안내 문구 */
export function splitPartNote(name, part, total) {
  const n = String(name || '첨부');
  const p = Number(part) || 1;
  const t = Number(total) || 1;
  if (p >= t) {
    return `다음은 전체 파일(${n})의 ${p}/${t}부(마지막 부분)입니다. 이전 부수의 메모와 이 마지막 부분을 종합해 아래 요청에 본격적으로 답하세요.`;
  }
  return `다음은 전체 파일(${n})의 ${p}/${t}부입니다. 아직 뒷부분이 남아 있으므로 핵심 인물·사건만 짧게(5줄 이내) 메모하며 읽고 대기하세요.`;
}

export function fmtChars(n) {
  return Number(n || 0).toLocaleString('ko-KR');
}

/**
 * 메시지의 첨부 파일을 시트 동기화용 한 칸(text)에 실을 수 있게 직렬화한다.
 * Code.gs를 다시 배포하지 않아도 되도록, 기존 text 열 안에 표지+헤더 JSON+원문을 이어 붙인다.
 * Google Sheets 셀 한도(50,000자)를 넘지 않게 전체를 45,000자 이하로 맞추고,
 * 넘치면 원문을 잘라 meta.cut = true로 표시한다.
 */
export function wireMessageText(m) {
  const base = String((m && m.text) == null ? '' : m.text);
  if (!m || !m.file || typeof m.file.text !== 'string') return base;
  const f = m.file;
  const meta = {
    name: String(f.name || '첨부'),
    chars: Number(f.chars) || f.text.length,
    orig: Number(f.originalChars) || Number(f.chars) || f.text.length,
    trunc: !!f.truncated,
    cut: false
  };
  if (Number(f.total) > 1 && Number(f.part) >= 1) {
    meta.part = Number(f.part);
    meta.total = Number(f.total);
    if (f.groupId) meta.group = String(f.groupId);
  }
  const build = (bodyText, baseText) => baseText + ATTACH_MARKER + JSON.stringify(meta) + '\n' + bodyText;
  let baseText = base;
  let bodyText = f.text;
  let wire = build(bodyText, baseText);
  if (wire.length > ATTACH_SYNC_MAX_CHARS) {
    meta.cut = true;
    if (baseText.length > 2000) baseText = baseText.slice(0, 2000);
    const headLen = build('', baseText).length;
    const room = Math.max(0, ATTACH_SYNC_MAX_CHARS - headLen);
    if (bodyText.length > room) bodyText = bodyText.slice(0, room);
    wire = build(bodyText, baseText);
    if (wire.length > ATTACH_SYNC_MAX_CHARS) wire = wire.slice(0, ATTACH_SYNC_MAX_CHARS);
  }
  return wire;
}

/** 시트에서 받은 메시지 text에 첨부 표지가 있으면 { text, file }으로 되돌린다. */
export function unwireMessage(m) {
  if (!m || typeof m.text !== 'string') return m;
  const idx = m.text.indexOf(ATTACH_MARKER);
  if (idx < 0) return m;
  const after = m.text.slice(idx + ATTACH_MARKER.length);
  const nl = after.indexOf('\n');
  if (nl < 0) return m;
  let meta = null;
  try { meta = JSON.parse(after.slice(0, nl)); } catch (_) { return m; }
  if (!meta || typeof meta !== 'object' || !meta.name) return m;
  const body = after.slice(nl + 1);
  const chars = Number(meta.chars) || body.length;
  return {
    ...m,
    text: m.text.slice(0, idx),
    file: {
      name: String(meta.name),
      chars,
      originalChars: Number(meta.orig) || chars,
      text: body,
      truncated: !!meta.trunc,
      syncCut: !!meta.cut,
      ...(Number(meta.total) > 1 && Number(meta.part) >= 1
        ? { part: Number(meta.part), total: Number(meta.total), groupId: meta.group ? String(meta.group) : '' }
        : {})
    }
  };
}

/** push할 때 메시지를 시트 열에 맞게 정리한다(첨부는 text 안에 직렬화). */
export function toSyncMessage(m) {
  if (!m) return m;
  return {
    id: m.id,
    role: m.role,
    ai: m.ai || null,
    text: wireMessageText(m),
    ts: m.ts
  };
}

export function loadGlobalPrompt() {
  try { return String(localStorage.getItem(GLOBAL_PROMPT_KEY) || ''); } catch (_) { return ''; }
}

export function saveGlobalPrompt(text) {
  const v = String(text == null ? '' : text).trim().slice(0, GLOBAL_PROMPT_MAX);
  try {
    if (v) localStorage.setItem(GLOBAL_PROMPT_KEY, v);
    else localStorage.removeItem(GLOBAL_PROMPT_KEY);
  } catch (_) {}
  return v;
}

export function defaultSettings() {
  return {
    fontScale: 100,
    keys: { gemini: '', hasa: '', exaone: '' },
    models: { gemini: 'gemini-3.1-flash-lite', hasa: 'gpt-oss-120b', exaone: 'k-exaone' },
    exaoneEffort: 'low',
    proxyUrl: ''
  };
}

function readJson(k, fallback) {
  try {
    const raw = localStorage.getItem(k);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (_) {
    return fallback;
  }
}

function writeJson(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {}
}

export function loadSettings() {
  const d = defaultSettings();
  const s = readJson(KEY.settings, {});
  return {
    ...d,
    ...s,
    keys: { ...d.keys, ...(s.keys || {}) },
    models: { ...d.models, ...(s.models || {}) },
    fontScale: FONT_SCALES.includes(Number(s.fontScale)) ? Number(s.fontScale) : 100
  };
}
export function saveSettings(s) { writeJson(KEY.settings, s); }

export function loadRooms() {
  const list = readJson(KEY.rooms, []);
  return Array.isArray(list) ? list : [];
}
export function saveRooms(list) { writeJson(KEY.rooms, list); }

export function loadMessages() {
  const m = readJson(KEY.msgs, {});
  return m && typeof m === 'object' ? m : {};
}
export function saveMessages(m) { writeJson(KEY.msgs, m); }

export function loadActive() { return localStorage.getItem(KEY.active) || ''; }
export function saveActive(id) { try { localStorage.setItem(KEY.active, id || ''); } catch (_) {} }

export function uid(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

export function newRoom(name, topic) {
  const now = Date.now();
  return {
    id: uid('r'),
    name: String(name || '새 방').trim().slice(0, 60),
    topic: String(topic || '').trim().slice(0, 4000),
    participants: { gemini: true, hasa: true, exaone: true },
    createdAt: now,
    updatedAt: now,
    deleted: false,
    dirty: true
  };
}

/* ---------------------------------------------------------------- 시간 */

const KST = 'Asia/Seoul';

function parts(ts) {
  const d = new Date(ts || Date.now());
  const fmt = new Intl.DateTimeFormat('ko-KR', {
    timeZone: KST, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short'
  });
  const o = {};
  for (const p of fmt.formatToParts(d)) o[p.type] = p.value;
  let h = o.hour === '24' ? '00' : o.hour;
  return { y: o.year, m: o.month, d: o.day, h, min: o.minute, wd: (o.weekday || '').replace('요일', '') };
}

export function fmtTime(ts) {
  const p = parts(ts);
  return `${p.h}:${p.min}`;
}

export function fmtDateTime(ts) {
  const p = parts(ts);
  return `${p.y}-${p.m}-${p.d} ${p.h}:${p.min}`;
}

export function fmtDay(ts) {
  const p = parts(ts);
  return `${p.y}-${p.m}-${p.d} (${p.wd})`;
}

export function fmtShort(ts) {
  if (!ts) return '';
  const p = parts(ts);
  const now = parts(Date.now());
  if (p.y === now.y && p.m === now.m && p.d === now.d) return `${p.h}:${p.min}`;
  return `${p.m}-${p.d} ${p.h}:${p.min}`;
}

export function fileStamp(ts) {
  const p = parts(ts || Date.now());
  return `${p.y}${p.m}${p.d}-${p.h}${p.min}`;
}

/* ---------------------------------------------------------------- 마크다운 내보내기 */

export function safeFileName(name) {
  return String(name || 'AI단톡방').replace(/[\\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'AI단톡방';
}

function participantsLabel(room) {
  const on = AI_ORDER.filter((id) => room.participants && room.participants[id] !== false);
  const list = on.length ? on : AI_ORDER;
  return list.map((id) => `${AI_INFO[id].name}(${AI_INFO[id].roleName})`).join(', ');
}

export function buildTranscriptMd(room, messages) {
  const out = [];
  out.push(`# ${room.name}`);
  out.push('');
  out.push(`- 내보낸 시각: ${fmtDateTime(Date.now())} (KST)`);
  if (room.topic && room.topic.trim()) out.push(`- 주제·지시: ${room.topic.trim().replace(/\r?\n+/g, ' / ')}`);
  out.push(`- 참여 AI: ${participantsLabel(room)}`);
  out.push('');
  out.push('## 대화');
  for (const m of messages || []) {
    if (!m || m.role === 'note') continue;
    const t = fmtDateTime(m.ts);
    if (m.role === 'user') {
      let body = String(m.text || '').trim();
      if (m.file) {
        const bits = [`${m.file.name} · ${fmtChars(m.file.chars)}자`];
        if (m.file.truncated) bits.push(`앞 ${fmtChars(ATTACH_MAX_CHARS)}자만 전달`);
        if (m.file.syncCut) bits.push('동기화된 일부');
        body += `\n\n[첨부: ${bits.join(' · ')}]\n\n\x60\x60\x60\n${String(m.file.text || '')}\n\x60\x60\x60`;
      }
      out.push('', `### 사용자 · ${t}`, '', body);
    } else if (m.role === 'ai') {
      out.push('', `### ${AI_INFO[m.ai]?.name || m.ai || 'AI'} · ${t}`, '', String(m.text || '').trim());
    } else if (m.role === 'summary') {
      out.push('', `### 핵심 요약 (${AI_INFO[m.ai]?.name || m.ai || 'AI'}) · ${t}`, '', String(m.text || '').trim());
    }
  }
  out.push('');
  return out.join('\n');
}

export function latestSummary(messages) {
  const list = (messages || []).filter((m) => m && m.role === 'summary');
  return list.length ? list[list.length - 1] : null;
}

export function buildSummaryMd(room, summaryMsg) {
  const out = [];
  out.push(`# ${room.name} — 핵심 요약`);
  out.push('');
  out.push(`- 내보낸 시각: ${fmtDateTime(Date.now())} (KST)`);
  if (room.topic && room.topic.trim()) out.push(`- 주제·지시: ${room.topic.trim().replace(/\r?\n+/g, ' / ')}`);
  out.push(`- 참여 AI: ${participantsLabel(room)}`);
  if (summaryMsg) {
    out.push(`- 요약: ${AI_INFO[summaryMsg.ai]?.name || summaryMsg.ai || 'AI'} · ${fmtDateTime(summaryMsg.ts)}`);
    out.push('');
    out.push(String(summaryMsg.text || '').trim());
  }
  out.push('');
  return out.join('\n');
}

/* ---------------------------------------------------------------- 안전한 마크다운 렌더 */

export function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function inlineMd(escaped) {
  const codes = [];
  let out = escaped.replace(/`([^`\n]+)`/g, (_m, c) => {
    codes.push(c);
    return '\u0000' + (codes.length - 1) + '\u0000';
  });
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_m, i) => '<code>' + codes[Number(i)] + '</code>');
  return out;
}

export function renderMarkdown(src) {
  const lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let i = 0;
  let listType = null;
  let para = [];

  const flushPara = () => {
    if (para.length) {
      html += '<p>' + para.map(inlineMd).join('<br>') + '</p>';
      para = [];
    }
  };
  const closeList = () => {
    if (listType) {
      html += '</' + listType + '>';
      listType = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      flushPara();
      closeList();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) { buf.push(lines[i]); i++; }
      if (i < lines.length) i++;
      html += '<pre><code>' + escapeHtml(buf.join('\n')) + '</code></pre>';
      continue;
    }

    const h = line.match(/^\s*(#{1,4})\s+(.*)$/);
    if (h) {
      flushPara();
      closeList();
      html += '<h4 class="mdh">' + inlineMd(escapeHtml(h[2])) + '</h4>';
      i++;
      continue;
    }

    if (/^\s*$/.test(line)) {
      flushPara();
      closeList();
      i++;
      continue;
    }

    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    if (ul) {
      flushPara();
      if (listType !== 'ul') { closeList(); html += '<ul>'; listType = 'ul'; }
      html += '<li>' + inlineMd(escapeHtml(ul[1])) + '</li>';
      i++;
      continue;
    }

    const ol = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (ol) {
      flushPara();
      if (listType !== 'ol') { closeList(); html += '<ol>'; listType = 'ol'; }
      html += '<li>' + inlineMd(escapeHtml(ol[2])) + '</li>';
      i++;
      continue;
    }

    const bq = line.match(/^\s*>\s?(.*)$/);
    if (bq) {
      flushPara();
      closeList();
      html += '<blockquote>' + inlineMd(escapeHtml(bq[1])) + '</blockquote>';
      i++;
      continue;
    }

    para.push(escapeHtml(line));
    i++;
  }
  flushPara();
  closeList();
  return html;
}

/* ---------------------------------------------------------------- 다운로드 */

export function downloadText(filename, text) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
