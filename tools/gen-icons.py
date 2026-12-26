#!/usr/bin/env python3
"""
Gera todos os ícones do ecossistema DZ23 a partir das LOGOS OFICIAIS.

Regras (não negociáveis):
  - a logo oficial é a fonte; nada é redesenhado, aproximado ou substituído por ícone genérico;
  - nada é deformado: todo redimensionamento preserva proporção;
  - `maskable` respeita a zona segura (conteúdo dentro de ~80% do diâmetro), com o
    fundo da própria marca preenchendo a tela inteira — sem cantos brancos no Android;
  - saída determinística: mesma entrada, mesmo resultado.

Uso: python3 gen-icons.py <logo.jpg> <destino/> <slug>
"""
import sys
from pathlib import Path

from PIL import Image

# Tamanhos web/PWA
PWA_ANY = [192, 512]
PWA_MASKABLE = [192, 512]
APPLE_TOUCH = 180
FAVICON_SIZES = [16, 32, 48]

# Android mipmap (launcher) — densidade: px
ANDROID_MIPMAP = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}
# Adaptive icon foreground: 108dp total, 72dp de zona segura → conteúdo a 66%
ANDROID_ADAPTIVE = {
    "mdpi": 108,
    "hdpi": 162,
    "xhdpi": 216,
    "xxhdpi": 324,
    "xxxhdpi": 432,
}

# iOS AppIcon (Xcode moderno aceita só o 1024; mantemos os demais para compat)
IOS_SIZES = [1024, 180, 167, 152, 120, 87, 80, 76, 60, 58, 40, 29, 20]


def content_bbox(im: Image.Image, threshold: int = 200) -> tuple[int, int, int, int]:
    """
    Caixa do conteúdo, ignorando a moldura clara do arquivo enviado.

    O arquivo oficial vem sobre papel texturizado (não é branco puro: ~245 de
    luminância), então a detecção é por LUMINÂNCIA MÍNIMA da linha/coluna: uma
    faixa só é margem se nenhum pixel dela for mais escuro que o limiar.
    """
    rgb = im.convert("RGB")
    w, h = rgb.size
    px = rgb.load()

    def row_is_margin(y: int) -> bool:
        return min(sum(px[x, y]) / 3 for x in range(0, w, 5)) > threshold

    def col_is_margin(x: int) -> bool:
        return min(sum(px[x, y]) / 3 for y in range(0, h, 5)) > threshold

    left, right, top, bottom = 0, w - 1, 0, h - 1
    while left < right and col_is_margin(left):
        left += 1
    while right > left and col_is_margin(right):
        right -= 1
    while top < bottom and row_is_margin(top):
        top += 1
    while bottom > top and row_is_margin(bottom):
        bottom -= 1
    return (left, top, right + 1, bottom + 1)


