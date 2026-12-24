/**
 * AI 단톡방 백엔드 — Google Apps Script (웹앱)
 * ==========================================================================
 * 하는 일
 *  1) 프록시 : doPost {action:'proxy'}  → Gemini · HASA(Open AI Service Hub) · EXAONE 호출 대행
 *              (브라우저에서 CORS로 막히는 HASA·EXAONE을 대신 불러 준다)
 *  2) 동기화 : doPost {action:'pull'|'push'} → Google Sheets 'AI_ROOM_DATA' (자동 생성)에 방·메시지 보관
 *  3) 저장   : doPost {action:'saveMd'} → Google Drive 'AI단톡방' 폴더에 .md 파일 저장
 *
 * 보안
 *  - 이 코드에는 API 키가 없다. 키는 웹앱 설정(localStorage)에서 요청마다 함께 오거나,
 *    (선택) Apps Script 프로젝트 설정 > 스크립트 속성에 GEMINI_API_KEY / HASA_OPEN_AI_KEY /
 *    EXAONE_API_KEY 이름으로 보관해 두면 요청에 키가 없을 때만 쓴다.
 *  - 키·원문 응답을 로그(Logger)에 남기지 않는다.
 *
 * 배포
 *  - 배포 > 새 배포 > 유형: 웹 앱 / 실행 계정: 나 / 액세스: 모든 사용자(Anyone) → 웹앱 URL 복사
 *  - 웹앱 설정에 그 URL(…/exec)을 붙여넣는다.
 * ==========================================================================
 */

var CFG = {
  VERSION: '1.0.0',
  SPREADSHEET_NAME: 'AI_ROOM_DATA',
  PROP_SHEET_ID: 'AI_ROOM_SPREADSHEET_ID',
  DRIVE_FOLDER: 'AI단톡방',
  ROOMS_SHEET: 'rooms',
  MSGS_SHEET: 'messages',
  ROOM_HEADERS: ['roomId', 'name', 'topic', 'participants', 'createdAt', 'updatedAt', 'deleted'],
  MSG_HEADERS: ['messageId', 'roomId', 'role', 'ai', 'text', 'ts']
};

var PROVIDERS = {
  gemini: {
    urlBase: 'https://generativelanguage.googleapis.com/v1beta/models/',
    keyProp: 'GEMINI_API_KEY',
    defaultModel: 'gemini-3.1-flash-lite',
    maxTokens: 2048
  },
  hasa: {
    url: 'https://open.hasa.re.kr/v1/chat/completions',
    keyProp: 'HASA_OPEN_AI_KEY',
    defaultModel: 'gpt-oss-120b',
    maxTokens: 2048
  },
  exaone: {
    url: 'https://api.exaone.ai/v1/chat/completions',
    keyProp: 'EXAONE_API_KEY',
    defaultModel: 'k-exaone',
    maxTokens: 3072
  }
};

/* ------------------------------------------------------------------ 진입점 */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var action = p.action || 'ping';
  try {
    if (action === 'ping') return ok_({ app: 'ai-room', version: CFG.VERSION, time: new Date().toISOString() });
    if (action === 'pull') return ok_(pullAll_());
    return err_('UNKNOWN_ACTION', '알 수 없는 요청: ' + action);
  } catch (err) {
    return err_('SERVER_ERROR', '서버 오류', { detail: String((err && err.message) || err).slice(0, 500) });
  }
}

function doPost(e) {
  var raw = (e && e.postData && e.postData.contents) || '{}';
  var body;
  try {
    body = JSON.parse(raw);
  } catch (_) {
    return err_('BAD_JSON', 'JSON 본문이 아니에요');
  }
  var action = body && body.action ? String(body.action) : '';
  try {
    if (action === 'ping') return ok_({ app: 'ai-room', version: CFG.VERSION, time: new Date().toISOString() });
    if (action === 'proxy') return proxy_(body);
    if (action === 'pull') return ok_(pullAll_());
    if (action === 'push') return ok_(pushRooms_(body.rooms || []));
    if (action === 'saveMd') return ok_(saveMd_(body.name, body.content));
    return err_('UNKNOWN_ACTION', '알 수 없는 요청: ' + action);
  } catch (err) {
    return err_('SERVER_ERROR', '서버 오류', { detail: String((err && err.message) || err).slice(0, 500) });
  }
}

