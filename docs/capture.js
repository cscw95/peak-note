/* PEAK NOTE 수집 버튼.
 *
 * 사용자가 자기 브라우저에서 연 아마존 재팬 화면(검색 결과 또는 상품 상세)에 이미 표시된 내용만 읽는다.
 * 이 스크립트는 아마존에 어떤 요청도 보내지 않는다. 읽은 값은 사용자가 '보내기'를 누를 때
 * 새 탭의 주소(#d=...)에 담겨 PEAK NOTE의 ingest.html로 넘어간다.
 *
 * 개인 정보 보호: 배송지 표시(이름, 우편번호가 들어갈 수 있음)는 '한국인지 아닌지'만 판정하고 원문은 보내지 않는다.
 * 배송 문구는 정해 둔 패턴에 맞은 조각(키워드와 금액)만 보낸다.
 */
(function () {
  'use strict';

  var APP = window.__PEAKNOTE_APP ||
    (document.currentScript && document.currentScript.src ? document.currentScript.src.replace(/capture\.js.*$/, '') : '');
  var KEY = 'peaknote_batch';
  var VERSION = 1;

  /* CORE-BEGIN: 화면 읽기. 자동 기록 스크립트(peaknote.user.js)가 이 구간을 그대로 가져다 쓴다 */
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
  /* CORE-END */

  /* ---------- 누적 보관 (아마존 화면의 localStorage, 보내고 나면 비운다) ---------- */
  function load() {
    try {
      var b = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (b && b.v === VERSION && !b.sent && Date.now() - b.ts < 6 * 3600 * 1000) return b;
    } catch (e) { /* 새로 시작 */ }
    return { v: VERSION, ts: Date.now(), items: {}, pages: [] };
  }
  function save(b) { try { localStorage.setItem(KEY, JSON.stringify(b)); } catch (e) { /* 저장 못 해도 이번 화면은 보낼 수 있다 */ } }

  function merge(batch, items) {
    items.forEach(function (it) {
      var old = batch.items[it.a];
      if (old) {
        ['rel', 'mdl', 'br'].forEach(function (k) { if (old[k] && !it[k]) it[k] = old[k]; });
        if (!it.i && old.i) it.i = old.i;
        if (!it.t && old.t) it.t = old.t;
        if (it.k === 's' && old.k === 'd') it.k = 'd';
      }
      batch.items[it.a] = it;
    });
  }

  function b64url(str) {
    var bytes = new TextEncoder().encode(str), bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /* ---------- 안내 패널 ---------- */
  function panel(html) {
    var old = document.getElementById('peaknote-panel');
    if (old) old.remove();
    var d = document.createElement('div');
    d.id = 'peaknote-panel';
    d.setAttribute('style', 'position:fixed;right:16px;bottom:16px;z-index:2147483647;width:330px;max-width:calc(100vw - 32px);' +
      'background:#141414;color:#f3f2ee;font:13px/1.55 -apple-system,"Helvetica Neue","Apple SD Gothic Neo","Noto Sans KR",sans-serif;' +
      'border-radius:4px;box-shadow:0 12px 40px rgba(0,0,0,.35);padding:16px 16px 14px;letter-spacing:0');
    d.innerHTML = html;
    document.body.appendChild(d);
    return d;
  }
  var BTN = 'display:inline-block;border:1px solid #f3f2ee;background:#f3f2ee;color:#141414;font:600 13px/1 inherit;padding:10px 14px;border-radius:2px;cursor:pointer;margin:0 6px 0 0';
  var BTN2 = 'display:inline-block;border:1px solid #5a5852;background:transparent;color:#f3f2ee;font:500 13px/1 inherit;padding:10px 12px;border-radius:2px;cursor:pointer;margin:0 6px 0 0';
  var HEAD = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
    '<b style="letter-spacing:.18em;font-size:12px">PEAK NOTE</b>' +
    '<span id="peaknote-x" style="cursor:pointer;color:#a09d95;font-size:18px;line-height:1" title="닫기">×</span></div>';
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function warn(s) { return '<div style="color:#f0a071;margin:6px 0 0">' + s + '</div>'; }

  function run() {
    var test = !!window.__PEAKNOTE_TEST;
    if (!test && !/(^|\.)amazon\.co\.jp$/.test(location.hostname)) {
      var p0 = panel(HEAD + '<div>아마존 재팬(amazon.co.jp)의 검색 결과나 상품 화면에서 눌러 주세요.</div>');
      q(p0, '#peaknote-x').onclick = function () { p0.remove(); };
      return;
    }
    var page = readPage(), ctx = page.ctx, res = page.res, isDetail = page.isDetail;
    var batch = load();
    merge(batch, res.items);
    batch.pages.push({ kind: isDetail ? 'd' : 's', dest: ctx.dest, n: res.items.length, ff: ctx.filterFree ? 1 : 0 });
    batch.ts = Date.now();
    save(batch);

    var all = Object.keys(batch.items).map(function (k) { return batch.items[k]; });
    var sp = all.filter(isSnowPeak);
    var here = res.items.filter(isSnowPeak).length;
    var freeN = sp.filter(function (it) { return it.dest === 'KR' && ((it.s && it.s.f) || it.ff); }).length;
    var html = HEAD;
    html += '<div>이 화면에서 <b>' + res.items.length + '개</b>를 읽었습니다(스노우피크 ' + here + '개).</div>';
    html += '<div style="color:#b5b2a9">누적 ' + sp.length + '개 · 한국 무료배송 표시 ' + freeN + '개</div>';
    if (ctx.dest !== 'KR') html += warn('배송지가 한국이 아닙니다. 화면 왼쪽 위 배송지를 대한민국으로 바꾸면 한국 무료배송 여부를 읽을 수 있습니다.');
    if (res.stat.otherCur) html += warn('가격이 엔화가 아닙니다(' + esc(ctx.cur) + '). 아마존의 통화 설정을 JPY로 바꾼 뒤 다시 눌러 주세요.');
    if (!res.items.length && !res.stat.otherCur) html += warn('읽을 상품을 찾지 못했습니다. 검색 결과나 상품 상세 화면인지 확인해 주세요.');
    if (!APP) html += warn('보낼 주소를 알 수 없습니다. PEAK NOTE 화면에서 버튼을 다시 설치해 주세요.');
    html += '<div style="margin-top:12px">';
    html += '<span id="peaknote-send" style="' + BTN + '">보내기 (' + sp.length + ')</span>';
    var next = !isDetail && q(document, 'a.s-pagination-next:not(.s-pagination-disabled)');
    if (next) html += '<span id="peaknote-next" style="' + BTN2 + '">다음 쪽</span>';
    html += '<span id="peaknote-clear" style="' + BTN2 + '">비우기</span></div>';
    html += '<div style="color:#8b8880;font-size:11px;margin-top:10px">다음 쪽으로 넘긴 뒤 버튼을 다시 누르면 이어서 담깁니다.</div>';
    var p = panel(html);
    q(p, '#peaknote-x').onclick = function () { p.remove(); };
    q(p, '#peaknote-clear').onclick = function () { try { localStorage.removeItem(KEY); } catch (e) { /* 무시 */ } p.remove(); };
    if (next) q(p, '#peaknote-next').onclick = function () { location.href = next.href; };
    q(p, '#peaknote-send').onclick = function () {
      if (!APP || !sp.length) return;
      var payload = { v: VERSION, at: new Date().toISOString(), src: 'amazon.co.jp', pages: batch.pages.slice(-40), items: sp };
      var url = APP + 'ingest.html#d=' + b64url(JSON.stringify(payload));
      var w = window.open(url, 'peaknote_ingest');
      if (!w) { q(p, '#peaknote-send').textContent = '팝업이 막혔습니다. 허용 후 다시'; return; }
      batch.sent = true;
      save(batch);
      q(p, '#peaknote-send').textContent = '보냈습니다';
    };
    window.__peaknote_last = { ctx: ctx, res: res, batch: batch };
  }

  try { run(); } catch (e) {
    try { panel(HEAD + '<div>읽는 중 오류가 났습니다: ' + esc(e && e.message || e) + '</div>'); } catch (e2) { alert('PEAK NOTE: ' + e); }
  }
})();
