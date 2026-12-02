"""PEAK NOTE 처리기. GitHub Actions에서 한 번 실행된다(표준 라이브러리만 사용).

  python3 tools/process.py            inbox의 수집 묶음을 가격 이력에 합치고 docs/data.json을 만든다
  python3 tools/process.py --remind   위에 더해, 마지막 조사 뒤 며칠이 지났으면 조사 알림을 보낸다
  python3 tools/process.py --test-notify   휴대폰 알림 테스트만 보낸다

하는 일
  1. inbox/*.json(브라우저 버튼이 올린 묶음)을 검증하고 data/store.json의 상품별 가격 이력에 합친다.
  2. 관심 제품(data/watchlist.json)이 관측 최저가에 닿았거나 목표가 이하가 되면 휴대폰 알림을 보낸다.
  3. 엔화 환율(JPY→KRW)을 읽어 data/fx.json에 둔다.
  4. 화면이 읽는 docs/data.json을 만든다.

이 프로그램은 아마존에 접속하지 않는다.
"""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

TITLE = "PEAK NOTE"
UA = "peak-note"
STORE_V = 1
MAX_EVENTS = 300
MAX_CAPTURES = 60
FRESH_HOURS = 48          # 가장 최근 조사에서 이 시간 안에 본 상품을 '현재 목록'으로 친다
NEAR_LOW = 0.03           # 관측 최저가의 3% 안이면 '최저가 근접'
REMIND_DAYS = 3
FX_DAYS = 200

ASIN_RE = re.compile(r"^[A-Z0-9]{10}$")
IMG_RE = re.compile(r"^https://(m\.media-amazon\.com|images-(na|fe|eu)\.ssl-images-amazon\.com)/images/[\w\-./+%,]+$")
REL_RE = re.compile(r"^(19|20)\d{2}(-(0[1-9]|1[0-2]))?$")
MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9\-_/.]{1,29}$")
BRAND_RE = re.compile(r"スノーピーク|snow\s*peak|스노우\s*피크", re.I)
CTRL_RE = re.compile(r"[\x00-\x1f\x7f‎‏‪-‮]")

# 위에서부터 먼저 맞는 분류를 쓴다
CATEGORIES = [
    ("랜턴", r"ランタン|ほおずき|ノクターン|ライト|lantern|ランプ"),
    ("침구", r"シュラフ|寝袋|オフトン|マット|ピロー|ブランケット|sleeping"),
    ("타프", r"タープ|tarp"),
    ("텐트", r"テント|シェルター|ドーム|ランドロック|ヴォールト|リビングシェル|ランドネスト|ランドステーション|トルテュ|tent|shelter|インナールーム|グランドシート"),
    ("테이블", r"テーブル|IGT|アイアングリル|天板|ジカロ|フレーム|table|ラック|シェルフ(?!コンテナ)"),
    ("체어", r"チェア|コット|ベンチ|スツール|chair|cot"),
    ("화로와 버너", r"焚火台|焚き火|ストーブ|バーナー|コンロ|グリル|ギガパワー|stove|burner|炭|ガス|OD缶|トーチ"),
    ("펙과 공구", r"ペグ|ハンマー|ソリッドステーク|ロープ|自在|ポール|ナイフ|斧|鉈"),
    ("쿡웨어와 식기", r"クッカー|マグ|シェラカップ|カップ|カトラリー|ケトル|鍋|フライパン|ボトル|スプーン|フォーク|皿|プレート|ボウル|まな板|包丁|ダッチ|トレック|箸|ジョッキ|タンブラー|酒筒|スキレット|ホットサンド|トラメジーノ|コッヘル|チタン|ステンレス|ドリッパー|ミル|クーラー|ジャグ|お猪口|ぐい呑|スキットル"),
    ("수납", r"ボックス|コンテナ|バッグ|ケース|トート|収納|バックパック|ポーチ|スタッフ"),
    ("의류", r"ジャケット|パンツ|シャツ|キャップ|ハット|フリース|パーカ|ベスト|ソックス|グローブ|サンダル|シューズ"),
]
CATEGORIES = [(name, re.compile(pat, re.I)) for name, pat in CATEGORIES]


