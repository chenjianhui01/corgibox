<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" height="96" alt="CorgiBox icon">
</p>

<h1 align="center">CorgiBox</h1>

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

<p align="center">
  Capture a scrolling page, extract text from an image, or find something you copied yesterday.<br>
  A free menu bar app for macOS 14 or later · Apple Silicon and Intel
</p>

<p align="center">
  <a href="#download-and-install">Download</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#switch-to-english">Switch to English</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/releases">Releases</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/issues">Feedback</a>
</p>

[![History grid with screenshots, annotations, and text snippets](docs/previews/en-history.png)](docs/previews/en-history.png)

## What you can do

| Task | How it works |
| --- | --- |
| **Capture and annotate** | Press `F1`, then click a window or drag to select an area. Add arrows, numbers, highlights, or solid redactions. Double-click an empty part of the selection to copy it. |
| **Capture a scrolling page** | Press `⌃⌥L` and select the scrolling content. Scroll up or down. The first successful stitch locks the direction. Watch the preview, pause, or undo the last segment. |
| **Read text from images** | Press `⌃⌥O` to recognize text locally with Apple Vision. Use `⌃⌥⇧O` for Silent OCR to copy text directly. |
| **Translate** | Choose Translate on the capture toolbar to compare the source and translation side by side. Pick from 11 language options and add a glossary for names or technical terms. |
| **Reuse clipboard items** | Press `⌃⌥Space` to search copied text and images. Click an item to copy it or open Preview to select a passage or zoom in. |
| **Organize history** | Press `⌘F` to search. Filter by source app, content type, or date. Use the grid for visual browsing and pin or favorite items you want to keep handy. |
| **Pin images to the desktop** | Keep a screenshot in view while you work. Scroll to zoom, double-click to restore its original size, or right-click to annotate, recognize text, or translate. |
| **Keep your Mac awake** | Keep the display on for a presentation or let it turn off during a download. Right-click the menu bar icon and choose a duration or end time. |

`⌃` means Control, `⌥` Option, and `⇧` Shift. Customize the defaults in **Settings → Shortcuts**. If `F1` changes brightness, try `fn + F1`.

## What’s new in v0.2.25

- Apply permanent redaction to a screenshot to flatten its annotations and remove the original from that record. This cannot be undone. Copies and exported files are unaffected.
- Undo manual history deletions within 10 seconds, favorite or export selected items, and return to your previous position in each section.
- Preview and reorder merged clips, search across text pages with ⌘F, and browse large collections more efficiently.
- Choose a theme in **Settings → Appearance**. The macOS title bar follows your choice. Interrupted translations stay visible and are marked incomplete.

## Switch to English

Open **设置 → 通用 → 界面语言**, select **English**, then click **保存设置**. Choose **跟随系统** (System default) to follow your Mac’s language after restarting the app. To switch back, open **Settings → General → Interface language**, choose **简体中文**, and click **Save settings**. This preference is independent of OCR, translation languages, and saved content.

## Download and install

