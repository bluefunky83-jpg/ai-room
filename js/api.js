/* AI 단톡방 — AI 호출(직통 · Apps Script 프록시) · 동기화 · 드라이브 저장 */

import { AI_INFO, AI_ORDER, GEMINI_MODELS, splitPartNote, stripImpersonation } from './store.js';

export class AiError extends Error {
  constructor(code, message, status) {
    super(message || code);
    this.name = 'AiError';
    this.code = code || 'ERROR';
    this.status = Number(status) || 0;
  }
}

const MAX_TOKENS = { gemini: 2048, hasa: 2048, exaone: 3072 };
const TEMPERATURE = { gemini: 0.9, hasa: 0.8, exaone: 1.0 };
const HISTORY_MAX_CHARS = 18000;
const HISTORY_MAX_COUNT = 40;
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

/* ---------------------------------------------------------------- 상태 */

export function hasProxy(settings) {
  return !!(settings && settings.proxyUrl && String(settings.proxyUrl).trim());
}

export function availability(provider, settings) {
  if (hasProxy(settings)) return 'ready';
  const key = !!(settings.keys && String(settings.keys[provider] || '').trim());
  if (AI_INFO[provider].direct) return key ? 'ready' : 'nokey';
  return 'proxy';
}

/* ---------------------------------------------------------------- 프롬프트 */

/**
 * 시스템 프롬프트 결합 규칙
 * [모든 방 공통 지침](있을 때) → [방별 시스템 프롬프트](있을 때) → [기본 역할 설명]
 */
export function combineSystemPrompt({ globalPrompt, roomPrompt, base }) {
  const parts = [];
  const g = String(globalPrompt == null ? '' : globalPrompt).trim();
  const r = String(roomPrompt == null ? '' : roomPrompt).trim();
  const b = String(base == null ? '' : base).trim();
  if (g) parts.push(`[모든 방 공통 지침]\n${g}`);
  if (r) parts.push(`[방별 시스템 프롬프트]\n${r}`);
  if (b) parts.push(`[기본 역할 설명]\n${b}`);
  return parts.join('\n\n');
}

export function buildSystemPrompt(room, target, globalPrompt) {
  const me = AI_INFO[target];
  const others = AI_ORDER.filter((id) => id !== target)
    .map((id) => `${AI_INFO[id].name}(${AI_INFO[id].roleName})`)
    .join(', ');
  const base = [
    `너는 한국어 AI 단톡방에 참여한 "${me.name}"이다. 역할: ${me.roleName} — ${me.roleDesc}`,
    `같은 방에는 사용자와 다른 AI들(${others})이 있다.`,
    `방 이름: ${room && room.name ? room.name : '방'}`,
    '규칙:',
    '- 한국어로, 단톡방 대화처럼 자연스럽고 군더더기 없이 답한다. 보통 3~8문장, 필요할 때만 길게 쓴다.',
    '- 앞선 발언을 읽고 이어받거나 반박하거나 보완한다. 다른 AI의 이름을 불러도 좋다.',
    '- 자신의 이름을 머리말로 달지 않는다. 인사말과 서론은 짧게.',
    `- 반드시 본인(${me.name}) 몫의 답변만 말하며, 다른 AI([제미나이]·[HASA]·[엑사원] 등)의 대사까지 대신 작성하는 1인 2역을 절대 하지 않는다. 다른 AI가 빈 응답·오류로 말하지 못했더라도 그 AI 이름표를 달고 대신 쓰지 않는다. 말머리에 [${me.name}] 같은 이름 태그도 붙이지 않는다.`,
    '- 마크다운(목록, **굵게**, `코드`)을 간단히 써도 된다.'
  ].join('\n');
  return combineSystemPrompt({ globalPrompt, roomPrompt: room && room.topic, base });
}

