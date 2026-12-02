// ==UserScript==
// @name         PEAK NOTE 자동 기록
// @namespace    https://__OWNER__.github.io/__NAME__/
// @version      __VERSION__
// @description  아마존 재팬에서 스노우피크 화면을 볼 때, 화면에 표시된 가격과 포인트와 배송 조건을 PEAK NOTE(GitHub)에 자동으로 기록합니다. 아마존에 따로 요청을 보내지 않습니다.
// @match        https://www.amazon.co.jp/*
// @noframes
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.github.com
// @homepageURL  https://__OWNER__.github.io/__NAME__/
// @updateURL    https://__OWNER__.github.io/__NAME__/peaknote.user.js
// @downloadURL  https://__OWNER__.github.io/__NAME__/peaknote.user.js
// ==/UserScript==

/* 이 파일은 tools/build_userscript.py가 docs/capture.js의 화면 읽기 구간을 넣어 만든다. 직접 고치지 않는다.
 *
 * 하는 일: 내가 아마존 재팬의 검색 결과나 상품 상세를 열면, 그 화면에 이미 표시된 스노우피크 제품의
 *          제품명, 가격, 참고가, 포인트, 배송 조건, 사진 주소를 읽어 내 GitHub 저장소의 inbox 폴더에 올린다.
 * 하지 않는 일: 화면을 스스로 열거나 새로 고치지 않는다. 아마존에 요청을 보내지 않는다.
 *               계정 정보와 배송지 주소는 읽어 보내지 않는다(배송지는 한국인지 아닌지만 판정).
 * 토큰: Tampermonkey의 저장 공간에만 두고 api.github.com 말고는 어디로도 보내지 않는다.
 */