def category(title: str) -> str:
    for name, pat in CATEGORIES:
        if pat.search(title):
            return name
    return "기타"


def now_utc() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s) -> datetime | None:
    if not isinstance(s, str):
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).replace(microsecond=0)


def load_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def save_json(path: Path, obj, compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":") if compact else None, indent=None if compact else 1)
    path.write_text(text + "\n", encoding="utf-8")


# ---------------------------------------------------------------- 수집 묶음 검증

def _int(v, lo: int, hi: int) -> int | None:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    v = int(round(v))
    return v if lo <= v <= hi else None


def _text(v, limit: int) -> str:
    if not isinstance(v, str):
        return ""
    return re.sub(r"\s+", " ", CTRL_RE.sub(" ", v)).strip()[:limit]


def clean_item(raw) -> dict | None:
    """브라우저에서 온 상품 한 건을 정해진 꼴로만 받아들인다. 맞지 않으면 None."""
    if not isinstance(raw, dict):
        return None
    asin = raw.get("a")
    if not isinstance(asin, str) or not ASIN_RE.match(asin):
        return None
    it = {"a": asin, "t": _text(raw.get("t"), 200), "br": _text(raw.get("br"), 60)}
    img = raw.get("i")
    it["i"] = img if isinstance(img, str) and len(img) <= 200 and IMG_RE.match(img) else ""
    it["p"] = _int(raw.get("p"), 1, 5_000_000)
    lst = _int(raw.get("l"), 1, 10_000_000)
    it["l"] = lst if lst and it["p"] and lst > it["p"] else None
    it["pt"] = _int(raw.get("pt"), 0, 1_000_000) or 0
    if it["p"] and it["pt"] > it["p"]:
        it["pt"] = 0
    it["na"] = 1 if raw.get("na") else 0
    it["dest"] = raw.get("dest") if raw.get("dest") in ("KR", "JP", "OTHER") else "?"
    it["k"] = "d" if raw.get("k") == "d" else "s"
    it["dl"] = 1 if raw.get("dl") else 0
    it["ff"] = 1 if raw.get("ff") else 0
    r = raw.get("r")
    it["r"] = round(float(r), 1) if isinstance(r, (int, float)) and not isinstance(r, bool) and 0 <= r <= 5 else None
    cp = raw.get("cp") if isinstance(raw.get("cp"), dict) else {}
    pct, amt = _int(cp.get("pct"), 1, 90), _int(cp.get("amt"), 1, 1_000_000)
    it["cp"] = {"pct": pct} if pct else ({"amt": amt} if amt else None)
    s = raw.get("s") if isinstance(raw.get("s"), dict) else None
    it["s"] = None
    if s:
        it["s"] = {"f": 1 if s.get("f") else 0, "fee": _int(s.get("fee"), 0, 1_000_000), "min": _int(s.get("min"), 1, 10_000_000),
                   "no": 1 if s.get("no") else 0, "kr": 1 if s.get("kr") else 0, "tx": _text(s.get("tx"), 80)}
    rel = raw.get("rel")
    it["rel"] = rel if isinstance(rel, str) and REL_RE.match(rel) else ""
    mdl = raw.get("mdl")
    it["mdl"] = mdl if isinstance(mdl, str) and MODEL_RE.match(mdl) else ""
    if not it["p"] and not it["na"]:
        return None
    return it


