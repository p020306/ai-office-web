"""웹 대시보드 렌더/상호작용 스모크 테스트.

필요: pip install quickjs  (브라우저 없이 app.js 를 실행해 DOM 결과를 검사)

브라우저를 띄울 수 없는 환경이라, index.html 의 id 구조를 그대로 옮긴
최소 DOM 위에서 app.js 를 quickjs 로 실행하고 결과 DOM 을 검사한다.
fetch 는 릴레이 응답 모양을 흉내 낸 스텁으로 바꾼다.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import quickjs

WEB = Path(__file__).resolve().parents[1]
HTML = (WEB / "index.html").read_text(encoding="utf-8")
CSS = (WEB / "style.css").read_text(encoding="utf-8")
APP = (WEB / "app.js").read_text(encoding="utf-8")
CONFIG = (WEB / "config.js").read_text(encoding="utf-8")

failures: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if condition:
        print(f"  ok   {name}")
    else:
        print(f"  FAIL {name} {detail}")
        failures.append(name)


# ---------------------------------------------------------------------------
# 1) HTML 구조 / app.js 참조 일치
# ---------------------------------------------------------------------------

html_ids = set(re.findall(r'id="([^"]+)"', HTML))
js_ids = set(re.findall(r"\$\('([^']+)'\)", APP))
missing_ids = sorted(js_ids - html_ids)
check("app.js 가 참조하는 모든 id 가 index.html 에 있음", not missing_ids, str(missing_ids))

for element_id in ["tab-orders", "tab-room", "order-list", "room-messages", "turn-pills",
                   "mode-single", "mode-meeting", "mode-leaders", "gsi-button"]:
    check(f"#{element_id} 존재", f'id="{element_id}"' in HTML)

check("회의 알약 2·4·6·8턴 4개", len(re.findall(r'data-turns="\d+"', HTML)) == 4)
check("2턴 알약은 기본 숨김(팀장간 대화 전용)", 'data-turns="2" aria-pressed="false" hidden' in HTML)
check("기본 4턴 선택 표시", 'data-turns="4" aria-pressed="true"' in HTML)
check("비서실 지시에 팀장간 대화 대상 있음", 'value="leaders"' in HTML)
check("비서실 지시 대상에 부이 있음", '<option value="bui">부이</option>' in HTML)
check("비서실 지시 대상에 큐(cue) 있음", '<option value="cue">큐</option>' in HTML)
check("app.js 가 큐 라벨·역할·아바타를 안다",
      "if (source === 'cue') return '큐';" in APP
      and "if (source === 'cue') return 'cue';" in APP
      and "if (role === 'cue') return '큐';" in APP
      and "if (source === 'cue') return '큐 AI';" in APP)
check("app.js 가 author 를 직원 이름으로 읽음", "authorSourceOf" in APP and "KNOWN_AUTHORS" in APP)
check("app.js 가 큐 대기 수를 읽음", "cue_pending_count" in APP)
check("style.css 에 큐 말풍선·칩 색", ".msg--cue .bubble" in CSS and ".chip--cue" in CSS
      and ".msg--cue .msg-avatar" in CSS)
check("비서실 지시 대상에 키링(keyring) 있음", '<option value="keyring">키링</option>' in HTML)
check("app.js 가 키링 라벨·역할·아바타를 안다",
      "if (source === 'keyring') return '키링';" in APP
      and "if (source === 'keyring') return 'keyring';" in APP
      and "if (role === 'keyring') return '키';" in APP
      and "if (source === 'keyring') return '키링 AI';" in APP)
check("app.js KNOWN_AUTHORS 에 keyring 포함", "keyring: 1" in APP)
check("app.js 가 키링 대기 수를 읽음", "keyring_pending_count" in APP)
check("style.css 에 키링 말풍선·칩 색", ".msg--keyring .bubble" in CSS and ".chip--keyring" in CSS
      and ".msg--keyring .msg-avatar" in CSS)
check("비서실 지시 대상에 모모AI(momo) 있음", '<option value="momo">모모AI</option>' in HTML)
check("app.js 가 모모AI 라벨·역할·아바타를 안다",
      "if (source === 'momo') return '모모AI';" in APP
      and "if (source === 'momo') return 'momo';" in APP
      and "if (role === 'momo') return '모';" in APP)
check("app.js KNOWN_AUTHORS 에 momo 포함", "momo: 1" in APP)
check("app.js 가 모모AI 대기 수를 읽음", "momo_pending_count" in APP)
check("style.css 에 모모AI 말풍선·칩 색", ".msg--momo .bubble" in CSS and ".chip--momo" in CSS
      and ".msg--momo .msg-avatar" in CSS)
check("app.js 가 부이 라벨·역할을 안다",
      "if (source === 'bui') return '부이';" in APP and "if (role === 'bui') return '부';" in APP)
check("app.js 가 부이 대기 수를 읽음", "bui_pending_count" in APP)
check("style.css 에 부이 말풍선·칩 색", ".msg--bui .bubble" in CSS and ".chip--bui" in CSS)
css_ver = re.search(r'style\.css\?v=([0-9a-z]+)', HTML)
js_ver = re.search(r'app\.js\?v=([0-9a-z]+)', HTML)
check("CSS·JS 캐시 버스터 버전 일치",
      bool(css_ver and js_ver and css_ver.group(1) == js_ver.group(1)),
      f"{css_ver.group(1) if css_ver else None} / {js_ver.group(1) if js_ver else None}")
check("index.html 에 비밀값 없음", "RELAY_SHARED_KEY" not in HTML and "shared" not in HTML.lower())

# config.js 는 공개 값만 (클라이언트 ID·릴레이 주소는 공개, 비밀값은 금지)
check("config.js 에 RELAY_URL·GOOGLE_CLIENT_ID 있음",
      "RELAY_URL" in CONFIG and "GOOGLE_CLIENT_ID" in CONFIG)
check("config.js 에 RELAY_SHARED_KEY 값 없음", not re.search(r"RELAY_SHARED_KEY\s*:", CONFIG))
for bad in ["AIza", "sk-", "ghp_", "github_pat_"]:
    check(f"config.js 에 {bad} 형태 키 없음", bad not in CONFIG)

# ---------------------------------------------------------------------------
# 2) DOM 셤 + app.js 실행
# ---------------------------------------------------------------------------

SHIM = r"""
var __logs = [];
var __fetchCalls = [];
var __timers = [];

