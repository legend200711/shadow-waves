# LEGENDS Virtual Studio — Green Screen

An isolated green-screen studio for Legends. It works on the **live camera** (what viewers of a
live receive) and on **video recording for the feed**. It is a development build, kept apart from
the app:

* **Only new files**, all under `legends/studio/`. No existing file was changed.
* **Not connected to Legends.** The Legends app doesn't import it, link to it or load it. It
  uses no Firebase, no Worker, no database, no authentication and no streaming code. Nothing is
  uploaded and nothing is broadcast beyond the page itself.
* **Not deployed.** It lives only on the development branch.

Open it by serving the repository root and going to `/legends/studio/`. The camera needs
`https://` or `http://localhost`. Example: `npx http-server -p 8080` from the repo root, then
`http://localhost:8080/legends/studio/`.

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
  (`legends.studio.v1`). Nothing is written anywhere else.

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
  js/integration.js          one-call adapter for a LATER integration (not used by the app)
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

## Integration plan (NOT applied — waiting for approval)

**Safest integration point:** wherever Legends opens the camera. Wrap the stream once with
`withGreenScreen()` from `js/integration.js`. If the creator hasn't switched an effect on, it
returns the **original stream untouched** and creates nothing, so behaviour stays exactly as
today. If the studio fails to start, it also returns the original stream.

1. **Live** (`legends/js/services/media.js`, `LiveStage.connect`, the `getUserMedia` around
   line 104): wrap the stream, keep the raw camera stream to stop later, and publish
   `gs.stream`. The senders, `setCam` (`track.enabled`), the mic and the host's replay recorder
   all work unchanged on the processed track.
2. **Flip camera** (`media.js` `flipCamera`, around line 372): when the green screen is active,
   call `gs.replaceVideoTrack(next)` and stop the old raw track. There is no `replaceTrack` on
   the peers, because the outgoing track doesn't change.
3. **Stop** (`media.js` `stopLocal`): also stop the raw camera track and call `gs.stop()`.
4. **Go Live preview** (`legends/js/views/go-live.js:33`): add a "Virtual studio" button that
   opens the studio (or embed the engine on the preview `<video>`). The look chosen there is
   what `withGreenScreen()` applies when the live starts.
5. **Feed recording** (`legends/js/views/create.js`, video composer): add "Record with Virtual
   Studio". The recorder's `File` goes to the existing `addFiles([file])`. Use the recorder's
   `durationMs` when `probeVideo` reports no duration (MediaRecorder WebM files have none).

No Firebase rules, Worker routes, database fields or streaming infrastructure would change for
any of these steps.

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