def read_capture(path: Path, now: datetime) -> tuple[datetime, list[dict], dict]:
    """묶음 파일 하나를 읽는다. (조사 시각, 상품들, 통계)"""
    raw = load_json(path, None)
    stat = {"file": path.name, "got": 0, "kept": 0, "bad": 0, "other_brand": 0}
    if not isinstance(raw, dict) or raw.get("v") != 1 or not isinstance(raw.get("items"), list):
        stat["bad"] = 1
        return now, [], stat
    at = parse_iso(raw.get("at")) or now
    if at > now + timedelta(minutes=10) or at < now - timedelta(days=30):
        at = now
    items, seen = [], set()
    for r in raw["items"][:2000]:
        stat["got"] += 1
        it = clean_item(r)
        if not it:
            stat["bad"] += 1
        elif not BRAND_RE.search(it["t"] + " " + it["br"]):
            stat["other_brand"] += 1
        elif it["a"] not in seen:
            seen.add(it["a"])
            items.append(it)
    stat["kept"] = len(items)
    return at, items, stat


# ---------------------------------------------------------------- 배송 판정

def ship_status(it: dict) -> dict:
    """한국 배송 상태. st: free(무료) cond(금액 조건부 무료) fee(유료) no(배송 불가) unk(알 수 없음)."""
    s, price = it.get("s"), it.get("p") or 0
    if it.get("dest") != "KR":
        return {"st": "unk", "why": "dest"}
    if s and s.get("no"):
        return {"st": "no", "tx": s.get("tx", "")}
    if s and s.get("f"):
        if s.get("min") and price < s["min"]:
            return {"st": "cond", "min": s["min"], "fee": s.get("fee"), "tx": s.get("tx", "")}
        return {"st": "free", "min": s.get("min"), "tx": s.get("tx", "")}
    if s and s.get("fee") is not None:
        return {"st": "fee", "fee": s["fee"], "tx": s.get("tx", "")}
    if it.get("ff"):
        return {"st": "free", "tx": "무료 배송 필터"}
    return {"st": "unk", "why": "none"}


# ---------------------------------------------------------------- 이력 합치기

def merge_capture(store: dict, at: datetime, items: list[dict]) -> list[dict]:
    """상품들을 이력에 합치고, 가격이 움직인 사건 목록을 돌려준다.

    이력 한 칸은 [처음 본 시각, 마지막으로 본 시각, 가격, 포인트, 참고가]이고 값이 같으면 칸을 늘리지 않고 마지막 시각만 민다.
    """
    products, events, ts = store.setdefault("products", {}), [], iso(at)
    for it in items:
        p = products.get(it["a"])
        if p is None:
            p = products[it["a"]] = {"t": "", "i": "", "first": ts, "h": []}
        if it["t"]:
            p["t"] = it["t"]
        if it["i"]:
            p["i"] = it["i"]
        for k in ("rel", "mdl", "br"):
            if it.get(k):
                p[k] = it[k]
        p["last"] = max(ts, p.get("last", ts))
        p["dest"], p["dl"], p["cp"], p["na"] = it["dest"], it["dl"], it["cp"], it["na"]
        if it["r"] is not None:
            p["r"] = it["r"]
        if it["dest"] == "KR" or "ship" not in p:
            p["ship"] = ship_status(it)
        if not it["p"]:
            continue
        h = p["h"]
        prev_min = min((x[2] for x in h), default=None)
        prev_last = h[-1][2] if h else None
        if h and ts < h[-1][1]:
            continue  # 이미 더 나중 조사가 들어와 있다
        if h and h[-1][2:] == [it["p"], it["pt"], it["l"]]:
            h[-1][1] = ts
        else:
            h.append([ts, ts, it["p"], it["pt"], it["l"]])
        if prev_last is None:
            events.append({"t": ts, "a": it["a"], "type": "new", "to": it["p"]})
        elif it["p"] != prev_last:
            kind = "low" if it["p"] < prev_min else ("backlow" if it["p"] == prev_min else ("drop" if it["p"] < prev_last else "rise"))
            events.append({"t": ts, "a": it["a"], "type": kind, "from": prev_last, "to": it["p"], "min": prev_min})
    return events


