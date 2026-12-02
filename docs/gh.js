/* PEAK NOTE 공용: 저장소 주소 알아내기, 사용자가 넣어 둔 GitHub 토큰으로 파일 올리기.
 * 토큰은 이 브라우저의 localStorage에만 있고, api.github.com 말고는 어디로도 보내지 않는다. */
(function () {
  'use strict';
  var TOKEN_KEY = 'peaknote_token';

  function repo() {
    var h = location.hostname, p = location.pathname.split('/').filter(Boolean);
    if (/\.github\.io$/.test(h) && p.length) return { owner: h.split('.')[0], name: p[0] };
    return window.PEAKNOTE_REPO || null;
  }
  function appBase() { return location.href.replace(/[#?].*$/, '').replace(/[^\/]*$/, ''); }
  function token() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* 무시 */ } }

  function b64(str) {
    var bytes = new TextEncoder().encode(str), bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function unb64(s) {
    var bin = atob(s.replace(/\s/g, '')), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function api(method, path, body) {
    var r = repo(), t = token();
    if (!r) throw new Error('저장소 주소를 알 수 없습니다.');
    if (!t) throw new Error('GitHub 토큰이 없습니다.');
    var res = await fetch('https://api.github.com/repos/' + r.owner + '/' + r.name + path, {
      method: method,
      headers: { 'Authorization': 'Bearer ' + t, 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    });
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) {
      var hint = { 401: '토큰이 맞지 않거나 만료되었습니다.', 403: '토큰에 이 저장소의 Contents 쓰기 권한이 없습니다.', 404: '저장소를 찾지 못했습니다. 토큰이 이 저장소를 포함하는지 확인해 주세요.', 409: '동시에 다른 변경이 있었습니다. 다시 시도해 주세요.', 422: '요청 형식이 맞지 않습니다.' };
      throw new Error(hint[res.status] || ('GitHub가 요청을 거절했습니다(HTTP ' + res.status + ').'));
    }
    return res.status === 204 ? null : res.json();
  }

  /* 저장소의 파일을 새로 쓰거나 덮어쓴다. */
  async function putFile(path, text, message) {
    var cur = await api('GET', '/contents/' + path);
    var body = { message: message, content: b64(text) };
    if (cur && cur.sha) body.sha = cur.sha;
    return api('PUT', '/contents/' + path, body);
  }
  async function getJson(path) {
    var cur = await api('GET', '/contents/' + path);
    if (!cur || !cur.content) return null;
    try { return JSON.parse(unb64(cur.content)); } catch (e) { return null; }
  }
  async function check() {
    var info = await api('GET', '');
    if (!info) throw new Error('저장소를 찾지 못했습니다.');
    if (!(info.permissions && info.permissions.push)) throw new Error('토큰에 쓰기 권한이 없습니다. Contents를 Read and write로 설정해 주세요.');
    return info.full_name;
  }

  window.PN = { repo: repo, appBase: appBase, token: token, setToken: setToken, api: api, putFile: putFile, getJson: getJson, check: check };
})();
