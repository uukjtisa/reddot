<div align="center">

<img src="docs/screenshots/dock.png" width="100%" alt="RedDot's floating dock beside a test video page: the playback card open with its status, the recorded bar, the name, speed and output, and Record, Save now and Stop">

[![Licence](https://img.shields.io/badge/Licence-GPL--3.0-4E7382?style=for-the-badge)](LICENSE)
[![Chromium](https://img.shields.io/badge/Chromium-120%2B-4E7382?style=for-the-badge&logo=googlechrome&logoColor=white)](#installing-it)
[![Manifest](https://img.shields.io/badge/Manifest-V3-4E7382?style=for-the-badge)](#building-and-checking-it)
[![Release](https://img.shields.io/github/v/release/uukjtisa/reddot?style=for-the-badge&color=4E7382&label=release)](https://github.com/uukjtisa/reddot/releases/latest)
[![Status](https://img.shields.io/badge/early%20development-C25E3A?style=for-the-badge)](https://github.com/uukjtisa/reddot/issues)
[![Support](https://img.shields.io/badge/Support-Ko--fi-C25E3A?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/thethirdy2007)

### Records the videos a page plays, from inside the page, on each video's own timeline.

Built by **[Niccc2007](https://github.com/uukjtisa)**. Free and open source, always.

</div>

---

<div align="center">

## Support RedDot

**RedDot is made by one person.** I'm a student, not a professional developer. I build it in the
hours around school and give every line of it away. There's no company behind it, no ads, and no
paid tier coming. Nothing is locked, and nothing ever will be.

<a href="https://ko-fi.com/thethirdy2007"><img src="https://img.shields.io/badge/Support%20RedDot%20on%20Ko--fi-C25E3A?style=for-the-badge&logo=kofi&logoColor=white" height="44" alt="Support RedDot on Ko-fi"></a>

<sub>Can't donate right now? That's completely okay 💛 RedDot stays exactly the same 🤗</sub>

</div>

---

> [!WARNING]
> **Early development.** There's no store listing: [Releases](https://github.com/uukjtisa/reddot/releases)
> is the only place it comes from, and you load it yourself. Everything below is what the code
> does today.

---

## Table of Contents

- [What RedDot is](#what-reddot-is)
- [A glimpse of it](#a-glimpse-of-it)
- [How it works](#how-it-works)
- [Installing it](#installing-it)
- [Updating it](#updating-it)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Building and checking it](#building-and-checking-it)
- [Permissions](#permissions)
- [Credits](#credits)
- [Licence](#licence)

---

## What RedDot is

A browser extension that records the videos playing on a page, the way they play. It works from
inside the page, so it follows each video's own timeline: skip ahead and it leaves a gap you can
go back and fill, rewind and it doesn't record the same second twice, and an ad or a buffering
pause doesn't end up in the file. When you save, you get an MP4.

- **Several at once** - every video on a page gets a card, and recordings keep going in other tabs
  and windows.
- **Nothing lost** - a recording survives redirects and a closed tab. It waits under Unfinished,
  and Continue takes you back to where you left off.
- **All of it or a part** - Save now at any point, or Trim: pick a start and an end on the recorded
  bar and save just that part, as many parts as you like.
- **Direct copies** - when a page serves the video as a plain file or a stream (HLS, DASH), RedDot
  offers to copy it as it is, without recording.
- **Hover tool** - hover mode catches previews (feeds, thumbnails that play on hover) into the dock,
  holds them playing and records them. Alt+Shift+D grabs the video under the pointer. On a phone:
  press and hold.
- **Rough parts** - after a recording, RedDot points out stretches that look rough (stutters,
  missing audio) and offers an optional re-pass that records just those again.

Free and open source. No ads, no accounts, no telemetry, no paid tier.

---

## A glimpse of it

<p align="center">
  <img src="docs/screenshots/hub-history.png" width="49%" alt="The hub page's History: saved recordings and direct copies as a grid, each with its length, size and when it was saved">
  <img src="docs/screenshots/hub-settings.png" width="49%" alt="The hub page's Settings: Saving, Recording, Dock, Hover tool, Storage and history, Appearance, Private windows and About">
</p>

<p align="center">
  <img src="docs/screenshots/phone-settings.png" width="24%" alt="The hub on a phone: settings as a list you tap into, with three tabs at the bottom">
  <img src="docs/screenshots/phone-appearance.png" width="24%" alt="Appearance on a phone: theme, palette, and the highlight's style, animation, colour and thickness with a live preview">
  <img src="docs/screenshots/about.png" width="49%" alt="About: the RedDot card, Support, Report a problem, Source, Licence, the libraries it is built on, and the version with the update check">
</p>

<p align="center"><sub>
The <b>hub</b>: Recording now, Unfinished, History and Settings &middot; on a <b>phone</b>, the
same hub with its tabs at the bottom &middot; and <b>About</b>, with the update check
</sub></p>

---

## How it works

Click the RedDot icon (or press Alt+Shift+R) on a page with a video. The dock opens as a floating
window: drag it by its title bar, resize it from any edge, minimise it to a pill. It remembers
where you left it on every site.

Each playback gets a card. Open one and press **Record**, then play the video. The bar shows what
is recorded; the gaps show what isn't, with **go fill** to jump to them. **Save now** saves what you
have, at any point, and recording carries on. At 100% it saves by itself (a setting).

The **hub** (the grid button in the dock, or right-click the RedDot icon) has every recording in
every tab, the unfinished ones, the history of everything saved, and the settings.

Files go to **Downloads › RedDot** by default. On a computer, Settings › Saving › Choose folder
saves straight into any folder you pick.

---

## Installing it

1. Download **RedDot.zip** from [Releases](https://github.com/uukjtisa/reddot/releases/latest) and
   unzip it. You get a folder called **RedDot**. Keep it somewhere it can stay: the browser loads
   RedDot from it every time.
2. Open your browser's extensions page (`chrome://extensions`, `edge://extensions`,
   `brave://extensions`, `vivaldi:extensions`) and turn on **Developer mode**.
3. Press **Load unpacked** and pick the **RedDot** folder.

Chrome 120 or newer, or any browser built on it. RedDot has the same extension ID wherever it's
loaded from. Keep the folder when you update: removing RedDot from the extensions page deletes
its unfinished recordings and settings with it.

**Private windows:** the browser switches extensions off there unless you allow it. Turn on
**Allow in private** (Allow in InPrivate on Edge) on RedDot's details page; Settings › Private
windows shows whether it's on.

**Phones:** Android browsers that can load Chrome extensions run RedDot with a phone-sized dock.
Phone browsers pause a video whose tab isn't in front, so a phone records the tab you're looking at.

---

## Updating it

**About › Check for updates** asks GitHub for the latest release (and once a day, if you leave
that on).

- **On a computer:** **Update now** asks once for the RedDot folder you loaded, checks the new
  release against RedDot's ID, writes the new files into that folder (the manifest last, so a
  half-finished update still loads the old version) and reloads RedDot.
- **By hand, anywhere:** download the new **RedDot.zip**, replace the files in your RedDot folder,
  and press **Reload** on RedDot's card on the extensions page.

---

## Keyboard shortcuts

| Keys | What it does |
|---|---|
| Alt+Shift+R | Open or close the dock on this tab |
| Alt+Shift+H | Turn hover mode on or off |
| Alt+Shift+D | Grab the video under the pointer: a direct copy if there is one, otherwise record it |

Change them on `chrome://extensions/shortcuts` (Settings › Hover tool › Change… opens it).

---

## Building and checking it

There's no build step: `extension/` is the extension. Node is only needed for the checks.

```bash
git clone https://github.com/uukjtisa/reddot
cd reddot
npm install                       # dev tools only (Playwright, for the end-to-end suite)
npm test                          # unit tests
npm run check                     # the design standard's checker
node scripts/make-test-media.mjs  # once, needs ffmpeg: the e2e suite's test videos
npm run e2e                       # end-to-end, in Playwright's Chromium
```

The end-to-end suite loads the extension into Playwright's own Chromium build (branded Chrome
ignores `--load-extension`), plays real videos on a local test site, and checks every saved MP4
with ffmpeg: duration, frame order and audio sync. The look follows
[`docs/design-standard.md`](docs/design-standard.md).

---

## Permissions

| Permission | What uses it |
|---|---|
| Read and change data on all sites | Recording happens inside the page, so RedDot's page script has to run on any site with a video |
| Scripting | Adding the dock and the recorder to a page when you open RedDot there |
| Downloads, and opening downloads | Saving files, and Open / Show in folder in History |
| Web requests and navigation | Spotting the video files and streams a page loads (for direct copies), and following a recording across redirects |
| Declarative net request | Letting RedDot read a video served from another site, when the page itself can't hand it over |
| Tab capture | Keeping a background tab's video running while it records (the browser pauses it otherwise). Nothing is recorded from it |
| Offscreen | A hidden page where files are written and saved |
| Storage | Settings, recordings in progress, and the history |
| Alarms | The daily tidy-up and update check below |
| Context menus | Open RedDot hub and Hover mode on the icon's right-click menu |

### What runs without you asking

- **Once a day** - unfinished recordings older than your setting (14 days by default) are deleted,
  and, if the daily check is on, one request goes to GitHub for the latest release.
- **If you turn on "Open by itself when a page plays a video"** - a small script watches pages for
  a playing video and opens the dock once per page.

Nothing else leaves your browser: no analytics, no ads, no accounts. Recordings stay on your
machine until you save or discard them.

---

## Credits

<div align="center">
<sub>Creator &amp; maintainer</sub><br>
<a href="https://github.com/uukjtisa"><img src="https://github.com/uukjtisa.png?size=200" width="100" alt=""><br><b>Niccc2007</b></a>
</div>

### Built on

RedDot writes its MP4 files with [mediabunny](https://github.com/Vanilagy/mediabunny) 1.66.7
(MPL-2.0), vendored unmodified in `extension/vendor/mediabunny` with its licence. The name on the
About card is set in [Fraunces](https://github.com/undercasetype/Fraunces) (SIL Open Font
Licence 1.1), in `extension/vendor/signature-about` with its licence. Both are compatible with
GPL-3.0.

---

## Licence

GPL-3.0. See [`LICENSE`](LICENSE). The libraries RedDot is built on and their licences are listed
under [Built on](#built-on).
