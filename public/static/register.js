/*
 * 注册页脚本 —— 面向老版本 Android WebView 编写。
 *
 * 关键约束（这就是之前"点注册没反应"的根因）：
 *   1) 全文件 ES5 + 回调，不用 async/await、箭头函数、模板字符串、Object.fromEntries；
 *   2) 不依赖 fetch：老 WebView 没有 fetch，自动回退到 XMLHttpRequest；
 *   3) 不用 toast 组件：结果直接写进表单里的 .rg-alert，任何内核都能看到；
 *   4) 提交按钮是原生 submit 按钮，表单有 action/method：
 *      即使本文件完全没加载成功，点击仍会走浏览器原生 POST，只是没有无刷新体验。
 */
(function () {
  'use strict';

  var doc = document;
  var form = doc.getElementById('reg-form');
  if (!form) return;

  var submitBtn = doc.getElementById('submit-btn');
  var btnText = doc.getElementById('btn-text');
  var alertBox = doc.getElementById('reg-alert');

  // ── 小工具 ───────────────────────────────────────────────
  function byId(id) { return doc.getElementById(id); }

  function trim(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/^\s+|\s+$/g, '');
  }

  function hasClass(el, name) {
    if (!el) return false;
    if (el.classList) return el.classList.contains(name);
    return (' ' + el.className + ' ').indexOf(' ' + name + ' ') > -1;
  }
  function addClass(el, name) {
    if (!el || hasClass(el, name)) return;
    if (el.classList) el.classList.add(name);
    else el.className += ' ' + name;
  }
  function removeClass(el, name) {
    if (!el) return;
    if (el.classList) el.classList.remove(name);
    else el.className = (' ' + el.className + ' ').replace(' ' + name + ' ', ' ');
  }

  // 表单字段值：直接读 DOM，不依赖 FormData / Object.fromEntries
  function val(id) {
    var el = byId(id);
    return el ? trim(el.value) : '';
  }

  // ── 结果提示 ─────────────────────────────────────────────
  function showAlert(msg, type) {
    if (!alertBox) return;
    alertBox.className = 'rg-alert is-show ' + (type === 'success' ? 'is-success' : 'is-error');
    alertBox.innerHTML = '';
    alertBox.appendChild(doc.createTextNode(msg));
    if (type !== 'success' && alertBox.scrollIntoView) {
      try { alertBox.scrollIntoView(false); } catch (e) {}
    }
  }
  function clearAlert() {
    if (!alertBox) return;
    alertBox.className = 'rg-alert';
    alertBox.innerHTML = '';
  }

  // 字段级错误
  function setFieldError(fieldId, hintId, msg) {
    var field = byId(fieldId);
    var wrap = field && field.parentNode;
    // 密码字段外层是 .rg-input-wrap，需要再上一级
    if (wrap && !hasClass(wrap, 'rg-field')) wrap = wrap.parentNode;
    if (!wrap) return;
    var hint = byId(hintId);
    if (msg) {
      addClass(wrap, 'has-error');
      removeClass(wrap, 'is-ok');
      if (hint) { hint.innerHTML = ''; hint.appendChild(doc.createTextNode(msg)); }
    } else {
      removeClass(wrap, 'has-error');
      if (hint) hint.innerHTML = '';
    }
  }
  function clearAllErrors() {
    setFieldError('reg-username', 'hint-username', '');
    setFieldError('reg-password', 'hint-password', '');
    setFieldError('reg-confirm-password', 'hint-confirm', '');
    setFieldError('reg-key', 'hint-key', '');
    clearAlert();
  }

  // ── 提交状态 ─────────────────────────────────────────────
  function setLoading(on, text) {
    if (submitBtn) {
      submitBtn.disabled = !!on;
      if (on) addClass(submitBtn, 'is-loading');
      else removeClass(submitBtn, 'is-loading');
    }
    if (text && btnText) btnText.innerHTML = '', btnText.appendChild(doc.createTextNode(text));
  }

  // ── JSON POST（fetch 优先，XHR 回退） ────────────────────
  function postJson(url, data, done) {
    var body;
    try { body = JSON.stringify(data); } catch (e) { body = '{}'; }

    if (typeof window.fetch === 'function' && typeof window.Promise === 'function') {
      window.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        credentials: 'same-origin'
      }).then(function (r) {
        return r.json();
      }).then(function (json) {
        done(null, json);
      })['catch'](function () {
        xhrPost(url, body, done);
      });
      return;
    }
    xhrPost(url, body, done);
  }

  function xhrPost(url, body, done) {
    var xhr = window.XMLHttpRequest ? new window.XMLHttpRequest() : (window.ActiveXObject ? new window.ActiveXObject('Microsoft.XMLHTTP') : null);
    if (!xhr) { done(new Error('no-xhr')); return; }
    try {
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        if (xhr.status >= 200 && xhr.status < 300) {
          var json = null;
          try { json = JSON.parse(xhr.responseText); } catch (e) { json = null; }
          if (json) done(null, json);
          else done(new Error('bad-json'));
        } else {
          done(new Error('http-' + xhr.status));
        }
      };
      xhr.send(body);
    } catch (err) {
      done(err);
    }
  }

  // ── 校验 ─────────────────────────────────────────────────
  function validate() {
    clearAllErrors();
    var username = val('reg-username');
    var password = byId('reg-password') ? byId('reg-password').value : '';
    var confirm = byId('reg-confirm-password') ? byId('reg-confirm-password').value : '';
    var key = val('reg-key');
    var firstBad = null;

    if (!username) { setFieldError('reg-username', 'hint-username', '请输入用户名'); firstBad = firstBad || 'reg-username'; }
    else if (username.length < 3 || username.length > 20) { setFieldError('reg-username', 'hint-username', '用户名长度应为 3–20 位'); firstBad = firstBad || 'reg-username'; }

    if (!password) { setFieldError('reg-password', 'hint-password', '请输入密码'); firstBad = firstBad || 'reg-password'; }
    else if (password.length < 6) { setFieldError('reg-password', 'hint-password', '密码至少 6 位'); firstBad = firstBad || 'reg-password'; }

    if (!confirm) { setFieldError('reg-confirm-password', 'hint-confirm', '请再次输入密码'); firstBad = firstBad || 'reg-confirm-password'; }
    else if (confirm !== password) { setFieldError('reg-confirm-password', 'hint-confirm', '两次输入的密码不一致'); firstBad = firstBad || 'reg-confirm-password'; }

    if (!key) { setFieldError('reg-key', 'hint-key', '请输入激活密钥'); firstBad = firstBad || 'reg-key'; }

    if (firstBad) {
      var el = byId(firstBad);
      if (el && el.focus) { try { el.focus(); } catch (e) {} }
      showAlert('请检查表单中标红的内容', 'error');
      return null;
    }

    return {
      username: username,
      password: password,
      confirmPassword: confirm,
      activationKey: key.toUpperCase()
    };
  }

  // ── 注册提交 ─────────────────────────────────────────────
  function handleSubmit(e) {
    if (e && e.preventDefault) e.preventDefault();
    else if (window.event) window.event.returnValue = false;

    var data = validate();
    if (!data) return false;

    setLoading(true, '正在注册…');
    clearAlert();

    postJson('/api/register', data, function (err, r) {
      if (err || !r) {
        setLoading(false, '注册并激活');
        showAlert('网络连接失败，请检查网络后重试', 'error');
        return;
      }

      if (r.success) {
        setLoading(true, '注册成功');
        showAlert((r.message || '注册成功') + '，2 秒后返回首页…', 'success');
        if (submitBtn) submitBtn.disabled = true;
        setTimeout(function () {
          if (window.location) window.location.href = '/';
        }, 2000);
        return;
      }

      setLoading(false, '注册并激活');
      var msg = r.message || '注册失败，请稍后重试';
      showAlert(msg, 'error');
    });

    return false;
  }

  if (form.addEventListener) form.addEventListener('submit', handleSubmit, false);
  else if (form.attachEvent) form.attachEvent('onsubmit', handleSubmit);

  // 兜底：部分老 WebView 对程序化 submit 支持不佳，点击按钮时直接处理一次
  if (submitBtn && submitBtn.addEventListener) {
    submitBtn.addEventListener('click', function (e) {
      if (form.__submitting) return;
      form.__submitting = true;
      handleSubmit(e);
      form.__submitting = false;
    }, false);
  }

  // ── 密码可见切换 ─────────────────────────────────────────
  var toggle = byId('toggle-pwd');
  if (toggle) {
    if (toggle.addEventListener) toggle.addEventListener('click', function () {
      var pwd = byId('reg-password');
      if (!pwd) return;
      var show = pwd.type === 'password';
      pwd.type = show ? 'text' : 'password';
      toggle.innerHTML = '';
      toggle.appendChild(doc.createTextNode(show ? '隐藏' : '显示'));
      if (show) addClass(toggle, 'is-on'); else removeClass(toggle, 'is-on');
    }, false);
  }

  // 输入时清掉该字段的错误
  function bindClear(id, hint) {
    var el = byId(id);
    if (!el || !el.addEventListener) return;
    el.addEventListener('input', function () { setFieldError(id, hint, ''); }, false);
    el.addEventListener('change', function () { setFieldError(id, hint, ''); }, false);
  }
  bindClear('reg-username', 'hint-username');
  bindClear('reg-password', 'hint-password');
  bindClear('reg-confirm-password', 'hint-confirm');
  bindClear('reg-key', 'hint-key');

  // 密钥输入自动转大写，避免用户大小写不一致
  var keyEl = byId('reg-key');
  if (keyEl && keyEl.addEventListener) {
    keyEl.addEventListener('input', function () {
      var s = keyEl.value.toUpperCase();
      if (s !== keyEl.value) keyEl.value = s;
    }, false);
  }

  // ── 续期表单 ─────────────────────────────────────────────
  var renewToggle = byId('renew-toggle');
  var renewForm = byId('renew-form');
  if (renewToggle && renewForm) {
    if (renewToggle.addEventListener) renewToggle.addEventListener('click', function () {
      var open = renewForm.hidden;
      if (open) renewForm.removeAttribute('hidden');
      else renewForm.setAttribute('hidden', 'hidden');
      renewToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    }, false);
  }

  if (renewForm) {
    var renewBtn = byId('renew-btn');
    var renewText = byId('renew-btn-text');

    var submitRenew = function (e) {
      if (e && e.preventDefault) e.preventDefault();
      else if (window.event) window.event.returnValue = false;

      var username = val('renew-username');
      var key = val('renew-key');
      if (!username || !key) {
        showAlert('请填写用户名与续费密钥', 'error');
        return false;
      }

      if (renewBtn) { renewBtn.disabled = true; addClass(renewBtn, 'is-loading'); }
      if (renewText) renewText.innerHTML = '', renewText.appendChild(doc.createTextNode('提交中…'));

      postJson('/api/renew-key', { username: username, activationKey: key.toUpperCase() }, function (err, r) {
        if (renewBtn) { renewBtn.disabled = false; removeClass(renewBtn, 'is-loading'); }
        if (renewText) renewText.innerHTML = '', renewText.appendChild(doc.createTextNode('提交续期'));

        if (err || !r) { showAlert('网络连接失败，请稍后重试', 'error'); return; }
        showAlert(r.message || (r.success ? '续期成功' : '续期失败'), r.success ? 'success' : 'error');
        if (r.success) {
          var k = byId('renew-key');
          if (k) k.value = '';
        }
      });
      return false;
    };

    if (renewForm.addEventListener) renewForm.addEventListener('submit', submitRenew, false);
    if (renewBtn && renewBtn.addEventListener) {
      renewBtn.addEventListener('click', function (e) {
        if (renewForm.__submitting) return;
        renewForm.__submitting = true;
        submitRenew(e);
        renewForm.__submitting = false;
      }, false);
    }
  }
})();