/** 대화 기록 → [{role:'user'|'assistant', content}] (중복 역할 합치기 · 오래된 것부터 잘라내기)
 *  분할 첨부: 이미 지나간 부수의 거대한 본문은 생략 표시로 바꾸고, 그 부수에서 AI들이 남긴 메모 + 현재 부수 본문만 넘긴다. */
export function buildHistory(room, messages) {
  // 같은 분할 묶음(groupId)에서 가장 나중 부수(현재 부수)를 찾는다
  const latestPart = {};
  for (const m of messages || []) {
    if (!m || m.role !== 'user' || !m.file) continue;
    const f = m.file;
    if (Number(f.total) > 1 && Number(f.part) >= 1) {
      const g = f.groupId || f.name || '';
      latestPart[g] = Math.max(latestPart[g] || 0, Number(f.part));
    }
  }

  const src = [];
  for (const m of messages || []) {
    if (!m) continue;
    if (m.role === 'user') {
      let content = String(m.text || '').trim();
      const f = m.file;
      let hasFile = false;
      let splitGroup = '';
      if (f && typeof f.text === 'string') {
        const total = Number(f.total) || 1;
        const part = Number(f.part) || 0;
        const isSplit = total > 1 && part >= 1;
        const g = f.groupId || f.name || '';
        const elided = isSplit && part < (latestPart[g] || part);
        if (elided) {
          // 이전 부수의 본문은 통째로 빼고 짧은 생략 표시만 남긴다
          content += `\n\n[이전 첨부 ${part}/${total}부 본문 생략 — 위 AI들의 핵심 메모 참고]`;
          splitGroup = g;
        } else {
          hasFile = true;
          if (isSplit) {
            content += `\n\n${splitPartNote(f.name || '첨부', part, total)}`;
            splitGroup = g;
          }
          const bits = [`${f.name || '첨부'} · ${Number(f.chars) || f.text.length}자`];
          if (isSplit) bits.push(`${part}/${total}부`);
          if (f.truncated) bits.push('앞부분만 전달');
          if (f.syncCut) bits.push('동기화된 일부');
          content += `\n\n[첨부 파일: ${bits.join(' · ')}]\n${f.text}`;
        }
      }
      src.push({ role: 'user', content: content.trim(), hasFile, splitGroup });
    } else if (m.role === 'ai') {
      // 예전 응답에 남은 다른 AI 이름표 대역([HASA] …)은 다시 모델에 먹이지 않도록 걷어 내고 넘긴다
      const text = stripImpersonation(m.text, m.ai);
      if (text) src.push({ role: 'assistant', content: `[${AI_INFO[m.ai]?.name || m.ai}] ${text}` });
    } else if (m.role === 'summary') src.push({ role: 'assistant', content: `[핵심 요약] ${String(m.text || '').trim()}` });
  }
  if (!src.length) return [];

  // 뒤에서부터 잘라낸다 — 가장 최근 사용자 메시지와 가장 최근 첨부 파일은 길어도 통째로 남긴다
  const keepAttachIdx = src.reduce((acc, m, i) => (m.role === 'user' && m.hasFile ? i : acc), -1);

  // 분할 첨부를 보내는 중이면 그 묶음의 첫 부터만 맥락으로 쓴다(그 앞의 다른 대화는 뺀다)
  let startIdx = 0;
  if (keepAttachIdx >= 0 && src[keepAttachIdx].splitGroup) {
    const g = src[keepAttachIdx].splitGroup;
    const first = src.findIndex((x) => x.splitGroup === g);
    if (first >= 0) startIdx = first;
  }

  const kept = [];
  let chars = 0;
  let hasUser = false;
  for (let i = src.length - 1; i >= startIdx; i--) {
    const m = src[i];
    if (kept.length >= HISTORY_MAX_COUNT) break;
    const mustKeep = i === keepAttachIdx;
    const olderThanKeep = keepAttachIdx >= 0 ? i < keepAttachIdx : hasUser;
    // 꼭 남기는 현재 첨부 본문은 예산에서 빼고, 나머지(메모·생략 표시·최근 대화)만 HISTORY_MAX_CHARS로 제한
    const add = mustKeep ? 0 : m.content.length;
    if (!mustKeep && kept.length > 0 && olderThanKeep && chars + add > HISTORY_MAX_CHARS) break;
    kept.unshift(m);
    chars += add;
    if (m.role === 'user') hasUser = true;
  }

  // 같은 역할 연속 합치기
  const merged = [];
  for (const m of kept) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += '\n\n' + m.content;
    else merged.push({ role: m.role, content: m.content });
  }

  // 첫 발언은 user로 시작해야 한다
  if (merged[0].role !== 'user') {
    merged.unshift({
      role: 'user',
      content: kept.length < src.length ? '(앞선 대화는 길어서 생략했습니다. 이어서 답해 주세요.)' : '(대화를 시작합니다)'
    });
  }
  return merged;
}

