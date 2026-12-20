<div align="center">

<img src="docs/screenshots/banner.png" width="420" alt="RedDot's dock minimised to its pill: the red dot and RedDot">

[![Licence](https://img.shields.io/badge/Licence-GPL--3.0-4E7382?style=for-the-badge)](LICENSE)
[![Chromium](https://img.shields.io/badge/Chromium-120%2B-4E7382?style=for-the-badge&logo=googlechrome&logoColor=white)](#installing-it)
[![Manifest](https://img.shields.io/badge/Manifest-V3-4E7382?style=for-the-badge)](#building-and-checking-it)
[![Release](https://img.shields.io/github/v/release/uukjtisa/reddot?style=for-the-badge&color=4E7382&label=release)](https://github.com/uukjtisa/reddot/releases/latest)
[![Status](https://img.shields.io/badge/early%20development-C25E3A?style=for-the-badge)](https://github.com/uukjtisa/reddot/issues)
[![Support](https://img.shields.io/badge/Support-Ko--fi-C25E3A?style=for-the-badge&logo=kofi&logoColor=white)](https://ko-fi.com/thethirdy2007)

### Records the videos and sound a page plays, from inside the page, and saves its images at full size.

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
  - [Sound and images](#sound-and-images)
  - [Recording a call](#recording-a-call)
- [Installing it](#installing-it)
- [Updating it](#updating-it)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Building and checking it](#building-and-checking-it)
- [Permissions](#permissions)
- [Using it legally](#using-it-legally)
- [Credits](#credits)
- [Licence](#licence)

---

## What RedDot is

A browser extension that records the videos playing on a page, the way they play. It works from
inside the page, so it follows each video's own timeline: skip ahead and it leaves a gap you can
go back and fill, rewind and it doesn't record the same second twice, and an ad or a buffering
pause doesn't end up in the file. When you save, you get an MP4, or the sound in the site's own format.

- **The site's own video** - where a site sends its video in pieces (YouTube, X, TikTok, Instagram,
  Pinterest, Vimeo and others that work the same way), Record keeps those pieces instead of filming the picture: no
  quality lost, no missed frames, and **Auto** pace fetches it faster than it plays. One link switches to
  normal recording, and where a site can't be caught RedDot records as before.
- **Several at once** - every video on a page gets a card, and recordings keep going in other tabs
  and windows.
- **Nothing lost** - a recording survives redirects and a closed tab. It waits under Unfinished,
  and Continue takes you back to where you left off.
- **All of it or a part** - Save now at any point, or Trim: pick a start and an end on the recorded
  bar and save just that part, as many parts as you like.
- **Direct copies** - when a page serves the video as a plain file or a stream (HLS, DASH), RedDot
  offers to copy it as it is, without recording. Each video is offered only its own copy, and picture
  and sound sent apart are put back together. Copies it can't match to a video are listed under **Also
  found**, each with its first frame.
- **Sound** - music and podcasts get a card of their own, marked AUDIO, even when the page shows no
  player. The file keeps the site's own sound (M4A, MP3 or Opus) with the title, artist, album and
  cover written in, all in the one file (Settings can also save the cover beside it). MP3 is a choice in Output, and any video's Output
  can be **Audio only**. On an album, each track is saved to its own file as it plays. Music a site
  locks gets a reminder and **Continue anyway**, which records the sound the tab plays.
- **Images** - **Images on this page**, under the cards, lists every picture at its real size,
  backgrounds, drawings (SVG) and canvases included, with icons tucked behind **+N small**. Click a
  picture to save it, or **Download all** to save every one into a folder of the page's own. In hover mode a **Save** chip sits on the picture under
  the pointer, and the right-click menu has **Save original with RedDot** (Shift + right-click where a
  site blocks the menu). Each time, RedDot looks for the original: the biggest size the page lists,
  the full file a thumbnail links to, the one a lazy page hasn't loaded yet. It's saved as the site
  sent it, with the page's link written into the file.
- **You see what's running** - every download and build is listed at the bottom of the dock and on the
  hub's **Recordings** tab, from every tab, until it's saved, with the recordings left unfinished under them.
  Big saves take turns (two at a time, one on a phone) so the browser keeps up; small ones go side by side.
  A clip you scrolled past or a tab you closed doesn't take its download with it.
- **File names you choose** - a video with no name is saved as its site, date, time and length instead of
  "Video 1". Pick the parts and their order in Settings, with one list for videos that have a name and
  one for those that don't.
- **Live calls** - classes, meetings and video calls, in a browser tab (Zoom, Google Meet, Teams,
  Messenger and others), in Messenger's own window, or in a desktop app. One file with the whole call:
  everything on screen and everyone's sound, and your microphone if you turn it on. **Focus** zooms the
  file in on one picture (the teacher's slides) and back out when it's gone; up to four people can get a
  file of their own. On a computer.
- **Hover tool** - hover mode catches previews (feeds, thumbnails that play on hover) into the dock,
  holds them playing and records them. Alt+Shift+D grabs the video under the pointer. On a phone:
  press and hold.
- **Rough parts** - after a recording, RedDot points out stretches that look rough (stutters,
  missing audio) and offers an optional re-pass that records just those again.

Free and open source. No ads, no accounts, no telemetry, no paid tier.

---

## A glimpse of it

<p align="center">
  <img src="docs/screenshots/dock.png" width="100%" alt="The dock beside a playing video: its card records, following the video's timeline. The bar shows two recorded stretches and the gaps left by a skip ahead, each with Go fill, and the page's own file offered as a direct copy">
</p>

<p align="center"><sub>
<b>Recording</b>, after a skip ahead: the gap it left waits for <b>Go fill</b>, and the file the
page plays is offered as a <b>direct copy</b>
</sub></p>

<p align="center">
  <img src="docs/screenshots/trim.png" width="49%" alt="Trim: two handles on the recorded bar pick 0:15 to 0:20, with the start, the end, the part's length and the file name it saves as">
  <img src="docs/screenshots/multi.png" width="49%" alt="A lesson page with three videos: two of them recording at once in the dock, one with a rough stretch flagged for an optional re-pass">
</p>

<p align="center"><sub>
<b>Trim</b>: pick a part on the recorded bar and save just that &middot; <b>Several at once</b>:
two videos recording side by side (the test machine was busy, so one flags a rough stretch and
offers to re-pass it)
</sub></p>

<p align="center">
  <img src="docs/screenshots/hover.png" width="49%" alt="Hover mode on a feed: the preview under the pointer is outlined by the sight, caught into the dock and recording">
  <img src="docs/screenshots/direct.png" width="49%" alt="A direct copy of the stream a page plays, part way through at 57%">
</p>

<p align="center"><sub>
<b>Hover tool</b>: a feed preview caught into the dock, the sight on it &middot; a <b>direct
copy</b> of the stream the page plays, part way through
</sub></p>

<p align="center">
  <img src="docs/screenshots/call.png" width="100%" alt="A study call with a shared slide and three people, recording: the dock's call card shows the recorded time, a meter moving with the call's sound, the microphone switch, Pause, and Stop and save">
</p>

<p align="center"><sub>
A <b>live call</b> recording, whole: the slide, the people and their sound. The dock is open here for the
picture; while a call records it shrinks to the small REC pill
</sub></p>

<p align="center">
  <img src="docs/screenshots/pill.png" width="49%" alt="The dock minimised to its pill in the corner of the page while it records: REC, the recorded time and a ring for how much is recorded">
  <img src="docs/screenshots/hub-active.png" width="49%" alt="The hub page's Recordings tab: a file being built at 41%, a download at 62%, and one that failed, with Try again">
</p>

<p align="center"><sub>
<b>Minimised</b> to a pill that keeps counting &middot; the hub's <b>Recordings</b> tab: everything
recording, being built and downloaded, from every tab
</sub></p>

<p align="center">
  <img src="docs/screenshots/hub-history.png" width="49%" alt="The hub page's History: saved recordings and direct copies as a grid, each with its length, size and when it was saved">
  <img src="docs/screenshots/about.png" width="49%" alt="About: the RedDot card, Support, Report a problem, Source, Licence, the libraries it is built on, and the version with the update check">
</p>

<p align="center"><sub>
<b>History</b> of everything saved &middot; <b>About</b>, with the update check
</sub></p>

<p align="center">
  <img src="docs/screenshots/phone-dock.png" width="24%" alt="The dock on a phone, recording the video above it">
  <img src="docs/screenshots/phone-active.png" width="24%" alt="The hub's Recordings tab on a phone: a build, a download and a failed one">
  <img src="docs/screenshots/phone-appearance.png" width="24%" alt="Appearance on a phone: theme, palette, and the highlight's style, animation, colour and thickness with a live preview">
</p>

<p align="center"><sub>
On a <b>phone</b>: the dock, the Recordings tab and the settings
</sub></p>

<p align="center"><sub>
Every picture is taken on a made-up demo site, with videos drawn by ffmpeg
(<a href="scripts/shoot-use.mjs"><code>scripts/shoot-use.mjs</code></a>), never on a real site.
</sub></p>

---

## How it works

Click the RedDot icon (or press Alt+Shift+R) on a page with a video. The dock opens as a floating
window: drag it by its title bar, resize it from any edge, minimise it to a pill. It remembers
where you left it on every site.

Each playback gets a card. Open one and press **Record**, then play the video. The bar shows what
is recorded; the gaps show what isn't, with **go fill** to jump to them. **Save now** saves what you
have, at any point, and recording carries on. At 100% it saves by itself (a setting).

The bar is also the video's seek bar, handy when ads cover the page's own controls: click or drag
anywhere on it and the video goes there. **Controls** opens a row under it with steps of 1, 5 and
10 seconds either way, play and pause, and **Go to** for a typed time. A card shows the bar before
you press Record too, plain, as long as the video has a length. Settings › Dock › **Playback
controls on cards** turns all of it off.

**Pace** is how fast the video plays while RedDot records it, never how fast the file plays (its
**i** explains it). 1x, 1.5x and 2x only set the player's speed; you can still skip around. When
catching, **Auto** moves the video itself and fetches every gap, including the ones behind it, as
fast as the site sends them, with the player muted meanwhile (the file keeps its sound). Then it
puts you back where you were, paused. Every catch starts at 1x. If a player won't send a stretch a
second time, Auto says so and offers **Reload page**: Record on the fresh page carries on.

The line under **Ready** says how Record will do it: **catch** the site's own video, or **record**
the picture as it plays. **Record instead** and **Catch instead** switch between the two. Picking a
different Output size always records, since that means making the picture again. A page that was open
before RedDot was installed or updated needs a reload before it can be caught.

### Sound and images

- A sound gets a card when it's longer than 30 seconds, or still playing after 5. Clicks and
  notification sounds never do.
- Saving a sound tries, in order: a direct copy of its file, catching the site's own pieces, and,
  for locked music only, recording the sound the tab plays.
- Sound files are named **Artist - Title**, images by their own description. Settings › Saving has a
  name list for each.
- Settings › **Audio & images** has the sound format (as sent, or MP3), the covers, the tags in sound
  and video files, the image format (the original, or WebP and AVIF made PNG or JPG), and the page
  link in images. Each switch is on by default.
- RedDot saves one track at a time, never a whole playlist. A plain right-click stays the page's own.

### Recording a call

Join the call in your browser. RedDot's pill appears at the side and says **Call found**; open it and
press **Record call**. The first time, it asks you to agree that you'll ask everyone first, and links
the recording law of your country.

- While it records, the dock shrinks to the small **REC** pill; open it for Pause, Stop and save, and the
  sound meters. The pill is in the video, so drag it to a corner. To keep RedDot out of the video, turn on
  **Keep RedDot out of the video** in Settings › Calls: the dock hides instead, and the RedDot icon (REC)
  brings it back.
- You can switch tabs. If the call's tab closes, what was recorded saves by itself.
- If the card shows **one more click** (step 2), click the RedDot icon, the one with **GO** on it: the browser
  hands a tab over only after a click on RedDot itself. If RedDot isn't pinned, it's under the puzzle-piece
  button. Alt+Shift+R does the same.
- **In a call window without a toolbar** (Messenger's), step 2 is right-clicking the page: **Record this call**.
  There is no icon there, so the pill stays even with Keep RedDot out of the video on.
- **Picture:** **Whole call** records everything the tab shows. **⌖ Focus**, then click a picture on the page
  (the teacher's shared screen), and the file shows only that picture, filling the frame. When it goes away
  (sharing ends), the file goes back to the whole call by itself. With **Follow share** on, the whole call
  zooms in by itself on a picture the call makes far bigger than the rest, and back out when it shrinks.
  A picture is only as sharp as it is on your screen, so make the shared screen big in the call.
- **People:** **+ Add**, then click someone's picture, and they get a file of their own as well, with the
  call's sound (up to four). It's saved with the call, named after it plus "Person 1".
- **In a desktop app**, right-click the RedDot icon: **Record a call in an app**. The browser asks which
  window to share, and whether to share its sound. Not every app's sound can be shared this way; if it
  can't, the file has the picture only, and the meter shows it.
- **A call RedDot didn't notice:** right-click its icon, **Record the call in this tab**.

A long call needs room: about 2 GB an hour at 1080p while something moves, much less for slides, and the
same again while the file is being built.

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
windows shows whether it's on. A private window keeps what RedDot records in memory, with a limit
of its own that freeing disk space doesn't raise, so a long film may not fit: the card says so
while there's time to save, and a normal window has the whole disk. Wherever the room runs out,
recording stops and says why, and what it has so far can still be saved. Files are built in memory
there too: short ones save side by side, a big one waits for the one before it, and one too big
even on its own is saved in parts ("part 1 of 2"), cut so that no second is lost or repeated.
Settings › Storage & history shows what RedDot holds, and Free up space clears everything in it
that isn't a recording.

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
| Alt+Shift+D | Grab the video under the pointer: a direct copy if there is one, otherwise record it. Over a picture, save its original |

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
npm run e2e:call                  # live calls, end to end
npm run shots                     # the README's pictures, on the demo site (needs ffmpeg)
```

The end-to-end suite loads the extension into Playwright's own Chromium build (branded Chrome
ignores `--load-extension`), plays real videos, sound and pictures on a local test site, and checks every saved file
with ffmpeg: duration, frame order, audio sync, tags and sizes. The look follows
[`docs/design-standard.md`](docs/design-standard.md).

---

## Permissions

| Permission | What uses it |
|---|---|
| Read and change data on all sites | Recording happens inside the page, so RedDot's page script has to run on any site with a video. A part of it runs from the start on every page (see below) |
| Scripting | Adding the dock and the recorder to a page when you open RedDot there |
| Downloads, and opening downloads | Saving files, and Open / Show in folder in History |
| Web requests and navigation | Spotting the video files and streams a page loads (for direct copies), and following a recording across redirects |
| Declarative net request | Letting RedDot read a video served from another site, when the page itself can't hand it over |
| Tab capture | Recording a call's tab when you press Record call, and keeping a background tab's video running while it records (the browser pauses it otherwise; nothing is recorded from that) |
| Offscreen | A hidden page where files are written and saved, and calls are recorded |
| Storage | Settings, recordings in progress, and the history |
| Alarms | The daily tidy-up and update check below |
| Context menus | The items on the icon's right-click menu, Record this call on the pages of call sites, and Save original with RedDot over a picture |
| Microphone | Not asked for until you turn **My mic** on for a call, and used only while one records |

### What runs without you asking

- **On every page, from the start** - a small script keeps a copy of the latest video pieces a page's
  player loads (up to 96 MB for a page, 40 MB on a phone), so Record can include what played before
  you pressed it. They stay in that page's memory and are gone when the video or the page is.
- **On every page, from the start** - a small script notes where the right mouse button goes down, so
  **Save original with RedDot** can appear over a picture a site has covered. The picture is looked at
  only when you pick the item.
- **On every page, from the start** - a small script in the page's own world tells RedDot about sound
  that plays with no player on the page, so it can get a card, and lets Shift + right-click reach the
  browser's menu on sites that block it.
- **Once a day** - unfinished recordings older than your setting (14 days by default) are deleted,
  and, if the daily check is on, one request goes to GitHub for the latest release.
- **On every page, while "Show RedDot when a call starts" is on** - a small script notices that the page is
  in a live call, so the pill can appear. It hears and reads nothing of the call. Settings › Calls turns it off.
- **If you turn on "Open by itself when a page plays a video"** - a small script watches pages for
  a playing video and opens the dock once per page.

Nothing else leaves your browser: no analytics, no ads, no accounts. Recordings stay on your
machine until you save or discard them.

---

## Using it legally

RedDot saves what your browser is already playing. What you save, and whether you have the right
to, is up to you:

- **Save only what you're allowed to:** your own videos, videos whose licence allows it, or
  videos the site lets you download.
- **RedDot doesn't break DRM.** Protected video (most paid streaming) is refused, not recorded.
- **Ask everyone in a call before you record it.** In many places that's the law, not only manners. RedDot
  reminds you and links your country's rules (it guesses the country from your computer's clock; change it
  if it's wrong). It can't tell you whether you may.
- **Recording a video doesn't make it yours.** Copyright and each site's terms still apply to the
  file you save.

RedDot comes with no warranty, and its author isn't liable for how it's used (sections 15 and 16
of the licence).

---

## Credits

<div align="center">
<sub>Creator &amp; maintainer</sub><br>
<a href="https://github.com/uukjtisa"><img src="https://github.com/uukjtisa.png?size=200" width="100" alt=""><br><b>Niccc2007</b></a>
</div>

### Built on

RedDot writes its MP4, M4A and Opus files with [mediabunny](https://github.com/Vanilagy/mediabunny)
1.66.7 (MPL-2.0), vendored unmodified in `extension/vendor/mediabunny` with its licence. It makes MP3s
with mediabunny's [MP3 encoder](https://www.npmjs.com/package/@mediabunny/mp3-encoder) 1.66.7
(MPL-2.0), which contains [LAME](https://lame.sourceforge.io/) 3.100 (LGPL-2.0), in
`extension/vendor/mediabunny-mp3` with both licences; its one change is the import path of the
vendored mediabunny. The name on the About card is set in
[Fraunces](https://github.com/undercasetype/Fraunces) (SIL Open Font Licence 1.1), in
`extension/vendor/signature-about` with its licence. All are compatible with GPL-3.0.

---

## Licence

GPL-3.0 only. See [`LICENSE`](LICENSE). The libraries RedDot is built on and their licences are
listed under [Built on](#built-on).

RedDot's own files carry a few additional terms that section 7 of the GPL allows, in
[`ADDITIONAL-TERMS.md`](ADDITIONAL-TERMS.md):

- keep the notices and the author credit;
- a modified version says it's modified;
- the name "RedDot" and its icon aren't licensed for other versions;
- anyone who adds a warranty covers the author for it.

They take nothing away from what the GPL lets you do.
