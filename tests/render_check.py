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
                   "mode-single", "mode-meeting", "gsi-button"]:
    check(f"#{element_id} 존재", f'id="{element_id}"' in HTML)

check("회의 알약 4·6·8턴 3개", len(re.findall(r'data-turns="\d+"', HTML)) == 3)
check("기본 4턴 선택 표시", 'data-turns="4" aria-pressed="true"' in HTML)
check("index.html 에 비밀값 없음", "RELAY_SHARED_KEY" not in HTML and "shared" not in HTML.lower())

# config.js 는 플레이스홀더만
check("config.js 는 플레이스홀더만", "PUT_YOUR" in CONFIG and not re.search(r"RELAY_SHARED_KEY\s*:", CONFIG))
for bad in ["AIza", "sk-", "ghp_"]:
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
  ['4', '6', '8'].forEach(function (turns) {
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
    replied_at: null, acked: false, meeting_id: null, topic: null, turn_index: 0, max_turns: 1, turns_left: 1 }
];

function jsonResponse(status, data) {
  return {
    status: status,
    ok: status >= 200 && status < 300,
    headers: { get: function () { return null; } },
    json: function () { return OK(data); }
  };
}

function fetch(url, opts) {
  opts = opts || {};
  var path = String(url).replace('http://127.0.0.1:8766', '');
  __fetchCalls.push({ path: path, method: opts.method || 'GET',
    body: opts.body ? JSON.parse(opts.body) : null });
  if (path === '/api/agent-chat/feed') {
    return OK(jsonResponse(200, { items: feedItems, count: feedItems.length }));
  }
  if (path === '/api/muse-chat/replies') {
    return OK(jsonResponse(200, { items: [], count: 0 }));
  }
  if (path === '/api/muse-chat/signal') {
    return OK(jsonResponse(200, { has_pending: true, pending_count: 2,
      pickle_pending_count: 1, agent_pending_count: 1 }));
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
    return { cls: node.className, text: node.textContent, bubbles: bubbles, badges: badges, chips: chips };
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

# 정리 / 되돌리기
before = len(snap["room"])
ctx.eval("registry['room-clean'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("정리 시 화면 비움", len(snap["room"]) == 1 and "empty" in snap["room"][0]["cls"],
      str(snap["room"])[:200])
check("정리 후 되돌리기 활성", ctx.eval("registry['room-undo'].disabled") is False)
ctx.eval("registry['room-undo'].handlers.click();")
snap = parse(ctx.eval(INSPECT))
check("되돌리기로 복원", len(snap["room"]) == before, f"{len(snap['room'])} vs {before}")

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

# ---------------------------------------------------------------------------
# 4) 390px 반응형 규칙 존재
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
