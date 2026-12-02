"""PEAK NOTE 휴대폰 알림 연결 도우미. 저장소 폴더에서, 이 컴퓨터의 터미널로 직접 실행한다.

  python3 tools/setup_push.py telegram    텔레그램 봇으로 알림 받기
  python3 tools/setup_push.py ntfy        ntfy 앱으로 알림 받기

시험 알림이 휴대폰에 실제로 온 것을 확인한 뒤에만 저장소의 Secrets에 값을 넣는다.
토큰은 입력할 때 화면에 보이지 않고, 파일에도 남기지 않는다.
gh 명령에 로그인되어 있어야 한다(gh auth status).
"""
from __future__ import annotations

import getpass
import json
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import sys as _sys
from pathlib import Path as _Path

_sys.path.insert(0, str(_Path(__file__).resolve().parent))
import process as check  # noqa: E402

TEST_LINE = "알림 테스트입니다. 이렇게 표시됩니다."
# 휴대폰에서 손으로 치기 쉽도록 헷갈리는 글자(i, l, o, 0, 1)는 뺀다
ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"
TOKEN_RE = re.compile(r"^\d{5,}:[A-Za-z0-9_-]{30,}$")


def make_topic(pick=secrets.choice) -> str:
    """짐작하기 어렵고 손으로 치기 쉬운 주제 이름. 예: peaknote-abcd-efgh-jkmn"""
    return "peaknote-" + "-".join("".join(pick(ALPHABET) for _ in range(4)) for _ in range(3))


def pick_chat(updates: list) -> tuple[int, str] | None:
    """봇이 받은 메시지 가운데 가장 최근의 1대1 대화를 고른다. (chat id, 표시 이름)"""
    for u in reversed(updates):
        if not isinstance(u, dict):
            continue
        msg = u.get("message") or u.get("edited_message") or u.get("my_chat_member") or {}
        chat = msg.get("chat") or {}
        if chat.get("type") == "private" and isinstance(chat.get("id"), int):
            name = " ".join(x for x in (chat.get("first_name"), chat.get("last_name")) if x) or chat.get("username") or "이름 없음"
            return chat["id"], name
    return None


