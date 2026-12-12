/*
 * 门户页交互（ES5，无依赖）。
 * 只做三件事：导航滚动态、锚点平滑滚动、滚动入场。
 * 全部做了能力检测，老 WebView 里任何一步失败都只是"少了动效"，不会影响页面内容与链接。
 */
(function () {
  'use strict';

  var doc = document;
  var nav = doc.getElementById('pgNav');

  function addClass(el, name) {
    if (!el) return;
    if (el.classList) el.classList.add(name);
    else if ((' ' + el.className + ' ').indexOf(' ' + name + ' ') < 0) el.className += ' ' + name;
  }
  function removeClass(el, name) {
    if (!el) return;
    if (el.classList) el.classList.remove(name);
    else el.className = (' ' + el.className + ' ').replace(' ' + name + ' ', ' ').replace(/^\s+|\s+$/g, '');
  }

  // 1) 滚动后给导航加分隔线
  var ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    var run = function () {
      var y = window.pageYOffset || doc.documentElement.scrollTop || 0;
      if (y > 12) addClass(nav, 'is-scrolled');
      else removeClass(nav, 'is-scrolled');
      ticking = false;
    };
    if (window.requestAnimationFrame) window.requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
  if (window.addEventListener) window.addEventListener('scroll', onScroll, false);
  else if (window.attachEvent) window.attachEvent('onscroll', onScroll);
  onScroll();

  // 2) 锚点平滑滚动（顺带扣掉固定导航高度）
  var supportsNative = 'scrollBehavior' in doc.documentElement.style;
  var links = doc.querySelectorAll ? doc.querySelectorAll('.pg a[href^="#"]') : [];
  var NAV_H = 68;

  function scrollToEl(target) {
    var top = 0;
    var el = target;
    while (el) { top += el.offsetTop; el = el.offsetParent; }
    top -= NAV_H;
    if (top < 0) top = 0;
    if (supportsNative) {
      try { window.scrollTo({ top: top, behavior: 'smooth' }); return; } catch (e) { /* 落到下面 */ }
    }
    window.scrollTo(0, top);
  }

  function onLinkClick(e) {
    var href = this.getAttribute('href');
    if (!href || href === '#') return;
    var target = doc.getElementById(href.slice(1));
    if (!target) return;
    if (e && e.preventDefault) e.preventDefault(); else window.event.returnValue = false;
    scrollToEl(target);
  }

  for (var i = 0; i < links.length; i++) {
    if (links[i].addEventListener) links[i].addEventListener('click', onLinkClick, false);
  }

  // 3) 滚动入场：不支持 IntersectionObserver 的内核直接跳过（内容本来就可见）
  if (window.IntersectionObserver && window.requestAnimationFrame) {
    var targets = doc.querySelectorAll('.pg-steps li, .pg-feature, .pg-faq, .pg-cta-inner');
    for (var j = 0; j < targets.length; j++) addClass(targets[j], 'pg-reveal');

    var io = new IntersectionObserver(function (entries) {
      for (var k = 0; k < entries.length; k++) {
        if (entries[k].isIntersecting) {
          addClass(entries[k].target, 'pg-reveal-in');
          io.unobserve(entries[k].target);
        }
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });

    for (var m = 0; m < targets.length; m++) io.observe(targets[m]);
  }
})();