function OK(v) {
  return {
    __sync: 1, okState: true, value: v,
    then: function (f) {
      if (typeof f !== 'function') return this;
      try { var r = f(this.value); return (r && r.__sync) ? r : OK(r); }
      catch (e) { return ERR(e); }
    },
    catch: function () { return this; }
  };
}
function ERR(e) {
  return {
    __sync: 1, okState: false, error: e,
    then: function () { return this; },
    catch: function (f) {
      if (typeof f !== 'function') return this;
      try { var r = f(this.error); return (r && r.__sync) ? r : OK(r); }
      catch (e2) { return ERR(e2); }
    }
  };
}

function ClassList(owner) {
  this.owner = owner;
  this.add = function () {
    for (var i = 0; i < arguments.length; i++) {
      var names = String(arguments[i]).split(/\s+/);
      for (var j = 0; j < names.length; j++) {
        if (names[j] && !this.contains(names[j])) {
          this.owner._class = (this.owner._class + ' ' + names[j]).trim();
        }
      }
    }
  };
  this.remove = function () {
    for (var i = 0; i < arguments.length; i++) {
      var names = String(arguments[i]).split(/\s+/);
      for (var j = 0; j < names.length; j++) {
        this.owner._class = (' ' + this.owner._class + ' ')
          .replace(' ' + names[j] + ' ', ' ').trim();
      }
    }
  };
  this.toggle = function (name, force) {
    var on = (force === undefined) ? !this.contains(name) : !!force;
    if (on) this.add(name); else this.remove(name);
    return on;
  };
  this.contains = function (name) {
    return (' ' + this.owner._class + ' ').indexOf(' ' + name + ' ') > -1;
  };
}

function Element(tag) {
  this.tagName = String(tag || 'div').toUpperCase();
  this.children = [];
  this.parentNode = null;
  this._class = '';
  this._text = '';
  this.dataset = {};
  this.style = {};
  this.attrs = {};
  this.handlers = {};
  this.value = '';
  this.hidden = false;
  this.disabled = false;
  this.placeholder = '';
  this.scrollTop = 0;
  this.scrollHeight = 0;
  this.classList = new ClassList(this);
}
Object.defineProperty(Element.prototype, 'className', {
  get: function () { return this._class; },
  set: function (v) { this._class = String(v || ''); }
});
Object.defineProperty(Element.prototype, 'textContent', {
  get: function () {
    if (this.children.length) {
      return this.children.map(function (c) { return c.textContent; }).join('');
    }
    return this._text;
  },
  set: function (v) {
    this.children = [];
    this._text = (v === undefined || v === null) ? '' : String(v);
  }
});
Element.prototype.appendChild = function (child) {
  child.parentNode = this;
  this.children.push(child);
  return child;
};
Element.prototype.append = function () {
  for (var i = 0; i < arguments.length; i++) this.appendChild(arguments[i]);
};
Element.prototype.setAttribute = function (name, value) { this.attrs[name] = String(value); };
Element.prototype.remove = function () {
  if (!this.parentNode) return;
  var siblings = this.parentNode.children;
  var idx = siblings.indexOf(this);
  if (idx > -1) siblings.splice(idx, 1);
  this.parentNode = null;
};
Element.prototype.getAttribute = function (name) {
  return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
};
Element.prototype.addEventListener = function (type, handler) { this.handlers[type] = handler; };
Element.prototype.descendants = function () {
  var out = [];
  for (var i = 0; i < this.children.length; i++) {
    out.push(this.children[i]);
    out = out.concat(this.children[i].descendants());
  }
  return out;
};
Element.prototype.querySelectorAll = function (selector) {
  var self = this;
  if (selector.charAt(0) === '.') {
    var cls = selector.slice(1);
    return this.descendants().filter(function (n) { return n.classList.contains(cls); });
  }
  return [];
};
Element.prototype.querySelector = function (selector) {
  if (selector.indexOf('data-id=') > -1) {
    var m = selector.match(/data-id="([^"]+)"/);
    var wanted = m ? m[1] : '';
    var found = this.descendants().filter(function (n) { return n.dataset.id === wanted; });
    return found.length ? found[0] : null;
  }
  if (selector.charAt(0) === '.') {
    var cls = selector.slice(1);
    var hits = this.descendants().filter(function (n) { return n.classList.contains(cls); });
    return hits.length ? hits[0] : null;
  }
  return null;
};

var registry = {};
function makeElement(tag) { return new Element(tag); }

function registerParentBubbles() {
  var pills = registry['turn-pills'];
  ['auto', '2', '4', '6', '8'].forEach(function (turns) {
    var pill = makeElement('button');
    pill.className = 'pill' + (turns === '4' ? ' is-active' : '');
    pill.dataset.turns = turns;
    pills.appendChild(pill);
  });
  var list = registry['order-list'];
  var empty = makeElement('p');
  empty.className = 'empty';
  empty.textContent = '아직 보낸 지시가 없어요.';
  list.appendChild(empty);
  var room = registry['room-messages'];
  var roomEmpty = makeElement('p');
  roomEmpty.className = 'empty';
  roomEmpty.textContent = '아직 대화가 없어요.';
  room.appendChild(roomEmpty);
}

var document = {
  readyState: 'complete',
  visibilityState: 'visible',
  getElementById: function (id) { return registry[id] || null; },
  createElement: function (tag) { return makeElement(tag); },
  addEventListener: function () {}
};

var __storage = {};
var sessionStorage = {
  getItem: function (k) { return Object.prototype.hasOwnProperty.call(__storage, k) ? __storage[k] : null; },
  setItem: function (k, v) { __storage[k] = String(v); },
  removeItem: function (k) { delete __storage[k]; }
};

var Promise = { resolve: function (v) { return OK(v); }, reject: function (e) { return ERR(e); } };
function setTimeout(fn, ms) { __timers.push(['timeout', ms]); return __timers.length; }
function setInterval(fn, ms) { __timers.push(['interval', ms]); return __timers.length; }
function clearInterval(id) {}
function clearTimeout(id) {}

