# LEGENDS Virtual Studio — Green Screen

A green-screen studio for Legends, for the **live camera** (what viewers of a live receive) and
for **recording videos** on the device.

* **Legends live uses it.** Go Live shows the saved look, previews it, has an on/off switch and a
  **Studio** button. The live camera goes through the green screen, and the host has a
  green-screen button to switch effects or capture the empty background mid-live (see
  "Integration in Legends live" below).
* **Feed posting uses it.** The video composer has **Record with Virtual Studio**. After
  recording, **Post to feed** brings the video back to the composer for a caption, and it is
  posted like any other video (see "Posting to the feed" below).
* **No backend changes.** No Firebase rules, Worker routes, database fields, authentication or
  live streaming infrastructure changed. Everything runs on the device.

Open it from **Go Live → Studio**, or directly at `/legends/studio/`. The camera needs
`https://` or `http://localhost`.

## What it does

| Requirement | How |
|---|---|
| Physical green screen removal | Chroma key in the CbCr colour plane: shadows and uneven light on the screen key out together. Spill removal takes the green cast off hair and edges and keeps the brightness |
| Blue screen removal | The same key with a chroma-blue preset |
| Custom chroma key colour | Colour picker, **eyedropper** (tap the backdrop in the preview) and **auto-detect** (reads the colour at the frame's edges) |
| Chroma key intensity controls | Key intensity, Edge softness, Edge smoothing, Foreground separation, Spill removal |
| Edge smoothing | Gaussian blur of the matte (GPU) or a box blur (compatibility renderer) |
| Foreground separation | Shrinks the matte edge (cuts a halo of background away) or grows it (keeps fine edges). Matte view shows white = kept, black = removed |
| Virtual background without a green screen | **AI background**: on-device person segmentation (MediaPipe selfie segmenter, WebAssembly + GPU). Downloaded only when someone picks it |
| Fallback when AI is unavailable | **Clean plate**: step out, the studio captures the empty room, then keeps whatever differs from it. Switched on automatically (with a message) if AI can't load |
| Built-in background library | 8 backgrounds painted in code (no image files, nothing to license): Midnight Stage, Electric Grid, Neon Horizon, Glass Studio, Carbon Hex, Aurora Night, Deep Space, Clean Studio |
| Animated backgrounds | Hyper Grid, Aurora Flow, Warp Stars, Pulse Rings, Particle Drift. Uploaded video loops and GIFs work too |
| Upload custom backgrounds | Pictures (JPG, PNG, WebP, GIF, up to 25 MB) and video loops (up to 200 MB). They stay on the device and are not saved between visits |
| Background blur | The camera is blurred with you cut out first, so you leave no halo in your own blur |
| Camera preview before going live | **Live** mode: preview plus a **Test broadcast**. It sends the processed camera over a real WebRTC connection inside the page, the same way Legends live sends a camera (`addTrack`), and shows what viewers receive (resolution, fps, audio) |
| Background preview before recording | **Record** mode: the preview is exactly what gets recorded |
| Enable/disable effects instantly | **Effects** switch, the `E` key, and **hold-to-compare**. The output track never changes, so nothing restarts |
| Picture-in-picture | Browser picture-in-picture window of the processed camera. Also a **PiP layout** that puts you (keyed) in a corner over the background, with corner and size controls |
| Android, tablets, desktop | Camera opening tries lower qualities and falls back to "any camera". Front/back switch and camera picker. Portrait and landscape. Phone and tablet layout with the preview pinned on top |
| Recording for the feed | WebM (VP9/VP8 + Opus) or MP4 on Safari. Up to 10 minutes, pause/resume, playback, download. The real duration is known (MediaRecorder WebM headers have none) |

## Safety properties

* **Everything is processed on the device.** No frame leaves it. There is no server processing.
* **The microphone is never touched.** The output stream carries the *same* audio track object
  the camera opened, with the same echo-cancellation settings Legends live uses.
* **One stable output track.** Changing effect, background, layout or camera, or switching
  effects off, never replaces the outgoing video track. A WebRTC sender or a MediaRecorder using
  it keeps running. With effects off, frames pass through unchanged.
* **Keeps running in the background.** A worker-driven timer keeps frames flowing when the tab is
  hidden, so a live doesn't freeze when the host switches apps.
* **No new dependencies.** No npm packages, no build step. The only external code is the
  optional AI segmenter (Apache-2.0), pinned to `@mediapipe/tasks-vision@0.10.35`. It is
  fetched on first use of AI mode only: about 0.2 MB of JS, a 13 MB WASM runtime and a 0.25 MB
  model, then cached by the browser. To serve it from the Legends origin like
  `legends/vendor/hls`, copy `vision_bundle.mjs`, `wasm/` and the model, then point
  `AI_SOURCES` in `js/engine/segmenter.js` at them.
* **Local settings only.** The chosen look is remembered in `localStorage`
  (`legends.studio.v1`), and an uploaded picture background in `legends.studio.upload`, so lives
  on this device use it. Nothing is written anywhere else. Video backgrounds are used in the
  studio preview only.

## Graceful degradation

| Missing | What happens |
|---|---|
| WebGL, or the GPU context is lost | Compatibility renderer (Canvas 2D, 480 px). Same formulas, switched automatically |
| AI segmentation (no WASM, offline, CDN blocked, too old) | Clean plate, with a message |
| `canvas.captureStream` | Preview works. Test broadcast and recording are disabled, with the reason shown |
| MediaRecorder | Recording disabled, with the reason shown |
| Camera API, or not https | "Camera not available" with the reason |
| Camera permission refused | How to allow it, plus **Try again** |
| Microphone busy or refused | Camera starts video-only and says so |
| Picture-in-picture API | Button hidden. Safari uses `webkitSetPresentationMode` |

The **Camera → Device check** panel lists what this device supports.

## Files

```
legends/studio/
  index.html                 standalone page
  css/studio.css             studio design (black / midnight blue / electric blue / neon green, glass)
  js/studio.js               the page: Live and Record modes, panels, test broadcast, recording UI
  js/icons.js                line icons
  js/settings.js             remembered look (localStorage)
  js/integration.js          the one call Legends live uses (withGreenScreen) + Go Live helpers
  js/engine/green-screen.js  engine: camera stream in → processed stream out (stable track)
  js/engine/gl-renderer.js   GPU pipeline (WebGL 1): mask → smoothing → background blur → composite
  js/engine/cpu-renderer.js  compatibility pipeline (Canvas 2D)
  js/engine/keying.js        the colour maths (chroma, spill, clean plate, separation, auto-detect)
  js/engine/segmenter.js     on-device AI segmentation, loaded on demand
  js/engine/backgrounds.js   built-in, animated and uploaded backgrounds
  js/engine/camera.js        camera/mic opening with fallbacks and plain-language errors
  js/engine/recorder.js      recording the output to a file
  js/engine/capabilities.js  feature detection
  tests/keying.test.mjs      unit tests of the colour maths (13)
  tests/e2e-studio.cjs       Chromium end-to-end tests with a fake green/blue-screen camera (80)
  package.json               marks the folder as ES modules (no dependencies)
```

## Tests

```
node legends/studio/tests/keying.test.mjs
node legends/studio/tests/e2e-studio.cjs        # Playwright + ffmpeg; SKIP_AI=1 skips the model download
```

The end-to-end test generates a scene with ffmpeg: a "person" (hair, face, white shirt) in front
of a green (then blue) screen, with a shadow band and camera noise. Chromium plays it as its
camera, and the test checks the processed output pixel by pixel. It covers:

* keying for green, blue, custom, auto-detect and eyedropper (shadow removed, person kept);
* instant on/off, hold-to-compare, matte view and sliders;
* every background type, including uploads and bad files;
* PiP layout and the PiP window button;
* the test broadcast: what a WebRTC receiver gets, with the effect and the microphone, and the
  track kept through mode changes and a camera switch;
* recording: decoded with ffmpeg, the effect is in it, it has audio and video, and pauses are
  excluded from the length;
* clean plate, real AI segmentation and the AI fallback;
* the CPU renderer;
* no WebGL, no canvas capture, no camera API, a refused camera and a busy microphone;
* Pixel 7, Galaxy Tab S4 and iPad Pro 11 layouts;
* settings kept on reload.

Screenshots are written to `tests/output/`, which git ignores.

## Integration in Legends live

The integration point is wherever Legends opens the camera, wrapped once by `withGreenScreen()`
(`js/integration.js`). If the creator has no effect switched on, it returns the **original
stream untouched** and creates nothing, so the live behaves exactly as before. If the studio
can't load or start, the original stream is used too.

| Where | What changed |
|---|---|
| `legends/js/services/media.js` `LiveStage.connect` | The camera stream is passed through `withGreenScreen()` (loaded with a dynamic `import()`, so a failure can't break live). The processed track is published, and the microphone is the same track as before |
| `media.js` `flipCamera` | With the green screen on, the new camera feeds it and the outgoing track is unchanged, so no `replaceTrack` on the peers is needed |
| `media.js` `swapOutgoing` (new) | If the GPU is reset and the studio's output track is replaced, the peers get the new track |
| `media.js` `stopLocal` | Also stops the raw camera and the processing |
| `legends/js/views/go-live.js` | Green screen row: the saved look, an on/off switch, a **Studio** button, and a preview with the effect |
| `legends/js/views/live-room.js` | Host/co-host green-screen button (lit when on, `!` when the empty background must be captured): effects on/off, capture the empty background, AI loading status. Shows a message if AI falls back |
| `js/studio.js` | **Done** (back to Go Live) and **Go Live** buttons. Uploaded pictures are kept on the device so lives can use them |

**Privacy hold.** In a live, if AI is still loading or clean plate hasn't been captured yet,
viewers get a fully blurred frame, never the room the creator meant to hide. The hold ends by
itself when AI is ready or once the empty background is captured.

Co-hosts get the same treatment with their own saved look. The host's replay recording draws
the stage, so it includes the effect.

`legends/tests/e2e-live-greenscreen.cjs` tests all of this inside a real Legends live (34
checks, on the Firebase emulators). The existing live, replay, update-recovery and route
suites still pass unchanged.

## Posting to the feed

| Where | What changed |
|---|---|
| `legends/js/views/create.js` (video composer) | **Record with Virtual Studio** button, which opens `studio/?mode=record&return=post`. With `#/create/video?studio=1` it takes the waiting recording and puts it in the composer through the existing `addFiles`. The upload and post flow is unchanged. If the file has no duration, the recorder's length is used |
| `js/handoff.js` (new) | Keeps the recording in this browser's IndexedDB (`legends-studio`) between the two pages. The composer takes it once and it is deleted. Copies older than a day are ignored. Nothing is uploaded until the creator presses **Post** |
| `js/engine/recorder.js` `finalizeRecording` | WebM from MediaRecorder has no duration or seek index. The file is rebuilt with both, using the replay WebM tools (`legends/js/media/webm.js`). The feed player then shows the length and can seek. MP4 (Safari) is kept as recorded |
| `js/studio.js` | **Post to feed** is active. Opened from the composer, the studio starts in Record mode with **Back to post** |

`legends/tests/e2e-studio-post.cjs` covers the flow end to end (17 checks, on the emulators):
record → seekable file → composer → post with duration and cover → the hand-off is used once.

## Known limits

* AI quality depends on the device. It is best with good light and one person. On slow phones
  it segments at 15 fps, and the video stays at full frame rate.
* Clean plate needs a still camera and steady light. It is the fallback, not the
  recommendation.
* Safari records MP4 and older iOS versions may not record at all. The studio then disables
  recording and says why.
* Firefox has no picture-in-picture API for pages (it has its own PiP button on videos), so
  the button is hidden there.
* The tests run in Chromium (desktop, plus Android and iPad emulation). Real Safari, Firefox and
  physical phones haven't been tested yet.