def metrics(p: dict) -> dict:
    """가격 이력에서 비교 지표를 낸다."""
    h = p.get("h") or []
    if not h:
        return {}
    prices = [x[2] for x in h]
    cur, lo, hi = prices[-1], min(prices), max(prices)
    prev = next((x for x in reversed(prices[:-1]) if x != cur), None)
    lo_at = next(x[0] for x in h if x[2] == lo)
    hi_at = next(x[0] for x in h if x[2] == hi)
    if len(set(prices)) < 2:
        vd = "new"
    elif cur <= lo:
        vd = "low"
    elif cur <= lo * (1 + NEAR_LOW):
        vd = "near"
    elif cur >= hi:
        vd = "high"
    else:
        vd = "mid"
    return {"p": cur, "pt": h[-1][3] or 0, "l": h[-1][4], "prev": prev, "min": lo, "max": hi, "minAt": lo_at, "maxAt": hi_at,
            "avg": round(sum(prices) / len(prices)), "runs": len(h), "pos": round((cur - lo) / (hi - lo), 3) if hi > lo else None, "vd": vd}


# ---------------------------------------------------------------- 환율

def http_get(url: str, timeout: int = 20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return json.loads(res.read())


def fetch_fx(today: date, get=http_get) -> dict | None:
    """JPY→KRW 환율의 최근 흐름. 유럽중앙은행 고시 기준(Frankfurter), 실패하면 다른 무료 고시(open.er-api.com)의 오늘 값만."""
    start = (today - timedelta(days=FX_DAYS)).isoformat()
    try:
        data = get(f"https://api.frankfurter.dev/v1/{start}..?base=JPY&symbols=KRW")
        series = sorted((d, round(float(v["KRW"]), 4)) for d, v in data["rates"].items() if "KRW" in v)
        if series:
            return {"src": "frankfurter.dev (ECB)", "date": series[-1][0], "rate": series[-1][1], "series": [list(x) for x in series]}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f"환율(Frankfurter) 읽기 실패: {type(exc).__name__}")
    try:
        data = get("https://open.er-api.com/v6/latest/JPY")
        return {"src": "open.er-api.com", "date": today.isoformat(), "rate": round(float(data["rates"]["KRW"]), 4), "series": []}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print(f"환율(er-api) 읽기 실패: {type(exc).__name__}")
    return None


def update_fx(root: Path, today: date, get=http_get) -> dict:
    old = load_json(root / "data/fx.json", {})
    new = fetch_fx(today, get)
    if not new:
        return old
    if not new["series"] and old.get("series"):  # 대체 경로는 오늘 값만 주므로 기존 흐름에 덧붙인다
        series = [x for x in old["series"] if x[0] != new["date"]] + [[new["date"], new["rate"]]]
        new["series"] = series[-FX_DAYS:]
    same = all(old.get(k) == new.get(k) for k in ("date", "rate", "series"))
    if same:
        return old  # 고시 값이 그대로면 파일을 건드리지 않는다(20분마다 돌아도 기록이 늘지 않게)
    new["fetched"] = iso(now_utc())
    save_json(root / "data/fx.json", new, compact=True)
    return new


# ---------------------------------------------------------------- 알림

def http_post(url: str, body: bytes, headers: dict) -> None:
    req = urllib.request.Request(url, data=body, headers={"User-Agent": UA, **headers})
    with urllib.request.urlopen(req, timeout=20) as res:
        res.read()


def channels(env) -> list[str]:
    out = []
    if env.get("NTFY_TOPIC"):
        out.append("ntfy")
    if env.get("TELEGRAM_TOKEN") and env.get("TELEGRAM_CHAT_ID"):
        out.append("telegram")
    return out


