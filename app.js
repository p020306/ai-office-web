/* AI 비서실 대시보드 (2.0)
 *
 * - Google 로그인 게이트 (GIS) → 릴레이 서버에서 세션 토큰 발급
 * - 세션 토큰은 sessionStorage 에만 보관
 * - 탭 1: 비서실 지시 (25초 폴링, 화면에 띄우면 즉시 ack)
 * - 탭 2: 에이전트 채팅방 (28초 피드 동기화) + 결론 카드 + 안건 상태판 + 인용 답장
 * - 비우기는 화면에서만 숨기고 원본은 서버에 그대로 둔다(되돌리기 가능)
 */
(function () {
  'use strict';

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = 'aiOfficeSession';
  var MODE_KEY = 'aiOfficeChatMode';
  var TURNS_KEY = 'aiOfficeMeetingTurns';
  var CONCLUSION_OPEN_KEY = 'aiOfficeConclusionOpen';
  var AGENDA_OPEN_KEY = 'aiOfficeAgendaOpen';
  var REPLY_POLL_MS = 25000;
  var FEED_POLL_MS = 28000;
  var MAX_TURNS = 10;

  var AGENDA_STATUS = { waiting: '대기', active: '진행', done: '완료' };
  var AGENDA_NEXT = { waiting: 'active', active: 'done', done: 'waiting' };

  // 팀장간 대화는 두 팀장이 교대로 답하므로 2턴부터 의미가 있다.
  var LEADER_ONLY_MIN_TURNS = 2;

  var state = {
    session: null,
    activeTab: 'orders',
    chatMode: 'single',
    meetingTurns: 4,
    externalBot: '지피티 닷봇',
    feed: [],
    agendas: [],
    conclusionItems: [],
    latestConclusion: null,
    endedMeetings: [],
    selectedAgendaId: null,
    editingConclusionId: null,
    replyTarget: null,
    conclusionOpen: false,
    agendaOpen: true,
    clearedAt: null,
    clearedHidden: 0,
    pendingScroll: true,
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

  function snippet(text, limit) {
    var value = String(text || '').replace(/\s+/g, ' ').trim();
    if (!limit || value.length <= limit) return value;
    return value.slice(0, limit - 1) + '…';
  }

  function linesOf(text) {
    return String(text || '')
      .split('\n')
      .map(function (line) { return line.trim(); })
      .filter(function (line) { return !!line; });
  }

  function ownersOf(text) {
    var owners = {};
    linesOf(text).forEach(function (line) {
      var match = line.match(/^([^=:—–]+)[=:—–](.*)$/);
      if (match) {
        owners[match[1].trim()] = match[2].trim();
      } else {
        owners[line] = '';
      }
    });
    return owners;
  }

  function storeGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function storeSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (err) {
      /* 저장 못 해도 화면은 동작한다. */
    }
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

  function parseTime(value) {
    if (!value) return 0;
    var stamp = Date.parse(value);
    return isNaN(stamp) ? 0 : stamp;
  }

  function stripMeetingHeader(message) {
    return String(message || '').replace(/^\[(?:자동 회의|팀장간 대화) \d+\/\d+\]\s*/, '');
  }

  function meetingBadge(item) {
    var turn = item.turn_index || 0;
    var max = item.max_turns || 0;
    return (item.leaders_only ? '팀장간 ' : '회의 ') + turn + '/' + max;
  }

  function nameOf(source) {
    if (source === 'pickle') return '피클';
    if (source === 'gemini') return '제미나이';
    if (source === 'instinct') return '인스팅트';
    if (source === 'bui') return '부이';
    if (source === 'cue') return '큐';
    if (source === 'keyring') return '키링';
    if (source === 'momo') return '모모AI';
    if (source === 'grok') return '그록봇';
    if (source === 'agent-room') return '메타 뮤즈';
    return '메타 뮤즈';
  }

  function roleOf(source) {
    if (source === 'pickle') return 'pickle';
    if (source === 'gemini') return 'gemini';
    if (source === 'instinct') return 'instinct';
    if (source === 'bui') return 'bui';
    if (source === 'cue') return 'cue';
    if (source === 'keyring') return 'keyring';
    if (source === 'momo') return 'momo';
    if (source === 'grok') return 'grok';
    return 'muse';
  }

  function avatarOf(role) {
    if (role === 'me') return '나';
    if (role === 'pickle') return '피';
    if (role === 'gemini') return '제';
    if (role === 'instinct') return '인';
    if (role === 'bui') return '부';
    if (role === 'cue') return '큐';
    if (role === 'keyring') return '키';
    if (role === 'momo') return '모';
    if (role === 'grok') return '그';
    return '뮤';
  }

  function targetLabel(source) {
    if (source === 'pickle') return '피클 AI';
    if (source === 'gemini') return '제미나이 AI';
    if (source === 'instinct') return '인스팅트 AI';
    if (source === 'bui') return '부이 AI';
    if (source === 'cue') return '큐 AI';
    if (source === 'keyring') return '키링 AI';
    if (source === 'momo') return '모모AI';
    if (source === 'grok') return '그록봇';
    return '메타 뮤즈 AI';
  }

  // 항목을 쓴 주체(author). 서버는 다른 직원이 릴레이에 넣은 글에만 author 를 적고
  // 웹에서 보낸 글은 비워 둔다. 아는 직원일 때만 '나' 대신 그 이름으로 말한다.
  var KNOWN_AUTHORS = { pickle: 1, gemini: 1, instinct: 1, bui: 1, cue: 1, keyring: 1, momo: 1, grok: 1, muse: 1 };

  function authorSourceOf(item) {
    var author = String((item && item.author) || '').trim().toLowerCase();
    if (!author || !Object.prototype.hasOwnProperty.call(KNOWN_AUTHORS, author)) return null;
    return author === 'muse' ? 'agent-room' : author;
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
    fetchAgendas();
    fetchConclusions();
  }

  function logout(message) {
    stopPolling();
    clearSession();
    state.feed = [];
    state.agendas = [];
    state.conclusionItems = [];
    state.latestConclusion = null;
    state.endedMeetings = [];
    state.replyTarget = null;
    state.clearedAt = null;
    if (els.orderList) els.orderList.textContent = '';
    if (els.roomMessages) els.roomMessages.textContent = '';
    if (els.agendaList) els.agendaList.textContent = '';
    if (els.conclusionGrid) els.conclusionGrid.textContent = '';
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
      state.pendingScroll = true;
      fetchFeed();
      fetchAgendas();
      fetchConclusions();
      renderConclusion();
      renderAgendas();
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

    if (item.reply_quote) {
      var quote = el('p', 'order-quote', '↩ ' + item.reply_quote.name + ' · ' + snippet(item.reply_quote.text, 90));
      card.appendChild(quote);
    }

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
        fetchFeed();
      }).catch(function (err) {
        setText(els.orderStatus, err.message);
      }).then(function () {
        els.orderSend.disabled = false;
      });
      return;
    }
    setText(els.orderStatus, '보내는 중…');
    if (els.orderTarget.value === 'leaders') {
      // 비서실 지시에서 팀장간 대화를 고르면 두 팀장만의 대화를 채팅방에 연다.
      api('/api/muse-chat/send', {
        method: 'POST',
        body: JSON.stringify({
          message: message,
          source: 'web',
          meeting_turns: LEADER_ONLY_MIN_TURNS,
          mode: 'leaders_only'
        })
      }).then(function () {
        els.orderMessage.value = '';
        setText(els.orderStatus, '팀장간 대화를 시작했어요. 채팅방에서 확인하세요.');
        switchTab('room');
      }).catch(function (err) {
        setText(els.orderStatus, err.message);
      }).then(function () {
        els.orderSend.disabled = false;
      });
      return;
    }
    api('/api/muse-chat/send', {
      method: 'POST',
      body: JSON.stringify({ message: message, source: els.orderTarget.value, meeting_turns: 1 })
    }).then(function (data) {
      upsertOrderCard(data.item);
      els.orderMessage.value = '';
      setText(els.orderStatus, '보냈어요. 답변을 기다리는 중…');
      fetchSignal();
      fetchFeed();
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
        '피클 대기 ' + data.pickle_pending_count + ' · 뮤즈 대기 ' + data.agent_pending_count
        + ' · 부이 대기 ' + (data.bui_pending_count || 0)
        + ' · 큐 대기 ' + (data.cue_pending_count || 0)
        + ' · 키링 대기 ' + (data.keyring_pending_count || 0)
        + ' · 모모AI 대기 ' + (data.momo_pending_count || 0));
      var total = (data.pickle_pending_count || 0) + (data.agent_pending_count || 0)
        + (data.instinct_pending_count || 0) + (data.bui_pending_count || 0)
        + (data.cue_pending_count || 0) + (data.keyring_pending_count || 0)
        + (data.momo_pending_count || 0)
        + (data.grok_pending_count || 0);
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
  // 탭 2: 말풍선
  // ---------------------------------------------------------------------

  function emptyMessage(text) {
    return el('p', 'empty', text);
  }

  function replyTargetOf(item, name, text) {
    return {
      id: item.id,
      name: name,
      text: String(text || '')
    };
  }

  function quoteBlock(quote) {
    var wrap = el('div', 'bubble-quote');
    wrap.appendChild(el('span', 'bubble-quote-name', '↩ ' + (quote.name || '나')));
    wrap.appendChild(el('span', 'bubble-quote-text', snippet(quote.text, 140)));
    return wrap;
  }

  function bubbleElement(role, name, text, badgeText, timestamp, options) {
    var opts = options || {};
    var wrap = el('div', 'msg msg--' + role);
    if (opts.id) wrap.dataset.id = opts.id;

    var avatar = el('div', 'msg-avatar', avatarOf(role));
    avatar.setAttribute('aria-hidden', 'true');

    var body = el('div', 'msg-body');
    var meta = el('div', 'msg-meta');
    meta.appendChild(el('span', 'msg-name', name));
    if (badgeText) meta.appendChild(el('span', 'meeting-badge', badgeText));
    if (timestamp) {
      var time = formatTime(timestamp);
      if (time) meta.appendChild(el('span', 'msg-time', time));
    }
    if (opts.replyable) {
      var replyButton = el('button', 'reply-button', '↩');
      replyButton.type = 'button';
      replyButton.setAttribute('aria-label', name + ' 말풍선에 답장');
      replyButton.addEventListener('click', function () {
        if (opts.onReply) opts.onReply();
      });
      meta.appendChild(replyButton);
    }
    body.appendChild(meta);

    var bubble = el('div', 'bubble');
    if (opts.quote) bubble.appendChild(quoteBlock(opts.quote));
    bubble.appendChild(el('div', 'bubble-text', text));
    body.appendChild(bubble);

    wrap.appendChild(avatar);
    wrap.appendChild(body);
    return wrap;
  }

  function typingElement(source) {
    var role = roleOf(source);
    var wrap = el('div', 'msg msg--' + role);
    var avatar = el('div', 'msg-avatar', avatarOf(role));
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
    var label = item.source === 'pickle' ? '피클 AI에게' : targetLabel(item.source) + '에게';
    var phase = item.status === 'done' ? '답변 도착' : '전달 중';
    wrap.textContent = (item.leaders_only ? '👥 팀장간 ' : '🤝 회의 ')
      + (item.turn_index || 0) + '/' + (item.max_turns || 0)
      + ' · ' + label + ' ' + phase;
    return wrap;
  }

  function conclusionFeedCard(card) {
    var wrap = el('div', 'feed-conclusion');
    wrap.appendChild(el('div', 'feed-conclusion-title',
      '📌 결론 카드 · ' + formatTime(card.created_at)
      + (card.approval_needed ? ' · ⚠️ 사장님 승인 필요' : '')));
    var body = el('div', 'feed-conclusion-body');
    body.appendChild(el('p', 'feed-conclusion-line',
      '결정: ' + ((card.decided || []).join(' / ') || '없음')));
    body.appendChild(el('p', 'feed-conclusion-line',
      '보류: ' + ((card.held || []).join(' / ') || '없음')));
    var owners = [];
    Object.keys(card.owners || {}).forEach(function (name) {
      owners.push(name + (card.owners[name] ? '=' + card.owners[name] : ''));
    });
    body.appendChild(el('p', 'feed-conclusion-line', '담당: ' + (owners.join(', ') || '없음')));
    if (card.approval_note) {
      body.appendChild(el('p', 'feed-conclusion-line', '승인 사유: ' + card.approval_note));
    }
    wrap.appendChild(body);
    return wrap;
  }

  function renderRoom() {
    var container = els.roomMessages;
    var stick = state.pendingScroll || nearBottom(container);
    state.pendingScroll = false;
    container.textContent = '';
    var shown = 0;
    var seenMeetings = {};
    var conclusionsByMeeting = {};
    state.conclusionItems.forEach(function (card) {
      if (card.meeting_id) conclusionsByMeeting[card.meeting_id] = card;
    });
    var lastIndexByMeeting = {};
    state.feed.forEach(function (item, index) {
      if (!item.meeting_id) return;
      if (state.clearedAt && parseTime(item.created_at) <= state.clearedAt) return;
      lastIndexByMeeting[item.meeting_id] = index;
    });

    if (state.clearedAt) {
      container.appendChild(el('div', 'clear-note',
        '🧹 이전 대화는 화면에서만 숨겼어요. 원본은 서버에 보존돼 있으니 되돌리기로 복원할 수 있어요.'));
      shown += 1;
    }

    state.feed.forEach(function (item, index) {
      if (state.clearedAt && parseTime(item.created_at) <= state.clearedAt) return;

      var isMeeting = !!item.meeting_id;
      var turn = item.turn_index || 0;
      var max = item.max_turns || 0;
      // 다른 직원이 직접 넣은 글은 그 직원 이름·색으로 보여 준다(큐가 넣은 글 등).
      var speaker = authorSourceOf(item);
      var speakerRole = speaker ? roleOf(speaker) : 'me';
      var speakerName = speaker ? nameOf(speaker) : '나';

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
              '외부 합류 · ' + meetingBadge(item), item.created_at,
              { id: item.id, replyable: true,
                onReply: makeReplyHandler(item, '나',
                  extMatch[2].replace(/\n\n위 외부 봇 의견을 바탕으로[\s\S]*$/, '')) }));
          } else {
            container.appendChild(bubbleElement(
              speakerRole, speakerName, rawMsg,
              meetingBadge(item), item.created_at,
              { id: item.id, replyable: true,
                onReply: makeReplyHandler(item, speakerName, rawMsg) }));
          }
          shown += 1;
        }
      } else {
        container.appendChild(bubbleElement(speakerRole, speakerName,
          stripMeetingHeader(item.message), '', item.created_at,
          { id: item.id, replyable: true,
            onReply: makeReplyHandler(item, speakerName, stripMeetingHeader(item.message)) }));
        shown += 1;
      }

      var hasReply = item.reply !== null && item.reply !== undefined && item.reply !== '';
      if (hasReply) {
        container.appendChild(bubbleElement(
          roleOf(item.source), nameOf(item.source), item.reply,
          isMeeting ? meetingBadge(item) : '', item.replied_at || item.created_at,
          { id: item.id, replyable: true,
            onReply: makeReplyHandler(item, nameOf(item.source), item.reply),
            quote: item.reply_quote }));
        shown += 1;
      } else if (item.status === 'pending') {
        if (isMeeting && turn >= 2) {
          // 배지 하나로 간결하게: 답변 대기는 상태줄이 알린다.
        } else {
          container.appendChild(typingElement(item.source));
          shown += 1;
        }
      }

      // 회의가 끝난 자리(그 회의의 마지막 항목 뒤)에 결론 카드를 끼워 넣는다.
      if (item.meeting_id && lastIndexByMeeting[item.meeting_id] === index
          && conclusionsByMeeting[item.meeting_id]) {
        container.appendChild(conclusionFeedCard(conclusionsByMeeting[item.meeting_id]));
        shown += 1;
      }
    });

    if (!shown) {
      container.appendChild(emptyMessage('아직 대화가 없어요. 아래에서 첫 질문을 보내 보세요.'));
    }
    els.roomUndo.disabled = !state.clearedAt;
    updateRoomStatus();
    if (stick) scrollRoomToBottom();
  }

  function makeReplyHandler(item, name, text) {
    return function () {
      setReplyTarget(replyTargetOf(item, name, text));
    };
  }

  function scrollRoomToBottom() {
    if (els.roomMessages) els.roomMessages.scrollTop = els.roomMessages.scrollHeight;
  }

  function nearBottom(container) {
    if (!container || typeof container.clientHeight !== 'number') return true;
    return (container.scrollHeight - container.scrollTop - container.clientHeight) <= 80;
  }

  // ---------------------------------------------------------------------
  // 인용 답장
  // ---------------------------------------------------------------------

  function setReplyTarget(target) {
    state.replyTarget = target || null;
    if (!target) {
      els.replyBar.hidden = true;
      setText(els.replyWho, '');
      setText(els.replyText, '');
      return;
    }
    els.replyBar.hidden = false;
    setText(els.replyWho, target.name);
    setText(els.replyText, snippet(target.text, 90));
    updateRoomStatus();
  }

  // ---------------------------------------------------------------------
  // 결론 카드
  // ---------------------------------------------------------------------

  function conclCell(title, values, emptyText) {
    var cell = el('div', 'concl-cell');
    cell.appendChild(el('h4', 'concl-title', title));
    var list = el('ul', 'concl-list');
    if (!values.length) {
      list.appendChild(el('li', 'concl-item is-empty', emptyText || '없음'));
    } else {
      values.forEach(function (value) {
        list.appendChild(el('li', 'concl-item', value));
      });
    }
    cell.appendChild(list);
    return cell;
  }

  function firstOf(list) {
    return (list && list.length) ? list[0] : '';
  }

  function renderConclusion() {
    var card = state.latestConclusion;
    var ended = state.endedMeetings || [];
    var lastEnded = ended.length ? ended[ended.length - 1] : null;
    var missing = !!(lastEnded && lastEnded.conclusion_missing
      && (!card || card.meeting_id !== lastEnded.meeting_id));

    els.conclusionCard.hidden = !card && !missing;
    els.conclusionBody.hidden = !card || !state.conclusionOpen;
    els.conclusionToggle.setAttribute('aria-expanded',
      (card && state.conclusionOpen) ? 'true' : 'false');
    els.conclusionArrow.textContent = (card && state.conclusionOpen) ? '▾' : '▸';
    els.conclusionMissing.hidden = !missing;

    var needApproval = !!(card && card.approval_needed);
    els.conclusionFlag.hidden = !needApproval;
    els.conclusionCard.classList.toggle('needs-approval', needApproval);

    if (!card) {
      setText(els.conclusionSummary, missing ? '미작성' : '');
      setText(els.conclusionMeta, '');
      els.conclusionGrid.textContent = '';
      return;
    }

    setText(els.conclusionSummary, state.conclusionOpen ? ''
      : snippet(card.summary || firstOf(card.decided) || '요약 없음', 46));
    var sourceText = card.source === 'manual' ? '직접 작성'
      : (card.source === 'gemini' ? '제미나이 정리' : '자동 초안');
    setText(els.conclusionMeta,
      sourceText + ' · ' + formatTime(card.updated_at || card.created_at)
      + (card.topic ? ' · ' + snippet(card.topic, 40) : ''));

    var grid = els.conclusionGrid;
    grid.textContent = '';
    grid.appendChild(conclCell('✅ 결정', card.decided || []));
    grid.appendChild(conclCell('⏸️ 보류', card.held || []));
    var owners = [];
    Object.keys(card.owners || {}).forEach(function (name) {
      owners.push(name + ' — ' + (card.owners[name] || '할 일 미정'));
    });
    grid.appendChild(conclCell('👤 담당', owners));
    grid.appendChild(conclCell('🙋 사장님 승인',
      [needApproval ? ('필요' + (card.approval_note ? ' · ' + card.approval_note : '')) : '불필요'],
      '불필요'));
  }

  function openConclusionForm(card) {
    state.editingConclusionId = card ? card.id : null;
    els.conclusionForm.hidden = false;
    els.conclDecided.value = card ? (card.decided || []).join('\n') : '';
    els.conclHeld.value = card ? (card.held || []).join('\n') : '';
    var owners = [];
    if (card) {
      Object.keys(card.owners || {}).forEach(function (name) {
        owners.push(card.owners[name] ? name + '=' + card.owners[name] : name);
      });
    }
    els.conclOwners.value = owners.join('\n');
    els.conclApproval.checked = !!(card && card.approval_needed);
    els.conclNote.value = card ? (card.approval_note || '') : '';
    setText(els.conclusionStatus, card ? '내용을 고쳐 저장하면 직접 작성으로 남아요.'
      : '빈 카드부터 직접 작성합니다.');
  }

  function closeConclusionForm() {
    state.editingConclusionId = null;
    els.conclusionForm.hidden = true;
    setText(els.conclusionStatus, '');
  }

  function saveConclusion(event) {
    event.preventDefault();
    var body = {
      decided: linesOf(els.conclDecided.value),
      held: linesOf(els.conclHeld.value),
      owners: ownersOf(els.conclOwners.value),
      approval_needed: !!els.conclApproval.checked,
      approval_note: els.conclNote.value.trim(),
      topic: state.latestConclusion ? (state.latestConclusion.topic || '') : ''
    };
    if (state.editingConclusionId) {
      body.id = state.editingConclusionId;
    }
    els.conclusionSave.disabled = true;
    setText(els.conclusionStatus, '저장하는 중…');
    api('/api/conclusions', { method: 'POST', body: JSON.stringify(body) })
      .then(function (data) {
        applyConclusions(data);
        closeConclusionForm();
        state.conclusionOpen = true;
        storeSet(CONCLUSION_OPEN_KEY, '1');
        renderConclusion();
        setText(els.roomStatus, '결론 카드를 저장했어요.');
      })
      .catch(function (err) {
        setText(els.conclusionStatus, err.message);
      })
      .then(function () {
        els.conclusionSave.disabled = false;
      });
  }

  function fetchConclusions() {
    if (!state.session) return Promise.resolve();
    return api('/api/conclusions').then(function (data) {
      applyConclusions(data);
    }).catch(function (err) {
      if (state.session) setText(els.conclusionStatus, err.message);
    });
  }

  function applyConclusions(data) {
    state.conclusionItems = (data && data.items) || [];
    state.latestConclusion = (data && data.latest) || null;
    state.endedMeetings = (data && data.ended_meetings) || [];
    renderConclusion();
    renderRoom();
    renderAgendas();
  }

  // ---------------------------------------------------------------------
  // 안건 상태판
  // ---------------------------------------------------------------------

  function applyAgendas(list) {
    state.agendas = list || [];
    if (state.selectedAgendaId
        && !state.agendas.some(function (agenda) {
          return agenda.id === state.selectedAgendaId && agenda.status !== 'done';
        })) {
      state.selectedAgendaId = null;
    }
    renderAgendas();
  }

  function fetchAgendas() {
    if (!state.session) return Promise.resolve();
    return api('/api/agenda').then(function (data) {
      applyAgendas(data.agendas || []);
    }).catch(function (err) {
      if (state.session) setText(els.agendaStatusLine, err.message);
    });
  }

  function updateAgenda(id, patch) {
    var body = { id: id };
    Object.keys(patch).forEach(function (key) { body[key] = patch[key]; });
    api('/api/agenda/update', { method: 'POST', body: JSON.stringify(body) })
      .then(function (data) {
        applyAgendas(data.agendas || []);
        setText(els.agendaStatusLine, '안건을 바꿨어요.');
      })
      .catch(function (err) {
        setText(els.agendaStatusLine, err.message);
      });
  }

  function deleteAgenda(id) {
    api('/api/agenda/delete', { method: 'POST', body: JSON.stringify({ id: id }) })
      .then(function (data) {
        applyAgendas(data.agendas || []);
        setText(els.agendaStatusLine, '안건을 지웠어요.');
      })
      .catch(function (err) {
        setText(els.agendaStatusLine, err.message);
      });
  }

  function selectAgenda(id) {
    state.selectedAgendaId = (state.selectedAgendaId === id) ? null : id;
    renderAgendas();
    if (state.selectedAgendaId) {
      setText(els.agendaStatusLine, '이 안건으로 회의를 시작합니다. 아래 입력창에 주제를 더해 보내세요.');
    }
  }

  function renderAgendas() {
    var list = els.agendaList;
    list.textContent = '';
    setText(els.agendaCount, state.agendas.length ? state.agendas.length + '건' : '');
    els.agendaEmpty.hidden = state.agendas.length > 0;

    var selected = null;
    state.agendas.forEach(function (agenda) {
      if (agenda.id === state.selectedAgendaId) selected = agenda;

      var status = agenda.status || 'waiting';
      var item = el('li', 'agenda-item agenda-item--' + status);
      if (agenda.id === state.selectedAgendaId) item.classList.add('is-selected');

      var main = el('div', 'agenda-main');
      var statusButton = el('button', 'agenda-status agenda-status--' + status,
        AGENDA_STATUS[status] || '대기');
      statusButton.type = 'button';
      statusButton.setAttribute('aria-label', '안건 상태 바꾸기');
      statusButton.addEventListener('click', function () {
        updateAgenda(agenda.id, { status: AGENDA_NEXT[status] || 'waiting' });
      });
      main.appendChild(statusButton);
      main.appendChild(el('span', 'agenda-title', agenda.title));
      main.appendChild(el('span', 'agenda-owner',
        agenda.owner ? '담당 ' + agenda.owner : '담당 미정'));

      var tools = el('div', 'agenda-tools');
      var pick = el('button', 'agenda-action',
        agenda.id === state.selectedAgendaId ? '선택됨 ✓' : '회의');
      pick.type = 'button';
      pick.disabled = status === 'done';
      pick.addEventListener('click', function () { selectAgenda(agenda.id); });
      tools.appendChild(pick);

      var edit = el('button', 'agenda-action', '✏️');
      edit.type = 'button';
      edit.setAttribute('aria-label', '안건 고치기');
      tools.appendChild(edit);

      item.appendChild(main);
      item.appendChild(tools);

      var editForm = el('form', 'agenda-edit');
      editForm.hidden = true;
      var titleInput = el('input', 'agenda-edit-title');
      titleInput.type = 'text';
      titleInput.value = agenda.title;
      titleInput.placeholder = '안건 제목';
      var ownerInput = el('input', 'agenda-edit-owner');
      ownerInput.type = 'text';
      ownerInput.value = agenda.owner || '';
      ownerInput.placeholder = '담당';
      var saveButton = el('button', 'primary-button', '저장');
      saveButton.type = 'submit';
      var deleteButton = el('button', 'ghost-button', '삭제');
      deleteButton.type = 'button';
      deleteButton.addEventListener('click', function () { deleteAgenda(agenda.id); });
      editForm.appendChild(titleInput);
      editForm.appendChild(ownerInput);
      editForm.appendChild(saveButton);
      editForm.appendChild(deleteButton);
      editForm.addEventListener('submit', function (event) {
        event.preventDefault();
        updateAgenda(agenda.id, {
          title: titleInput.value,
          owner: ownerInput.value
        });
      });
      edit.addEventListener('click', function () {
        editForm.hidden = !editForm.hidden;
      });
      item.appendChild(editForm);

      list.appendChild(item);
    });

    if (selected) {
      els.agendaSelected.hidden = false;
      setText(els.agendaSelected, '선택: ' + snippet(selected.title, 24));
    } else {
      els.agendaSelected.hidden = true;
      setText(els.agendaSelected, '');
    }
  }

  function addAgenda(event) {
    event.preventDefault();
    var title = els.agendaTitle.value.trim();
    if (!title) {
      setText(els.agendaStatusLine, '안건 제목을 입력해 주세요.');
      return;
    }
    els.agendaAdd.disabled = true;
    api('/api/agenda', {
      method: 'POST',
      body: JSON.stringify({ title: title, owner: els.agendaOwner.value.trim() })
    }).then(function (data) {
      els.agendaTitle.value = '';
      els.agendaOwner.value = '';
      applyAgendas(data.agendas || []);
      setText(els.agendaStatusLine, '안건을 추가했어요.');
    }).catch(function (err) {
      setText(els.agendaStatusLine, err.message);
    }).then(function () {
      els.agendaAdd.disabled = false;
    });
  }

  // ---------------------------------------------------------------------
  // 채팅방 입력·모드
  // ---------------------------------------------------------------------

  function recommendMeetingTurns(text) {
    var msg = String(text || '').trim();
    if (/끝장|심층|전면|시나리오|찬반|반박|대립|장기\s*전략|포트폴리오\s*개편|전수\s*재검토/.test(msg) || msg.length >= 140) {
      return 8;
    }
    if (/비교|분석|설계|개선|조율|계획|추적\s*기준|리스크|장단점|검토/.test(msg) || msg.length >= 60) {
      return 6;
    }
    return 4;
  }

  function hintForMode() {
    if (state.replyTarget) {
      return state.replyTarget.name + ' 말풍선에 답장합니다.';
    }
    if (state.chatMode === 'external') {
      return state.externalBot + ' 답변을 붙여넣으면 피클·뮤즈가 바로 이어서 토론해요.';
    }
    if (state.chatMode === 'leaders') {
      return '팀장간 대화: 피클·그록봇만 교대로 답해요(실무진·제미나이 호출 없음).';
    }
    if (state.chatMode === 'meeting') {
      if (state.meetingTurns === 'auto') {
        return '자동 턴 수: 주제 깊이에 따라 4·6·8턴을 자동 선택해요.';
      }
      return state.meetingTurns + '턴 회의: 실무진 토론 뒤 팀장이 보고합니다.';
    }
    return '한 번 묻고 한 번 답해요.';
  }

  function placeholderForMode() {
    if (state.chatMode === 'external') {
      return state.externalBot + '에서 복사한 답변을 붙여넣으세요';
    }
    if (state.chatMode === 'leaders') {
      return '팀장간 대화 주제를 입력하세요 (예: 이번 주 업무분장 정리하자)';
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
      state.clearedAt = data && data.cleared_at ? parseTime(data.cleared_at) : null;
      renderRoom();
    }).catch(function (err) {
      if (state.session) setText(els.roomStatus, err.message);
    });
  }

  function syncModeUi() {
    var single = state.chatMode === 'single';
    var meeting = state.chatMode === 'meeting';
    var leaders = state.chatMode === 'leaders';
    var external = state.chatMode === 'external';
    els.modeSingle.classList.toggle('is-active', single);
    els.modeMeeting.classList.toggle('is-active', meeting);
    if (els.modeLeaders) els.modeLeaders.classList.toggle('is-active', leaders);
    if (els.modeExternal) els.modeExternal.classList.toggle('is-active', external);
    els.modeSingle.setAttribute('aria-pressed', single ? 'true' : 'false');
    els.modeMeeting.setAttribute('aria-pressed', meeting ? 'true' : 'false');
    if (els.modeLeaders) els.modeLeaders.setAttribute('aria-pressed', leaders ? 'true' : 'false');
    if (els.modeExternal) els.modeExternal.setAttribute('aria-pressed', external ? 'true' : 'false');
    els.turnPills.hidden = !(meeting || leaders);
    if (els.externalPills) els.externalPills.hidden = !external;
    Array.prototype.forEach.call(els.turnPills.querySelectorAll('.pill'), function (pill) {
      var raw = pill.dataset.turns;
      // '자동'은 일반 회의 전용, '2턴'은 팀장간 대화 전용
      var usable = raw === 'auto' ? meeting : (raw === '2' ? leaders : meeting || leaders);
      pill.hidden = !usable;
      var active = state.meetingTurns === 'auto'
        ? raw === 'auto'
        : Number(raw) === state.meetingTurns;
      pill.classList.toggle('is-active', active && usable);
      pill.setAttribute('aria-pressed', active && usable ? 'true' : 'false');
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
    if (mode === 'meeting' || mode === 'external' || mode === 'leaders') {
      state.chatMode = mode;
    } else {
      state.chatMode = 'single';
    }
    // 팀장간 대화는 최소 2턴, 일반 회의는 '자동' 또는 4턴부터
    if (state.chatMode === 'leaders') {
      if (state.meetingTurns === 'auto' || Number(state.meetingTurns) < LEADER_ONLY_MIN_TURNS) {
        state.meetingTurns = LEADER_ONLY_MIN_TURNS;
        sessionStorage.setItem(TURNS_KEY, String(LEADER_ONLY_MIN_TURNS));
      }
    } else if (state.chatMode === 'meeting') {
      if (Number(state.meetingTurns) === LEADER_ONLY_MIN_TURNS) {
        state.meetingTurns = 4;
        sessionStorage.setItem(TURNS_KEY, '4');
      }
    }
    sessionStorage.setItem(MODE_KEY, state.chatMode);
    syncModeUi();
  }

  function setExternalBot(bot) {
    state.externalBot = bot || '지피티 닷봇';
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
    var leaders = state.chatMode === 'leaders';
    var turns = 1;
    var payloadMessage = message;
    var mode = 'auto';
    if (external) {
      turns = 4;
      payloadMessage = '[외부 봇 의견 · ' + state.externalBot + '] ' + message
        + '\n\n위 외부 봇 의견을 바탕으로 피클·뮤즈가 검토하고 이어서 의견을 정리해 주세요.';
    } else if (leaders) {
      // 팀장간 대화: 피클·그록봇만 교대로 답한다. 서버에도 leaders_only 로 못박는다.
      turns = state.meetingTurns === 'auto'
        ? LEADER_ONLY_MIN_TURNS
        : Number(state.meetingTurns);
      if (!turns || turns < LEADER_ONLY_MIN_TURNS) turns = LEADER_ONLY_MIN_TURNS;
      mode = 'leaders_only';
    } else if (meeting) {
      turns = state.meetingTurns === 'auto' ? recommendMeetingTurns(message) : state.meetingTurns;
      mode = 'auto';
    }
    var payload = { message: payloadMessage, source: 'web', meeting_turns: turns, mode: mode };
    if (state.replyTarget && state.replyTarget.id) {
      payload.reply_to = state.replyTarget.id;
      payload.reply_quote = {
        name: state.replyTarget.name,
        text: state.replyTarget.text
      };
    }
    if (state.selectedAgendaId) {
      payload.agenda_id = state.selectedAgendaId;
    }
    els.roomSend.disabled = true;
    setText(els.roomStatus, '보내는 중…');
    state.pendingScroll = true;
    api('/api/muse-chat/send', {
      method: 'POST',
      body: JSON.stringify(payload)
    }).then(function () {
      els.roomMessage.value = '';
      autosize(els.roomMessage);
      setReplyTarget(null);
      state.selectedAgendaId = null;
      renderAgendas();
      return fetchFeed();
    }).then(function () {
      fetchAgendas();
      fetchConclusions();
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
  // 비우기 / 되돌리기 / 저장
  // ---------------------------------------------------------------------

  function clearRoom() {
    api('/api/chat/clear', { method: 'POST', body: JSON.stringify({}) })
      .then(function (data) {
        state.clearedAt = data.cleared_at ? parseTime(data.cleared_at) : Date.now();
        state.clearedHidden = data.hidden_items || 0;
        setReplyTarget(null);
        state.pendingScroll = true;
        renderRoom();
        setText(els.roomStatus, '화면만 비웠어요. 원본 ' + (data.kept_items || 0)
          + '건은 서버에 그대로 보존돼 있어요.');
      })
      .catch(function (err) {
        setText(els.roomStatus, err.message);
      });
  }

  function undoClear() {
    api('/api/chat/clear', { method: 'POST', body: JSON.stringify({ undo: true }) })
      .then(function () {
        state.clearedAt = null;
        state.clearedHidden = 0;
        state.pendingScroll = true;
        renderRoom();
        setText(els.roomStatus, '비우기 전으로 되돌렸어요.');
      })
      .catch(function (err) {
        setText(els.roomStatus, err.message);
      });
  }

  function conversationText() {
    var lines = ['AI 비서실 대화 기록', '저장 시각: ' + new Date().toLocaleString('ko-KR'), ''];
    state.feed.forEach(function (item) {
      if (item.reply_quote) {
        lines.push('↩ ' + item.reply_quote.name + ': ' + item.reply_quote.text, '');
      }
      var isMeeting = !!item.meeting_id;
      var header = isMeeting
        ? '[회의 ' + (item.turn_index || 0) + '/' + (item.max_turns || 0) + '] '
        : '';
      var writer = authorSourceOf(item);
      lines.push((writer ? nameOf(writer) : '나')
        + (item.created_at ? ' (' + formatTime(item.created_at) + ')' : ''),
        header + stripMeetingHeader(item.message), '');
      if (item.reply) {
        lines.push(nameOf(item.source)
          + (item.replied_at ? ' (' + formatTime(item.replied_at) + ')' : ''),
          item.reply, '');
      }
    });
    state.conclusionItems.forEach(function (card) {
      lines.push('📌 결론 카드 (' + formatTime(card.created_at) + ')',
        '결정: ' + ((card.decided || []).join(' / ') || '없음'),
        '보류: ' + ((card.held || []).join(' / ') || '없음'),
        '담당: ' + (Object.keys(card.owners || {}).map(function (name) {
          return name + '=' + (card.owners[name] || '');
        }).join(', ') || '없음'),
        '사장님 승인 필요: ' + (card.approval_needed ? '필요' + (card.approval_note ? ' · ' + card.approval_note : '') : '불필요'),
        '');
    });
    if (state.agendas.length) {
      lines.push('📋 안건 상태판');
      state.agendas.forEach(function (agenda) {
        lines.push('[' + (AGENDA_STATUS[agenda.status] || '대기') + '] ' + agenda.title
          + ' · 담당 ' + (agenda.owner || '미정'));
      });
    }
    return lines.join('\n');
  }

  function saveConversation() {
    if (!state.feed.length) {
      setText(els.roomStatus, '저장할 대화가 없어요.');
      return;
    }
    if (typeof Blob === 'undefined' || typeof URL === 'undefined'
        || !document.body || !document.body.appendChild) {
      setText(els.roomStatus, '이 화면에서는 파일 저장을 지원하지 않아요. 서버에는 그대로 보존돼요.');
      return;
    }
    var blob = new Blob([conversationText()], { type: 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'ai-office-' + new Date().toISOString().slice(0, 10) + '.txt';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    setText(els.roomStatus, '대화·안건·결론을 파일로 저장했어요.');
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
      if (document.visibilityState !== 'visible') return;
      fetchFeed();
      fetchAgendas();
      fetchConclusions();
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

  function setConclusionOpen(open) {
    state.conclusionOpen = !!open;
    storeSet(CONCLUSION_OPEN_KEY, state.conclusionOpen ? '1' : '0');
    renderConclusion();
  }

  function setAgendaOpen(open) {
    state.agendaOpen = !!open;
    storeSet(AGENDA_OPEN_KEY, state.agendaOpen ? '1' : '0');
    els.agendaBody.hidden = !state.agendaOpen;
    els.agendaToggle.setAttribute('aria-expanded', state.agendaOpen ? 'true' : 'false');
    els.agendaArrow.textContent = state.agendaOpen ? '▾' : '▸';
  }

  function bindEvents() {
    els.orderForm.addEventListener('submit', sendOrder);
    els.roomForm.addEventListener('submit', sendRoom);
    els.tabOrdersButton.addEventListener('click', function () { switchTab('orders'); });
    els.tabRoomButton.addEventListener('click', function () { switchTab('room'); });
    els.logoutButton.addEventListener('click', function () { logout(''); });
    els.modeSingle.addEventListener('click', function () { setChatMode('single'); });
    els.modeMeeting.addEventListener('click', function () { setChatMode('meeting'); });
    if (els.modeLeaders) els.modeLeaders.addEventListener('click', function () { setChatMode('leaders'); });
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
      fetchAgendas();
      fetchConclusions();
    });
    els.roomSave.addEventListener('click', saveConversation);
    els.roomClean.addEventListener('click', clearRoom);
    els.roomUndo.addEventListener('click', undoClear);

    els.replyCancel.addEventListener('click', function () { setReplyTarget(null); });

    els.conclusionToggle.addEventListener('click', function () {
      setConclusionOpen(!state.conclusionOpen);
    });
    els.conclusionEdit.addEventListener('click', function () {
      openConclusionForm(state.latestConclusion);
    });
    els.conclusionNew.addEventListener('click', function () {
      openConclusionForm(null);
    });
    els.conclusionCancel.addEventListener('click', closeConclusionForm);
    els.conclusionForm.addEventListener('submit', saveConclusion);

    els.agendaToggle.addEventListener('click', function () {
      setAgendaOpen(!state.agendaOpen);
    });
    els.agendaForm.addEventListener('submit', addAgenda);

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
      roomSave: $('room-save'),
      roomClean: $('room-clean'),
      roomUndo: $('room-undo'),
      replyBar: $('reply-bar'),
      replyWho: $('reply-who'),
      replyText: $('reply-text'),
      replyCancel: $('reply-cancel'),
      conclusionCard: $('conclusion-card'),
      conclusionToggle: $('conclusion-toggle'),
      conclusionFlag: $('conclusion-flag'),
      conclusionSummary: $('conclusion-summary'),
      conclusionArrow: $('conclusion-arrow'),
      conclusionBody: $('conclusion-body'),
      conclusionMissing: $('conclusion-missing'),
      conclusionGrid: $('conclusion-grid'),
      conclusionMeta: $('conclusion-meta'),
      conclusionEdit: $('conclusion-edit'),
      conclusionNew: $('conclusion-new'),
      conclusionForm: $('conclusion-form'),
      conclusionStatus: $('conclusion-status'),
      conclusionSave: $('conclusion-save'),
      conclusionCancel: $('conclusion-cancel'),
      conclDecided: $('concl-decided-input'),
      conclHeld: $('concl-held-input'),
      conclOwners: $('concl-owners-input'),
      conclApproval: $('concl-approval-input'),
      conclNote: $('concl-note-input'),
      agendaBoard: $('agenda-board'),
      agendaToggle: $('agenda-toggle'),
      agendaBody: $('agenda-body'),
      agendaArrow: $('agenda-arrow'),
      agendaCount: $('agenda-count'),
      agendaSelected: $('agenda-selected'),
      agendaList: $('agenda-list'),
      agendaEmpty: $('agenda-empty'),
      agendaForm: $('agenda-form'),
      agendaTitle: $('agenda-title'),
      agendaOwner: $('agenda-owner'),
      agendaAdd: $('agenda-add'),
      agendaStatusLine: $('agenda-status-line'),
      modeSingle: $('mode-single'),
      modeMeeting: $('mode-meeting'),
      modeLeaders: $('mode-leaders'),
      modeExternal: $('mode-external'),
      turnPills: $('turn-pills'),
      externalPills: $('external-pills')
    };

    bindEvents();

    var storedMode = sessionStorage.getItem(MODE_KEY);
    state.chatMode = (storedMode === 'meeting' || storedMode === 'external' || storedMode === 'leaders')
      ? storedMode : 'single';
    var rawTurns = sessionStorage.getItem(TURNS_KEY);
    if (rawTurns === 'auto') {
      state.meetingTurns = 'auto';
    } else if (!rawTurns) {
      state.meetingTurns = 4;
    } else {
      var storedTurns = Number(rawTurns);
      state.meetingTurns = storedTurns >= 2 && storedTurns <= MAX_TURNS ? storedTurns : 4;
    }
    syncModeUi();

    state.conclusionOpen = storeGet(CONCLUSION_OPEN_KEY) === '1';
    var storedAgenda = storeGet(AGENDA_OPEN_KEY);
    var isNarrow = !!(window.matchMedia && window.matchMedia('(max-width: 640px)').matches);
    state.agendaOpen = storedAgenda === null ? !isNarrow : storedAgenda === '1';
    setAgendaOpen(state.agendaOpen);
    setConclusionOpen(state.conclusionOpen);
    renderAgendas();
    renderConclusion();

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