export function buildSummaryInput(messages) {
  const lines = [];
  const attachments = [];
  for (const m of messages || []) {
    if (!m) continue;
    if (m.role === 'user') {
      lines.push(`[사용자] ${String(m.text || '').trim()}`);
      if (m.file && typeof m.file.text === 'string') {
        const bits = [`${m.file.name || '첨부'} · ${Number(m.file.chars) || m.file.text.length}자`];
        if (Number(m.file.total) > 1) bits.push(`${Number(m.file.part) || 1}/${Number(m.file.total)}부`);
        if (m.file.truncated) bits.push('앞부분만 전달');
        if (m.file.syncCut) bits.push('동기화된 일부');
        attachments.push(`[첨부 파일: ${bits.join(' · ')}]\n${m.file.text}`);
      }
    } else if (m.role === 'ai') {
      const text = stripImpersonation(m.text, m.ai);
      if (text) lines.push(`[${AI_INFO[m.ai]?.name || m.ai}] ${text}`);
    }
  }
  let text = lines.join('\n\n');
  if (text.length > 16000) text = '…(앞부분 생략)…\n\n' + text.slice(text.length - 16000);
  if (attachments.length) {
    let att = attachments.join('\n\n');
    if (att.length > 120000) att = att.slice(0, 120000) + '\n…(첨부 생략)';
    text = `[이 대화에 첨부된 파일]\n${att}\n\n[대화]\n${text}`;
  }
  return text;
}

export const SECRETARY_SYSTEM = [
  '너는 AI 단톡방의 서기다. 아래 대화를 한국어 마크다운으로 정리한다.',
  '형식:',
  '## 주제',
  '한 줄 요약',
  '## 핵심 쟁점',
  '- 쟁점과 각 AI의 입장 (이름 표기)',
  '## 결론',
  '- 합의되거나 채택된 내용',
  '## 할 일',
  '- [ ] 실행할 일 (없으면 "- 없음")',
  '규칙: 대화에 없는 내용은 지어내지 않는다. 간결하게 쓴다.'
].join('\n');

/** 핵심 요약 시스템 프롬프트 — 공통 지침 → 방별 프롬프트 → 서기 기본 역할 순서 */
export function buildSummarySystemPrompt(room, globalPrompt) {
  return combineSystemPrompt({ globalPrompt, roomPrompt: room && room.topic, base: SECRETARY_SYSTEM });
}

/* ---------------------------------------------------------------- 프록시 공통 */