def dashboard_url(env) -> str | None:
    owner, _, name = (env.get("GITHUB_REPOSITORY") or "").partition("/")
    return f"https://{owner.lower()}.github.io/{name}/" if owner and name else None


def notify(title: str, lines: list[str], click: str, env, post=http_post) -> list[str]:
    """설정된 경로로 알림을 보낸다. 실패한 경로의 이름과 이유를 돌려준다(주소와 토큰은 담지 않는다)."""
    text = "\n".join(lines)
    board = dashboard_url(env)
    failed = []
    if env.get("NTFY_TOPIC"):
        msg = {"topic": env["NTFY_TOPIC"], "title": title, "message": text, "click": click, "tags": ["mountain_snow"]}
        if board:
            msg["icon"] = board + "icon-192.png"
            msg["actions"] = [{"action": "view", "label": "PEAK NOTE", "url": board}]
        try:
            post((env.get("NTFY_SERVER") or "https://ntfy.sh").rstrip("/"),
                 json.dumps(msg).encode(), {"Content-Type": "application/json"})
        except (OSError, ValueError) as exc:
            failed.append(f"ntfy: {type(exc).__name__}")
    if env.get("TELEGRAM_TOKEN") and env.get("TELEGRAM_CHAT_ID"):
        body = f"{title}\n{text}\n열기: {click}" + (f"\nPEAK NOTE: {board}" if board and board != click else "")
        form = {"chat_id": env["TELEGRAM_CHAT_ID"], "text": body, "disable_web_page_preview": "true"}
        try:
            post(f"https://api.telegram.org/bot{env['TELEGRAM_TOKEN']}/sendMessage",
                 urllib.parse.urlencode(form).encode(), {"Content-Type": "application/x-www-form-urlencoded"})
        except (OSError, ValueError) as exc:
            failed.append(f"telegram: {type(exc).__name__}")
    return failed


def won(yen: int, rate: float | None) -> str:
    return f" (약 {round(yen * rate / 100) * 100:,}원)" if rate else ""


def short(title: str, n: int = 34) -> str:
    title = re.sub(r"^\s*スノーピーク\s*[\(（]\s*snow\s*peak\s*[\)）]\s*", "", title, flags=re.I)
    return title if len(title) <= n else title[: n - 1] + "…"


def watch_alerts(store: dict, watch: dict, events: list[dict], rate: float | None) -> list[tuple[str, list[str]]]:
    """관심 제품 가운데 알릴 것. (ASIN, 문구 줄들)"""
    out = []
    for ev in events:
        w = watch.get(ev["a"])
        if w is None or ev["type"] == "new":
            continue
        p = store["products"][ev["a"]]
        target = w.get("target") if isinstance(w, dict) else None
        head = None
        if ev["type"] == "low":
            head = f"최저가 갱신: 지금까지 본 최저 ¥{ev['min']:,} → ¥{ev['to']:,}"
        elif ev["type"] == "backlow":
            head = f"최저가 도달: ¥{ev['from']:,} → ¥{ev['to']:,} (관측 최저가와 같음)"
        elif target and ev["to"] <= target < ev["from"]:
            head = f"목표가 도달: ¥{ev['from']:,} → ¥{ev['to']:,} (목표 ¥{target:,})"
        if not head:
            continue
        m = metrics(p)
        extra = [f"¥{m['p']:,}{won(m['p'], rate)}"]
        if m["pt"]:
            extra.append(f"포인트 {m['pt']:,}")
        if m["l"]:
            extra.append(f"참고가 대비 -{round((1 - m['p'] / m['l']) * 100)}%")
        st = (p.get("ship") or {}).get("st")
        if st in ("free", "cond", "fee", "no"):
            extra.append({"free": "한국 무료배송", "cond": "한국 조건부 무료배송", "fee": "한국 배송비 있음", "no": "한국 배송 불가"}[st])
        out.append((ev["a"], [short(p["t"]), head, ", ".join(extra)]))
    return out