Open **Apple menu → About This Mac** and match the chip or processor to the [v0.2.25 release](https://github.com/chenjianhui01/corgibox/releases/tag/v0.2.25).

| Mac | Installer | SHA-256 checksum |
| --- | --- | --- |
| Apple M-series chip | [Apple Silicon DMG](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.25/CorgiBox-v0.2.25-macos-arm64.dmg) | [arm64.sha256](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.25/CorgiBox-v0.2.25-macos-arm64.dmg.sha256) |
| Intel processor | [Intel DMG](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.25/CorgiBox-v0.2.25-macos-x86_64.dmg) | [x86_64.sha256](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.25/CorgiBox-v0.2.25-macos-x86_64.dmg.sha256) |

<details>
<summary>Verify the installer</summary>

Save the DMG and its matching checksum in the same folder. In Terminal, open that folder and run the command for your Mac.

```sh
# Apple Silicon
shasum -a 256 -c CorgiBox-v0.2.25-macos-arm64.dmg.sha256

# Intel
shasum -a 256 -c CorgiBox-v0.2.25-macos-x86_64.dmg.sha256
```

Look for `OK`. If verification fails, stop and check that both files match the same release and architecture.

</details>

1. Quit any running copy of CorgiBox.
2. Open the disk image and double-click the PKG. The installer checks your chip and macOS version.
3. Open CorgiBox from Applications. Allow Screen Recording when prompted. Check permissions in **Settings → General**. Accessibility is optional for automatic scrolling and pasting into the previous app.

> These packages have no Apple Developer ID signature or Apple notarization. macOS may block installation. Keep system security protections enabled.
>
> The Intel build was tested under Rosetta on Apple Silicon. Installation on a physical Intel Mac and on macOS 14 remains unverified.

## Screenshots

These previews show the app with sample data. Select any image to view it at full size.

| Annotate with arrows and numbered steps | Review text recognized on your Mac |
| --- | --- |
| [![Annotation editor](docs/previews/en-editor.png)](docs/previews/en-editor.png) | [![Local OCR results](docs/previews/en-ocr.png)](docs/previews/en-ocr.png) |
| **Compare a translation with the original** | **Set a timer and protect battery life** |
| [![Side-by-side translation](docs/previews/en-translate.png)](docs/previews/en-translate.png) | [![Keep Awake preferences](docs/previews/en-awake.png)](docs/previews/en-awake.png) |
| **Find copied text and images** | **Select individual lines from a clip** |
| [![Clipboard panel](docs/previews/en-quick.png)](docs/previews/en-quick.png) | [![Text preview with line numbers](docs/previews/en-text.png)](docs/previews/en-text.png) |
| **Choose a language and review permissions** | **Customize global shortcuts** |
| [![General settings](docs/previews/en-general.png)](docs/previews/en-general.png) | [![Shortcut settings](docs/previews/en-shortcuts.png)](docs/previews/en-shortcuts.png) |

## Privacy and translation

Screenshots, history, and OCR are processed locally. You can exclude apps in **Settings → Clipboard**. Source app detection can be imperfect, so pause clipboard history before copying passwords or other sensitive data.

For online translation, enter the service URL, model, and API key in **Settings → Translation**. CorgiBox sends the source text, glossary, and translation instructions to your chosen provider. The screenshot stays on your Mac. Your provider may charge for requests. Screenshots and local OCR work without a model.

Before sharing, cover sensitive areas with solid redaction. Reopen and check the exported image. Editing history may retain the original.

## Updates and feedback

Use **Settings → About** to check GitHub Releases or enable optional daily checks. Automatic checks are off by default. You choose when to download and install updates. If GitHub rate limits a check, try the [Releases page](https://github.com/chenjianhui01/corgibox/releases). Versions through v0.2.19 used a discontinued website and need a manual download.

[Report a problem or suggest a feature](https://github.com/chenjianhui01/corgibox/issues), or use the email link under **Settings → About**. For sensitive reports, follow the [private reporting instructions](SECURITY.md).

## Run from source

On macOS 14 or later, install Xcode tools, stable Rust, Node.js, pnpm, and Python 3. Use the pnpm version specified in [package.json](package.json). Quit any running copy before starting the desktop app.

```sh
git clone https://github.com/chenjianhui01/corgibox.git
cd corgibox
pnpm install --frozen-lockfile
pnpm tauri dev
```

CorgiBox uses React, TypeScript, Tauri 2, Rust, SQLite, and Swift. The desktop build compiles the native capture and OCR helpers. See the [contribution guide](CONTRIBUTING.md), [maintenance notes](docs/maintenance.md), and [user guide](docs/usage.md) in Chinese.

## License

Original code is available under the [Apache License 2.0](LICENSE) starting with v0.2.22. Include the license, retain applicable copyright and [NOTICE](NOTICE) statements, and mark modified files when redistributing. Earlier releases retain the license in their respective tags, including [MIT for v0.2.21](https://github.com/chenjianhui01/corgibox/blob/v0.2.21/LICENSE).

See [artwork and logo terms](docs/assets.md), [third-party dependencies](docs/third-party.md), and [bundled notices and source information](src-tauri/THIRD_PARTY_NOTICES.txt).
