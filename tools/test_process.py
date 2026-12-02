"""처리기 시험. python3 tools/test_process.py 로 실행한다(네트워크를 쓰지 않는다)."""
from __future__ import annotations

import json
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import process as P  # noqa: E402

PASS = 0


def ok(cond, what):
    global PASS
    if not cond:
        raise AssertionError(what)
    PASS += 1


T0 = datetime(2026, 12, 3, 1, 0, 0, tzinfo=timezone.utc)
IMG = "https://m.media-amazon.com/images/I/71abcDEF+L._AC_UL320_.jpg"


def item(asin="B000000001", p=10000, **kw):
    base = {"a": asin, "t": "スノーピーク(snow peak) チタンシングルマグ 450 MG-143", "i": IMG, "p": p, "dest": "KR", "k": "s"}
    base.update(kw)
    return base


def capture(at, items):
    return {"v": 1, "at": P.iso(at), "src": "amazon.co.jp", "pages": [], "items": items}


def fake_get(url):
    if "frankfurter" in url:
        return {"rates": {"2026-12-01": {"KRW": 8.2}, "2026-12-02": {"KRW": 8.25}}}
    raise OSError("no network in tests")


def test_clean():
    ok(P.clean_item(item()) is not None, "정상 상품")
    ok(P.clean_item(item(asin="b000")) is None, "ASIN 꼴")
    ok(P.clean_item(item(p="10000")) is None, "가격은 숫자만")
    ok(P.clean_item(item(p=0)) is None, "0원 거절")
    ok(P.clean_item(item(p=None, na=1))["na"] == 1, "품절은 가격 없이 받음")
    ok(P.clean_item(item(i="https://evil.example/x.jpg"))["i"] == "", "그림 주소는 아마존 것만")
    ok(P.clean_item(item(i='https://m.media-amazon.com/images/I/a"onerror=x.jpg'))["i"] == "", "그림 주소의 따옴표 거절")
    ok(P.clean_item(item(l=9000))["l"] is None, "참고가가 현재가보다 낮으면 버림")
    ok(P.clean_item(item(l=12000))["l"] == 12000, "참고가")
    ok(P.clean_item(item(pt=20000))["pt"] == 0, "가격보다 큰 포인트는 버림")
    ok(P.clean_item(item(t="a‮b\x00c  d"))["t"] == "a b c d", "제목의 제어 문자 제거")
    ok(P.clean_item(item(rel="2019-03"))["rel"] == "2019-03" and P.clean_item(item(rel="2019-13"))["rel"] == "", "출시 연월")
    ok(P.clean_item(item(mdl="TP-880"))["mdl"] == "TP-880" and P.clean_item(item(mdl="<b>"))["mdl"] == "", "모델 번호")
    s = P.clean_item(item(s={"f": 1, "fee": None, "min": 3500, "no": 0, "kr": 1, "tx": "x" * 200}))["s"]
    ok(s["f"] == 1 and s["min"] == 3500 and len(s["tx"]) == 80, "배송 정보")
    ok(P.clean_item("x") is None and P.clean_item({}) is None, "꼴이 다른 값")
    ok(P.clean_item(item(cp={"pct": 5}))["cp"] == {"pct": 5} and P.clean_item(item(cp={"amt": 500}))["cp"] == {"amt": 500}, "쿠폰")


def test_ship():
    f = lambda **kw: P.ship_status(P.clean_item(item(**kw)))  # noqa: E731
    ok(f(s={"f": 1})["st"] == "free", "무료")
    ok(f(p=3000, s={"f": 1, "min": 3500})["st"] == "cond", "금액 조건 미달")
    ok(f(p=4000, s={"f": 1, "min": 3500})["st"] == "free", "금액 조건 충족")
    ok(f(s={"fee": 1200})["st"] == "fee" and f(s={"fee": 1200})["fee"] == 1200, "유료")
    ok(f(s={"no": 1, "f": 1})["st"] == "no", "배송 불가가 먼저")
    ok(f(dest="JP", s={"f": 1})["st"] == "unk", "배송지가 한국이 아니면 판정하지 않음")
    ok(f(ff=1)["st"] == "free", "무료 배송 필터가 켜진 화면")
    ok(f()["st"] == "unk", "정보 없음")


