"""예시 데이터(docs/sample.json)를 만든다. 제품명은 실제와 비슷하지만 가격, 포인트, 날짜는 모두 지어낸 값이다.

  python3.11 tools/make_sample.py
"""
from __future__ import annotations

import json
import random
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import process as P  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
B = "スノーピーク(snow peak) "
# (제품명, 참고가, 기준가, 포인트율, 배송, 출시, 모델)
ITEMS = [
    ("アメニティドーム M SDE-001RH", 54780, 43800, 1, "free", "2012-03", "SDE-001RH"),
    ("ランドロック TP-671R", 219780, 197800, 1, "fee", "2013-04", "TP-671R"),
    ("HDタープ シールド ヘキサ L TP-861S", 49280, 41900, 1, "free", "2011-03", "TP-861S"),
    ("焚火台 L ST-032RS", 21780, 17400, 1, "free", "2009-06", "ST-032RS"),
    ("焚火台 L スターターセット SET-112S", 43780, 35200, 5, "free", "2018-04", "SET-112S"),
    ("IGT スリム CK-180", 32780, 27900, 1, "free", "2014-02", "CK-180"),
    ("ワンアクションテーブル 竹 LV-010TR", 39600, 33700, 1, "free", "2010-03", "LV-010TR"),
    ("ローチェア30 カーキ LV-091KH", 21780, 18500, 1, "free", "2013-05", "LV-091KH"),
    ("チタンシングルマグ 450 MG-143", 4070, 3260, 10, "cond", "2008-09", "MG-143"),
    ("チタン シェラカップ E-104", 3520, 2980, 1, "cond", "2007-04", "E-104"),
    ("ギガパワーストーブ 地 オート GS-100AR2", 9680, 7840, 3, "free", "2016-03", "GS-100AR2"),
    ("HOME&CAMPバーナー カーキ GS-600KH", 13970, 11200, 1, "free", "2019-07", "GS-600KH"),
    ("ほおずき ゆき ES-070WH", 13200, 10900, 1, "free", "2012-10", "ES-070WH"),
    ("ソリッドステーク30 R-103", 660, 572, 1, "cond", "2005-03", "R-103"),
    ("ペグハンマー PRO.C N-001", 8580, 7400, 1, "free", "2006-03", "N-001"),
    ("シェルフコンテナ 50 UG-055G", 16280, 13900, 1, "free", "2016-05", "UG-055G"),
    ("セパレートオフトンワイド 700 BD-103", 43780, 38500, 1, "no", "2015-09", "BD-103"),
    ("トラメジーノ GR-009R", 7700, 6380, 2, "free", "2020-03", "GR-009R"),
]


def main() -> None:
    rnd = random.Random(7)
    now = P.now_utc().replace(minute=12, second=0)
    days = [70, 61, 52, 44, 37, 30, 24, 19, 14, 10, 7, 5, 3, 1, 0]
    store = {"v": 1, "products": {}, "captures": [], "events": [], "state": {}}
    walk = {i: 1.0 for i in range(len(ITEMS))}
    for d in days:
        at = now - timedelta(days=d, hours=rnd.randint(0, 5))
        items = []
        for i, (name, lst, base, ptp, ship, rel, mdl) in enumerate(ITEMS):
            if rnd.random() < 0.38:
                walk[i] = min(1.12, max(0.84, walk[i] + rnd.choice([-0.08, -0.05, -0.03, 0.03, 0.04, 0.06])))
            if d == 0 and i in (0, 3, 8, 12):
                walk[i] = 0.82  # 오늘 최저가를 갱신한 제품 몇 개
            price = int(round(base * walk[i] / 10) * 10)
            s = {"free": {"f": 1, "kr": 1, "tx": "無料配送 12月12日 土曜日にお届け"},
                 "cond": {"f": 1, "min": 3500, "fee": 480, "tx": "配送料 ￥480 ￥3,500以上のご注文で無料配送"},
                 "fee": {"fee": 6800, "tx": "配送料 ￥6,800 12月15日にお届け"},
                 "no": {"no": 1, "tx": "この商品は、お届け先には配送できません"}}[ship]
            raw = {"a": "B0SAMPLE%02d" % (i + 1), "t": B + name, "i": "", "p": price, "l": lst if lst > price else None,
                   "pt": int(price * ptp / 100), "dest": "KR", "k": "d", "s": s, "rel": rel, "mdl": mdl,
                   "dl": 1 if d == 0 and i in (0, 3) else 0, "r": round(rnd.uniform(4.1, 4.8), 1)}
            if i == 4 and d == 0:
                raw["cp"] = {"pct": 5}
            items.append(P.clean_item(raw))
        events = P.merge_capture(store, at, items)
        store["captures"].append({"at": P.iso(at), "n": len(items), "new": sum(e["type"] == "new" for e in events),
                                  "moved": sum(e["type"] != "new" for e in events), "kr": len(items)})
        store["lastCapture"] = P.iso(at)
        store["events"] += [e for e in events if e["type"] != "new"]
    fx_days = [(now.date() - timedelta(days=200 - k)) for k in range(201)]
    rate, series = 8.75, []
    for day in fx_days:
        if day.weekday() < 5:
            rate = min(9.3, max(8.1, rate + rnd.uniform(-0.035, 0.03)))
            series.append([day.isoformat(), round(rate, 4)])
    fx = {"src": "예시 값", "date": series[-1][0], "rate": series[-1][1], "series": series}
    watch = {"B0SAMPLE01": {"target": None}, "B0SAMPLE04": {"target": 15000}, "B0SAMPLE09": {"target": None}}
    view = P.build_view(store, watch, fx, now)
    view["channels"] = ["ntfy"]
    view["sample"] = True
    P.save_json(ROOT / "docs/sample.json", view, compact=True)
    print(f"docs/sample.json: 상품 {len(view['products'])}개, 변동 {len(view['events'])}건")


if __name__ == "__main__":
    main()