# ---------------------------------------------------------------- 화면용 데이터

def build_view(store: dict, watch: dict, fx: dict, now: datetime) -> dict:
    products = store.get("products", {})
    last_cap = store.get("lastCapture")
    fresh_from = iso(parse_iso(last_cap) - timedelta(hours=FRESH_HOURS)) if last_cap and parse_iso(last_cap) else None
    rows = []
    for asin, p in products.items():
        m = metrics(p)
        if not m:
            continue
        disc = round((1 - m["p"] / m["l"]) * 100, 1) if m["l"] else 0
        ptp = round(m["pt"] / m["p"] * 100, 1) if m["pt"] else 0
        base = m["l"] or m["p"]
        eff = round((1 - (m["p"] - m["pt"]) / base) * 100, 1)
        row = {"a": asin, "t": p.get("t", ""), "i": p.get("i", ""), "cat": category(p.get("t", "")), "rel": p.get("rel", ""),
               "mdl": p.get("mdl", ""), "disc": disc, "ptp": ptp, "eff": eff, "ship": p.get("ship") or {"st": "unk"},
               "dest": p.get("dest", "?"), "dl": p.get("dl", 0), "cp": p.get("cp"), "r": p.get("r"), "na": p.get("na", 0),
               "first": p.get("first"), "last": p.get("last"), "fresh": bool(fresh_from and p.get("last", "") >= fresh_from),
               "h": p["h"], **m}
        rows.append(row)
    rows.sort(key=lambda r: (-r["eff"], r["a"]))
    w = {a: ({"target": v.get("target")} if isinstance(v, dict) else {}) for a, v in watch.items() if ASIN_RE.match(a)}
    return {"v": 1, "built": iso(now), "lastCapture": last_cap, "captures": store.get("captures", [])[-12:],
            "fx": fx or {}, "watch": w, "products": rows, "events": store.get("events", [])[-80:],
            "remindDays": REMIND_DAYS}


# ---------------------------------------------------------------- 실행

def load_watch(root: Path) -> dict:
    raw = load_json(root / "data/watchlist.json", {})
    items = raw.get("items") if isinstance(raw, dict) else None
    if not isinstance(items, dict):
        return {}
    out = {}
    for a, v in items.items():
        if isinstance(a, str) and ASIN_RE.match(a):
            t = _int(v.get("target"), 1, 5_000_000) if isinstance(v, dict) else None
            out[a] = {"target": t}
    return out