(function () {
  'use strict';

  var OWNER = '__OWNER__', NAME = '__NAME__', APP = 'https://__OWNER__.github.io/__NAME__/';
  var VERSION = 1;
  var SETTLE_MS = 2500;            // 화면이 다 그려지기를 기다리는 시간
  var FLUSH_MS = 8000;             // 읽은 뒤 올리기까지 기다리는 시간(쪽을 빨리 넘기면 다음 쪽과 묶인다)
  var REFRESH_MS = 12 * 3600e3;    // 값이 그대로여도 이 시간이 지나면 다시 올려 '마지막 확인'을 갱신한다
  var BACKOFF_MS = 10 * 60e3;      // 올리기가 거절되면 이 시간 동안 다시 시도하지 않는다
  var MAX_ITEMS = 300;
  var TEST = !!window.__PEAKNOTE_TEST;   // 시험 페이지에서만 켜진다

  __CORE__

  /* ---------- 저장 공간 ---------- */
  function get(k, d) { try { var v = GM_getValue(k); return v === undefined || v === null || v === '' ? d : JSON.parse(v); } catch (e) { return d; } }
  function set(k, v) { try { GM_setValue(k, JSON.stringify(v)); } catch (e) { /* 저장 실패는 다음 화면에서 다시 읽으면 된다 */ } }
  function token() { try { return GM_getValue('token') || ''; } catch (e) { return ''; } }

  /* ---------- 작은 알림 ---------- */
  function toast(text, onClick, ms) {
    var old = document.getElementById('peaknote-toast');
    if (old) old.remove();
    var d = document.createElement('div');
    d.id = 'peaknote-toast';
    d.setAttribute('style', 'position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:320px;background:#141414;color:#f3f2ee;' +
      'font:12.5px/1.5 -apple-system,"Helvetica Neue","Apple SD Gothic Neo","Noto Sans KR",sans-serif;border-radius:3px;padding:10px 14px;' +
      'box-shadow:0 8px 28px rgba(0,0,0,.3);letter-spacing:0' + (onClick ? ';cursor:pointer' : ''));
    var b = document.createElement('b');
    b.textContent = 'PEAK NOTE';
    b.setAttribute('style', 'letter-spacing:.16em;font-size:10.5px;display:block;color:#a09d95;margin-bottom:2px');
    var t = document.createElement('span');
    t.textContent = text;
    d.appendChild(b); d.appendChild(t);
    if (onClick) d.addEventListener('click', function () { d.remove(); onClick(); });
    document.body.appendChild(d);
    setTimeout(function () { if (d.parentNode) d.remove(); }, ms || 4000);
  }

  /* ---------- 무엇을 올릴지 고르기 ---------- */
  function signature(it) {
    var s = it.s;
    return [it.p || 0, it.pt || 0, it.l || 0, it.na ? 1 : 0, it.dest, s ? [s.f, s.fee, s.min, s.no].join('.') : '-', it.ff ? 1 : 0,
      it.rel || '', it.dl ? 1 : 0, it.cp ? JSON.stringify(it.cp) : ''].join('|');
  }
  /* 처음 보는 제품, 값이 바뀐 제품, 올린 지 오래된 제품만 고른다 */
  function pick(items, seen, now) {
    return items.filter(function (it) {
      var old = seen[it.a];
      return !old || old.sig !== signature(it) || now - old.ts >= REFRESH_MS;
    });
  }

  function b64(str) {
    var bytes = new TextEncoder().encode(str), bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fileName(now) {
    return new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') + '-' + Math.random().toString(36).slice(2, 6) + '.json';
  }

  /* ---------- 올리기 ---------- */
  var busy = false;
  function flush(force) {
    var queue = get('queue', {}), ids = Object.keys(queue), now = Date.now();
    if (busy || !ids.length) return;
    if (!token()) { askToken(ids.length); return; }
    if (!force && now < get('blockedUntil', 0)) return;
    var items = ids.slice(0, MAX_ITEMS).map(function (a) { return queue[a]; });
    var payload = { v: VERSION, at: new Date(now).toISOString(), src: 'amazon.co.jp', via: 'userscript', pages: get('pages', []).slice(-40), items: items };
    busy = true;
    GM_xmlhttpRequest({
      method: 'PUT',
      url: 'https://api.github.com/repos/' + OWNER + '/' + NAME + '/contents/inbox/' + fileName(now),
      headers: { 'Authorization': 'Bearer ' + token(), 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
      data: JSON.stringify({ message: 'capture: ' + items.length + '개 (자동 기록)', content: b64(JSON.stringify(payload)) }),
      timeout: 25000,
      onload: function (r) {
        busy = false;
        if (r.status === 200 || r.status === 201) {
          var seen = get('seen', {}), q2 = get('queue', {});
          items.forEach(function (it) { seen[it.a] = { sig: signature(it), ts: now }; if (q2[it.a] && signature(q2[it.a]) === signature(it)) delete q2[it.a]; });
          var keys = Object.keys(seen);
          if (keys.length > 3000) keys.sort(function (a, b) { return seen[a].ts - seen[b].ts; }).slice(0, keys.length - 2500).forEach(function (k) { delete seen[k]; });
          set('seen', seen); set('queue', q2); set('pages', []); set('blockedUntil', 0);
          toast(items.length + '개를 기록했습니다. 1~2분 뒤 수첩에 반영됩니다.');
        } else {
          set('blockedUntil', Date.now() + BACKOFF_MS);
          var why = { 401: '토큰이 맞지 않거나 만료되었습니다.', 403: '토큰에 Contents 쓰기 권한이 없습니다.', 404: '저장소를 찾지 못했습니다. 토큰이 이 저장소를 포함하는지 확인해 주세요.' }[r.status] || ('GitHub 응답 ' + r.status);
          toast('올리지 못했습니다. ' + why + ' (눌러서 토큰 다시 입력)', enterToken, 9000);
        }
      },
      onerror: function () { busy = false; set('blockedUntil', Date.now() + 60e3); toast('GitHub에 연결하지 못했습니다. 다음 화면에서 다시 시도합니다.'); },
      ontimeout: function () { busy = false; set('blockedUntil', Date.now() + 60e3); }
    });
  }

  /* ---------- 토큰 ---------- */
  function enterToken() {
    var t = window.prompt('PEAK NOTE: GitHub Fine-grained 토큰을 붙여 넣어 주세요.\n(' + OWNER + '/' + NAME + ' 저장소의 Contents: Read and write 권한만 있는 토큰)\n토큰은 Tampermonkey 저장 공간에만 두고 api.github.com 말고는 보내지 않습니다.', '');
    if (t === null) return;
    t = String(t).trim();
    if (!t) return;
    try { GM_setValue('token', t); } catch (e) { toast('토큰을 저장하지 못했습니다.'); return; }
    set('blockedUntil', 0);
    toast('토큰을 저장했습니다.');
    setTimeout(function () { flush(true); }, 500);
  }
  function askToken(n) {
    var day = new Date().toISOString().slice(0, 10);
    if (get('askedDay', '') === day) return;   // 하루에 한 번만 묻는다
    set('askedDay', day);
    toast('스노우피크 ' + n + '개를 읽었습니다. 여기를 눌러 GitHub 토큰을 넣으면 자동 기록이 시작됩니다.', enterToken, 12000);
  }

  /* ---------- 화면 읽기 ---------- */
  var timer = null;
  function scan(force) {
    if (!get('enabled', true) && !force) return;
    var page;
    try { page = readPage(); } catch (e) { return; }
    var items = page.res.items.filter(isSnowPeak);
    if (page.res.stat.otherCur && !items.length) {
      if (get('curWarnDay', '') !== new Date().toISOString().slice(0, 10)) { set('curWarnDay', new Date().toISOString().slice(0, 10)); toast('가격이 엔화가 아니어서 기록하지 않았습니다. 아마존 통화 설정을 JPY로 바꿔 주세요.', null, 7000); }
      return;
    }
    if (!items.length) { if (force) toast('이 화면에서 스노우피크 제품을 찾지 못했습니다.'); return; }
    var now = Date.now(), chosen = force ? items : pick(items, get('seen', {}), now);
    if (!chosen.length) return;
    var queue = get('queue', {});
    chosen.forEach(function (it) {
      var old = queue[it.a];
      if (old) ['rel', 'mdl', 'br', 'i', 't'].forEach(function (k) { if (old[k] && !it[k]) it[k] = old[k]; });
      queue[it.a] = it;
    });
    set('queue', queue);
    var pages = get('pages', []);
    pages.push({ kind: page.isDetail ? 'd' : 's', dest: page.ctx.dest, n: items.length, ff: page.ctx.filterFree ? 1 : 0 });
    set('pages', pages.slice(-40));
    schedule(force);
  }
  function schedule(force) {
    clearTimeout(timer);
    timer = setTimeout(function () { flush(force); }, force ? 300 : (TEST ? 150 : FLUSH_MS));
  }

  function start() {
    if (!TEST && location.hostname !== 'www.amazon.co.jp') return;
    try {
      GM_registerMenuCommand('GitHub 토큰 입력', enterToken);
      GM_registerMenuCommand('토큰 지우기', function () { try { GM_setValue('token', ''); } catch (e) { /* 무시 */ } toast('토큰을 지웠습니다.'); });
      GM_registerMenuCommand('자동 기록 켜기/끄기', function () { var on = !get('enabled', true); set('enabled', on); toast(on ? '자동 기록을 켰습니다.' : '자동 기록을 껐습니다.'); });
      GM_registerMenuCommand('지금 이 화면 기록', function () { scan(true); });
      GM_registerMenuCommand('수첩 열기', function () { window.open(APP, '_blank', 'noopener'); });
    } catch (e) { /* 메뉴가 없어도 자동 기록은 된다 */ }
    var settle = TEST ? 50 : SETTLE_MS;
    /* 앞 화면에서 못 올리고 남은 것이 있으면 이번 화면에서 읽은 것과 함께 올린다 */
    setTimeout(function () { scan(false); if (Object.keys(get('queue', {})).length) schedule(false); }, settle);
    /* 화면 전체를 다시 받지 않고 주소만 바뀌는 경우(필터, 쪽 넘김)에도 다시 읽는다 */
    var href = location.href;
    setInterval(function () { if (location.href !== href) { href = location.href; setTimeout(function () { scan(false); }, settle); } }, 2000);
  }

  window.__peaknote_us = { scan: scan, flush: flush, pick: pick, signature: signature };
  start();
})();