// --- 릴레이 응답 스텁 -------------------------------------------------------
var feedItems = [
  { id: 'a1', message: '[자동 회의 1/4] 신규 채널 전략 회의', source: 'agent-room',
    status: 'done', reply: '기획안입니다. 커뮤니티 중심 3주 파일럿으로 갑니다.',
    created_at: '2026-12-13T01:00:00.000000Z', replied_at: '2026-12-13T01:00:30.000000Z',
    acked: true, meeting_id: 'm1', topic: '신규 채널 전략 회의', turn_index: 1, max_turns: 4, turns_left: 3 },
  { id: 'a2', message: '[자동 회의 2/4] 주제: 신규 채널 전략 회의\n상대 직전 답변: 기획안입니다.',
    source: 'pickle', status: 'done', reply: '실행 포인트는 첫 주 3편 고정 발행입니다.',
    created_at: '2026-12-13T01:01:00.000000Z', replied_at: '2026-12-13T01:01:20.000000Z',
    acked: true, meeting_id: 'm1', topic: '신규 채널 전략 회의', turn_index: 2, max_turns: 4, turns_left: 2 },
  { id: 'a3', message: '[자동 회의 3/4] 주제: 신규 채널 전략 회의\n상대 직전 답변: 실행 포인트',
    source: 'agent-room', status: 'pending', reply: null,
    created_at: '2026-12-13T01:02:00.000000Z', replied_at: null,
    acked: false, meeting_id: 'm1', topic: '신규 채널 전략 회의', turn_index: 3, max_turns: 4, turns_left: 2 },
  { id: 'b1', message: '이번 주 카페 연재 주제 후보 3개 뽑아 줘', source: 'agent-room',
    status: 'done', reply: '1) 커버드콜 ETF 세후 비교 2) RSI 30 분할매수 3) 연말 배당 정리',
    created_at: '2026-12-13T01:03:00.000000Z', replied_at: '2026-12-13T01:03:40.000000Z',
    acked: true, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 },
  { id: 'b2', message: '피클, 내일 아침 브리핑 자료 확인해 줘', source: 'pickle',
    status: 'pending', reply: null, created_at: '2026-12-13T01:04:00.000000Z',
    replied_at: null, acked: false, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 },
  { id: 'q1', message: '큐, 새로 올라온 소식 세 줄로 정리해 줘', source: 'cue', author: null,
    status: 'done', reply: '큐가 정리했습니다. 1) 연재 일정 2) 카페 공지 3) 신간 소식',
    created_at: '2026-12-13T01:06:00.000000Z', replied_at: '2026-12-13T01:06:40.000000Z',
    acked: true, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 },
  { id: 'q2', message: '큐가 모은 자료를 피클에게 넘깁니다', source: 'pickle', author: 'cue',
    status: 'done', reply: '자료 받았습니다. 내일 브리핑에 반영하겠습니다.',
    created_at: '2026-12-13T01:07:00.000000Z', replied_at: '2026-12-13T01:07:30.000000Z',
    acked: true, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 },
  { id: 'k1', message: '키링, 세 책 각주 초안 정리해 줘', source: 'keyring', author: null,
    status: 'done', reply: '키링이 정리했습니다. 1) 통계 출처 2) 공고 발행일 3) 각주 초안',
    created_at: '2026-12-19T01:00:00.000000Z', replied_at: '2026-12-19T01:00:40.000000Z',
    acked: true, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 },
  { id: 'k2', message: '키링이 점검한 각주 초안을 피클에게 넘깁니다', source: 'pickle', author: 'keyring',
    status: 'done', reply: '각주 초안 받았습니다. 책 방 취합에 넘기겠습니다.',
    created_at: '2026-12-19T01:01:00.000000Z', replied_at: '2026-12-19T01:01:30.000000Z',
    acked: true, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 },
  { id: 'm1', message: '모모AI, 오늘 일정 정리해 줘', source: 'momo', author: null,
    status: 'done', reply: '모모AI가 정리했습니다. 1) 오전 2) 오후 3) 저녁',
    created_at: '2026-12-21T01:00:00.000000Z', replied_at: '2026-12-21T01:00:40.000000Z',
    acked: true, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 },
  { id: 'm2', message: '모모AI가 올린 보고를 피클에게 넘깁니다', source: 'pickle', author: 'momo',
    status: 'done', reply: '보고 받았습니다. 확인하겠습니다.',
    created_at: '2026-12-21T01:01:00.000000Z', replied_at: '2026-12-21T01:01:30.000000Z',
    acked: true, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 }
];

function jsonResponse(status, data) {
  return {
    status: status,
    ok: status >= 200 && status < 300,
    headers: { get: function () { return null; } },
    json: function () { return OK(data); }
  };
}

var agendaRows = [
  { id: 'g1', title: '12월 카페 연재 주제', owner: '뮤즈', status: 'waiting',
    created_at: '2026-12-13T00:30:00.000000Z', updated_at: '2026-12-13T00:30:00.000000Z' },
  { id: 'g2', title: '커버드콜 2판 목차 확정', owner: '', status: 'done',
    created_at: '2026-12-13T00:20:00.000000Z', updated_at: '2026-12-13T00:20:00.000000Z' }
];

var conclusionCard = {
  id: 'c1', meeting_id: 'm1', topic: '신규 채널 전략 회의',
  decided: ['커뮤니티 중심 3주 파일럿 진행'],
  held: ['유료 광고는 다음 회의에서'],
  owners: { '메타 뮤즈': '주제 후보 3편 조사' },
  approval_needed: true, approval_note: '예산 집행은 사장님 결재',
  summary: '커뮤니티 3주 파일럿', source: 'gemini', edited: false,
  created_at: '2026-12-13T01:05:00.000000Z', updated_at: '2026-12-13T01:05:00.000000Z'
};

var clearedAt = null;