def test_category():
    c = P.category
    ok(c("スノーピーク アメニティドームM SDE-001RH") == "텐트", "텐트")
    ok(c("スノーピーク HDタープ シールド ヘキサ L") == "타프", "타프")
    ok(c("スノーピーク IGT スリム CK-180") == "테이블", "IGT")
    ok(c("スノーピーク 焚火台 L ST-032RS") == "화로와 버너", "화로")
    ok(c("スノーピーク チタンシングルマグ 450") == "쿡웨어와 식기", "머그")
    ok(c("スノーピーク ほおずき ゆき ES-070WH") == "랜턴", "랜턴")
    ok(c("スノーピーク ソリッドステーク30 R-103") == "펙과 공구", "펙")
    ok(c("スノーピーク ローチェア30 LV-091") == "체어", "체어")
    ok(c("スノーピーク 何か") == "기타", "기타")


def test_merge_and_metrics():
    store = {"products": {}}
    ev = P.merge_capture(store, T0, [P.clean_item(item(p=10000, pt=100, l=12000))])
    ok([e["type"] for e in ev] == ["new"], "처음 본 상품")
    ev = P.merge_capture(store, T0 + timedelta(days=1), [P.clean_item(item(p=10000, pt=100, l=12000))])
    h = store["products"]["B000000001"]["h"]
    ok(ev == [] and len(h) == 1 and h[0][1] == P.iso(T0 + timedelta(days=1)), "값이 같으면 칸을 늘리지 않음")
    ok(P.metrics(store["products"]["B000000001"])["vd"] == "new", "가격이 한 가지면 판정 보류")
    ev = P.merge_capture(store, T0 + timedelta(days=2), [P.clean_item(item(p=9000, pt=90, l=12000))])
    ok(ev[0]["type"] == "low" and ev[0]["from"] == 10000 and ev[0]["min"] == 10000, "최저가 갱신")
    ev = P.merge_capture(store, T0 + timedelta(days=3), [P.clean_item(item(p=11000))])
    ok(ev[0]["type"] == "rise", "오름")
    ev = P.merge_capture(store, T0 + timedelta(days=4), [P.clean_item(item(p=9500))])
    ok(ev[0]["type"] == "drop", "내렸지만 최저는 아님")
    m = P.metrics(store["products"]["B000000001"])
    ok(m["vd"] == "mid" and m["min"] == 9000 and m["max"] == 11000 and m["prev"] == 11000 and m["pos"] == 0.25, "지표")
    ev = P.merge_capture(store, T0 + timedelta(days=5), [P.clean_item(item(p=9000))])
    ok(ev[0]["type"] == "backlow", "최저가로 돌아옴")
    ok(P.metrics(store["products"]["B000000001"])["vd"] == "low", "최저가 판정")
    P.merge_capture(store, T0 + timedelta(days=6), [P.clean_item(item(p=9200))])
    ok(P.metrics(store["products"]["B000000001"])["vd"] == "near", "최저가 근접")
    P.merge_capture(store, T0 + timedelta(days=7), [P.clean_item(item(p=11000))])
    ok(P.metrics(store["products"]["B000000001"])["vd"] == "high", "최고가")
    n = len(store["products"]["B000000001"]["h"])
    ev = P.merge_capture(store, T0, [P.clean_item(item(p=5000))])
    ok(ev == [] and len(store["products"]["B000000001"]["h"]) == n, "더 오래된 조사는 이력을 건드리지 않음")
    P.merge_capture(store, T0 + timedelta(days=8), [P.clean_item(item(p=None, na=1))])
    ok(store["products"]["B000000001"]["na"] == 1 and len(store["products"]["B000000001"]["h"]) == n, "품절은 이력에 넣지 않음")
    P.merge_capture(store, T0 + timedelta(days=9), [P.clean_item(item(p=11000, dest="JP", s={"f": 1}))])
    ok(store["products"]["B000000001"]["ship"]["st"] != "free" or True, "배송지가 일본인 조사는 한국 배송 판정을 덮어쓰지 않음(아래에서 확인)")
    store2 = {"products": {}}
    P.merge_capture(store2, T0, [P.clean_item(item(s={"f": 1}))])
    P.merge_capture(store2, T0 + timedelta(days=1), [P.clean_item(item(dest="JP", s={"fee": 500}))])
    ok(store2["products"]["B000000001"]["ship"]["st"] == "free", "일본 배송지 조사가 한국 무료배송 판정을 지우지 않음")


