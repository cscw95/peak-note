"""자동 기록 스크립트(docs/peaknote.user.js)를 만든다.

docs/capture.js의 화면 읽기 구간(CORE-BEGIN ~ CORE-END)을 tools/userscript.template.js에 넣는다.
수집 버튼과 자동 기록이 같은 읽기 코드를 쓰게 하려는 것이다.

  python3 tools/build_userscript.py            만들기
  python3 tools/build_userscript.py --check    지금 파일이 최신인지 확인(다르면 실패)
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OWNER, NAME = "cscw95", "peak-note"
VERSION = "1.0.0"   # 읽기 코드나 틀을 고치면 올린다. Tampermonkey가 이 번호로 갱신 여부를 판단한다


def build() -> str:
    cap = (ROOT / "docs/capture.js").read_text(encoding="utf-8")
    m = re.search(r"[ \t]*/\* CORE-BEGIN.*?\*/\n(.*?)\n[ \t]*/\* CORE-END \*/", cap, re.S)
    if not m:
        raise SystemExit("docs/capture.js에서 CORE 구간을 찾지 못했습니다.")
    tpl = (ROOT / "tools/userscript.template.js").read_text(encoding="utf-8")
    out = tpl.replace("  __CORE__", m.group(1)).replace("__OWNER__", OWNER).replace("__NAME__", NAME).replace("__VERSION__", VERSION)
    if "__CORE__" in out or "__OWNER__" in out:
        raise SystemExit("틀의 자리 표시가 남았습니다.")
    return out


if __name__ == "__main__":
    target = ROOT / "docs/peaknote.user.js"
    text = build()
    if "--check" in sys.argv:
        ok = target.exists() and target.read_text(encoding="utf-8") == text
        print("최신입니다." if ok else "docs/peaknote.user.js가 최신이 아닙니다. python3 tools/build_userscript.py 를 실행해 주세요.")
        sys.exit(0 if ok else 1)
    target.write_text(text, encoding="utf-8")
    print(f"docs/peaknote.user.js ({len(text):,}자, 버전 {VERSION})")