def tg(token: str, method: str, params: dict | None = None, timeout: int = 40):
    """텔레그램 봇 API 호출. 실패하면 이유만 담아 RuntimeError(주소와 토큰은 담지 않는다)."""
    body = urllib.parse.urlencode(params or {}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/{method}", data=body,
                                 headers={"User-Agent": "peak-note"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            data = json.loads(res.read())
    except urllib.error.HTTPError as exc:
        hint = {401: "토큰이 맞지 않습니다.", 404: "토큰이 맞지 않습니다.", 409: "이 봇은 다른 곳에서 메시지를 받고 있습니다."}
        raise RuntimeError(hint.get(exc.code, f"텔레그램이 요청을 거절했습니다(HTTP {exc.code}).")) from None
    except (OSError, ValueError) as exc:
        raise RuntimeError(f"텔레그램에 연결하지 못했습니다({type(exc).__name__}).") from None
    if not isinstance(data, dict) or not data.get("ok"):
        raise RuntimeError("텔레그램이 요청을 거절했습니다.")
    return data.get("result")


def repo_name(argv: list[str]) -> str:
    if "--repo" in argv:
        return argv[argv.index("--repo") + 1]
    out = subprocess.run(["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"],
                         capture_output=True, text=True)
    name = out.stdout.strip()
    if out.returncode != 0 or "/" not in name:
        sys.exit("저장소를 찾지 못했습니다. 저장소 폴더 안에서 실행하거나 --repo 계정/저장소 를 붙여 주세요.")
    return name


def set_secret(repo: str, name: str, value: str) -> None:
    out = subprocess.run(["gh", "secret", "set", name, "--repo", repo], input=value, text=True, capture_output=True)
    if out.returncode != 0:
        sys.exit(f"{name} 저장에 실패했습니다. gh auth status로 로그인 상태를 확인해 주세요.")
    print(f"  저장했습니다: {name}")


def yes(question: str) -> bool:
    return input(f"{question} (y 또는 n): ").strip().lower() in ("y", "yes", "ㅛ", "네", "예")


def board(repo: str) -> str:
    return check.dashboard_url({"GITHUB_REPOSITORY": repo}) or "https://github.com/" + repo


def setup_telegram(repo: str) -> int:
    print("""
텔레그램 알림 연결 (저장소: %s)

1. 텔레그램에서 BotFather를 검색해 대화를 엽니다(파란 확인 표시가 있는 계정).
2. /newbot 을 보냅니다.
3. 봇의 표시 이름을 정해 보냅니다. 예: PEAK NOTE 알림
4. 봇의 사용자 이름을 정해 보냅니다. 영문으로 쓰고 bot으로 끝나야 합니다. 예: peak_note_1234_bot
5. BotFather가 보내 준 토큰(숫자:영문자 꼴)을 복사합니다.
""" % repo)
    token = getpass.getpass("토큰을 붙여 넣고 Enter를 누르세요(화면에는 보이지 않습니다): ").strip()
    if not TOKEN_RE.match(token):
        print("토큰 꼴이 아닙니다. 123456789:AA... 처럼 숫자, 쌍점, 영문자로 이어진 한 줄 전체를 복사해 주세요.")
        return 1
    try:
        me = tg(token, "getMe")
        print(f"\n봇을 확인했습니다: @{me.get('username')}")
        print(f"\n6. 휴대폰 텔레그램에서 @{me.get('username')} 대화를 열고 '시작'을 누르거나 아무 말이나 보내 주세요.")
        print("   기다리는 중입니다(최대 3분)…")
        found, offset, end = None, None, time.time() + 180
        while not found and time.time() < end:
            params = {"timeout": 25, "allowed_updates": json.dumps(["message", "my_chat_member"])}
            if offset is not None:
                params["offset"] = offset
            updates = tg(token, "getUpdates", params) or []
            found = pick_chat(updates)
            if updates and not found:
                offset = updates[-1].get("update_id", 0) + 1
        if not found:
            print("메시지를 받지 못했습니다. 봇 대화에서 아무 말이나 보낸 뒤 다시 실행해 주세요.")
            return 1
        chat_id, name = found
        print(f"\n대화를 찾았습니다: {name}")
        tg(token, "sendMessage", {"chat_id": chat_id, "disable_web_page_preview": "true",
                                  "text": f"{check.TITLE}\n{TEST_LINE}\nPEAK NOTE: {board(repo)}"})
    except RuntimeError as exc:
        print(f"\n실패: {exc}")
        return 1
    if not yes("\n휴대폰 텔레그램에 테스트 메시지가 왔습니까?"):
        print("저장하지 않았습니다. 텔레그램 앱의 알림 설정을 확인한 뒤 다시 실행해 주세요.")
        return 1
    set_secret(repo, "TELEGRAM_TOKEN", token)
    set_secret(repo, "TELEGRAM_CHAT_ID", str(chat_id))
    print("\n끝났습니다. 다음 조사부터 관심 제품이 최저가에 닿으면 텔레그램으로 알립니다.")
    return 0


def setup_ntfy(repo: str) -> int:
    topic = make_topic()
    print(f"""
ntfy 알림 연결 (저장소: {repo})

1. 휴대폰에 ntfy 앱을 설치합니다(App Store 또는 Play 스토어에서 ntfy 검색, 가입 없음).
2. 앱을 열고 알림을 허용합니다.
3. + 단추(주제 구독, Subscribe to topic)를 누릅니다.
4. 주제 이름 칸에 아래 이름을 그대로 입력하고 구독을 누릅니다. 모두 영문 소문자와 숫자, 붙임표입니다.

      {topic}

   서버 주소는 바꾸지 않습니다(기본값 ntfy.sh).
   이 이름을 아는 사람은 알림을 볼 수 있으니 다른 곳에 적어 두지 마세요.
""")
    input("구독을 마쳤으면 Enter를 누르세요: ")
    env = {"NTFY_TOPIC": topic, "GITHUB_REPOSITORY": repo}
    while True:
        failed = check.notify(check.TITLE, [TEST_LINE], board(repo), env)
        if failed:
            print(f"전송 실패: {', '.join(failed)}. 인터넷 연결을 확인해 주세요.")
            return 1
        print("\n테스트 알림을 보냈습니다. 휴대폰을 확인해 주세요(길면 10초쯤 걸립니다).")
        if yes("알림이 왔습니까?"):
            break
        print("""
확인할 것
  - ntfy 앱의 구독 목록에 위 이름이 한 글자도 다르지 않게 있는지
  - 그 주제를 눌렀을 때 메시지 목록에 테스트 글이 보이는지
    (보이는데 알림만 안 뜨면 휴대폰 설정에서 ntfy 알림 허용과 방해금지를 확인)
""")
        if not yes("다시 보내 볼까요?"):
            print("저장하지 않았습니다.")
            return 1
    set_secret(repo, "NTFY_TOPIC", topic)
    print("\n끝났습니다. 다음 조사부터 관심 제품이 최저가에 닿으면 ntfy로 알립니다.")
    return 0


def main(argv: list[str]) -> int:
    way = argv[0] if argv else ""
    if way not in ("telegram", "ntfy"):
        print(__doc__)
        return 2
    repo = repo_name(argv)
    try:
        return setup_telegram(repo) if way == "telegram" else setup_ntfy(repo)
    except (KeyboardInterrupt, EOFError):
        print("\n취소했습니다.")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