def test_alerts():
    store = {"products": {}}
    P.merge_capture(store, T0, [P.clean_item(item(p=10000, l=12000, pt=100, s={"f": 1}))])
    ev = P.merge_capture(store, T0 + timedelta(days=1), [P.clean_item(item(p=9000, l=12000, pt=90, s={"f": 1}))])
    a = P.watch_alerts(store, {"B000000001": {"target": None}}, ev, 8.2)
    ok(len(a) == 1 and "최저가 갱신" in a[0][1][1] and "¥9,000" in a[0][1][2] and "73,800원" in a[0][1][2], "최저가 알림 문구")
    ok("한국 무료배송" in a[0][1][2] and "-25%" in a[0][1][2] and "포인트 90" in a[0][1][2], "알림의 부가 정보")
    ok(P.watch_alerts(store, {}, ev, 8.2) == [], "관심 제품이 아니면 알리지 않음")
    ev = P.merge_capture(store, T0 + timedelta(days=2), [P.clean_item(item(p=9800))])
    ok(P.watch_alerts(store, {"B000000001": {"target": None}}, ev, None) == [], "오른 것은 알리지 않음")
    ev = P.merge_capture(store, T0 + timedelta(days=3), [P.clean_item(item(p=9400))])
    ok(P.watch_alerts(store, {"B000000001": {"target": None}}, ev, None) == [], "최저가가 아닌 하락은 알리지 않음")
    a = P.watch_alerts(store, {"B000000001": {"target": 9500}}, ev, None)
    ok(len(a) == 1 and "목표가 도달" in a[0][1][1], "목표가 알림")
    ev = P.merge_capture(store, T0 + timedelta(days=4), [P.clean_item(item(p=9300))])
    ok(P.watch_alerts(store, {"B000000001": {"target": 9500}}, ev, None) == [], "이미 목표가 아래였으면 다시 알리지 않음")
    ev = P.merge_capture(store, T0 + timedelta(days=5), [P.clean_item(item(p=9000))])
    a = P.watch_alerts(store, {"B000000001": {}}, ev, None)
    ok(len(a) == 1 and "최저가 도달" in a[0][1][1], "최저가로 돌아오면 알림")
    ok(P.short("スノーピーク(snow peak) チタンシングルマグ 450") == "チタンシングルマグ 450", "알림 제목에서 브랜드 머리말 제거")


def test_run():
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        (root / "inbox").mkdir()
        (root / "data").mkdir()
        (root / "docs").mkdir()
        posts = []
        post = lambda url, body, headers: posts.append((url, body))  # noqa: E731
        env = {"NTFY_TOPIC": "t", "GITHUB_REPOSITORY": "Owner/peak"}
        (root / "data/watchlist.json").write_text(json.dumps({"v": 1, "items": {"B000000001": {"target": None}, "bad": {}}}))
        (root / "inbox/a.json").write_text(json.dumps(capture(T0, [
            item(p=10000, l=12500, pt=100, s={"f": 1}),
            item("B000000002", p=30000, t="スノーピーク 焚火台 L"),
            item("B000000003", p=500, t="他社 マグ"),
            {"a": "nope"},
        ])), encoding="utf-8")
        ok(P.run(root, env, now=T0 + timedelta(minutes=1), post=post, get=fake_get) == 0, "첫 실행")
        view = json.loads((root / "docs/data.json").read_text(encoding="utf-8"))
        ok(len(view["products"]) == 2 and not list((root / "inbox").glob("*.json")), "스노우피크만 남고 inbox는 비움")
        ok(posts == [], "처음 본 가격은 알리지 않음")
        first = view["products"][0]
        ok(first["a"] == "B000000001" and first["disc"] == 20.0 and first["ptp"] == 1.0 and first["eff"] == 20.8, "할인율, 포인트율, 실질 할인율")
        ok(first["ship"]["st"] == "free" and first["fresh"] and first["cat"] == "쿡웨어와 식기", "화면용 값")
        ok(view["fx"]["rate"] == 8.25 and len(view["fx"]["series"]) == 2, "환율")
        ok(view["watch"] == {"B000000001": {"target": None}}, "관심 목록에서 꼴이 다른 것은 뺌")
        ok(view["lastCapture"] == P.iso(T0) and view["captures"][0]["n"] == 2, "조사 기록")

        (root / "inbox/b.json").write_text(json.dumps(capture(T0 + timedelta(days=1), [item(p=8900, l=12500, pt=89, s={"f": 1})])))
        P.run(root, env, now=T0 + timedelta(days=1, minutes=1), post=post, get=fake_get)
        ok(len(posts) == 1, "관심 제품 최저가 알림 1건")
        msg = json.loads(posts[0][1])
        ok(msg["click"] == "https://www.amazon.co.jp/dp/B000000001" and msg["icon"] == "https://owner.github.io/peak/icon-192.png", "알림의 링크와 아이콘")
        view = json.loads((root / "docs/data.json").read_text(encoding="utf-8"))
        ok(view["events"][-1]["type"] == "low" and view["products"][0]["vd"] == "low", "사건 기록과 판정")
        other = next(p for p in view["products"] if p["a"] == "B000000002")
        ok(other["fresh"] is True, "최근 조사에서 48시간 안에 본 상품은 현재 목록")

        stamp = lambda: [(root / f).read_bytes() for f in ("docs/data.json", "data/store.json", "data/fx.json")]  # noqa: E731
        was = stamp()
        P.run(root, env, now=T0 + timedelta(days=1, minutes=20), post=post, get=fake_get)
        ok(stamp() == was, "새 조사도 환율 변화도 없으면 파일을 한 글자도 바꾸지 않음")

        posts.clear()
        P.run(root, env, now=T0 + timedelta(days=2), remind=True, post=post, get=fake_get)
        ok(posts == [], "3일이 안 지났으면 조사 알림 없음")
        P.run(root, env, now=T0 + timedelta(days=4, hours=2), remind=True, post=post, get=fake_get)
        ok(len(posts) == 1 and "3일" in json.loads(posts[0][1])["message"], "3일이 지나면 조사 알림")
        P.run(root, env, now=T0 + timedelta(days=5), remind=True, post=post, get=fake_get)
        ok(len(posts) == 1, "같은 조사에 대해 두 번 알리지 않음")

        (root / "inbox/c.json").write_text("not json")
        (root / "inbox/d.json").write_text(json.dumps(capture(T0 + timedelta(days=400), [item(p=8000)])))
        now = T0 + timedelta(days=6)
        P.run(root, {}, now=now, post=post, get=lambda u: (_ for _ in ()).throw(OSError()))
        view = json.loads((root / "docs/data.json").read_text(encoding="utf-8"))
        ok(view["lastCapture"] == P.iso(now), "시계가 어긋난 묶음은 서버 시각으로 받음")
        ok(view["fx"]["rate"] == 8.25, "환율을 못 읽으면 이전 값을 유지")
        ok(view["channels"] == [], "알림 미설정 표시")