def run(root: Path, env=os.environ, now: datetime | None = None, remind: bool = False, post=http_post, get=http_get,
        with_fx: bool = True) -> int:
    now = now or now_utc()
    store = load_json(root / "data/store.json", {"v": STORE_V, "products": {}, "captures": [], "events": [], "state": {}})
    store.setdefault("state", {})
    before = json.dumps(store, sort_keys=True, ensure_ascii=False)
    watch = load_watch(root)
    fx = update_fx(root, now.date(), get) if with_fx else load_json(root / "data/fx.json", {})
    rate = fx.get("rate")

    inbox = sorted((root / "inbox").glob("*.json"))
    captures = sorted((read_capture(f, now) for f in inbox), key=lambda c: c[0])
    all_events = []
    for at, items, stat in captures:
        events = merge_capture(store, at, items)
        all_events += events
        print(f"묶음 {stat['file']}: 받은 {stat['got']}건, 반영 {stat['kept']}건, 형식 불일치 {stat['bad']}건, 다른 브랜드 {stat['other_brand']}건")
        if items:
            store["captures"] = (store.get("captures", []) + [{
                "at": iso(at), "n": len(items), "new": sum(e["type"] == "new" for e in events),
                "moved": sum(e["type"] != "new" for e in events),
                "kr": sum(1 for i in items if i["dest"] == "KR")}])[-MAX_CAPTURES:]
            store["lastCapture"] = max(iso(at), store.get("lastCapture") or "")
    store["events"] = (store.get("events", []) + [e for e in all_events if e["type"] != "new"])[-MAX_EVENTS:]

    board = dashboard_url(env) or "https://www.amazon.co.jp/"
    sent = []
    alerts = watch_alerts(store, watch, all_events, rate)
    if alerts and channels(env):
        lines = [ln for _, block in alerts[:5] for ln in block]
        if len(alerts) > 5:
            lines.append(f"외 {len(alerts) - 5}건")
        click = f"https://www.amazon.co.jp/dp/{alerts[0][0]}" if len(alerts) == 1 else board
        failed = notify(f"{TITLE} 관심 제품 가격", lines, click, env, post)
        sent = [c for c in channels(env) if not any(f.startswith(c) for f in failed)]
        print(f"알림 {len(alerts)}건 전송: {', '.join(sent) or '실패'}" + (f" (실패: {', '.join(failed)})" if failed else ""))
    elif alerts:
        print(f"알릴 것 {len(alerts)}건이 있지만 휴대폰 알림이 설정되어 있지 않습니다.")

    last = parse_iso(store.get("lastCapture"))
    if remind and last and channels(env) and now - last >= timedelta(days=REMIND_DAYS) and store["state"].get("reminded") != store["lastCapture"]:
        days = (now - last).days
        failed = notify(f"{TITLE} 가격 조사", [f"마지막 조사 뒤 {days}일이 지났습니다.", "아마존 재팬에서 수집 버튼을 눌러 가격을 갱신해 주세요."], board, env, post)
        if not failed or len(failed) < len(channels(env)):
            store["state"]["reminded"] = store["lastCapture"]
        print("조사 알림을 보냈습니다." if not failed else f"조사 알림 일부 실패: {', '.join(failed)}")

    store["state"]["channels"] = channels(env)
    if json.dumps(store, sort_keys=True, ensure_ascii=False) != before or not (root / "data/store.json").exists():
        save_json(root / "data/store.json", store, compact=True)
    view = build_view(store, watch, fx, now)
    view["channels"] = channels(env)
    old_view = load_json(root / "docs/data.json", None)
    strip = lambda v: {k: x for k, x in v.items() if k != "built"} if isinstance(v, dict) else None  # noqa: E731
    if strip(old_view) != strip(json.loads(json.dumps(view))):
        save_json(root / "docs/data.json", view, compact=True)  # 내용이 그대로면 생성 시각만 바꾸려고 다시 쓰지 않는다
    else:
        print("바뀐 내용이 없어 화면 데이터를 그대로 둡니다.")
    for f in inbox:
        f.unlink()
    print(f"상품 {len(view['products'])}개, 이번 가격 변동 {sum(e['type'] != 'new' for e in all_events)}건, 환율 100엔 = {rate * 100:.2f}원" if rate
          else f"상품 {len(view['products'])}개, 환율 없음")
    return 0


def test_notify(env=os.environ, post=http_post) -> int:
    if not channels(env):
        print("휴대폰 알림이 설정되어 있지 않습니다. 저장소 Secrets에 NTFY_TOPIC 또는 TELEGRAM_TOKEN과 TELEGRAM_CHAT_ID를 넣어 주세요.")
        return 1
    board = dashboard_url(env) or "https://www.amazon.co.jp/"
    failed = notify(f"{TITLE} 알림 테스트", ["알림 테스트입니다. 관심 제품이 최저가에 닿으면 이렇게 알립니다."], board, env, post)
    print("전송 완료" if not failed else f"실패: {', '.join(failed)}")
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    root = Path(argv[argv.index("--root") + 1]) if "--root" in argv else Path(__file__).resolve().parent.parent
    if "--test-notify" in argv:
        return test_notify()
    return run(root, remind="--remind" in argv, with_fx="--no-fx" not in argv)


if __name__ == "__main__":
    sys.exit(main())