/** 편집기에서 한 번 실행해 시트 생성을 확인할 때 쓴다. */
function setup() {
  var ss = getSpreadsheet_();
  return 'OK · ' + ss.getName() + ' · ' + ss.getUrl();
}

/* ------------------------------------------------------------------ 공통 */

function json_(obj) {
  var out = ContentService.createTextOutput(JSON.stringify(obj));
  out.setMimeType(ContentService.MimeType.JSON);
  return out;
}
function ok_(data) { return json_({ ok: true, data: data === undefined ? null : data }); }
function err_(code, message, extra) {
  var o = { ok: false, error: code, message: message || '' };
  if (extra) { for (var k in extra) { if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k]; } }
  return json_(o);
}

/* ------------------------------------------------------------------ 프록시 */

function proxy_(body) {
  var provider = String(body.provider || '');
  var cfg = PROVIDERS[provider];
  if (!cfg) return err_('UNKNOWN_PROVIDER', '알 수 없는 AI: ' + provider);

  var props = PropertiesService.getScriptProperties();
  var key = String(body.apiKey || '').trim() || String(props.getProperty(cfg.keyProp) || '').trim();
  if (!key) return err_('NO_KEY', (provider === 'gemini' ? '제미나이' : provider === 'hasa' ? 'HASA' : '엑사원') + ' 키가 없어요');

  var model = String(body.model || cfg.defaultModel);
  var system = String(body.system || '');
  var messages = Array.isArray(body.messages) ? body.messages : [];
  var maxTokens = Math.max(64, Math.min(8192, Number(body.maxTokens) || cfg.maxTokens));
  var url;
  var payload;
  var headers = { 'Content-Type': 'application/json' };

  if (provider === 'gemini') {
    url = cfg.urlBase + encodeURIComponent(model) + ':generateContent';
    headers['x-goog-api-key'] = key;
    var contents = [];
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      var role = m.role === 'assistant' ? 'model' : 'user';
      var text = String(m.content == null ? '' : m.content);
      var last = contents.length ? contents[contents.length - 1] : null;
      if (last && last.role === role) last.parts[0].text += '\n\n' + text;
      else contents.push({ role: role, parts: [{ text: text }] });
    }
    if (!contents.length || contents[0].role !== 'user') {
      contents.unshift({ role: 'user', parts: [{ text: '(대화를 시작합니다)' }] });
    }
    payload = {
      contents: contents,
      generationConfig: {
        maxOutputTokens: maxTokens,
        temperature: typeof body.temperature === 'number' ? body.temperature : 0.9
      }
    };
    if (system) payload.systemInstruction = { parts: [{ text: system }] };
  } else {
    url = cfg.url;
    headers['Authorization'] = 'Bearer ' + key;
    var msgs = [];
    if (system) msgs.push({ role: 'system', content: system });
    for (var j = 0; j < messages.length; j++) {
      var mm = messages[j];
      var r = mm.role === 'assistant' ? 'assistant' : 'user';
      var c = String(mm.content == null ? '' : mm.content);
      if (msgs.length && msgs[msgs.length - 1].role === r) msgs[msgs.length - 1].content += '\n\n' + c;
      else msgs.push({ role: r, content: c });
    }
    if (!msgs.length || (msgs[0].role !== 'system' && msgs[0].role !== 'user')) {
      msgs.unshift({ role: 'user', content: '(대화를 시작합니다)' });
    }
    payload = { model: model, messages: msgs, max_tokens: maxTokens };
    if (provider === 'exaone') {
      payload.reasoning_effort = (body.reasoningEffort === 'high' || body.reasoningEffort === 'max') ? String(body.reasoningEffort) : 'low';
      payload.temperature = 1.0;
      payload.top_p = 0.95;
    } else {
      payload.temperature = typeof body.temperature === 'number' ? body.temperature : 0.8;
    }
  }

  var res;
  try {
    res = UrlFetchApp.fetch(url, {
      method: 'post',
      headers: headers,
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
      timeoutSeconds: provider === 'exaone' ? 140 : 90
    });
  } catch (fetchErr) {
    return err_('UPSTREAM_UNREACHABLE', 'AI 서버에 닿지 못했어요: ' + String((fetchErr && fetchErr.message) || fetchErr).slice(0, 200));
  }

  var code = res.getResponseCode();
  var text = res.getContentText();
  var data = null;
  try { data = JSON.parse(text); } catch (_) { data = null; }

  if (code < 200 || code >= 300) {
    var detail = '';
    if (data && data.error) detail = String(data.error.message || data.error.code || '');
    if (!detail && data && data.detail) detail = String(data.detail);
    if (!detail) detail = String(text || '').slice(0, 200);
    return err_('UPSTREAM_' + code, detail, { status: code });
  }

  var result = { text: '', model: model, finish: '', usage: null };
  if (provider === 'gemini') {
    if (data && data.promptFeedback && data.promptFeedback.blockReason) {
      return err_('BLOCKED', '프롬프트가 차단됐어요 (' + data.promptFeedback.blockReason + ')', { status: 200 });
    }
    var cand = data && data.candidates && data.candidates[0];
    if (cand) {
      result.finish = cand.finishReason || '';
      var parts = (cand.content && cand.content.parts) || [];
      for (var k = 0; k < parts.length; k++) {
        if (parts[k] && parts[k].text) result.text += parts[k].text;
      }
    }
    result.usage = (data && data.usageMetadata) || null;
  } else {
    var ch = data && data.choices && data.choices[0];
    if (ch) {
      result.finish = ch.finish_reason || '';
      result.text = String((ch.message && ch.message.content) || '');
    }
    result.usage = (data && data.usage) || null;
  }
  result.text = result.text.replace(/^\s+/, '').replace(/\s+$/, '');
  if (!result.text) {
    return err_('EMPTY', 'AI가 빈 응답을 돌려줬어요' + (result.finish ? ' (' + result.finish + ')' : ''), { status: 200, finish: result.finish, usage: result.usage });
  }
  return ok_(result);
}

