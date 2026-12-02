// ==UserScript==
// @name         PEAK NOTE 자동 기록
// @namespace    https://cscw95.github.io/peak-note/
// @version      1.0.0
// @description  아마존 재팬에서 스노우피크 화면을 볼 때, 화면에 표시된 가격과 포인트와 배송 조건을 PEAK NOTE(GitHub)에 자동으로 기록합니다. 아마존에 따로 요청을 보내지 않습니다.
// @match        https://www.amazon.co.jp/*
// @noframes
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @connect      api.github.com
// @homepageURL  https://cscw95.github.io/peak-note/
// @updateURL    https://cscw95.github.io/peak-note/peaknote.user.js
// @downloadURL  https://cscw95.github.io/peak-note/peaknote.user.js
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

  var OWNER = 'cscw95', NAME = 'peak-note', APP = 'https://cscw95.github.io/peak-note/';
  var VERSION = 1;
  var SETTLE_MS = 2500;            // 화면이 다 그려지기를 기다리는 시간
  var FLUSH_MS = 8000;             // 읽은 뒤 올리기까지 기다리는 시간(쪽을 빨리 넘기면 다음 쪽과 묶인다)
  var REFRESH_MS = 12 * 3600e3;    // 값이 그대로여도 이 시간이 지나면 다시 올려 '마지막 확인'을 갱신한다
  var BACKOFF_MS = 10 * 60e3;      // 올리기가 거절되면 이 시간 동안 다시 시도하지 않는다
  var MAX_ITEMS = 300;
  var TEST = !!window.__PEAKNOTE_TEST;   // 시험 페이지에서만 켜진다

  var RE = {
    korea: /韓国|大韓民国|Korea|대한민국|한국|韩国/i,
    free: /(配送料無料|無料配送|送料無料|通常配送無料|無料でお届け|free\s+(?:delivery|shipping)|무료\s*배송|免费配送|免運)/i,
    noship: /(配送できません|お届けできません|発送できません|cannot be shipped|can(?:'|’)t be shipped|does(?:n't| not) ship|배송할 수 없|배송되지 않|배송 불가|无法配送)/i,
    fee: /(?:配送料|送料|delivery|shipping|배송비|배송료)[^\d￥¥無]{0,14}[￥¥]\s*([\d,]+)|[￥¥]\s*([\d,]+)\s*(?:の配送料|\s*delivery|\s*shipping|\s*배송)/i,
    min: /[￥¥]\s*([\d,]+)\s*(?:以上|or more|이상)|(?:over|orders? (?:of|over))\s*[￥¥]\s*([\d,]+)/i,
    points: /([\d,]+)\s*(?:ポイント|pt|포인트|points?)\s*[\(（]\s*(\d+(?:\.\d+)?)\s*%\s*[\)）]/i,
    pointsBare: /(?:ポイント|포인트|points?)\s*[:：]?\s*([\d,]+)\s*(?:pt|ポイント|포인트)?/i,
    unavailable: /(現在在庫切れ|在庫切れ|現在お取り扱いできません|Currently unavailable|Temporarily out of stock|일시 품절|현재 구매할 수 없|품절)/i,
    deal: /(タイムセール|特選タイムセール|Limited time deal|Lightning Deal|기간 한정 특가|한정 시간 특가|ブラックフライデー|プライムデー|セール特価)/i,
    coupon: /(?:(\d{1,2})\s*%|[￥¥]\s*([\d,]+))\s*(?:OFF|オフ|割引|할인)?\s*(?:クーポン|coupon|쿠폰)/i,
    sponsored: /(スポンサー|Sponsored|스폰서)/i,
    release: /(?:Amazon\.co\.jp\s*での取り扱い開始日|取り扱い開始日|Date First Available|처음 판매된 날짜|판매 시작일|発売日|Release date)[\s:：‎‏]*([^\n]{4,30})/i,
    model: /(?:メーカー型番|製品型番|型番|Item model number|Model Number|모델 번호|모델명)[\s:：‎‏]*([A-Za-z0-9][A-Za-z0-9\-_\/.]{1,29})/i
  };

  function clean(s) {
    return String(s == null ? '' : s).replace(/[‎‏ ]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function num(s) {
    var n = parseInt(String(s).replace(/[^\d]/g, ''), 10);
    return isFinite(n) ? n : null;
  }
  function money(s) {
    s = clean(s).replace(/\s/g, '');
    if (!s) return null;
    var cur = /[￥¥]|円|JPY/.test(s) ? 'JPY' : /₩|KRW|원/.test(s) ? 'KRW' : /\$|USD/.test(s) ? 'USD' : /€|EUR/.test(s) ? 'EUR' : '?';
    var m = s.match(/(\d[\d,]*)(\.\d+)?/);
    if (!m) return null;
    var v = parseFloat(m[1].replace(/,/g, '') + (m[2] || ''));
    return isFinite(v) ? { cur: cur, v: v } : null;
  }
  function txt(el) { return el ? clean(el.innerText || el.textContent) : ''; }
  function q(root, sel) { try { return root.querySelector(sel); } catch (e) { return null; } }
  function qa(root, sel) { try { return Array.prototype.slice.call(root.querySelectorAll(sel)); } catch (e) { return []; } }

  /* 배송 문구에서 필요한 값만 뽑는다. */
  function ship(raw) {
    var s = clean(raw);
    if (!s) return null;
    var o = { f: 0, fee: null, min: null, no: 0, kr: 0, tx: '' }, parts = [], m;
    if ((m = s.match(RE.noship))) { o.no = 1; parts.push(m[0]); }
    if ((m = s.match(RE.min))) { o.min = num(m[1] || m[2]); parts.push(m[0]); s = s.replace(m[0], ' '); }
    if ((m = s.match(RE.free)) && !o.no) { o.f = 1; parts.push(m[0]); }
    if ((m = s.match(RE.fee))) { o.fee = num(m[1] || m[2]); parts.push(m[0]); }
    if (RE.korea.test(s)) o.kr = 1;
    if (!o.f && !o.no && o.fee == null) return null;
    /* 원문을 통째로 보내지 않고, 패턴에 맞은 조각(키워드와 금액)만 이어 붙인다 */
    o.tx = parts.join(' / ').slice(0, 80);
    return o;
  }

  /* 화면 위쪽의 배송지 표시. 원문은 내보내지 않고 나라만 판정한다. */
  function destination() {
    var s = txt(q(document, '#glow-ingress-line2')) + ' ' + txt(q(document, '#glow-ingress-line1')) + ' ' +
      txt(q(document, '#nav-global-location-popover-link'));
    if (!clean(s)) return '?';
    if (RE.korea.test(s)) return 'KR';
    if (/日本|Japan|일본|〒|\d{3}-\d{4}|東京|大阪/.test(s)) return 'JP';
    return 'OTHER';
  }

  /* 검색 결과 왼쪽의 필터 가운데 '무료 배송'이 켜져 있는지 */
  function freeFilterOn() {
    var on = qa(document, '#s-refinements input[type=checkbox]:checked, #s-refinements [aria-current="true"], #s-refinements .a-text-bold');
    for (var i = 0; i < on.length; i++) {
      var li = on[i].closest ? (on[i].closest('li') || on[i]) : on[i];
      if (RE.free.test(txt(li))) return true;
    }
    return false;
  }

  function imageUrl(el) {
    var u = el && (el.getAttribute('src') || '');
    return /^https:\/\/(m\.media-amazon\.com|images-(na|fe|eu)\.ssl-images-amazon\.com)\/images\//.test(u) ? u.slice(0, 200) : '';
  }

  function rating(root) {
    var el = q(root, '[aria-label*="5つ星のうち"], [aria-label*="out of 5"], [aria-label*="5점 만점"], .a-icon-alt');
    var s = el ? (el.getAttribute('aria-label') || txt(el)) : '';
    var m = s.match(/(?:5つ星のうち|5점 만점에)\s*([\d.]+)/) || s.match(/([\d.]+)\s*out of 5/i);
    var v = m ? parseFloat(m[1]) : NaN;
    return v >= 0 && v <= 5 ? v : null;
  }

  function points(s) {
    var m = s.match(RE.points);
    if (m) return { pt: num(m[1]), ptp: parseFloat(m[2]) };
    return null;
  }

  function coupon(s) {
    var m = s.match(RE.coupon);
    if (!m) return null;
    if (m[1]) return { pct: parseInt(m[1], 10) };
    var a = num(m[2]);
    return a ? { amt: a } : null;
  }

  /* ---------- 검색 결과 ---------- */
  function readSearch(ctx) {
    var cards = qa(document, '[data-component-type="s-search-result"][data-asin]');
    if (!cards.length) cards = qa(document, 'div.s-result-item[data-asin]');
    var out = [], stat = { cards: 0, noPrice: 0, otherCur: 0 };
    cards.forEach(function (c) {
      var asin = (c.getAttribute('data-asin') || '').trim();
      if (!/^[A-Z0-9]{10}$/.test(asin)) return;
      stat.cards++;
      var all = txt(c);
      var h2 = q(c, 'h2');
      var title = clean(h2 ? (h2.getAttribute('aria-label') || h2.textContent) : '').replace(/^(スポンサー広告|Sponsored Ad)\s*[-–—:：]\s*/i, '');
      var brandLine = txt(q(c, '.s-title-instructions-style h2.a-size-mini, [data-cy="title-recipe"] .a-size-mini, h2.a-size-mini'));
      if (brandLine && brandLine !== title && title.indexOf(brandLine) < 0) title = brandLine + ' ' + title;
      var pEl = q(c, '.a-price:not(.a-text-price):not([data-a-strike="true"]) .a-offscreen');
      var p = money(pEl ? pEl.textContent : '');
      var lEl = q(c, '.a-price[data-a-strike="true"] .a-offscreen') || q(c, '.a-price.a-text-price .a-offscreen');
      var l = money(lEl ? lEl.textContent : '');
      var it = { a: asin, t: title.slice(0, 200), i: imageUrl(q(c, 'img.s-image')), k: 's', dest: ctx.dest };
      if (RE.unavailable.test(all) && !p) it.na = 1;
      if (!p) { stat.noPrice++; if (!it.na) return; }
      if (p) {
        if (p.cur !== 'JPY') { stat.otherCur++; ctx.cur = p.cur; return; }
        it.p = Math.round(p.v);
        if (l && l.cur === 'JPY' && l.v > p.v) it.l = Math.round(l.v);
      }
      var pt = points(all);
      if (pt) { it.pt = pt.pt; it.ptp = pt.ptp; }
      var sEl = q(c, '[data-cy="delivery-recipe"]') || q(c, '.udm-primary-delivery-message');
      var s = ship(sEl ? txt(sEl) : (all.match(/[^。\n]{0,40}(?:配送|送料|delivery|shipping|배송)[^。\n]{0,40}/i) || [''])[0]);
      if (s) it.s = s;
      if (ctx.filterFree) it.ff = 1;
      if (RE.deal.test(all)) it.dl = 1;
      var cp = coupon(all);
      if (cp) it.cp = cp;
      var r = rating(c);
      if (r != null) it.r = r;
      if (RE.sponsored.test(txt(q(c, '.puis-sponsored-label-text, .s-sponsored-label-text, [aria-label*="スポンサー"]'))) ||
          (c.className || '').indexOf('AdHolder') >= 0) it.sp = 1;
      out.push(it);
    });
    return { items: out, stat: stat };
  }

  /* ---------- 상품 상세 ---------- */
  function yearMonth(s) {
    s = clean(s);
    var m = s.match(/(\d{4})\s*[\/年.\-]\s*(\d{1,2})/);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2);
    var mon = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+\d{1,2},?\s+(\d{4})/) || s.match(/\d{1,2}\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/);
    if (m && mon[m[1].toLowerCase()]) return m[2] + '-' + ('0' + mon[m[1].toLowerCase()]).slice(-2);
    m = s.match(/(\d{4})\s*년\s*(\d{1,2})\s*월/);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2);
    m = s.match(/\b(19|20)\d{2}\b/);
    return m ? m[0] : '';
  }

  function readDetail(ctx) {
    var asinEl = q(document, 'input#ASIN, input[name="ASIN"]');
    var asin = asinEl ? asinEl.value : ((location.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/) || [])[1] || '');
    if (!/^[A-Z0-9]{10}$/.test(asin)) return { items: [], stat: { cards: 0, noPrice: 0, otherCur: 0 } };
    var stat = { cards: 1, noPrice: 0, otherCur: 0 };
    var it = { a: asin, t: txt(q(document, '#productTitle')).slice(0, 200), k: 'd', dest: ctx.dest,
      i: imageUrl(q(document, '#landingImage, #imgTagWrapperId img, #main-image')) };
    var br = txt(q(document, '#bylineInfo')).replace(/^(ブランド|Brand|브랜드)\s*[:：]\s*/i, '').replace(/(のストアを表示|Visit the | Store|스토어 방문하기)/gi, '');
    if (br) it.br = clean(br).slice(0, 60);
    var buy = q(document, '#corePriceDisplay_desktop_feature_div, #corePrice_feature_div, #apex_desktop, #corePrice_desktop');
    var pEl = (buy && (q(buy, '.priceToPay .a-offscreen') || q(buy, '.apexPriceToPay .a-offscreen') ||
      q(buy, '.a-price:not(.a-text-price):not([data-a-strike="true"]) .a-offscreen'))) || q(document, '#priceblock_ourprice, #priceblock_dealprice');
    var p = money(pEl ? pEl.textContent : '');
    if (!p && buy) { var w = q(buy, '.a-price-whole'); if (w) p = money('￥' + w.textContent); }
    var lEl = buy && (q(buy, '.basisPrice .a-offscreen') || q(buy, '.a-price[data-a-strike="true"] .a-offscreen') || q(buy, '.a-text-price .a-offscreen'));
    var l = money(lEl ? lEl.textContent : '');
    var avail = txt(q(document, '#availability, #outOfStock'));
    if (!p) { stat.noPrice++; if (RE.unavailable.test(avail)) it.na = 1; else return { items: [], stat: stat }; }
    if (p) {
      if (p.cur !== 'JPY') { stat.otherCur++; ctx.cur = p.cur; return { items: [], stat: stat }; }
      it.p = Math.round(p.v);
      if (l && l.cur === 'JPY' && l.v > p.v) it.l = Math.round(l.v);
    }
    var core = txt(q(document, '#centerCol')) + ' ' + txt(q(document, '#buybox, #desktop_buybox'));
    var pt = points(core);
    if (pt) { it.pt = pt.pt; it.ptp = pt.ptp; }
    var sTxt = qa(document, '#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE, #deliveryBlockMessage, #amazonGlobal_feature_div, #delivery-block-ags-dcp-container_0, #exports_desktop_qualifiedBuybox_tlc_feature_div')
      .map(txt).join(' ');
    var s = ship(sTxt);
    if (s) it.s = s;
    if (RE.deal.test(txt(q(document, '#dealBadge_feature_div, #dealBadgeSupportingText, .dealBadge')))) it.dl = 1;
    var cp = coupon(txt(q(document, '#promoPriceBlockMessage_feature_div, #vpcButton, .couponLabelText')));
    if (cp) it.cp = cp;
    var r = rating(q(document, '#averageCustomerReviews') || document.createElement('div'));
    if (r != null) it.r = r;
    var det = qa(document, '#detailBullets_feature_div, #productDetails_feature_div, #prodDetails, #productDetails_techSpec_section_1, #productDetails_detailBullets_sections1, #technicalSpecifications_feature_div')
      .map(function (e) { return (e.innerText || e.textContent || '').replace(/[‎‏]/g, ''); }).join('\n');
    var m = det.match(RE.release);
    if (m) { var ym = yearMonth(m[1]); if (ym) it.rel = ym; }
    m = det.match(RE.model);
    if (m) it.mdl = m[1].slice(0, 30);
    return { items: [it], stat: stat };
  }

  var isSnowPeak = function (it) { return /スノーピーク|snow\s*peak|스노우\s*피크/i.test((it.t || '') + ' ' + (it.br || '')); };

  /* 지금 화면이 검색 결과인지 상품 상세인지 보고 읽는다 */
  function readPage() {
    var ctx = { dest: destination(), cur: 'JPY', filterFree: false };
    var isDetail = !!q(document, '#productTitle, #dp');
    if (!isDetail) ctx.filterFree = freeFilterOn();
    var res = isDetail ? readDetail(ctx) : readSearch(ctx);
    return { ctx: ctx, res: res, isDetail: isDetail };
  }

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