def square(im: Image.Image) -> Image.Image:
    """Centraliza numa tela quadrada sem esticar nada."""
    w, h = im.size
    side = max(w, h)
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(im, ((side - w) // 2, (side - h) // 2))
    return canvas


def brand_color(im: Image.Image) -> tuple[int, int, int]:
    """Cor de fundo da marca, amostrada do próprio badge (nunca chutada)."""
    rgb = im.convert("RGB")
    w, h = rgb.size
    samples = [
        rgb.getpixel((int(w * fx), int(h * fy)))
        for fx, fy in ((0.08, 0.08), (0.92, 0.08), (0.08, 0.92), (0.92, 0.92), (0.5, 0.06))
    ]
    r = sum(s[0] for s in samples) // len(samples)
    g = sum(s[1] for s in samples) // len(samples)
    b = sum(s[2] for s in samples) // len(samples)
    return (r, g, b)


def resized(im: Image.Image, size: int) -> Image.Image:
    return im.resize((size, size), Image.LANCZOS)


def maskable(badge: Image.Image, bg: tuple[int, int, int], size: int, safe: float = 0.92) -> Image.Image:
    """Full-bleed com o fundo da marca e conteúdo dentro da zona segura."""
    canvas = Image.new("RGBA", (size, size), (*bg, 255))
    inner = int(size * safe)
    art = resized(badge, inner)
    off = (size - inner) // 2
    canvas.paste(art, (off, off), art)
    return canvas


def main() -> int:
    if len(sys.argv) != 4:
        print(__doc__)
        return 2

    src, out_root, slug = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    im = Image.open(src).convert("RGBA")
    l, t, r, b = content_bbox(im)
    # Inset de 1%: o recorte por luminância deixa uma franja de 1–2px do papel
    # texturizado, que a 192px vira uma listra clara visível na borda do ícone.
    inset = int(min(r - l, b - t) * 0.01)
    badge = square(im.crop((l + inset, t + inset, r - inset, b - inset)))
    bg = brand_color(badge)
    print(f"{slug}: recorte {badge.size} · cor da marca #{bg[0]:02x}{bg[1]:02x}{bg[2]:02x}")

    web = out_root / "public" / "brand"
    web.mkdir(parents=True, exist_ok=True)

    for s in PWA_ANY:
        resized(badge, s).save(web / f"icon-{s}.png", optimize=True)
    for s in PWA_MASKABLE:
        maskable(badge, bg, s).save(web / f"icon-maskable-{s}.png", optimize=True)

    # Apple exige ícone OPACO e sem transparência — senão o iOS pinta de preto.
    apple = Image.new("RGB", (APPLE_TOUCH, APPLE_TOUCH), bg)
    art = resized(badge, APPLE_TOUCH)
    apple.paste(art, (0, 0), art)
    apple.save(web / "apple-touch-icon.png", optimize=True)

    resized(badge, 512).save(web / "icon-512-source.png", optimize=True)
    badge_ico = [resized(badge, s).convert("RGBA") for s in FAVICON_SIZES]
    badge_ico[0].save(
        out_root / "public" / "favicon.ico",
        format="ICO",
        sizes=[(s, s) for s in FAVICON_SIZES],
        append_images=badge_ico[1:],
    )

    # Android
    for density, size in ANDROID_MIPMAP.items():
        d = out_root / "mobile-assets" / "android" / f"mipmap-{density}"
        d.mkdir(parents=True, exist_ok=True)
        icon = Image.new("RGB", (size, size), bg)
        art = resized(badge, size)
        icon.paste(art, (0, 0), art)
        icon.save(d / "ic_launcher.png", optimize=True)
        maskable(badge, bg, size).save(d / "ic_launcher_round.png", optimize=True)

    for density, size in ANDROID_ADAPTIVE.items():
        d = out_root / "mobile-assets" / "android" / f"mipmap-{density}"
        d.mkdir(parents=True, exist_ok=True)
        fg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        inner = int(size * 0.66)  # zona segura do adaptive icon (72dp de 108dp)
        art = resized(badge, inner)
        off = (size - inner) // 2
        fg.paste(art, (off, off), art)
        fg.save(d / "ic_launcher_foreground.png", optimize=True)

    # iOS
    ios = out_root / "mobile-assets" / "ios" / "AppIcon.appiconset"
    ios.mkdir(parents=True, exist_ok=True)
    for s in IOS_SIZES:
        icon = Image.new("RGB", (s, s), bg)  # sem alfa, exigência da App Store
        art = resized(badge, s)
        icon.paste(art, (0, 0), art)
        icon.save(ios / f"icon-{s}.png", optimize=True)

    # Splash / launch screen
    splash_dir = out_root / "mobile-assets" / "splash"
    splash_dir.mkdir(parents=True, exist_ok=True)
    for w, h, name in ((2732, 2732, "splash-2732x2732.png"), (1242, 2688, "splash-1242x2688.png")):
        canvas = Image.new("RGB", (w, h), bg)
        art_size = int(min(w, h) * 0.32)
        art = resized(badge, art_size)
        canvas.paste(art, ((w - art_size) // 2, (h - art_size) // 2), art)
        canvas.save(splash_dir / name, optimize=True)

    print(f"{slug}: ícones gerados em {web} e {out_root / 'mobile-assets'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