/* ------------------------------------------------------------------ 시트 */

function getSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(CFG.PROP_SHEET_ID);
  var ss = null;
  if (id) {
    try { ss = SpreadsheetApp.openById(id); } catch (_) { ss = null; }
  }
  if (!ss) {
    var it = DriveApp.getFilesByName(CFG.SPREADSHEET_NAME);
    while (it.hasNext()) {
      var f = it.next();
      try { ss = SpreadsheetApp.open(f); break; } catch (_) { ss = null; }
    }
  }
  if (!ss) ss = SpreadsheetApp.create(CFG.SPREADSHEET_NAME);
  props.setProperty(CFG.PROP_SHEET_ID, ss.getId());
  ensureSheets_(ss);
  return ss;
}

function ensureSheets_(ss) {
  ensureSheet_(ss, CFG.ROOMS_SHEET, CFG.ROOM_HEADERS);
  ensureSheet_(ss, CFG.MSGS_SHEET, CFG.MSG_HEADERS);
  var def = ss.getSheetByName('Sheet1') || ss.getSheetByName('시트1');
  if (def && ss.getSheets().length > 2) {
    try { ss.deleteSheet(def); } catch (_) {}
  }
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (name === CFG.MSGS_SHEET) {
      sh.getRange(2, 5, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@'); // 메시지 본문은 항상 텍스트
    } else {
      sh.getRange(2, 2, Math.max(sh.getMaxRows() - 1, 1), 2).setNumberFormat('@'); // 이름·주제는 항상 텍스트
    }
  }
  return sh;
}

function readRooms_(ss) {
  var sh = ss.getSheetByName(CFG.ROOMS_SHEET);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var vals = sh.getRange(2, 1, last - 1, CFG.ROOM_HEADERS.length).getValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    var v = vals[i];
    if (!v[0]) continue;
    var participants = {};
    try { participants = JSON.parse(v[3] || '{}'); } catch (_) { participants = {}; }
    out.push({
      id: String(v[0]),
      name: String(v[1] || ''),
      topic: String(v[2] || ''),
      participants: participants,
      createdAt: Number(v[4]) || 0,
      updatedAt: Number(v[5]) || 0,
      deleted: v[6] === true || String(v[6]).toLowerCase() === 'true'
    });
  }
  return out;
}

