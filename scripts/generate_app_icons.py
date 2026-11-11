#!/usr/bin/env python3

from pathlib import Path
import subprocess
import tempfile

from PIL import Image


ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = ROOT / "src-tauri" / "icons"
SOURCE_ICON = ICONS_DIR / "icon.png"
MASTER_SIZE = 1024
CONTENT_RATIO = 0.92


def resized(image: Image.Image, size: int) -> Image.Image:
    return image.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    source = Image.open(SOURCE_ICON).convert("RGBA")
    bounds = source.getchannel("A").getbbox()
    if bounds is None:
        raise RuntimeError("icon.png does not contain visible artwork")

    artwork = source.crop(bounds)
    content_size = round(MASTER_SIZE * CONTENT_RATIO)
    scale = min(content_size / artwork.width, content_size / artwork.height)
    artwork = artwork.resize(
        (
            round(artwork.width * scale),
            round(artwork.height * scale),
        ),
        Image.Resampling.LANCZOS,
    )

    tray_size = (48, 36)
    tray_scale = min(tray_size[0] / artwork.width, tray_size[1] / artwork.height)
    tray_artwork = artwork.resize(
        (
            round(artwork.width * tray_scale),
            round(artwork.height * tray_scale),
        ),
        Image.Resampling.LANCZOS,
    )
    tray_icon = Image.new("RGBA", tray_size, (0, 0, 0, 0))
    tray_icon.alpha_composite(
        tray_artwork,
        (
            (tray_size[0] - tray_artwork.width) // 2,
            (tray_size[1] - tray_artwork.height) // 2,
        ),
    )
    tray_icon.save(ICONS_DIR / "tray-icon.png")

    master = Image.new("RGBA", (MASTER_SIZE, MASTER_SIZE), (0, 0, 0, 0))
    master.alpha_composite(
        artwork,
        (
            (MASTER_SIZE - artwork.width) // 2,
            (MASTER_SIZE - artwork.height) // 2,
        ),
    )

    png_sizes = {
        "32x32.png": 32,
        "64x64.png": 64,
        "128x128.png": 128,
        "128x128@2x.png": 256,
        "icon.png": 512,
    }
    for filename, size in png_sizes.items():
        resized(master, size).save(ICONS_DIR / filename)

    square_sizes = {
        "Square30x30Logo.png": 30,
        "Square44x44Logo.png": 44,
        "Square71x71Logo.png": 71,
        "Square89x89Logo.png": 89,
        "Square107x107Logo.png": 107,
        "Square142x142Logo.png": 142,
        "Square150x150Logo.png": 150,
        "Square284x284Logo.png": 284,
        "Square310x310Logo.png": 310,
        "StoreLogo.png": 50,
    }
    for filename, size in square_sizes.items():
        resized(master, size).save(ICONS_DIR / filename)

    ico = resized(master, 256)
    ico.save(
        ICONS_DIR / "icon.ico",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    with tempfile.TemporaryDirectory(suffix=".iconset") as temp_dir:
        iconset = Path(temp_dir)
        iconset_files = {
            "icon_16x16.png": 16,
            "icon_16x16@2x.png": 32,
            "icon_32x32.png": 32,
            "icon_32x32@2x.png": 64,
            "icon_128x128.png": 128,
            "icon_128x128@2x.png": 256,
            "icon_256x256.png": 256,
            "icon_256x256@2x.png": 512,
            "icon_512x512.png": 512,
            "icon_512x512@2x.png": 1024,
        }
        for filename, size in iconset_files.items():
            resized(master, size).save(iconset / filename)
        subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(ICONS_DIR / "icon.icns")],
            check=True,
        )

    print(
        f"Generated app icons with artwork bounds {bounds} "
        f"and {CONTENT_RATIO:.0%} content width."
    )


if __name__ == "__main__":
    main()