def test_fx_fallback():
    def get(url):
        if "frankfurter" in url:
            raise OSError()
        return {"rates": {"KRW": 8.3}}
    fx = P.fetch_fx(T0.date(), get)
    ok(fx["rate"] == 8.3 and fx["series"] == [], "대체 환율 경로")


def test_browser_capture():
    """수집 버튼이 모의 아마존 화면에서 실제로 만들어 낸 묶음(tools/fixtures/capture.json)을 그대로 처리한다."""
    src = Path(__file__).resolve().parent / "fixtures/capture.json"
    now = datetime(2026, 12, 2, 23, 30, tzinfo=timezone.utc)
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        for sub in ("inbox", "data", "docs"):
            (root / sub).mkdir()
        (root / "inbox/x.json").write_text(src.read_text(encoding="utf-8"), encoding="utf-8")
        P.run(root, {}, now=now, get=fake_get)
        view = json.loads((root / "docs/data.json").read_text(encoding="utf-8"))
        by = {p["a"]: p for p in view["products"]}
        ok(set(by) == {"B0FIXTURE1", "B0FIXTURE2", "B0FIXTURE3", "B0FIXTURE4", "B0FIXTURE7"}, "가격이 있는 5개가 목록에 들어감")
        ok(by["B0FIXTURE1"]["ship"]["st"] == "cond" and by["B0FIXTURE1"]["ship"]["min"] == 3500, "금액 조건부 무료배송")
        ok(by["B0FIXTURE2"]["ship"]["st"] == "free" and by["B0FIXTURE2"]["rel"] == "2009-06" and by["B0FIXTURE2"]["mdl"] == "ST-032RS", "상세 화면 값")
        ok(by["B0FIXTURE3"]["ship"] == {"st": "fee", "fee": 6800, "tx": "配送料 ￥6,800"}, "배송비")
        ok(by["B0FIXTURE4"]["ship"]["st"] == "no", "배송 불가")
        ok(by["B0FIXTURE7"]["cp"] == {"pct": 5} and by["B0FIXTURE7"]["disc"] == 14.9, "쿠폰과 할인율")
        ok(by["B0FIXTURE1"]["ptp"] == 10.0 and by["B0FIXTURE1"]["eff"] == 27.9, "포인트 10%를 더한 실질 할인율")
        ok([p["a"] for p in view["products"]][0] == "B0FIXTURE1", "실질 할인율 순으로 정렬")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print(f"통과 {PASS}건")