function pullAll_() {
  var ss = getSpreadsheet_();
  var rooms = readRooms_(ss);
  var msh = ss.getSheetByName(CFG.MSGS_SHEET);
  var map = {};
  var last = msh.getLastRow();
  if (last >= 2) {
    var rows = msh.getRange(2, 1, last - 1, CFG.MSG_HEADERS.length).getValues();
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r[0]) continue;
      var roomId = String(r[1]);
      if (!map[roomId]) map[roomId] = [];
      map[roomId].push({
        id: String(r[0]),
        role: String(r[2] || 'user'),
        ai: r[3] ? String(r[3]) : null,
        text: String(r[4] == null ? '' : r[4]),
        ts: Number(r[5]) || 0
      });
    }
  }
  for (var j = 0; j < rooms.length; j++) {
    var list = map[rooms[j].id] || [];
    list.sort(function (a, b) { return a.ts - b.ts; });
    rooms[j].messages = list;
  }
  return { rooms: rooms, time: new Date().toISOString() };
}

function pushRooms_(rooms) {
  if (!Array.isArray(rooms) || !rooms.length) return { saved: 0, messages: 0 };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = getSpreadsheet_();
    var rsh = ss.getSheetByName(CFG.ROOMS_SHEET);
    var msh = ss.getSheetByName(CFG.MSGS_SHEET);

    var lastR = rsh.getLastRow();
    var rowIndex = {};
    if (lastR >= 2) {
      var rvals = rsh.getRange(2, 1, lastR - 1, CFG.ROOM_HEADERS.length).getValues();
      for (var i = 0; i < rvals.length; i++) {
        if (rvals[i][0]) rowIndex[String(rvals[i][0])] = i + 2;
      }
    }

    var pushIds = {};
    for (var n = 0; n < rooms.length; n++) {
      var room = rooms[n];
      if (!room || !room.id) continue;
      pushIds[String(room.id)] = true;
      var row = [
        String(room.id),
        String(room.name || ''),
        String(room.topic || ''),
        JSON.stringify(room.participants || {}),
        Number(room.createdAt) || 0,
        Number(room.updatedAt) || 0,
        !!room.deleted
      ];
      if (rowIndex[room.id]) {
        rsh.getRange(rowIndex[room.id], 1, 1, CFG.ROOM_HEADERS.length).setValues([row]);
      } else {
        rsh.appendRow(row);
        rowIndex[room.id] = rsh.getLastRow();
      }
    }

    var lastM = msh.getLastRow();
    var kept = [];
    if (lastM >= 2) {
      var mvals = msh.getRange(2, 1, lastM - 1, CFG.MSG_HEADERS.length).getValues();
      for (var q = 0; q < mvals.length; q++) {
        var mv = mvals[q];
        if (!mv[0] && !mv[1]) continue;
        if (pushIds[String(mv[1])]) continue;
        kept.push(mv);
      }
    }
    var outRows = kept.slice();
    for (var a = 0; a < rooms.length; a++) {
      var rm = rooms[a];
      if (!rm || !rm.id) continue;
      var list = Array.isArray(rm.messages) ? rm.messages : [];
      for (var b = 0; b < list.length; b++) {
        var m = list[b];
        if (!m || !m.id) continue;
        outRows.push([
          String(m.id),
          String(rm.id),
          String(m.role || 'user'),
          m.ai ? String(m.ai) : '',
          m.text == null ? '' : String(m.text),
          Number(m.ts) || 0
        ]);
      }
    }
    if (lastM >= 2) msh.getRange(2, 1, lastM - 1, CFG.MSG_HEADERS.length).clearContent();
    if (outRows.length) {
      msh.getRange(2, 1, outRows.length, CFG.MSG_HEADERS.length).setValues(outRows);
    }
    return { saved: rooms.length, messages: outRows.length };
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ 드라이브 .md */

function saveMd_(name, content) {
  var fileName = String(name || 'AI단톡방-대화.md').replace(/[\\\/:*?"<>|]/g, '_').trim();
  if (!/\.md$/i.test(fileName)) fileName += '.md';
  var body = String(content == null ? '' : content);

  var it = DriveApp.getFoldersByName(CFG.DRIVE_FOLDER);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(CFG.DRIVE_FOLDER);

  var files = folder.getFilesByName(fileName);
  var file;
  if (files.hasNext()) {
    file = files.next();
    file.setContent(body);
  } else {
    file = folder.createFile(fileName, body, MimeType.PLAIN_TEXT);
  }
  return { id: file.getId(), name: fileName, url: file.getUrl(), folder: CFG.DRIVE_FOLDER };
}