async function postProxy(proxyUrl, payload, timeoutMs, externalSignal) {
  const ctrl = new AbortController();
  const onAbort = () => { try { ctrl.abort(); } catch (_) {} };
  if (externalSignal) {
    if (externalSignal.aborted) onAbort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs || 30000);
  let res;
  try {
    res = await fetch(proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: ctrl.signal
    });
  } catch (err) {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
    if (externalSignal && externalSignal.aborted) throw new AiError('ABORTED', '사용자가 답변을 중지했어요');
    if (err && err.name === 'AbortError') throw new AiError('TIMEOUT', '응답 시간이 초과됐어요');
    throw new AiError('NETWORK', '서버에 연결하지 못했어요');
  }
  clearTimeout(timer);
  if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  let text = '';
  try { text = await res.text(); } catch (_) { text = ''; }
  if (externalSignal && externalSignal.aborted) throw new AiError('ABORTED', '사용자가 답변을 중지했어요');
  let data = null;
  try { data = JSON.parse(text); } catch (_) { data = null; }
  if (!data || typeof data !== 'object') {
    throw new AiError('BAD_PROXY', '프록시 응답을 읽지 못했어요. 웹앱 액세스가 "모든 사용자"인지 확인해 주세요.');
  }
  return data;
}

export async function pingProxy(proxyUrl) {
  const data = await postProxy(proxyUrl, { action: 'ping' }, 20000);
  if (!data.ok) throw new AiError(data.error || 'PING_FAIL', data.message || '연결 실패');
  return data.data || {};
}

export async function pullRooms(proxyUrl) {
  const data = await postProxy(proxyUrl, { action: 'pull' }, 40000);
  if (!data.ok) throw new AiError(data.error || 'PULL_FAIL', data.message || '불러오기 실패');
  return (data.data && data.data.rooms) || [];
}

export async function pushRooms(proxyUrl, rooms) {
  const data = await postProxy(proxyUrl, { action: 'push', rooms }, 60000);
  if (!data.ok) throw new AiError(data.error || 'PUSH_FAIL', data.message || '저장 실패');
  return data.data || {};
}

export async function saveMdToDrive(proxyUrl, name, content) {
  const data = await postProxy(proxyUrl, { action: 'saveMd', name, content }, 40000);
  if (!data.ok) throw new AiError(data.error || 'SAVE_FAIL', data.message || '드라이브 저장 실패');
  return data.data || {};
}

/* ---------------------------------------------------------------- AI 호출 */

/* 제미나이 모델 폴백 — 과부하(503) · 한도(429) · 없는 모델(404) 등이면 아직 안 써 본 다음 후보로 재시도 */
const GEMINI_FALLBACK_CODES = ['UPSTREAM_404', 'UPSTREAM_429', 'UPSTREAM_500', 'UPSTREAM_502', 'UPSTREAM_503', 'UPSTREAM_504'];
const GEMINI_FALLBACK_STATUS = [404, 429, 500, 502, 503, 504];

export function geminiModelCandidates(selected) {
  const first = String(selected || '').trim() || AI_INFO.gemini.defaultModel;
  const list = [first];
  for (const m of GEMINI_MODELS) {
    if (m && m.id && !list.includes(m.id)) list.push(m.id);
  }
  return list;
}

function shouldFallbackGemini(err) {
  if (!err) return false;
  const status = Number(err.status) || 0;
  const code = String(err.code || '');
  // 키 오류(401/403)는 다른 모델도 똑같이 거부하므로 즉시 안내한다
  if (status === 401 || status === 403 || code === 'UPSTREAM_401' || code === 'UPSTREAM_403') return false;
  if (GEMINI_FALLBACK_STATUS.includes(status)) return true;
  return GEMINI_FALLBACK_CODES.includes(code);
}

async function callGeminiOnce({ model, settings, apiKey, system, messages, signal }) {
  if (hasProxy(settings)) {
    const proxyUrl = String(settings.proxyUrl).trim();
    const payload = {
      action: 'proxy',
      provider: 'gemini',
      model,
      apiKey,
      system,
      messages,
      maxTokens: MAX_TOKENS.gemini,
      temperature: TEMPERATURE.gemini
    };
    const data = await postProxy(proxyUrl, payload, 100000, signal);
    if (!data.ok) throw new AiError(data.error || 'PROXY_ERROR', data.message || '', data.status || 0);
    const d = data.data || {};
    if (!d.text) throw new AiError('EMPTY', '빈 응답이에요');
    return { text: String(d.text), model: d.model || model, usage: d.usage || null };
  }
  if (!apiKey) throw new AiError('NO_KEY', '키가 없어요');
  return callGeminiDirect({ apiKey, model, system, messages, signal });
}