function fetch(url, opts) {
  opts = opts || {};
  var path = String(url).replace('http://127.0.0.1:8766', '');
  __fetchCalls.push({ path: path, method: opts.method || 'GET',
    body: opts.body ? JSON.parse(opts.body) : null });
  if (path === '/api/agent-chat/feed') {
    return OK(jsonResponse(200, { items: feedItems, count: feedItems.length,
      cleared_at: clearedAt }));
  }
  if (path === '/api/agenda') {
    return OK(jsonResponse(200, { agendas: agendaRows, count: agendaRows.length }));
  }
  if (path === '/api/conclusions') {
    if ((opts.method || 'GET') === 'POST') {
      var req = JSON.parse(opts.body || '{}');
      conclusionCard = {
        id: conclusionCard.id, meeting_id: conclusionCard.meeting_id,
        topic: conclusionCard.topic,
        decided: req.decided || [], held: req.held || [], owners: req.owners || {},
        approval_needed: !!req.approval_needed, approval_note: req.approval_note || '',
        summary: (req.decided && req.decided[0]) || conclusionCard.summary,
        source: 'manual', edited: true,
        created_at: conclusionCard.created_at,
        updated_at: '2026-12-13T02:00:00.000000Z'
      };
      return OK(jsonResponse(200, { ok: true, item: conclusionCard,
        items: [conclusionCard], latest: conclusionCard,
        ended_meetings: [], count: 1 }));
    }
    var ended = [{ meeting_id: 'm1', topic: '신규 채널 전략 회의', max_turns: 4,
      ended_at: '2026-12-13T01:02:30.000000Z', conclusion_id: 'c1',
      conclusion_missing: false }];
    return OK(jsonResponse(200, { ok: true, item: null, items: [conclusionCard],
      latest: conclusionCard, ended_meetings: ended, count: 1 }));
  }
  if (path === '/api/chat/clear') {
    var clearBody = JSON.parse(opts.body || '{}');
    clearedAt = clearBody.undo ? null : new Date().toISOString();
    return OK(jsonResponse(200, { ok: true, cleared_at: clearedAt,
      hidden_items: clearedAt ? feedItems.length : 0,
      kept_items: feedItems.length, can_undo: !!clearedAt }));
  }
  if (path === '/api/agenda/update') {
    var patch = JSON.parse(opts.body || '{}');
    for (var i = 0; i < agendaRows.length; i++) {
      if (agendaRows[i].id === patch.id) {
        if (patch.title !== undefined) agendaRows[i].title = patch.title;
        if (patch.owner !== undefined) agendaRows[i].owner = patch.owner;
        if (patch.status !== undefined) agendaRows[i].status = patch.status;
      }
    }
    return OK(jsonResponse(200, { ok: true, agenda: null, agendas: agendaRows,
      count: agendaRows.length }));
  }
  if (path === '/api/agenda/delete') {
    var removeId = JSON.parse(opts.body || '{}').id;
    agendaRows = agendaRows.filter(function (row) { return row.id !== removeId; });
    return OK(jsonResponse(200, { ok: true, agenda: null, agendas: agendaRows,
      count: agendaRows.length }));
  }
  if (path === '/api/muse-chat/replies') {
    return OK(jsonResponse(200, { items: [], count: 0 }));
  }
  if (path === '/api/muse-chat/signal') {
    return OK(jsonResponse(200, { has_pending: true, pending_count: 3,
      pickle_pending_count: 1, agent_pending_count: 1, bui_pending_count: 0,
      cue_pending_count: 1, keyring_pending_count: 1, momo_pending_count: 1,
      grok_pending_count: 0, instinct_pending_count: 0 }));
  }
  if (path === '/api/muse-chat/ack') {
    return OK(jsonResponse(200, { ok: true, acked: 0 }));
  }
  if (path === '/api/muse-chat/send') {
    var body = JSON.parse(opts.body);
    var meeting = body.meeting_turns >= 2;
    return OK(jsonResponse(200, { ok: true, meeting_id: meeting ? 'm2' : null,
      item: { id: 'new-' + __fetchCalls.length, message: (meeting ? '[자동 회의 1/' +
        body.meeting_turns + '] ' : '') + body.message,
        source: meeting ? 'agent-room' : body.source, status: 'pending', reply: null,
        created_at: '2026-12-13T01:10:00.000000Z', replied_at: null, acked: false,
        reply_to: body.reply_to || null, reply_quote: null,
        meeting_id: meeting ? 'm2' : null, topic: meeting ? body.message : null,
        turn_index: meeting ? 1 : 0, max_turns: meeting ? body.meeting_turns : 1,
        turns_left: body.meeting_turns } }));
  }
  return OK(jsonResponse(404, { detail: 'unexpected path ' + path }));
}

var window = { AI_OFFICE_CONFIG: { GOOGLE_CLIENT_ID: 'selftest.apps.googleusercontent.com',
  RELAY_URL: 'http://127.0.0.1:8766' } };

