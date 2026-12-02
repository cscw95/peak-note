"""아이콘 PNG를 만든다(docs/icon.svg와 같은 그림). python3.11 tools/make_icon.py"""
from pathlib import Path
from PIL import Image, ImageDraw

DOCS = Path(__file__).resolve().parent.parent / "docs"
S = 4  # 계단 현상을 줄이려고 크게 그린 뒤 줄인다


def draw(size: int, rounded: bool = True) -> Image.Image:
    n = 512 * S
    im = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    k = lambda v: int(v * S)  # noqa: E731
    if rounded:
        d.rounded_rectangle([0, 0, n - 1, n - 1], radius=k(104), fill="#141414")
    else:
        d.rectangle([0, 0, n, n], fill="#141414")
    d.line([(k(84), k(404)), (k(350), k(404))], fill="#55534e", width=k(12))
    for x in (84, 350):
        d.ellipse([k(x - 6), k(398), k(x + 6), k(410)], fill="#55534e")
    pts = [(84, 338), (172, 254), (226, 296), (300, 148), (358, 240), (424, 366)]
    d.line([(k(x), k(y)) for x, y in pts], fill="#f3f2ee", width=k(30), joint="curve")
    for x, y in pts:
        d.ellipse([k(x - 15), k(y - 15), k(x + 15), k(y + 15)], fill="#f3f2ee")
    d.ellipse([k(424 - 34), k(372 - 34), k(424 + 34), k(372 + 34)], fill="#141414")
    d.ellipse([k(424 - 24), k(372 - 24), k(424 + 24), k(372 + 24)], fill="#e2622b")
    return im.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    draw(512).save(DOCS / "icon-512.png")
    draw(192).save(DOCS / "icon-192.png")
    draw(180, rounded=False).convert("RGB").save(DOCS / "icon-180.png")  # iOS 홈 화면용은 모서리를 iOS가 깎는다
    print("icon-512.png, icon-192.png, icon-180.png")