export async function callAI({ provider, settings, system, messages, signal }) {
  const info = AI_INFO[provider];
  if (!info) throw new AiError('UNKNOWN_PROVIDER', '알 수 없는 AI: ' + provider);

  const selected = (settings.models && settings.models[provider]) || info.defaultModel;
  const apiKey = String((settings.keys && settings.keys[provider]) || '').trim();
  const t0 = performance.now();

  if (provider === 'gemini') {
    const models = geminiModelCandidates(selected);
    let lastErr = null;
    for (let i = 0; i < models.length; i++) {
      try {
        const out = await callGeminiOnce({ model: models[i], settings, apiKey, system, messages, signal });
        if (i > 0) out.fallbackFrom = models[0];
        out.ms = Math.round(performance.now() - t0);
        return out;
      } catch (err) {
        lastErr = err;
        if (!shouldFallbackGemini(err) || i === models.length - 1) throw err;
      }
    }
    throw lastErr || new AiError('EMPTY', '빈 응답이에요');
  }

  const model = selected;
  let out;
  if (hasProxy(settings)) {
    const proxyUrl = String(settings.proxyUrl).trim();
    const payload = {
      action: 'proxy',
      provider,
      model,
      apiKey,
      system,
      messages,
      maxTokens: MAX_TOKENS[provider],
      temperature: TEMPERATURE[provider]
    };
    if (provider === 'exaone') payload.reasoningEffort = settings.exaoneEffort || 'low';
    const timeout = provider === 'exaone' ? 150000 : 100000;
    const data = await postProxy(proxyUrl, payload, timeout, signal);
    if (!data.ok) throw new AiError(data.error || 'PROXY_ERROR', data.message || '', data.status || 0);
    const d = data.data || {};
    if (!d.text) throw new AiError('EMPTY', '빈 응답이에요');
    out = { text: String(d.text), model: d.model || model, usage: d.usage || null };
  } else {
    if (!info.direct) {
      throw new AiError('CORS', '브라우저 직접 호출은 CORS로 막혀 있어요');
    }
    if (!apiKey) throw new AiError('NO_KEY', '키가 없어요');
    out = await callGeminiDirect({ apiKey, model, system, messages, signal });
  }

  out.ms = Math.round(performance.now() - t0);
  return out;
}

async function callGeminiDirect({ apiKey, model, system, messages, signal }) {
  const url = GEMINI_BASE + encodeURIComponent(model) + ':generateContent';
  const contents = [];
  for (const m of messages) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    const text = String(m.content == null ? '' : m.content);
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts[0].text += '\n\n' + text;
    else contents.push({ role, parts: [{ text }] });
  }
  if (!contents.length || contents[0].role !== 'user') {
    contents.unshift({ role: 'user', parts: [{ text: '(대화를 시작합니다)' }] });
  }
  const body = {
    contents,
    generationConfig: { maxOutputTokens: MAX_TOKENS.gemini, temperature: TEMPERATURE.gemini }
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };

  const ctrl = new AbortController();
  const onAbort = () => { try { ctrl.abort(); } catch (_) {} };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), 90000);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } catch (err) {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    if (signal && signal.aborted) throw new AiError('ABORTED', '사용자가 답변을 중지했어요');
    if (err && err.name === 'AbortError') throw new AiError('TIMEOUT', '응답 시간이 초과됐어요');
    throw new AiError('NETWORK', '연결하지 못했어요');
  }
  clearTimeout(timer);
  if (signal) signal.removeEventListener('abort', onAbort);

  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  if (signal && signal.aborted) throw new AiError('ABORTED', '사용자가 답변을 중지했어요');
  if (!res.ok) {
    const msg = data && data.error && data.error.message ? data.error.message : 'HTTP ' + res.status;
    throw new AiError('UPSTREAM_' + res.status, msg, res.status);
  }
  if (data && data.promptFeedback && data.promptFeedback.blockReason) {
    throw new AiError('BLOCKED', '프롬프트가 차단됐어요 (' + data.promptFeedback.blockReason + ')', 200);
  }
  const cand = data && data.candidates && data.candidates[0];
  let text = '';
  let finish = '';
  if (cand) {
    finish = cand.finishReason || '';
    for (const p of (cand.content && cand.content.parts) || []) {
      if (p && p.text) text += p.text;
    }
  }
  text = text.trim();
  if (!text) throw new AiError('EMPTY', '빈 응답이에요' + (finish ? ' (' + finish + ')' : ''), 200);
  return { text, model, usage: (data && data.usageMetadata) || null };
}

