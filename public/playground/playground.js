(function () {
  'use strict';

  var API_BASE = new URL(window.PLAYGROUND_API_BASE || '/api/playground', window.location.origin).href;
  var state = {
    token: null,
    user: null,
    role: null,
    roomId: null,
    speed: 5,
    questions: [],
    index: 0,
    score: 0,
    answers: [],
    answeredCurrent: false,
    opponentAnswers: {},
    opponentScore: 0,
    opponentResult: null,
    localResult: null,
    leaderboard: [],
    peer: null,
    channel: null,
    signal: null,
    timer: null,
    deadline: 0,
    gameStarted: false,
    opponentName: '对手'
  };

  function $(id) { return document.getElementById(id); }
  function show(id, visible) { $(id).className = visible ? $(id).className.replace(/\bhidden\b/g, '').trim() : ($(id).className.indexOf('hidden') >= 0 ? $(id).className : $(id).className + ' hidden'); }
  function toast(message, error) {
    var el = $('toast');
    el.textContent = message || '';
    el.className = 'toast' + (error ? ' error' : '');
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(function () { el.className = 'toast hidden'; }, 2800);
  }
  function setText(id, value) { var node = $(id); if (node) node.textContent = value == null ? '' : String(value); }

  function parseQuery(search) {
    var result = {};
    String(search || '').replace(/^\?/, '').split('&').forEach(function (pair) {
      if (!pair) return;
      var parts = pair.split('=');
      var key = decodeURIComponent(parts.shift() || '');
      result[key] = decodeURIComponent(parts.join('=') || '');
    });
    return result;
  }

  function api(path, options) {
    options = options || {};
    var headers = options.headers || {};
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(options.body);
    }
    if (!options.noAuth && state.token) headers.Authorization = 'Bearer ' + state.token;
    options.headers = headers;
    return fetch(API_BASE + path, options).then(function (response) {
      return response.json().catch(function () { return { success: false, message: '服务器返回格式错误' }; }).then(function (data) {
        if (!response.ok || data.success === false) throw new Error(data.message || '请求失败');
        return data;
      });
    });
  }

  function clearRoom() {
    if (state.signal) { try { state.signal.close(); } catch (_) {} }
    if (state.peer) { try { state.peer.close(); } catch (_) {} }
    state.signal = null; state.peer = null; state.channel = null;
    state.roomId = null; state.role = null; state.gameStarted = false;
    stopTimer();
  }

  function setView(view) {
    show('auth-view', view === 'auth');
    show('lobby-view', view === 'lobby');
    show('game-view', view === 'game');
    show('spear-view', view === 'spear');
  }

  function bootstrap() {
    var query = parseQuery(window.location.search);
    var saved = window.localStorage.getItem('playground_token');
    if (query.drc_ticket) {
      try { window.sessionStorage.removeItem('playground_admin_access'); } catch (_) {}
      api('/auth/exchange', { method: 'POST', noAuth: true, body: { ticket: query.drc_ticket } }).then(function (data) {
        state.token = data.token; state.user = data.user;
        window.localStorage.setItem('playground_token', data.token);
        window.localStorage.setItem('playground_user', JSON.stringify(data.user));
        if (window.history && window.history.replaceState) window.history.replaceState({}, document.title, window.location.pathname + (query.room ? '?room=' + encodeURIComponent(query.room) : ''));
        enterLobby(query.room);
      }).catch(function (error) { show('auth-view', true); toast(error.message, true); });
      return;
    }
    if (!saved) { setView('auth'); return; }
    state.token = saved;
    api('/me').then(function (data) { state.user = data.user; enterLobby(query.room); }).catch(function () { window.localStorage.removeItem('playground_token'); setView('auth'); });
  }

  function enterLobby(roomFromUrl) {
    setText('top-user', state.user && state.user.username ? state.user.username : '已登录');
    setView('lobby');
    loadLobbyData();
    if (roomFromUrl) {
      var room = String(roomFromUrl).trim().toUpperCase();
      if (!/^[A-Z0-9]{6,16}$/.test(room)) { toast('房间码无效', true); return; }
      api('/rooms/' + encodeURIComponent(room) + '/type').then(function (data) {
        if (data.gameType === 'spear_duel') { setView('spear'); $('spear-code').value = room; joinSpear(); }
        else if (data.gameType === 'doudizhu') { window.location.href = 'doudizhu/?room=' + encodeURIComponent(room); }
        else if (data.gameType === 'billiards') { window.location.href = 'billiards/?room=' + encodeURIComponent(room); }
        else if (data.gameType === 'tang_wang') { openGame(); $('room-code').value = room; joinRoom(); }
        else toast('暂不支持此房间类型', true);
      }).catch(function (error) { toast(error.message, true); });
    }
  }

  function goSpear(room) { window.location.href = 'spear-duel/online.html?room=' + encodeURIComponent(room); }
  function createSpear() {
    $('spear-create').disabled = true;
    api('/spear-duel/rooms', {method:'POST',body:{map:1,transport:'server'}}).then(function (data) { goSpear(data.roomId); }).catch(function(error){ toast(error.message,true); }).then(function(){ $('spear-create').disabled=false; });
  }
  function joinSpear() {
    if ($('spear-join').disabled) return;
    var code = String($('spear-code').value || '').replace(/\s/g,'').toUpperCase();
    if (!/^[A-Z0-9]{6,16}$/.test(code)) { toast('请输入正确的房间码',true); return; }
    $('spear-join').disabled=true;
    api('/spear-duel/rooms/'+encodeURIComponent(code)+'/join',{method:'POST',body:{}}).then(function(data){ goSpear(data.roomId); }).catch(function(error){ toast(error.message,true); }).then(function(){ $('spear-join').disabled=false; });
  }

  function loadLobbyData() {
    api('/online').then(function (data) {
      setText('online-note', '当前在线 ' + data.count + ' 人');
    }).catch(function () {});
    api('/leaderboard').then(function (data) {
      state.leaderboard = data.leaderboard || [];
      var recent = $('recent-list');
      if (state.leaderboard.length) {
        setText('ranking-note', '榜首 ' + state.leaderboard[0].username + ' · ' + state.leaderboard[0].score + ' 唐度');
        recent.innerHTML = state.leaderboard.map(function (item, index) {
          return '<div class="leaderboard-row"><span class="rank-number">' + (index + 1) + '</span><span class="leaderboard-name">' + escapeHtml(item.username) + '</span><b class="recent-score">' + item.score + '</b></div>';
        }).join('');
        var first = state.leaderboard[0];
        if (first.username === (state.user && state.user.username) && Number(first.score) > 0) {
          show('declaration-panel', true);
          $('declaration-input').value = first.declaration || '';
        } else show('declaration-panel', false);
      } else recent.innerHTML = '<div class="empty-list">还没有注册用户。</div>';
    }).catch(function () {});
  }

  function saveDeclaration() {
    var value = String($('declaration-input').value || '').trim();
    api('/me?declaration=' + encodeURIComponent(value)).then(function () { toast('胜者宣言已保存'); loadLobbyData(); }).catch(function (error) { toast(error.message, true); });
  }

  function openGame() {
    clearRoom();
    show('game-setup', true); show('room-panel', false); show('question-panel', false); show('result-panel', false);
    setText('connection-badge', '未连接');
    setView('game');
    loadFriends();
  }

  function loadFriends() {
    api('/friends').then(function (data) {
      var select = $('friend-select');
      select.innerHTML = '<option value="">选择好友</option>';
      (data.friends || []).forEach(function (friend) {
        var option = document.createElement('option');
        option.value = friend.username; option.textContent = friend.username;
        select.appendChild(option);
      });
    }).catch(function () {});
  }

  function selectedSpeed() {
    var selected = document.querySelector('#speed-choices .selected');
    return selected ? Number(selected.getAttribute('data-speed')) : 5;
  }

  function createRoom() {
    var count = Number($('question-count').value);
    if (!isFinite(count) || count < 0 || count > 50) { toast('题目数量必须是 0-50', true); return; }
    $('create-room').disabled = true;
    state.speed = selectedSpeed();
    api('/tang-wang/rooms', { method: 'POST', body: { questionCount: Math.floor(count), speedSeconds: state.speed } }).then(function (data) {
      state.role = 'host'; state.roomId = data.roomId; state.questions = data.questions || []; state.speed = data.speedSeconds;
      showRoom(data); connectSignal();
      show('invite-panel', true); setText('create-hint', '等待好友加入后，双方会通过点对点连接开始比赛。');
    }).catch(function (error) { toast(error.message, true); }).then(function () { $('create-room').disabled = false; });
  }

  function joinRoom() {
    var roomId = String($('room-code').value || '').replace(/\s/g, '').toUpperCase();
    if (!/^[A-Z0-9]{6,16}$/.test(roomId)) { toast('请输入正确的房间码', true); return; }
    $('join-room').disabled = true;
    api('/tang-wang/rooms/' + encodeURIComponent(roomId) + '/join', { method: 'POST', body: {} }).then(function (data) {
      state.role = 'guest'; state.roomId = data.roomId; state.speed = data.speedSeconds;
      showRoom(data); connectSignal();
    }).catch(function (error) { toast(error.message, true); }).then(function () { $('join-room').disabled = false; });
  }

  function showRoom(data) {
    show('game-setup', false); show('room-panel', true); show('question-panel', false); show('result-panel', false);
    setText('room-code-display', data.roomId || state.roomId);
    setText('room-status', state.role === 'host' ? '房间已创建，等待好友加入...' : '已加入房间，正在连接房主...');
    setText('connection-badge', '连接中');
  }

  function wsUrl() {
    var base = API_BASE.replace(/\/api\/playground\/?$/, '');
    base = base.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
    return base + '/ws/playground?token=' + encodeURIComponent(state.token) + '&room=' + encodeURIComponent(state.roomId) + '&role=' + state.role;
  }

  function connectSignal() {
    if (!window.WebSocket) { toast('当前 WebView 不支持实时连接', true); return; }
    try { state.signal = new WebSocket(wsUrl()); } catch (error) { toast('无法建立房间连接', true); return; }
    state.signal.onopen = function () { setText('connection-badge', '信令已连接'); };
    state.signal.onmessage = function (event) { try { handleSignal(JSON.parse(event.data)); } catch (_) {} };
    state.signal.onerror = function () { setText('connection-badge', '连接异常'); };
    state.signal.onclose = function () { if (!state.gameStarted) setText('connection-badge', '已断开'); };
  }

  function sendSignal(type, payload) {
    if (state.signal && state.signal.readyState === 1) state.signal.send(JSON.stringify({ type: type, payload: payload || null }));
  }

  function handleSignal(message) {
    if (message.type === 'error') { toast(message.message, true); return; }
    if (message.type === 'peer_joined') {
      if (message.username) state.opponentName = message.username;
      if (message.payload && message.payload.username) state.opponentName = message.payload.username;
      if (!state.peer) createPeer();
      if (state.role === 'host') makeOffer();
      setText('room-status', '好友已加入，正在建立点对点连接...');
      return;
    }
    if (message.type === 'offer') { if (!state.peer) createPeer(); state.peer.setRemoteDescription(new RTCSessionDescription(message.payload)).then(function () { return state.peer.createAnswer(); }).then(function (answer) { return state.peer.setLocalDescription(answer); }).then(function () { sendSignal('answer', state.peer.localDescription); }); return; }
    if (message.type === 'answer' && state.peer) { state.peer.setRemoteDescription(new RTCSessionDescription(message.payload)); return; }
    if (message.type === 'candidate' && state.peer && message.payload) { state.peer.addIceCandidate(new RTCIceCandidate(message.payload)); return; }
    if (message.type === 'peer_left') { setText('connection-badge', '对手已离开'); if (!state.gameStarted) setText('room-status', '对手已离开，房间仍可等待新的连接。'); }
  }

  function createPeer() {
    if (!window.RTCPeerConnection) { toast('当前 WebView 不支持点对点比赛', true); return; }
    state.peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    state.peer.onicecandidate = function (event) { if (event.candidate) sendSignal('candidate', event.candidate); };
    // Chrome 66 没有 connectionState/connectionstatechange，使用 iceConnectionState 兼容旧版 WebView。
    function updatePeerState() {
      var peerState = state.peer && state.peer.connectionState;
      var iceState = state.peer && state.peer.iceConnectionState;
      if (peerState === 'connected' || iceState === 'connected' || iceState === 'completed') {
        setText('connection-badge', '点对点已连接');
      } else if (peerState === 'failed' || iceState === 'failed' || iceState === 'disconnected') {
        setText('connection-badge', '点对点连接异常');
      }
    }
    state.peer.onconnectionstatechange = updatePeerState;
    state.peer.oniceconnectionstatechange = updatePeerState;
    state.peer.ondatachannel = function (event) { bindChannel(event.channel); };
    if (state.role === 'host') bindChannel(state.peer.createDataChannel('tang-wang')); 
  }

  function makeOffer() { state.peer.createOffer().then(function (offer) { return state.peer.setLocalDescription(offer); }).then(function () { sendSignal('offer', state.peer.localDescription); }).catch(function () { toast('创建点对点连接失败', true); }); }

  function bindChannel(channel) {
    state.channel = channel;
    channel.onopen = function () {
      setText('connection-badge', '点对点已连接');
      if (state.role === 'host') {
        sendData({ type: 'session', questions: state.questions, speedSeconds: state.speed });
        startGame();
      }
    };
    channel.onmessage = function (event) { try { handleData(JSON.parse(event.data)); } catch (_) {} };
    channel.onclose = function () { if (!state.gameStarted) setText('connection-badge', '对手已离开'); };
  }

  function sendData(data) { if (state.channel && state.channel.readyState === 'open') state.channel.send(JSON.stringify(data)); }

  function handleData(data) {
    if (data.type === 'session' && state.role === 'guest') { state.questions = data.questions || []; state.speed = data.speedSeconds || 5; startGame(); return; }
    if (data.type === 'answer') {
      state.opponentAnswers[data.question] = true;
      state.opponentScore = Number(data.scoreTotal) || state.opponentScore;
      updateProgress();
      return;
    }
    if (data.type === 'result') { state.opponentResult = data.result; renderResult(); }
  }

  function startGame() {
    if (state.gameStarted || !state.questions.length) return;
    state.gameStarted = true; state.index = 0; state.score = 0; state.answers = []; state.opponentAnswers = {};
    show('room-panel', false); show('question-panel', true); show('result-panel', false);
    setText('question-total', state.questions.length); setText('my-total', state.questions.length); renderQuestion();
  }

  function stopTimer() { if (state.timer) window.clearInterval(state.timer); state.timer = null; }

  function renderQuestion() {
    stopTimer();
    var question = state.questions[state.index];
    if (!question) { finishGame(); return; }
    state.answeredCurrent = false; state.deadline = Date.now() + state.speed * 1000;
    setText('question-number', state.index + 1); setText('question-text', question.prompt);
    var options = $('options'); options.innerHTML = '';
    question.options.forEach(function (option, index) {
      var button = document.createElement('button'); button.type = 'button'; button.className = 'option-button';
      button.innerHTML = '<span class="option-letter">' + String.fromCharCode(65 + index) + '</span><span>' + escapeHtml(option.text) + '</span>';
      button.onclick = function () { submitAnswer(index, false); }; options.appendChild(button);
    });
    updateProgress(); updateTimer(); state.timer = window.setInterval(updateTimer, 100);
  }

  function updateTimer() {
    var remain = Math.max(0, state.deadline - Date.now());
    setText('question-timer', (remain / 1000).toFixed(1) + 's');
    if (remain <= 0) submitAnswer(-1, true);
  }

  function submitAnswer(optionIndex, timedOut) {
    if (state.answeredCurrent) return;
    state.answeredCurrent = true; stopTimer();
    var question = state.questions[state.index];
    var option = optionIndex >= 0 ? question.options[optionIndex] : null;
    var score = option ? Number(option.tangDu) || 0 : 0;
    state.score += score;
    state.answers.push({ question: state.index, option: optionIndex, tangDu: score, timedOut: !!timedOut });
    var buttons = $('options').getElementsByTagName('button');
    for (var i = 0; i < buttons.length; i += 1) buttons[i].disabled = true;
    if (optionIndex >= 0 && buttons[optionIndex]) buttons[optionIndex].className += ' chosen';
    sendData({ type: 'answer', question: state.index, scoreTotal: state.score });
    updateProgress();
    window.setTimeout(function () { state.index += 1; if (state.index >= state.questions.length) finishGame(); else renderQuestion(); }, 320);
  }

  function updateProgress() {
    setText('my-score', state.score); setText('my-answered', state.answers.length);
    var opponentAnswered = Object.keys(state.opponentAnswers).length;
    setText('opponent-answered', opponentAnswered); setText('opponent-unanswered', Math.max(0, state.questions.length - opponentAnswered));
  }

  function finishGame() {
    stopTimer(); state.gameStarted = false;
    state.localResult = { score: state.score, answered: state.answers.length, durationMs: 0, answers: state.answers };
    sendData({ type: 'result', result: state.localResult });
    show('question-panel', false); show('result-panel', true); renderResult();
    api('/tang-wang/rooms/' + encodeURIComponent(state.roomId) + '/result', { method: 'POST', body: state.localResult }).catch(function () { toast('结果暂未同步，点对点结果仍保留在本局', true); });
  }

  function renderResult() {
    if (!state.localResult) return;
    setText('result-my-name', state.user && state.user.username ? state.user.username : '我'); setText('result-my-score', state.localResult.score); setText('result-my-answered', state.localResult.answered + ' 题');
    if (state.opponentResult) {
      setText('result-opponent-name', state.opponentName || '对手'); setText('result-opponent-score', state.opponentResult.score); setText('result-opponent-answered', state.opponentResult.answered + ' 题');
      setText('result-message', state.localResult.score === state.opponentResult.score ? '平局，唐度相同' : (state.localResult.score > state.opponentResult.score ? '本局获胜' : '对手领先'));
    } else setText('result-message', '等待对手提交结果，页面会自动更新');
  }

  function sendInvite() {
    var invitee = $('friend-select').value;
    if (!invitee) { toast('请选择好友', true); return; }
    $('send-invite').disabled = true;
    api('/invites', { method: 'POST', body: { invitee: invitee, gameType: 'tang_wang', roomId: state.roomId, message: $('invite-message').value || '' } }).then(function () { setText('invite-hint', '邀请已发送，等待好友同意。'); toast('邀请已发送'); }).catch(function (error) { setText('invite-hint', error.message); toast(error.message, true); }).then(function () { $('send-invite').disabled = false; });
  }

  function copyRoom() {
    var value = state.roomId || '';
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(value).then(function () { toast('房间码已复制'); }).catch(function () { fallbackCopy(value); }); else fallbackCopy(value);
  }
  function fallbackCopy(value) {
    var input = document.createElement('textarea'); input.value = value; document.body.appendChild(input); input.select(); try { document.execCommand('copy'); toast('房间码已复制'); } catch (_) { toast(value); } document.body.removeChild(input);
  }
  function escapeHtml(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

  document.addEventListener('DOMContentLoaded', function () {
    $('games-card').onclick = openGame;
    $('spear-card').onclick = function(){clearRoom();setView('spear');};
    $('spear-back').onclick = function(){setView('lobby');};
    $('spear-create').onclick = createSpear;
    $('spear-join-form').onsubmit = function(e){e.preventDefault();joinSpear();};
    $('back-lobby').onclick = function () { clearRoom(); setView('lobby'); };
    $('result-back').onclick = function () { clearRoom(); setView('lobby'); };
    $('create-room').onclick = createRoom; $('join-room').onclick = joinRoom; $('copy-room').onclick = copyRoom; $('send-invite').onclick = sendInvite;
    $('refresh-lobby').onclick = function () { toast('大厅已刷新'); };
    $('ranking-card').onclick = function () { window.scrollTo(0, 0); };
    if ($('save-declaration')) $('save-declaration').onclick = saveDeclaration;
    Array.prototype.forEach.call(document.querySelectorAll('#speed-choices .choice-button'), function (button) { button.onclick = function () { document.querySelector('#speed-choices .selected').className = 'choice-button'; button.className = 'choice-button selected'; }; });
    bootstrap();
  });
}());
