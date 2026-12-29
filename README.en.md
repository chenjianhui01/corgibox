<p align="center">
  <img src="src-tauri/icons/128x128.png" width="96" height="96" alt="CorgiBox icon">
</p>

<h1 align="center">CorgiBox</h1>

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

<p align="center"><strong>Frame anything you want to keep.</strong></p>

<p align="center">
  CorgiBox is a lightweight, free, open-source tool for macOS. Take screenshots, capture scrolling pages, record GIFs, add annotations, and extract and translate text.<br>
  macOS 14 or later · Apple Silicon and Intel
</p>

<p align="center">
  <a href="#download-and-install">Download</a> ·
  <a href="#screenshots">Feature tour</a> ·
  <a href="#first-steps">Shortcuts</a> ·
  <a href="#switch-to-english">Switch to English</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/releases">Releases</a> ·
  <a href="https://github.com/chenjianhui01/corgibox/issues">Feedback</a>
</p>

## Download and install

[v0.2.27](https://github.com/chenjianhui01/corgibox/releases/tag/v0.2.27) adds [smart dictionary lookup](#local-ocr-and-translation). Capture a word or phrase to compare meanings and bilingual examples. Open **Apple menu → About This Mac** to check your chip or processor.

| Chip | Installer | SHA-256 |
| --- | --- | --- |
| Apple Silicon (M series) | [arm64.dmg](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-arm64.dmg) | [Checksum](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-arm64.dmg.sha256) |
| Intel | [x86_64.dmg](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-x86_64.dmg) | [Checksum](https://github.com/chenjianhui01/corgibox/releases/download/v0.2.27/CorgiBox-v0.2.27-macos-x86_64.dmg.sha256) |

> The app uses a local signature. The PKG is unsigned and Apple has not notarized the release. macOS may block installation. Keep system security protections enabled.

<details>
<summary>Verify the checksum, install, and grant permissions</summary>

Save the DMG and its matching checksum in the same folder. In Terminal, open that folder and run the command for your Mac.

```sh
# Apple Silicon
shasum -a 256 -c CorgiBox-v0.2.27-macos-arm64.dmg.sha256

# Intel
shasum -a 256 -c CorgiBox-v0.2.27-macos-x86_64.dmg.sha256
```

Look for `OK`. If verification fails, stop and check that both files match the same release and architecture.

1. Quit any running copy of CorgiBox.
2. Open the disk image and double-click the PKG. The installer checks your chip and macOS version.
3. Open CorgiBox from Applications. Allow Screen Recording when prompted. Check permissions in **Settings → General**. Accessibility is optional for automatic scrolling and pasting into the previous app.

The Intel build was tested under Rosetta on Apple Silicon. Installation on a physical Intel Mac and on macOS 14 remains unverified.

</details>

## Screenshots

[Scroll capture](#scroll-capture) · [GIF recording](#gif-recording) · [Capture and annotate](#capture-and-annotate) · [OCR and translation](#local-ocr-and-translation) · [Clipboard](#clipboard-panel) · [History](#history-and-batch-export) · [Keep Awake](#keep-awake) · [Appearance](#appearance-and-shortcuts)

The demos use sample data. The scrolling capture animation includes added instructions.

### Scroll capture

Press `⌃⌥L` and select the scrolling area of a page, chat, or log. Start at the top and scroll down, or start at the newest message and scroll up. The first successful stitch locks the direction.

[![Scrolling through a lakeside itinerary as the preview tracks the latest segment and total height](docs/previews/en-scroll.gif)](docs/previews/en-scroll-result.png)

<p align="center">Seven stops, one image. <a href="docs/previews/en-scroll-result.png">See the full itinerary</a></p>

- The preview shows the newest segment and total height. Click to enlarge it or drag it away from the page.
- A warning appears if you scroll too fast. If you miss a section, click **Undo**, scroll back to the preview position, and resume. Pause while the next section loads.
- Click **Done** to copy a single image and open it in the editor. Very long captures are saved in sections in History, leaving your clipboard intact.

### GIF recording

To show someone a sequence of steps, press `⌃⌥G` and select the area. Choose whether to show the pointer, then press `Return` or double-click the selection to start the countdown. Press `⌃⌥P` to pause or resume and `⌃⌥G` again to finish.

[![GIF preview showing three clipboard entries selected in order and the combined itinerary ready to copy](docs/previews/en-gif-playback.gif)](docs/previews/en-gif-playback.gif)

*This 8.5-second demo shows how to combine three text clips in the [clipboard panel](#clipboard-panel). [View a still preview](docs/previews/en-gif-preview.png).*

- **Before recording.** Reuse the last area, set a fixed size, or pick an aspect ratio. You can also make a selection with `F1`, choose **GIF**, then click **Record**. Only the selected area is recorded, without audio. Hide sensitive content first. Screenshot redactions do not apply to the live recording.
- **While recording.** Move or collapse the toolbar, check the remaining time and estimated file size, or retake the recording in the same area. Paused time does not count toward the limit.
- **After recording.** In the standalone preview, press Space to pause, scrub to a specific moment, and use the scroll wheel to zoom. Press `⌘C` to copy or `⌘S` to save. If pasting shows only the first frame, try **Copy file** or drag out a saved GIF.

<details>
<summary>Control file size and find saved recordings</summary>

Choose a preset under **Settings → Screenshot → Record GIF**, or set the frame rate and longest edge separately.

| Preset | Max frame rate | Longest edge |
| --- | --- | --- |
| Small | 5 FPS | 640 px |
| Balanced (default) | 8 FPS | 960 px |
| High | 10 FPS | 1280 px |

The default time limit is 30 seconds. You can shorten it to 10 or 15 seconds, or set an approximate limit of 5, 10, 20, or 50 MiB. The final file may be slightly larger. To keep text legible, select just the part of the screen you need.

Recordings are saved locally by default. Filter by **GIF** in History or the clipboard panel. GIFs over 10 MiB play on demand. If you turn off saving to history, save a copy before closing the preview.

</details>

### Capture and annotate

Writing a walkthrough? Press `F1`, then click a window or drag to select an area. **Number each step** and point out controls with arrows and highlights. Double-click an empty part of the selection to copy the annotated image, ready to paste into your document.

[![The editor uses arrows, numbers, a rectangle, and an ellipse to call out two settings](docs/previews/en-editor.png)](docs/previews/en-editor.png)

- **Select precisely.** Use the crosshair, pixel coordinates, and 8× magnifier to align edges. Hold `⌥` to suspend window snapping. Press `C` before selecting an area to copy the hex color under the pointer.
- **Pin a reference to your desktop.** Keep the image in view as you work. Scroll to zoom from 10% to 800%, double-click to reset, or right-click to annotate, recognize text, or translate.
- **Cover sensitive details.** Use solid redaction, then reopen the exported image to check it. The original remains editable by default. **Apply permanent redaction** in the history editor flattens all annotations and removes that record’s original. This cannot be undone. Other copies and exports are unaffected.

### Local OCR and translation

Can’t select the text in a photo? Press `⌃⌥O` to recognize it on your Mac with Apple Vision. Check the text against the image or select a recognition language and try again. For a direct copy, use **Silent OCR** with `⌃⌥⇧O`. If no text is found, the clipboard stays intact.

| Check the meeting time against the image | Compare the itinerary with its translation |
| --- | --- |
| [![Local OCR with the source image and editable text](docs/previews/en-ocr.png)](docs/previews/en-ocr.png) | [![Source and translation side by side](docs/previews/en-translate.png)](docs/previews/en-translate.png) |

Choose **Translate** on the capture toolbar. Select a direction and add a glossary to keep names and technical terms consistent. The 11 options are Simplified Chinese, Traditional Chinese, English, Japanese, Korean, French, German, Spanish, Italian, Portuguese, and Russian. If translation stops early, the partial result stays visible and is marked incomplete.

**Smart dictionary** — Capture `take off` to compare meanings and bilingual examples for flights, clothing, and sudden success. Capture a Chinese term like 处理 to compare English alternatives. Double-click a meaning to copy it, or select one with ↑ / ↓ and press ⌘ Enter. Open **Image & details** to check the screenshot.

> **Screenshots and local OCR work without a model.** For online translation, enter the service URL, model, and API key in **Settings → Translation**. Your provider receives the source text, glossary, and translation instructions and may charge for requests. The screenshot stays on your Mac.

### Clipboard panel

Press `⌃⌥Space` to search copied text and images. Click an item to copy it again, or hover and choose **Preview** to select a passage or zoom and pan around an image.

**Turn three messages into one itinerary.** Right-click the meeting time, route, and packing reminder in turn and select **Add to group**. Open **Review order** to rearrange them. Separate items with a new line, space, comma, or blank line, then click **Copy together** to paste everything at once.

| 1. Pick three clips from different apps | 2. Arrange them and check the result |
| --- | --- |
| [![Three text clips selected in the clipboard panel](docs/previews/en-quick.png)](docs/previews/en-quick.png) | [![Merge preview with the time, route, and reminder on separate lines](docs/previews/en-merge.png)](docs/previews/en-merge.png) |

<details>
<summary>Find and copy a few lines from a long clip</summary>

Open the text preview and press `⌘F` to search across pages. Use Return for the next match and `⇧Return` for the previous one. Use the line numbers to select the passage you need. You can also right-click a regular text clip to edit a copy while keeping the original.

[![Clipboard text preview with line numbers](docs/previews/en-text.png)](docs/previews/en-text.png)

</details>

### History and batch export

Remember only the words “old bridge” from a screenshot? Press `⌘F` in the main window to search text you’ve recognized. Filter by source app, content type, or date. The grid shows readable text and image thumbnails together. Select an item and press Space to preview it or `⌘C` to copy it.

[![History grid with the scrolling itinerary, text clips, a translation, and an annotated screenshot](docs/previews/en-history.png)](docs/previews/en-history.png)

Pin or favorite frequent items. Each section remembers your browsing position. You have **10 seconds** to undo a manual deletion.

<details>
<summary>Export screenshots, GIFs, and text to one folder</summary>

Click **Select**, check the items you want, then click **Export selected**. CorgiBox exports annotated screenshots as PNG, preserves the original GIFs, and saves text as TXT in a timestamped folder. You can also favorite multiple items at once.

[![Selecting three records to export or add to favorites](docs/previews/en-batch.png)](docs/previews/en-batch.png)

</details>

### Keep Awake

Right-click the menu bar icon. Choose **Keep display on** for a presentation or **Keep Mac awake** to let the screen turn off during a download. Set a duration in hours and minutes or choose an end time. On battery power, low battery protection ends the session at 15% by default.

[![Keep Awake mode, duration, and battery protection](docs/previews/en-awake.png)](docs/previews/en-awake.png)

### Appearance and shortcuts

Press `⌘,` to open Settings and `⌘F` to find an option. Choose light, dark, or system appearance. Set the grid density and pick a grid or list for each section. Under **General**, choose which actions appear when you right-click the menu bar icon.

<details>
<summary>See appearance, permissions, and shortcut settings</summary>

[![Theme, grid density, and per-section layouts](docs/previews/en-appearance.png)](docs/previews/en-appearance.png)

| General · Permissions and clipboard status | Shortcuts · Assignment and registration |
| --- | --- |
| [![General settings](docs/previews/en-general.png)](docs/previews/en-general.png) | [![Global shortcuts](docs/previews/en-shortcuts.png)](docs/previews/en-shortcuts.png) |

</details>

## Switch to English

Open **设置 → 通用 → 界面语言**, select **English**, then click **保存设置**. Choose **跟随系统** to follow your Mac’s language. To switch back, open **Settings → General → Interface language**, choose **简体中文**, and click **Save settings**. This preference is independent of OCR, translation languages, and saved content.

## First steps

| Action | Default shortcut |
| --- | --- |
| Capture a window or area | `F1` |
| Capture the whole screen | `⌃⌥F` |
| Start a scrolling capture | `⌃⌥L` |
| Start or finish a GIF | `⌃⌥G` |
| Pause or resume a GIF recording | `⌃⌥P` |
| Recognize text in an image | `⌃⌥O` |
| Copy recognized text with silent OCR | `⌃⌥⇧O` |
| Open the clipboard panel | `⌃⌥Space` |

`⌃` means Control, `⌥` Option, `⇧` Shift, and `⌘` Command. If `F1` changes brightness, try `fn + F1`.

Customize global shortcuts in **Settings → Shortcuts**. The pause shortcut is active only during GIF recording and has its own setting in **Settings → Screenshot → Record GIF**.

**Privacy.** History stays on your Mac. Exclude apps in **Settings → Privacy & Security → Excluded apps**. Source detection can be imperfect, so pause clipboard history from the menu bar before copying passwords or other sensitive data.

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