/* ---------------------------------------------------------------- 오류 안내 */

export function describeError(provider, err) {
  const name = AI_INFO[provider]?.name || provider;
  const code = String((err && err.code) || '');
  const status = Number(err && err.status) || 0;

  if (code === 'NO_KEY') return `${name} API 키가 없어요. 설정(위 톱니)에서 키를 넣어 주세요.`;
  if (code === 'ABORTED') return '사용자가 답변을 중지했어요.';
  if (code === 'CORS') {
    return `브라우저에서 ${name} 직접 호출은 CORS로 막혀 있어요. 설정에서 Apps Script 웹앱 URL을 넣으면 바로 불러요. (제미나이는 URL 없이도 직통으로 돼요)`;
  }
  if (code === 'TIMEOUT' || code === 'UPSTREAM_UNREACHABLE') {
    return `${name} 응답이 끊겼어요 (${err && err.message ? err.message : '시간 초과'}). 잠시 뒤 다시 시도해 주세요.`;
  }
  if (code === 'BAD_PROXY') return `${err.message || '프록시 응답 오류'} — 설정에서 URL과 배포 액세스를 확인해 주세요.`;
  if (code === 'BLOCKED') return `${name}이(가) 이 요청을 거절했어요 (${err.message || '차단'}). 표현을 바꿔 다시 보내 보세요.`;
  if (code === 'EMPTY') {
    let extra = '';
    if (provider === 'exaone') extra = ' 엑사원은 추론(생각)이 길면 토큰 한도에 차 답을 못 만들 수 있어요. 다시 시도해 주세요.';
    return `${name}이(가) 빈 응답을 돌려줬어요.${err.message ? ' ' + err.message + '.' : ''}${extra}`;
  }
  if (status === 429 || code === 'UPSTREAM_429') {
    const limit = provider === 'exaone'
      ? ' 엑사원은 하루 100회·분당 60회 한도예요.'
      : provider === 'hasa'
        ? ' HASA는 분당 10회·하루 500회 한도예요 (자정에 초기화).'
        : ' 잠시 뒤 다시 시도해 주세요.';
    return `${name} 호출 한도에 걸렸어요 (429).${limit}`;
  }
  if (status === 404 || code === 'UPSTREAM_404') return `${name} 모델을 지금 키로 쓸 수 없어요 (404). 설정에서 모델을 바꿔 보세요.`;
  if (status === 503 || code === 'UPSTREAM_503') return `${name} 서버가 바빠요 (503). 잠시 뒤 다시 시도해 주세요.`;
  if (status === 401 || status === 403 || code === 'UPSTREAM_401' || code === 'UPSTREAM_403') {
    return `${name} 키가 거부됐어요 (${status}). 설정에서 키를 다시 확인해 주세요.`;
  }
  if (code === 'NETWORK') return `${name}에 연결하지 못했어요. 인터넷 연결이나 Apps Script URL을 확인해 주세요.`;
  const detail = err && err.message ? String(err.message).slice(0, 200) : String(err || '알 수 없는 오류');
  return `${name} 호출 실패: ${detail}`;
}
