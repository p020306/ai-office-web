/* AI 비서실 대시보드
 *
 * - Google 로그인 게이트 (GIS) → 릴레이 서버에서 세션 토큰 발급
 * - 세션 토큰은 sessionStorage 에만 보관
 * - 탭 1: 비서실 지시 (25초 폴링, 화면에 띄우면 즉시 ack)
 * - 탭 2: 에이전트 채팅방 (28초 피드 동기화)
 */
(function () {
  'use strict';

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = 'aiOfficeSession';
  var MODE_KEY = 'aiOfficeChatMode';
  var TURNS_KEY = 'aiOfficeMeetingTurns';
  var REPLY_POLL_MS = 25000;
  var FEED_POLL_MS = 28000;
  var MAX_TURNS = 10;

  var state = {
    session: null,
    activeTab: 'orders',
    chatMode: 'single',
    meetingTurns: 'auto',
    externalBot: '제미나이',
    feed: [],
    clearedAt: null,
    replyTimer: null,
    feedTimer: null,
    replyBusy: false,
    gisReady: false
  };

  var els = {};

  // ---------------------------------------------------------------------
  // 작은 도우미
  // ---------------------------------------------------------------------

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function setText(node, text) {
    if (node) node.textContent = text;
  }

  function relayBase() {
    return String(CONFIG.RELAY_URL || '').replace(/\/+$/, '');
  }

  function configReady() {
    return relayBase() && String(CONFIG.GOOGLE_CLIENT_ID || '').indexOf('PUT_YOUR') !== 0
      && String(CONFIG.GOOGLE_CLIENT_ID || '').length > 10;
  }

  function formatTime(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    try {
      return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    } catch (err) {
      return '';
    }
  }

  function stripMeetingHeader(message) {
    return String(message || '').replace(/^\[자동 회의 \d+\/\d+\]\s*/, '');
  }

  function nameOf(source) {
    if (source === 'pickle') return '피클';
    if (source === 'gemini') return '제미나이';
    if (source === 'instinct') return '인스팅트';
    if (source === 'grok') return '그록봇';
    if (source === 'agent-room') return '메타 뮤즈';
    return '메타 뮤즈';
  }

  function roleOf(source) {
    if (source === 'pickle') return 'pickle';
    if (source === 'gemini') return 'gemini';
    if (source === 'instinct') return 'instinct';
    if (source === 'grok') return 'grok';
    return 'muse';
  }

  function targetLabel(source) {
    if (source === 'pickle') return '피클 AI';
    if (source === 'gemini') return '제미나이 AI';
    if (source === 'instinct') return '인스팅트 AI';
    if (source === 'grok') return '그록봇';
    return '메타 뮤즈 AI';
  }

  function ApiError(message, status) {
    this.message = message;
    this.status = status;
  }
  ApiError.prototype = Object.create(Error.prototype);

  // ---------------------------------------------------------------------
  // 세션
  // ---------------------------------------------------------------------

  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expiresAt && Date.now() > parsed.expiresAt) {
        sessionStorage.removeItem(SESSION_KEY);
        return null;
      }
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function saveSession(session) {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    state.session = session;
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_KEY);
    state.session = null;
  }

  // ---------------------------------------------------------------------
  // API
  // ---------------------------------------------------------------------

  function api(path, options) {
    var opts = options || {};
    var headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (state.session && state.session.token) {
      headers.Authorization = 'Bearer ' + state.session.token;
    }
    return fetch(relayBase() + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body || undefined,
      cache: 'no-store'
    }).then(function (response) {
      if (response.status === 401) {
        logout('세션이 만료됐어요. 다시 로그인해 주세요.');
        throw new ApiError('세션이 만료됐어요.', 401);
      }
      if (response.status === 429) {
        var retry = response.headers.get('Retry-After') || '잠시';
        throw new ApiError('요청이 너무 잦아요. ' + retry + '초 뒤에 다시 시도해 주세요.', 429);
      }
      if (!response.ok) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          var detail = data && data.detail ? String(data.detail) : '요청 실패 (' + response.status + ')';
          throw new ApiError(detail, response.status);
        });
      }
      if (response.status === 204) return null;
      return response.json();
    });
  }

  // ---------------------------------------------------------------------
  // 로그인 / 로그아웃
  // ---------------------------------------------------------------------

  function showLogin(message) {
    els.boot.hidden = true;
    els.app.hidden = true;
    els.login.hidden = false;
    if (message) setText(els.loginStatus, message);
  }

  function showApp() {
    els.boot.hidden = true;
    els.login.hidden = true;
    els.app.hidden = false;
    setText(els.userEmail, state.session.email || '');
    startPolling();
    fetchReplies();
    fetchFeed();
  }

  function logout(message) {
    stopPolling();
    clearSession();
    state.feed = [];
    els.orderList.textContent = '';
    els.roomMessages.textContent = '';
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (err) { /* 무시 */ }
    }
    showLogin(message || '');
    initGoogle();
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    setText(els.loginStatus, '확인하는 중…');
    fetch(relayBase() + '/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: response.credential })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          throw new ApiError(data && data.detail ? String(data.detail) : '로그인에 실패했어요.', res.status);
        }
        return data;
      });
    }).then(function (data) {
      saveSession({
        token: data.session_token,
        email: data.email,
        expiresAt: Date.now() + (data.expires_in || 86400) * 1000
      });
      setText(els.loginStatus, '');
      showApp();
    }).catch(function (err) {
      setText(els.loginStatus, err.message || '로그인에 실패했어요.');
    });
  }

  function initGoogle() {
    if (state.gisReady) return;
    if (!configReady()) {
      showLogin('config.js 의 GOOGLE_CLIENT_ID 와 RELAY_URL 을 먼저 채워 주세요.');
      return;
    }
    var tries = 0;
    (function waitForGis() {
      if (!(window.google && google.accounts && google.accounts.id)) {
        tries += 1;
        if (tries > 40) {
          setText(els.loginStatus, 'Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.');
          return;
        }
        return setTimeout(waitForGis, 250);
      }
      google.accounts.id.initialize({
        client_id: CONFIG.GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: false,
        cancel_on_tap_outside: true
      });
      state.gisReady = true;
      google.accounts.id.renderButton(els.gsiSlot, {
        type: 'standard',
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        logo_alignment: 'left',
        width: 300
      });
    })();
  }

  // ---------------------------------------------------------------------
  // 탭
  // ---------------------------------------------------------------------

  function switchTab(tab) {
    state.activeTab = tab;
    var ordersActive = tab === 'orders';
    els.tabOrders.hidden = !ordersActive;
    els.tabRoom.hidden = ordersActive;
    els.tabOrdersButton.classList.toggle('is-active', ordersActive);
    els.tabRoomButton.classList.toggle('is-active', !ordersActive);
    els.tabOrdersButton.setAttribute('aria-selected', ordersActive ? 'true' : 'false');
    els.tabRoomButton.setAttribute('aria-selected', ordersActive ? 'false' : 'true');
    if (ordersActive) {
      fetchReplies();
      fetchSignal();
    } else {
      fetchFeed();
      scrollRoomToBottom();
    }
  }

  // ---------------------------------------------------------------------
  // 탭 1: 비서실 지시
  // ---------------------------------------------------------------------

  function buildOrderCard(item) {
    var card = el('article', 'order-card');
    card.dataset.id = item.id;

    var head = el('div', 'order-head');
    var chip = el('span', 'chip chip--' + roleOf(item.source),
      nameOf(item.source));
    head.appendChild(chip);
    head.appendChild(el('span', 'order-time', formatTime(item.created_at)));
    card.appendChild(head);

    card.appendChild(el('p', 'order-question', stripMeetingHeader(item.message)));

    var answer = el('p', 'order-answer is-waiting', '답변을 기다리는 중…');
    card.appendChild(answer);
    if (item.reply !== null && item.reply !== undefined && item.reply !== '') {
      answer.textContent = item.reply;
      answer.classList.remove('is-waiting');
    }
    return card;
  }

  function upsertOrderCard(item) {
    if (!item || !item.id) return;
    var existing = els.orderList.querySelector('[data-id="' + item.id + '"]');
    if (!existing) {
      var empty = els.orderList.querySelector('.empty');
      if (empty) empty.remove();
      els.orderList.appendChild(buildOrderCard(item));
      return;
    }
    if (item.reply !== null && item.reply !== undefined && item.reply !== '') {
      var answer = existing.querySelector('.order-answer');
      if (answer) {
        answer.textContent = item.reply;
        answer.classList.remove('is-waiting');
      }
    }
  }

  function sendOrder(event) {
    event.preventDefault();
    var message = els.orderMessage.value.trim();
    if (!message) {
      setText(els.orderStatus, '보낼 지시를 입력해 주세요.');
      return;
    }
    els.orderSend.disabled = true;
    if (els.orderTarget.value === 'gemini') {
      setText(els.orderStatus, '제미나이가 답변 작성 중…');
      api('/api/gemini/ask', {
        method: 'POST',
        body: JSON.stringify({ prompt: message, include_recent: true })
      }).then(function (data) {
        upsertOrderCard(data.item);
        els.orderMessage.value = '';
        setText(els.orderStatus, '제미나이 답변이 도착했어요.');
      }).catch(function (err) {
        setText(els.orderStatus, err.message);
      }).then(function () {
        els.orderSend.disabled = false;
      });
      return;
    }
    setText(els.orderStatus, '보내는 중…');
    api('/api/muse-chat/send', {
      method: 'POST',
      body: JSON.stringify({ message: message, source: els.orderTarget.value, meeting_turns: 1 })
    }).then(function (data) {
      upsertOrderCard(data.item);
      els.orderMessage.value = '';
      setText(els.orderStatus, '보냈어요. 답변을 기다리는 중…');
      fetchSignal();
      setTimeout(fetchReplies, 4000);
    }).catch(function (err) {
      setText(els.orderStatus, err.message);
    }).then(function () {
      els.orderSend.disabled = false;
    });
  }

  function fetchSignal() {
    return api('/api/muse-chat/signal').then(function (data) {
      setText(els.orderStatus,
        '피클 대기 ' + data.pickle_pending_count + ' · 뮤즈 대기 ' + data.agent_pending_count);
      var total = (data.pickle_pending_count || 0) + (data.agent_pending_count || 0);
      els.orderStatus.classList.toggle('is-waiting', total > 0);
    }).catch(function (err) {
      if (state.session) setText(els.orderStatus, err.message);
    });
  }

  function fetchReplies() {
    if (!state.session || state.replyBusy) return Promise.resolve();
    state.replyBusy = true;
    return api('/api/muse-chat/replies').then(function (data) {
      var items = (data && data.items) || [];
      var ids = [];
      items.forEach(function (item) {
        ids.push(item.id);
        // 회의 턴 답변은 채팅방에서 이어지므로 지시 카드로 또 쌓지 않는다.
        if (!item.meeting_id) upsertOrderCard(item);
      });
      if (ids.length) {
        // 화면에 띄운 즉시 확인 처리
        return api('/api/muse-chat/ack', {
          method: 'POST',
          body: JSON.stringify({ ids: ids })
        });
      }
      return null;
    }).catch(function (err) {
      if (state.session) setText(els.orderStatus, err.message);
    }).then(function () {
      state.replyBusy = false;
    });
  }

  // ---------------------------------------------------------------------
  // 탭 2: 에이전트 채팅방
  // ---------------------------------------------------------------------

  function emptyMessage(text) {
    return el('p', 'empty', text);
  }

  function bubbleElement(role, name, text, badgeText, timestamp) {
    var wrap = el('div', 'msg msg--' + role);
    var avatar = el('div', 'msg-avatar');
    avatar.textContent = role === 'me' ? '나' : (role === 'pickle' ? '피' : (role === 'gemini' ? '제' : (role === 'instinct' ? '인' : (role === 'grok' ? '그' : '뮤'))));
    avatar.setAttribute('aria-hidden', 'true');

    var body = el('div', 'msg-body');
    var meta = el('div', 'msg-meta');
    meta.appendChild(el('span', 'msg-name', name));
    if (badgeText) meta.appendChild(el('span', 'meeting-badge', badgeText));
    if (timestamp) {
      var time = formatTime(timestamp);
      if (time) meta.appendChild(el('span', 'msg-time', time));
    }
    body.appendChild(meta);
    body.appendChild(el('div', 'bubble', text));

    wrap.appendChild(avatar);
    wrap.appendChild(body);
    return wrap;
  }

  function typingElement(source) {
    var wrap = el('div', 'msg msg--' + roleOf(source));
    var avatar = el('div', 'msg-avatar', source === 'pickle' ? '피' : '뮤');
    avatar.setAttribute('aria-hidden', 'true');
    var body = el('div', 'msg-body');
    var meta = el('div', 'msg-meta');
    meta.appendChild(el('span', 'msg-name', nameOf(source)));
    meta.appendChild(el('span', 'msg-time', '답변 작성 중'));
    body.appendChild(meta);

    var bubble = el('div', 'bubble bubble--typing');
    bubble.appendChild(el('span', 'typing-dot'));
    bubble.appendChild(el('span', 'typing-dot'));
    bubble.appendChild(el('span', 'typing-dot'));
    bubble.setAttribute('aria-label', nameOf(source) + ' 답변 작성 중');
    body.appendChild(bubble);

    wrap.appendChild(avatar);
    wrap.appendChild(body);
    return wrap;
  }

  function relayBadgeElement(item) {
    var wrap = el('div', 'relay-badge');
    var label = item.source === 'pickle' ? '피클 AI에게' : '메타 뮤즈 AI에게';
    var phase = item.status === 'done' ? '답변 도착' : '전달 중';
    wrap.textContent = '🤝 회의 ' + (item.turn_index || 0) + '/' + (item.max_turns || 0)
      + ' · ' + label + ' ' + phase;
    return wrap;
  }

  function renderRoom() {
    var container = els.roomMessages;
    container.textContent = '';
    var shown = 0;
    var seenMeetings = {};

    state.feed.forEach(function (item) {
      if (state.clearedAt && Date.parse(item.created_at) <= state.clearedAt) return;

      var isMeeting = !!item.meeting_id;
      var turn = item.turn_index || 0;
      var max = item.max_turns || 0;

      if (isMeeting && turn >= 2) {
        container.appendChild(relayBadgeElement(item));
        shown += 1;
      } else if (isMeeting) {
        if (!seenMeetings[item.meeting_id]) {
          seenMeetings[item.meeting_id] = true;
          var rawMsg = stripMeetingHeader(item.message);
          var extMatch = rawMsg.match(/^\[외부 봇 의견 · ([^\]]+)\]\s*([\s\S]*)$/);
          if (extMatch) {
            container.appendChild(bubbleElement(
              'me', extMatch[1], extMatch[2].replace(/\n\n위 외부 봇 의견을 바탕으로[\s\S]*$/, ''),
              '외부 합류 · 회의 ' + turn + '/' + max, item.created_at));
          } else {
            container.appendChild(bubbleElement(
              'me', '나', rawMsg,
              '회의 ' + turn + '/' + max, item.created_at));
          }
          shown += 1;
        }
      } else {
        container.appendChild(bubbleElement('me', '나', stripMeetingHeader(item.message), '', item.created_at));
        shown += 1;
      }

      var hasReply = item.reply !== null && item.reply !== undefined && item.reply !== '';
      if (hasReply) {
        container.appendChild(bubbleElement(
          roleOf(item.source), nameOf(item.source), item.reply,
          isMeeting ? '회의 ' + turn + '/' + max : '', item.replied_at || item.created_at));
        shown += 1;
      } else if (item.status === 'pending') {
        if (isMeeting && turn >= 2) {
          // 배지 하나로 간결하게: 답변 대기는 상태줄이 알린다.
        } else {
          container.appendChild(typingElement(item.source));
          shown += 1;
        }
      }
    });

    if (!shown) {
      container.appendChild(emptyMessage('아직 대화가 없어요. 아래에서 첫 질문을 보내 보세요.'));
    }
    els.roomUndo.disabled = !state.clearedAt;
    updateRoomStatus();
    scrollRoomToBottom();
  }

  function scrollRoomToBottom() {
    if (els.roomMessages) els.roomMessages.scrollTop = els.roomMessages.scrollHeight;
  }

  function recommendMeetingTurns(text) {
    var msg = String(text || '').trim();
    var lower = msg.toLowerCase();
    if (/끝장|심층|전면|시나리오|찬반|반박|대립|장기\s*전략|포트폴리오\s*개편|전수\s*재검토/.test(msg) || msg.length >= 140) {
      return 8;
    }
    if (/비교|분석|설계|개선|조율|계획|추적\s*기준|리스크|장단점|검토/.test(msg) || msg.length >= 60) {
      return 6;
    }
    return 4;
  }

  function hintForMode() {
    if (state.chatMode === 'external') {
      if (state.externalBot === '제미나이') {
        return '제미나이에게 바로 질문해요 (무료 Gemini API 실시간 응답).';
      }
      return state.externalBot + ' 답변을 붙여넣으면 피클·뮤즈가 바로 이어서 토론해요.';
    }
    if (state.chatMode === 'meeting') {
      if (state.meetingTurns === 'auto') {
        return '자동 턴 수: 주제 깊이에 따라 4·6·8턴을 자동 선택해요.';
      }
      return state.meetingTurns + '턴 회의: 메타 뮤즈 → 피클 순서로 번갈아 답해요.';
    }
    return '한 번 묻고 한 번 답해요.';
  }

  function placeholderForMode() {
    if (state.chatMode === 'external') {
      if (state.externalBot === '제미나이') {
        return '제미나이에게 물어볼 내용을 입력하세요';
      }
      return state.externalBot + '에서 복사한 답변을 붙여넣으세요';
    }
    if (state.chatMode === 'meeting') {
      if (state.meetingTurns === 'auto') {
        return '회의 주제를 입력하세요 (4·6·8턴 자동 선택)';
      }
      return state.meetingTurns + '턴 회의 주제를 입력하세요';
    }
    return '질문을 입력하세요';
  }

  function updateRoomStatus() {
    var pending = state.feed.filter(function (item) { return item.status === 'pending'; });
    if (pending.length) {
      var who = [];
      pending.forEach(function (item) {
        var name = nameOf(item.source);
        if (who.indexOf(name) === -1) who.push(name);
      });
      var line = '다음 답변을 기다려요';
      if (who.length) line += ' · ' + who.join(' · ');
      setText(els.roomStatus, line + ' (' + pending.length + '건)');
      els.roomStatus.classList.add('is-waiting');
    } else {
      setText(els.roomStatus, hintForMode());
      els.roomStatus.classList.remove('is-waiting');
    }
  }

  function fetchFeed() {
    if (!state.session) return Promise.resolve();
    return api('/api/agent-chat/feed').then(function (data) {
      state.feed = (data && data.items) || [];
      renderRoom();
    }).catch(function (err) {
      if (state.session) setText(els.roomStatus, err.message);
    });
  }

  function syncModeUi() {
    var single = state.chatMode === 'single';
    var meeting = state.chatMode === 'meeting';
    var external = state.chatMode === 'external';
    els.modeSingle.classList.toggle('is-active', single);
    els.modeMeeting.classList.toggle('is-active', meeting);
    if (els.modeExternal) els.modeExternal.classList.toggle('is-active', external);
    els.modeSingle.setAttribute('aria-pressed', single ? 'true' : 'false');
    els.modeMeeting.setAttribute('aria-pressed', meeting ? 'true' : 'false');
    if (els.modeExternal) els.modeExternal.setAttribute('aria-pressed', external ? 'true' : 'false');
    els.turnPills.hidden = !meeting;
    if (els.externalPills) els.externalPills.hidden = !external;
    Array.prototype.forEach.call(els.turnPills.querySelectorAll('.pill'), function (pill) {
      var raw = pill.dataset.turns;
      var active = state.meetingTurns === 'auto'
        ? raw === 'auto'
        : Number(raw) === state.meetingTurns;
      pill.classList.toggle('is-active', active);
      pill.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    if (els.externalPills) {
      Array.prototype.forEach.call(els.externalPills.querySelectorAll('.pill'), function (pill) {
        var active = pill.dataset.bot === state.externalBot;
        pill.classList.toggle('is-active', active);
        pill.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
    els.roomMessage.placeholder = placeholderForMode();
    if (!state.feed.some(function (item) { return item.status === 'pending'; })) {
      setText(els.roomStatus, hintForMode());
    }
  }

  function setChatMode(mode) {
    if (mode === 'meeting' || mode === 'external') {
      state.chatMode = mode;
    } else {
      state.chatMode = 'single';
    }
    sessionStorage.setItem(MODE_KEY, state.chatMode);
    syncModeUi();
  }

  function setExternalBot(bot) {
    state.externalBot = bot || '제미나이';
    syncModeUi();
  }

  function setMeetingTurns(turns) {
    if (turns === 'auto') {
      state.meetingTurns = 'auto';
      sessionStorage.setItem(TURNS_KEY, 'auto');
      syncModeUi();
      return;
    }
    var value = Number(turns);
    if (!value || value < 2 || value > MAX_TURNS) value = 4;
    state.meetingTurns = value;
    sessionStorage.setItem(TURNS_KEY, String(value));
    syncModeUi();
  }

  function sendRoom(event) {
    event.preventDefault();
    var message = els.roomMessage.value.trim();
    if (!message) {
      setText(els.roomStatus, '보낼 내용을 입력해 주세요.');
      return;
    }
    var external = state.chatMode === 'external';
    var meeting = state.chatMode === 'meeting';
    if (external && state.externalBot === '제미나이') {
      els.roomSend.disabled = true;
      setText(els.roomStatus, '제미나이가 답변 작성 중…');
      api('/api/gemini/ask', {
        method: 'POST',
        body: JSON.stringify({ prompt: message, include_recent: true })
      }).then(function () {
        els.roomMessage.value = '';
        autosize(els.roomMessage);
        return fetchFeed();
      }).then(function () {
        setText(els.roomStatus, hintForMode());
        els.roomStatus.classList.remove('is-waiting');
      }).catch(function (err) {
        setText(els.roomStatus, err.message);
      }).then(function () {
        els.roomSend.disabled = false;
      });
      return;
    }
    var turns = 1;
    var payloadMessage = message;
    if (external) {
      turns = 4;
      payloadMessage = '[외부 봇 의견 · ' + state.externalBot + '] ' + message
        + '\n\n위 외부 봇 의견을 바탕으로 피클·뮤즈가 검토하고 이어서 의견을 정리해 주세요.';
    } else if (meeting) {
      turns = state.meetingTurns === 'auto' ? recommendMeetingTurns(message) : state.meetingTurns;
    }
    els.roomSend.disabled = true;
    setText(els.roomStatus, '보내는 중…');
    api('/api/muse-chat/send', {
      method: 'POST',
      body: JSON.stringify({ message: payloadMessage, source: 'web', meeting_turns: turns })
    }).then(function () {
      els.roomMessage.value = '';
      autosize(els.roomMessage);
      return fetchFeed();
    }).then(function () {
      setText(els.roomStatus, '다음 답변을 기다려요');
      els.roomStatus.classList.add('is-waiting');
    }).catch(function (err) {
      setText(els.roomStatus, err.message);
    }).then(function () {
      els.roomSend.disabled = false;
    });
  }

  function autosize(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 140) + 'px';
  }

  // ---------------------------------------------------------------------
  // 폴링
  // ---------------------------------------------------------------------

  function startPolling() {
    stopPolling();
    state.replyTimer = setInterval(function () {
      if (document.visibilityState === 'visible') fetchReplies();
    }, REPLY_POLL_MS);
    state.feedTimer = setInterval(function () {
      if (document.visibilityState === 'visible') fetchFeed();
    }, FEED_POLL_MS);
  }

  function stopPolling() {
    if (state.replyTimer) clearInterval(state.replyTimer);
    if (state.feedTimer) clearInterval(state.feedTimer);
    state.replyTimer = null;
    state.feedTimer = null;
  }

  // ---------------------------------------------------------------------
  // 시작
  // ---------------------------------------------------------------------

  function bindEvents() {
    els.orderForm.addEventListener('submit', sendOrder);
    els.roomForm.addEventListener('submit', sendRoom);
    els.tabOrdersButton.addEventListener('click', function () { switchTab('orders'); });
    els.tabRoomButton.addEventListener('click', function () { switchTab('room'); });
    els.logoutButton.addEventListener('click', function () { logout(''); });
    els.modeSingle.addEventListener('click', function () { setChatMode('single'); });
    els.modeMeeting.addEventListener('click', function () { setChatMode('meeting'); });
    if (els.modeExternal) els.modeExternal.addEventListener('click', function () { setChatMode('external'); });
    Array.prototype.forEach.call(els.turnPills.querySelectorAll('.pill'), function (pill) {
      pill.addEventListener('click', function () { setMeetingTurns(pill.dataset.turns); });
    });
    if (els.externalPills) {
      Array.prototype.forEach.call(els.externalPills.querySelectorAll('.pill'), function (pill) {
        pill.addEventListener('click', function () { setExternalBot(pill.dataset.bot); });
      });
    }
    els.roomRefresh.addEventListener('click', function () {
      fetchFeed();
      fetchReplies();
    });
    els.roomClean.addEventListener('click', function () {
      state.clearedAt = Date.now();
      renderRoom();
      setText(els.roomStatus, '화면만 정리했어요. 되돌리기로 복원할 수 있어요.');
    });
    els.roomUndo.addEventListener('click', function () {
      state.clearedAt = null;
      renderRoom();
    });
    els.roomMessage.addEventListener('input', function () { autosize(els.roomMessage); });
    els.roomMessage.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        els.roomForm.requestSubmit();
      }
    });
    els.orderMessage.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        els.orderForm.requestSubmit();
      }
    });
  }

  function init() {
    els = {
      boot: $('boot-screen'),
      login: $('login-view'),
      app: $('app-view'),
      loginStatus: $('login-status'),
      gsiSlot: $('gsi-button'),
      userEmail: $('user-email'),
      logoutButton: $('logout-button'),
      tabOrders: $('tab-orders'),
      tabRoom: $('tab-room'),
      tabOrdersButton: $('tab-orders-button'),
      tabRoomButton: $('tab-room-button'),
      orderForm: $('order-form'),
      orderTarget: $('order-target'),
      orderMessage: $('order-message'),
      orderSend: $('order-send'),
      orderStatus: $('order-status'),
      orderList: $('order-list'),
      roomMessages: $('room-messages'),
      roomForm: $('room-form'),
      roomMessage: $('room-message'),
      roomSend: $('room-send'),
      roomStatus: $('room-status'),
      roomHint: $('room-hint'),
      roomRefresh: $('room-refresh'),
      roomClean: $('room-clean'),
      roomUndo: $('room-undo'),
      modeSingle: $('mode-single'),
      modeMeeting: $('mode-meeting'),
      modeExternal: $('mode-external'),
      turnPills: $('turn-pills'),
      externalPills: $('external-pills')
    };

    bindEvents();

    var storedMode = sessionStorage.getItem(MODE_KEY);
    state.chatMode = (storedMode === 'meeting' || storedMode === 'external') ? storedMode : 'single';
    var rawTurns = sessionStorage.getItem(TURNS_KEY);
    if (!rawTurns || rawTurns === 'auto') {
      state.meetingTurns = 'auto';
    } else {
      var storedTurns = Number(rawTurns);
      state.meetingTurns = storedTurns >= 2 && storedTurns <= MAX_TURNS ? storedTurns : 'auto';
    }
    syncModeUi();

    var session = loadSession();
    if (session) {
      state.session = session;
      showApp();
    } else {
      showLogin('');
      initGoogle();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