function $(id) { return registry[id]; }
"""

BOOTSTRAP = r"""
(function () {
  var future = Date.now() + 3600 * 1000;
  sessionStorage.setItem('aiOfficeSession', JSON.stringify({
    token: 'test-token', email: 'me@example.com', expiresAt: future
  }));
})();
"""

INSPECT = r"""
(function () {
  function dump(node) {
    var chips = node.descendants().filter(function (n) { return n.classList.contains('chip'); })
      .map(function (n) { return { cls: n.className, text: n.textContent }; });
    var bubbles = node.descendants().filter(function (n) { return n.classList.contains('bubble'); })
      .map(function (n) { return { cls: n.className, text: n.textContent }; });
    var badges = node.descendants().filter(function (n) { return n.classList.contains('meeting-badge'); })
      .map(function (n) { return n.textContent; });
    var names = node.descendants().filter(function (n) { return n.classList.contains('msg-name'); })
      .map(function (n) { return n.textContent; });
    var avatars = node.descendants().filter(function (n) { return n.classList.contains('msg-avatar'); })
      .map(function (n) { return n.textContent; });
    return { cls: node.className, text: node.textContent, bubbles: bubbles, badges: badges,
      names: names, avatars: avatars, chips: chips };
  }
  var room = registry['room-messages'];
  var orders = registry['order-list'];
  return JSON.stringify({
    appHidden: registry['app-view'].hidden,
    loginHidden: registry['login-view'].hidden,
    bootHidden: registry['boot-screen'].hidden,
    email: registry['user-email'].textContent,
    roomStatus: registry['room-status'].textContent,
    roomWait: registry['room-status'].classList.contains('is-waiting'),
    room: room.children.map(dump),
    orders: orders.children.map(dump),
    orderStatus: registry['order-status'].textContent,
    modeMeetingActive: registry['mode-meeting'].classList.contains('is-active'),
    pillsHidden: registry['turn-pills'].hidden,
    pillActive: registry['turn-pills'].querySelector('.pill.is-active') ? true : false,
    placeholder: registry['room-message'].placeholder,
    storedTurns: sessionStorage.getItem('aiOfficeMeetingTurns'),
    fetchPaths: __fetchCalls.map(function (c) { return c.method + ' ' + c.path; }),
    lastSend: (function () {
      for (var i = __fetchCalls.length - 1; i >= 0; i--) {
        if (__fetchCalls[i].path === '/api/muse-chat/send') return __fetchCalls[i].body;
      }
      return null;
    })()
  });
})();
"""


INSPECT_BOARDS = r"""
(function () {
  var room = registry['room-messages'];
  function byClass(node, cls) {
    return node.descendants().filter(function (n) { return n.classList.contains(cls); });
  }
  var grid = registry['conclusion-grid'];
  var lastUpdate = null, lastSend = null, lastClear = null, lastConclusion = null;
  for (var i = 0; i < __fetchCalls.length; i++) {
    var call = __fetchCalls[i];
    if (call.path === '/api/agenda/update') lastUpdate = call.body;
    if (call.path === '/api/muse-chat/send') lastSend = call.body;
    if (call.path === '/api/chat/clear') lastClear = call.body;
    if (call.path === '/api/conclusions' && call.method === 'POST') lastConclusion = call.body;
  }
  return JSON.stringify({
    conclHidden: registry['conclusion-card'].hidden,
    conclFlagHidden: registry['conclusion-flag'].hidden,
    conclSummary: registry['conclusion-summary'].textContent,
    conclBodyHidden: registry['conclusion-body'].hidden,
    conclMeta: registry['conclusion-meta'].textContent,
    missingHidden: registry['conclusion-missing'].hidden,
    cells: grid.children.map(function (cell) {
      return {
        title: cell.children.length ? cell.children[0].textContent : '',
        items: cell.children.length > 1
          ? cell.children[1].children.map(function (li) { return li.textContent; })
          : []
      };
    }),
    feedConclCount: byClass(room, 'feed-conclusion').length,
    feedConclText: byClass(room, 'feed-conclusion').map(function (n) { return n.textContent; }).join(' | '),
    agendaCount: registry['agenda-count'].textContent,
    agendaItems: registry['agenda-list'].children.map(function (li) {
      return { cls: li.className, text: li.textContent };
    }),
    agendaEmptyHidden: registry['agenda-empty'].hidden,
    agendaSelected: registry['agenda-selected'].textContent,
    agendaSelectedHidden: registry['agenda-selected'].hidden,
    replyBarHidden: registry['reply-bar'].hidden,
    replyWho: registry['reply-who'].textContent,
    replyText: registry['reply-text'].textContent,
    lastUpdate: lastUpdate,
    lastSend: lastSend,
    lastClear: lastClear,
    lastConclusion: lastConclusion,
    quotes: byClass(room, 'bubble-quote').map(function (n) { return n.textContent; })
  });
})();
"""


def build_context() -> quickjs.Context:
    ctx = quickjs.Context()
    id_list = sorted(set(re.findall(r'id="([^"]+)"', HTML)))
    ctx.eval(SHIM)
    for element_id in id_list:
        ctx.eval(f'registry[{json.dumps(element_id)}] = makeElement("div");')
    ctx.eval("registerParentBubbles();")
    ctx.eval(BOOTSTRAP)
    ctx.eval(CONFIG.replace("window.AI_OFFICE_CONFIG", "AI_OFFICE_CONFIG_FROM_FILE"))
    ctx.eval(APP)
    return ctx


def parse(result: str) -> dict:
    return json.loads(result)


# ---------------------------------------------------------------------------
# 3) 렌더 결과 검사
# ---------------------------------------------------------------------------

ctx = build_context()
snap = parse(ctx.eval(INSPECT))

check("로그인 후 앱 화면 표시", snap["appHidden"] is False and snap["loginHidden"] is True)
check("부팅 화면 숨김", snap["bootHidden"] is True)
check("로그인 이메일 표시", snap["email"] == "me@example.com")

room = snap["room"]
classes = [item["cls"] for item in room]
texts = [item["text"] for item in room]

check("채팅방 첫 말풍선은 내 말풍선", classes and classes[0].startswith("msg msg--me"), str(classes[:2]))
first_bubbles = [b["text"] for b in room[0]["bubbles"]] if room else []
check("1턴 머리말 제거 후 주제만 표시", first_bubbles == ["신규 채널 전략 회의"], str(first_bubbles))
check("1턴 메시지에 회의 1/4 배지", room and "회의 1/4" in room[0]["badges"], str(room[0]["badges"] if room else None))
check("뮤즈 답변은 왼쪽 연보라(msg--muse)",
      any(c.startswith("msg msg--muse") and "기획안" in t for c, t in zip(classes, texts)))
check("피클 답변은 왼쪽 민트(msg--pickle)",
      any(c.startswith("msg msg--pickle") and "실행 포인트" in t for c, t in zip(classes, texts)))
badges = [t for c, t in zip(classes, texts) if c == "relay-badge"]
check("2턴 중계 배지 표시", "🤝 회의 2/4 · 피클 AI에게 답변 도착" in badges, str(badges))
check("3턴 중계 배지 표시", "🤝 회의 3/4 · 메타 뮤즈 AI에게 전달 중" in badges, str(badges))
check("2턴 이후 중계문은 노란 말풍선을 만들지 않음",
      "[자동 회의 2/4]" not in " ".join(texts) and "[자동 회의 3/4]" not in " ".join(texts))
check("대기 중인 피클에 타이핑 말풍선",
      any(any("bubble--typing" in b["cls"] for b in item["bubbles"]) for item in room))
check("메시지마다 회의 n/N 배지 표시",
      any(any(b and b.startswith("회의 ") for b in item["badges"]) for item in room))
check("회의 2/4 배지가 두 번째 뮤즈 말풍선에도 붙음",
      any("회의 2/4" in item["badges"] for item in room))

# 큐(cue) — 이름표·아바타·색이 메타 뮤즈로 새지 않는지
cue_reply = [item for item in room if "큐가 정리했습니다" in item["text"]]
check("큐 답변은 왼쪽 살구색(msg--cue)",
      bool(cue_reply) and cue_reply[0]["cls"].startswith("msg msg--cue"),
      str([i["cls"] for i in cue_reply]))
check("큐 답변 이름표·아바타가 큐",
      bool(cue_reply) and "큐" in cue_reply[0]["names"] and "큐" in cue_reply[0]["avatars"],
      str(cue_reply[0]["names"] if cue_reply else None))
check("큐 답변이 메타 뮤즈로 표시되지 않음",
      bool(cue_reply) and "메타 뮤즈" not in cue_reply[0]["names"],
      str(cue_reply[0]["names"] if cue_reply else None))
cue_written = [item for item in room
               if "큐가 모은 자료" in item["text"] and not item["text"].startswith("자료 받았습니다")]
check("author=cue 글은 '나' 대신 큐 말풍선",
      bool(cue_written) and cue_written[0]["cls"].startswith("msg msg--cue")
      and "큐" in cue_written[0]["names"] and "나" not in cue_written[0]["names"],
      str([(i["cls"], i["names"]) for i in cue_written]))
check("큐가 넣은 글에 달린 피클 답변은 피클 말풍선",
      any(item["cls"].startswith("msg msg--pickle") and "피클" in item["names"]
          and "자료 받았습니다" in item["text"] for item in room))

# 키링(keyring) — 이름표·아바타·색이 다른 직원으로 새지 않는지
keyring_reply = [item for item in room if "키링이 정리했습니다" in item["text"]]
check("키링 답변은 왼쪽 장미색(msg--keyring)",
      bool(keyring_reply) and keyring_reply[0]["cls"].startswith("msg msg--keyring"),
      str([i["cls"] for i in keyring_reply]))
check("키링 답변 이름표·아바타가 키링",
      bool(keyring_reply) and "키링" in keyring_reply[0]["names"] and "키" in keyring_reply[0]["avatars"],
      str(keyring_reply[0]["names"] if keyring_reply else None))
check("키링 답변이 메타 뮤즈·큐로 표시되지 않음",
      bool(keyring_reply) and "메타 뮤즈" not in keyring_reply[0]["names"]
      and "큐" not in keyring_reply[0]["names"],
      str(keyring_reply[0]["names"] if keyring_reply else None))
keyring_written = [item for item in room
                   if "키링이 점검한 각주" in item["text"]
                   and not item["text"].startswith("각주 초안 받았습니다")]
check("author=keyring 글은 '나' 대신 키링 말풍선",
      bool(keyring_written) and keyring_written[0]["cls"].startswith("msg msg--keyring")
      and "키링" in keyring_written[0]["names"] and "나" not in keyring_written[0]["names"],
      str([(i["cls"], i["names"]) for i in keyring_written]))

# 모모AI(momo) — 이름표·아바타·색이 다른 직원으로 새지 않는지
momo_reply = [item for item in room if "모모AI가 정리했습니다" in item["text"]]
check("모모AI 답변은 왼쪽 청록색(msg--momo)",
      bool(momo_reply) and momo_reply[0]["cls"].startswith("msg msg--momo"),
      str([i["cls"] for i in momo_reply]))
check("모모AI 답변 이름표·아바타가 모모AI",
      bool(momo_reply) and "모모AI" in momo_reply[0]["names"] and "모" in momo_reply[0]["avatars"],
      str(momo_reply[0]["names"] if momo_reply else None))
check("모모AI 답변이 메타 뮤즈·키링으로 표시되지 않음",
      bool(momo_reply) and "메타 뮤즈" not in momo_reply[0]["names"]
      and "키링" not in momo_reply[0]["names"],
      str(momo_reply[0]["names"] if momo_reply else None))
momo_written = [item for item in room
                if "모모AI가 올린 보고" in item["text"]
                and not item["text"].startswith("보고 받았습니다")]
check("author=momo 글은 '나' 대신 모모AI 말풍선",
      bool(momo_written) and momo_written[0]["cls"].startswith("msg msg--momo")
      and "모모AI" in momo_written[0]["names"] and "나" not in momo_written[0]["names"],
      str([(i["cls"], i["names"]) for i in momo_written]))
check("상태줄에 '다음 답변을 기다려요'", "다음 답변을 기다려요" in snap["roomStatus"], snap["roomStatus"])
check("상태줄 대기 표시", snap["roomWait"] is True)

# 탭 2로 전환
ctx.eval("registry['tab-room-button'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("탭 2 전환 시 채팅방 표시(엘리먼트 hidden 값은 셤에선 유지)",
      len(snap["room"]) >= 9)

# 자동 회의 모드 토글
ctx.eval("registry['mode-meeting'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("자동 회의 토글 활성", snap["modeMeetingActive"] is True)
check("턴 알약 표시", snap["pillsHidden"] is False)
check("기본 4턴 안내 문구", "4턴 회의" in snap["placeholder"], snap["placeholder"])

# 6턴 선택
ctx.eval("""
(function(){
  var pills = registry['turn-pills'].querySelectorAll('.pill');
  for (var i = 0; i < pills.length; i++) {
    if (pills[i].dataset.turns === '6') { pills[i].handlers.click(); }
  }
})();
""")
snap = parse(ctx.eval(INSPECT))
check("6턴 선택 시 placeholder 변경", snap["placeholder"] == "6턴 회의 주제를 입력하세요", snap["placeholder"])
check("6턴이 sessionStorage 에 저장", snap["storedTurns"] == "6", str(snap["storedTurns"]))

# 회의 메시지 전송
ctx.eval("registry['room-message'].value = '6턴 회의 테스트';")
ctx.eval("registry['room-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT))
sent = snap["lastSend"]
check("회의 전송 body source=web", sent and sent["source"] == "web", str(sent))
check("회의 전송 body meeting_turns=6", sent and sent["meeting_turns"] == 6, str(sent))
check("일반 회의는 mode=auto", sent and sent["mode"] == "auto", str(sent))

# 팀장간 대화 모드
ctx.eval("registry['mode-leaders'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("팀장간 대화 모드 활성",
      ctx.eval("registry['mode-leaders'].classList.contains('is-active')") is True)
check("팀장간 버튼 aria-pressed",
      ctx.eval("registry['mode-leaders'].getAttribute('aria-pressed')") == "true")
check("팀장간 placeholder", "팀장간" in snap["placeholder"], snap["placeholder"])
check("'자동' 알약은 팀장간 모드에서 숨김",
      ctx.eval("(function(){\n  var pills = registry['turn-pills'].querySelectorAll('.pill');\n"
               "  for (var i = 0; i < pills.length; i++) {\n"
               "    if (pills[i].dataset.turns === 'auto') return pills[i].hidden;\n  }\n"
               "  return false;\n})()"))
check("'2턴' 알약은 팀장간 모드에서 보임",
      ctx.eval("(function(){\n  var pills = registry['turn-pills'].querySelectorAll('.pill');\n"
               "  for (var i = 0; i < pills.length; i++) {\n"
               "    if (pills[i].dataset.turns === '2') return pills[i].hidden;\n  }\n"
               "  return true;\n})()") is False)
ctx.eval("""
(function(){
  var pills = registry['turn-pills'].querySelectorAll('.pill');
  for (var i = 0; i < pills.length; i++) {
    if (pills[i].dataset.turns === '2') { pills[i].handlers.click(); }
  }
})();
""")
ctx.eval("registry['room-message'].value = '팀장회의 시작하자';")
ctx.eval("registry['room-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT))
sent = snap["lastSend"]
check("팀장간 대화는 mode=leaders_only", sent and sent["mode"] == "leaders_only", str(sent))
check("팀장간 대화는 meeting_turns=2", sent and sent["meeting_turns"] == 2, str(sent))
check("팀장간 2턴이 저장됨", snap["storedTurns"] == "2", str(snap["storedTurns"]))
ctx.eval("registry['mode-meeting'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("자동 회의로 돌아오면 2턴은 4턴으로 복귀", snap["storedTurns"] == "4", str(snap["storedTurns"]))

# 화면 비우기는 서버에 표시 기준만 남기고 원본은 그대로 둔다
before = len(snap["room"])
ctx.eval("registry['room-clean'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("비우기 후에는 안내 한 줄만 남음",
      len(snap["room"]) == 1 and snap["room"][0]["cls"] == "clear-note",
      str(snap["room"])[:200])
clear_calls = [c for c in snap["fetchPaths"] if c == "POST /api/chat/clear"]
check("비우기는 서버 /api/chat/clear 로 기록", bool(clear_calls), str(clear_calls))
check("비우기 후 되돌리기 활성", ctx.eval("registry['room-undo'].disabled") is False)
ctx.eval("registry['room-undo'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("되돌리기로 원본 대화 복원", len(snap["room"]) == before,
      f"{len(snap['room'])} vs {before}")

# 탭 1 지시 보내기
ctx.eval("registry['order-target'].value = 'pickle';")
ctx.eval("registry['order-message'].value = '피클에게 한 번 지시';")
ctx.eval("registry['order-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT))
orders = snap["orders"]
check("지시 카드 생성", len(orders) == 1 and "피클에게 한 번 지시" in orders[0]["text"], str(orders)[:200])
chip_classes = []
for item in orders:
    pass
check("지시 카드에 대상 칩(피클)",
      any("chip--pickle" in c["cls"] and c["text"] == "피클" for c in orders[0]["chips"]),
      str(orders[0]["chips"]))
check("지시 카드 본문에 지시 내용", "피클에게 한 번 지시" in orders[0]["text"])
sent = snap["lastSend"]
check("1회 지시는 meeting_turns=1", sent and sent["meeting_turns"] == 1, str(sent))
check("1회 지시 대상 pickle", sent and sent["source"] == "pickle", str(sent))
check("답변 대기 문구", "답변을 기다리는 중" in orders[0]["text"])

# 탭 1에서 큐에게 지시
ctx.eval("registry['order-target'].value = 'cue';")
ctx.eval("registry['order-message'].value = '큐에게 첫 업무 지시';")
ctx.eval("registry['order-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT))
orders = snap["orders"]
check("큐 지시 카드 생성",
      len(orders) == 2 and "큐에게 첫 업무 지시" in orders[1]["text"], str(orders)[-200:])
check("지시 카드에 대상 칩(큐)",
      any("chip--cue" in c["cls"] and c["text"] == "큐" for c in orders[1]["chips"]),
      str(orders[1]["chips"]))
sent = snap["lastSend"]
check("1회 지시 대상 cue", sent and sent["source"] == "cue", str(sent))
check("대기 표시에 큐 포함", "큐 대기 1" in snap["orderStatus"], snap["orderStatus"])

# 탭 1에서 키링에게 지시
ctx.eval("registry['order-target'].value = 'keyring';")
ctx.eval("registry['order-message'].value = '키링에게 첫 업무 지시';")
ctx.eval("registry['order-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT))
orders = snap["orders"]
check("키링 지시 카드 생성",
      len(orders) == 3 and "키링에게 첫 업무 지시" in orders[2]["text"], str(orders)[-200:])
check("지시 카드에 대상 칩(키링)",
      any("chip--keyring" in c["cls"] and c["text"] == "키링" for c in orders[2]["chips"]),
      str(orders[2]["chips"]))
sent = snap["lastSend"]
check("1회 지시 대상 keyring", sent and sent["source"] == "keyring", str(sent))
check("대기 표시에 키링 포함", "키링 대기 1" in snap["orderStatus"], snap["orderStatus"])

# 탭 1에서 모모AI에게 지시
ctx.eval("registry['order-target'].value = 'momo';")
ctx.eval("registry['order-message'].value = '모모AI에게 첫 업무 지시';")
ctx.eval("registry['order-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT))
orders = snap["orders"]
check("모모AI 지시 카드 생성",
      len(orders) == 4 and "모모AI에게 첫 업무 지시" in orders[3]["text"], str(orders)[-200:])
check("지시 카드에 대상 칩(모모AI)",
      any("chip--momo" in c["cls"] and c["text"] == "모모AI" for c in orders[3]["chips"]),
      str(orders[3]["chips"]))
sent = snap["lastSend"]
check("1회 지시 대상 momo", sent and sent["source"] == "momo", str(sent))
check("대기 표시에 모모AI 포함", "모모AI 대기 1" in snap["orderStatus"], snap["orderStatus"])

# ---------------------------------------------------------------------------
# 4) 결론 카드 · 안건 상태판 · 인용 답장
# ---------------------------------------------------------------------------

ctx.eval("registry['tab-room-button'].handlers.click();")
snap = parse(ctx.eval(INSPECT_BOARDS))

check("결론 카드 보임", snap["conclHidden"] is False, str(snap)[:300])
check("사장님 승인 필요 깃발", snap["conclFlagHidden"] is False)
check("결론 카드 기본 접힘에 요약 한 줄", "3주 파일럿" in snap["conclSummary"], snap["conclSummary"])
check("결론 카드 본문 기본 접힘", snap["conclBodyHidden"] is True)

ctx.eval("registry['conclusion-toggle'].handlers.click();")
snap = parse(ctx.eval(INSPECT_BOARDS))
check("결론 카드 펼치기", snap["conclBodyHidden"] is False)
cell_titles = [c["title"] for c in snap["cells"]]
check("결론 네 칸(결정·보류·담당·승인)", len(snap["cells"]) == 4
      and any("결정" in t for t in cell_titles)
      and any("보류" in t for t in cell_titles)
      and any("담당" in t for t in cell_titles)
      and any("승인" in t for t in cell_titles), str(cell_titles))
decided_items = snap["cells"][0]["items"]
check("결정 항목 표시", decided_items == ["커뮤니티 중심 3주 파일럿 진행"], str(decided_items))
check("담당 항목 표시", any("메타 뮤즈 — 주제 후보 3편 조사" == item
                        for item in snap["cells"][2]["items"]), str(snap["cells"][2]))
check("승인 사유 표시", any("예산 집행은 사장님 결재" in item
                       for item in snap["cells"][3]["items"]), str(snap["cells"][3]))
check("피드에 결론 카드 삽입", snap["feedConclCount"] >= 1
      and "결정: 커뮤니티 중심 3주 파일럿 진행" in snap["feedConclText"],
      snap["feedConclText"][:200])

# 결론 카드 수동 저장
ctx.eval("registry['conclusion-edit'].handlers.click();")
check("수정 폼 열림", ctx.eval("registry['conclusion-form'].hidden") is False)
check("수정 폼에 기존 결정 초기값", "파일럿" in ctx.eval("registry['concl-decided-input'].value"))
ctx.eval("registry['conclusion-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT_BOARDS))
check("결론 카드 저장 요청", snap["lastConclusion"] is not None,
      str(snap["lastConclusion"]))
check("저장 본문에 기존 결정 포함",
      snap["lastConclusion"] and snap["lastConclusion"].get("decided") == ["커뮤니티 중심 3주 파일럿 진행"],
      str(snap["lastConclusion"]))
check("저장 뒤 직접 작성 표시", "직접 작성" in snap["conclMeta"], snap["conclMeta"])

# 안건 상태판
check("안건 개수 표시", snap["agendaCount"] == "2건", snap["agendaCount"])
check("안건 두 줄 렌더", len(snap["agendaItems"]) == 2, str(snap["agendaItems"])[:200])
check("대기 안건 상태 칩", any("대기" in item["text"] and "12월 카페 연재 주제" in item["text"]
                          for item in snap["agendaItems"]), str(snap["agendaItems"])[:200])
check("담당 한 줄 표시", any("담당 뮤즈" in item["text"] for item in snap["agendaItems"]))
check("담당 미정 표시", any("담당 미정" in item["text"] for item in snap["agendaItems"]))
check("안건 빈 안내 숨김", snap["agendaEmptyHidden"] is True)

ctx.eval("""
(function () {
  var item = registry['agenda-list'].children[0];
  var status = item.descendants().filter(function (n) {
    return n.classList.contains('agenda-status');
  })[0];
  status.handlers.click();
})();
""")
snap = parse(ctx.eval(INSPECT_BOARDS))
check("상태 칩 누르면 대기→진행 전송",
      snap["lastUpdate"] and snap["lastUpdate"].get("status") == "active",
      str(snap["lastUpdate"]))
check("진행 상태로 다시 그려짐",
      any("agenda-item--active" in item["cls"] for item in snap["agendaItems"]),
      str([i["cls"] for i in snap["agendaItems"]]))

# 안건을 선택하고 인용 답장까지 한 번에
ctx.eval("""
(function () {
  var item = registry['agenda-list'].children[0];
  var pick = item.descendants().filter(function (n) {
    return n.classList.contains('agenda-action');
  })[0];
  pick.handlers.click();
})();
""")
snap = parse(ctx.eval(INSPECT_BOARDS))
check("안건 선택 표시", snap["agendaSelectedHidden"] is False
      and "12월 카페 연재 주제" in snap["agendaSelected"], snap["agendaSelected"])

ctx.eval("""
(function () {
  var room = registry['room-messages'];
  var buttons = room.descendants().filter(function (n) {
    return n.classList.contains('reply-button');
  });
  buttons[0].handlers.click();
})();
""")
snap = parse(ctx.eval(INSPECT_BOARDS))
check("↩ 누르면 답장 대상 고정", snap["replyBarHidden"] is False, str(snap["replyText"]))
check("답장 인용문 표시", "신규 채널 전략 회의" in snap["replyText"], snap["replyText"])

ctx.eval("registry['room-message'].value = '첫 발언에 대한 보충입니다';")
ctx.eval("registry['room-form'].handlers.submit({ preventDefault: function(){} });")
snap = parse(ctx.eval(INSPECT_BOARDS))
check("답장 전송에 reply_to 포함", snap["lastSend"] and snap["lastSend"].get("reply_to") == "a1",
      str(snap["lastSend"]))
check("선택 안건 id 도 함께 전송", snap["lastSend"] and snap["lastSend"].get("agenda_id") == "g1",
      str(snap["lastSend"]))
check("전송 뒤 답장 대상 해제", snap["replyBarHidden"] is True)

ctx.eval("""
(function () {
  var room = registry['room-messages'];
  var buttons = room.descendants().filter(function (n) {
    return n.classList.contains('reply-button');
  });
  buttons[0].handlers.click();
})();
""")
ctx.eval("registry['reply-cancel'].handlers.click();")
snap = parse(ctx.eval(INSPECT_BOARDS))
check("답장 취소", snap["replyBarHidden"] is True)

# ---------------------------------------------------------------------------
# 5) 390px 반응형 규칙 존재
# ---------------------------------------------------------------------------

check("390px 미디어 쿼리 존재", "@media (max-width: 390px)" in CSS)
check("노랑 말풍선 #FEE500", "#fee500" in CSS.lower())
check("말풍선 좌우 구분", ".msg--me" in CSS and "flex-direction: row-reverse" in CSS)
check("CSS 에 그리드 사용(모바일 대응)", "grid-template-columns" in CSS or "display: grid" in CSS)
check("말풍선 단어 줄바꿈", "overflow-wrap: anywhere" in CSS or "word-break: break-word" in CSS)

print()
if failures:
    print(f"{len(failures)} FAIL: {failures}")
    sys.exit(1)
print("모든 웹 대시보드 검사 통과")
