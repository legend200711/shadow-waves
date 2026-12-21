/**
 * gl-renderer.js — the GPU path of the Green Screen Studio (WebGL 1, so it runs on nearly every
 * Android phone, tablet and desktop browser).
 *
 * Every frame:
 *   1. the camera frame is uploaded as a texture;
 *   2. MASK pass (half resolution): chroma key, AI mask or clean-plate difference → opacity,
 *      blended with the previous frame's mask for AI / clean plate to stop flicker;
 *   3. edge smoothing: a separable Gaussian blur of the mask;
 *   4. background blur (quarter resolution): the camera with the person cut out, blurred and
 *      re-normalised, so the person does not leave a halo in their own blurred background;
 *   5. COMPOSITE pass to the canvas: background (picture, animation, video, blur, colour or the
 *      camera itself) + the person (spill removed, edge separated), full frame or as a
 *      picture-in-picture inset.
 * The formulas are the ones in keying.js.
 */

const VERT = `
attribute vec2 p; uniform float uFlip; varying vec2 v;
void main(){ v = vec2(p.x*0.5+0.5, uFlip > 0.5 ? 0.5-p.y*0.5 : p.y*0.5+0.5); gl_Position = vec4(p, 0.0, 1.0); }`;

const COMMON = `
precision mediump float; varying vec2 v;
vec3 ycc(vec3 c){ return vec3(dot(c, vec3(.299,.587,.114)), dot(c, vec3(-.168736,-.331264,.5)), dot(c, vec3(.5,-.418688,-.081312))); }
vec3 rgbOf(vec3 y){ return vec3(y.x + 1.402*y.z, y.x - .344136*y.y - .714136*y.z, y.x + 1.772*y.y); }`;

const MASK = COMMON + `
uniform sampler2D uCam, uSeg, uPlate, uPrev;
uniform float uMode, uKeyMag, uA, uB, uTemporal; uniform vec2 uKey, uTexel;
float kd(vec2 uv){ return length(ycc(texture2D(uCam, uv).rgb).yz - uKey) / uKeyMag; }
void main(){
  float a = 1.0;
  if (uMode < 1.5) {
    float d = (kd(v)*2.0 + kd(v+uTexel) + kd(v-uTexel) + kd(v+vec2(uTexel.x,-uTexel.y)) + kd(v+vec2(-uTexel.x,uTexel.y))) / 6.0;
    a = pow(clamp((d - uA) / max(uB, .001), 0.0, 1.0), 1.5);
  } else if (uMode < 2.5) {
    a = smoothstep(uA - uB, uA + uB, texture2D(uSeg, v).r);
  } else {
    vec3 c = ycc(texture2D(uCam, v).rgb), q = ycc(texture2D(uPlate, v).rgb);
    a = smoothstep(uA, uA + uB, length(vec3((c.yz - q.yz) * 3.2, (c.x - q.x) * 1.1)));
  }
  if (uTemporal > 0.0) a = mix(a, texture2D(uPrev, v).r, uTemporal);
  gl_FragColor = vec4(a, a, a, 1.0);
}`;

const BLUR = COMMON + `
uniform sampler2D uTex; uniform vec2 uDir;
void main(){
  vec4 s = texture2D(uTex, v) * .2270270270;
  s += (texture2D(uTex, v + uDir*1.3846153846) + texture2D(uTex, v - uDir*1.3846153846)) * .3162162162;
  s += (texture2D(uTex, v + uDir*3.2307692308) + texture2D(uTex, v - uDir*3.2307692308)) * .0702702703;
  gl_FragColor = s;
}`;

const BGPREP = COMMON + `
uniform sampler2D uCam, uMask; uniform float uExclude;
void main(){ float w = max(1.0 - texture2D(uMask, v).r * uExclude, .02); gl_FragColor = vec4(texture2D(uCam, v).rgb * w, w); }`;

const COMPOSITE = COMMON + `
uniform sampler2D uCam, uMask, uBg, uBgBlur;
uniform float uBgType, uPip, uRadius, uAspect, uSepLo, uSepHi, uSpill, uMatte, uKeyed, uHold;
uniform vec3 uBgColor; uniform vec4 uBgXf, uFg; uniform vec2 uKeyDir;
void main(){
  vec2 f = (v - uFg.xy) / uFg.zw;
  float inside = 1.0;
  if (uPip > 0.5) {
    vec2 hs = 0.5 * uFg.zw * vec2(uAspect, 1.0);
    vec2 q = abs((f - 0.5) * uFg.zw * vec2(uAspect, 1.0)) - hs + uRadius;
    float sd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;
    inside = 1.0 - smoothstep(-.002, .002, sd);
  }
  vec2 fc = clamp(f, 0.0, 1.0);
  float m = 1.0;
  if (uKeyed > 0.5) m = clamp((texture2D(uMask, fc).r - uSepLo) / max(uSepHi - uSepLo, .001), 0.0, 1.0);
  m *= inside * (1.0 - uHold);
  vec3 fg = texture2D(uCam, fc).rgb;
  if (uSpill > 0.0) { vec3 y = ycc(fg); float al = dot(y.yz, uKeyDir); if (al > 0.0) { y.yz -= uKeyDir * al * uSpill; fg = clamp(rgbOf(y), 0.0, 1.0); } }
  vec3 bg;
  if (uBgType < 0.5) bg = texture2D(uCam, v).rgb;
  else if (uBgType < 1.5) bg = texture2D(uBg, v * uBgXf.xy + uBgXf.zw).rgb;
  else if (uBgType < 2.5) { vec4 t = texture2D(uBgBlur, v); bg = t.rgb / max(t.a, .001); }
  else bg = uBgColor;
  vec3 o = mix(bg, fg, m);
  if (uMatte > 0.5) o = vec3(m);
  gl_FragColor = vec4(o, 1.0);
}`;

export class GLRenderer {
  constructor(canvas) {
    const opts = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' };
    const gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
    if (!gl) throw new Error('WebGL unavailable');
    this.kind = 'gpu';
    this.canvas = canvas; this.gl = gl;
    this.lost = false;
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.lost = true; this.onLost?.(); });
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const buf = this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.progs = {
      mask: this.program(MASK), blur: this.program(BLUR), bgprep: this.program(BGPREP), comp: this.program(COMPOSITE),
    };
    this.cam = this.texture(); this.bg = this.texture(); this.seg = this.texture(); this.plate = this.texture();
    for (const t of [this.seg, this.plate, this.bg]) this.fill(t, [0, 0, 0, 255]);
    this.fill(this.seg, [255, 255, 255, 255]);
    this.w = 0; this.h = 0; this.cur = 0;
    this.segVersion = -1; this.bgKey = null; this.camW = 1; this.camH = 1;
  }

  program(frag) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('Program: ' + gl.getProgramInfoLog(p));
    const loc = new Map();
    return { p, u: name => { if (!loc.has(name)) loc.set(name, gl.getUniformLocation(p, name)); return loc.get(name); } };
  }
  texture() {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  fill(t, rgba) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
  }
  target(w, h) {
    const gl = this.gl, tex = this.texture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer unsupported');
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb, w, h };
  }
  freeTargets() {
    const gl = this.gl;
    for (const t of this.targets || []) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    this.targets = [];
  }

  setSize(w, h) {
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.canvas.width = w; this.canvas.height = h;
    this.freeTargets();
    const mw = Math.max(64, Math.round(w / 2)), mh = Math.max(64, Math.round(h / 2));
    const bw = Math.max(32, Math.round(w / 4)), bh = Math.max(32, Math.round(h / 4));
    this.maskRaw = [this.target(mw, mh), this.target(mw, mh)];
    this.maskTmp = this.target(mw, mh); this.maskOut = this.target(mw, mh);
    this.blurA = this.target(bw, bh); this.blurB = this.target(bw, bh);
    this.targets = [...this.maskRaw, this.maskTmp, this.maskOut, this.blurA, this.blurB];
    for (const t of this.maskRaw) this.clear(t, 1);
  }
  clear(t, value) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.clearColor(value, value, value, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  uploadCamera(video) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.cam);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    this.camW = video.videoWidth || video.width || 1; this.camH = video.videoHeight || video.height || 1;
  }
  /** Keeps the current camera frame as the clean plate (empty background). */
  capturePlate(video) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.plate);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
  }
  uploadSeg(mask) {
    if (!mask || mask.version === this.segVersion) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.seg);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, mask.width, mask.height, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, mask.data);
    this.segVersion = mask.version;
  }
  uploadBackground(source, key, dynamic) {
    if (!source || (!dynamic && key === this.bgKey)) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.bg);
    try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source); this.bgKey = key; } catch (e) { console.warn('[studio] background upload', e); }
  }

  pass(prog, target, uniforms, textures) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : this.w, target ? target.h : this.h);
    gl.useProgram(prog.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(prog.u('uFlip'), target ? 0 : 1);
    let unit = 0;
    for (const [name, tex] of Object.entries(textures || {})) {
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.u(name), unit++);
    }
    for (const [name, val] of Object.entries(uniforms || {})) {
      const l = prog.u(name); if (!l) continue;
      if (typeof val === 'number') gl.uniform1f(l, val);
      else if (val.length === 2) gl.uniform2fv(l, val);
      else if (val.length === 3) gl.uniform3fv(l, val);
      else gl.uniform4fv(l, val);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  blur(src, tmp, dst, step) {
    const sx = step / src.w, sy = step / src.h;
    this.pass(this.progs.blur, tmp, { uDir: [sx, 0] }, { uTex: src.tex });
    this.pass(this.progs.blur, dst, { uDir: [0, sy] }, { uTex: tmp.tex });
  }

  /** Draws one frame. s: the frame state the engine prepares (see engine.frameState()). */
  render(s) {
    if (this.lost) return;
    const gl = this.gl;
    this.uploadCamera(s.video);
    if (s.mode === 2) this.uploadSeg(s.seg);
    let maskTex = null;
    if (s.keyed) {
      const prev = this.maskRaw[this.cur], next = this.maskRaw[this.cur ^ 1];
      this.cur ^= 1;
      this.pass(this.progs.mask, next, {
        uMode: s.mode, uKey: [s.key.cb, s.key.cr], uKeyMag: s.key.mag, uA: s.a, uB: s.b,
        uTexel: [1 / this.camW, 1 / this.camH], uTemporal: s.temporal,
      }, { uCam: this.cam, uSeg: this.seg, uPlate: this.plate, uPrev: prev.tex });
      maskTex = next;
      if (s.feather > 0) { this.blur(next, this.maskTmp, this.maskOut, s.feather * 2.2); maskTex = this.maskOut; }
    }
    let bgType = 0;
    const bg = s.bg;
    if (bg.type === 'texture') { this.uploadBackground(bg.source, bg.key, bg.dynamic); bgType = 1; }
    else if (bg.type === 'blur') {
      bgType = 2;
      this.pass(this.progs.bgprep, this.blurA, { uExclude: s.keyed ? 1 : 0 }, { uCam: this.cam, uMask: maskTex ? maskTex.tex : this.cam });
      const rounds = 1 + Math.round(bg.blur * 3);
      for (let i = 0; i < rounds; i++) this.blur(this.blurA, this.blurB, this.blurA, 1 + i * (0.6 + bg.blur * 1.6));
    } else if (bg.type === 'color') bgType = 3;
    // "cover" fit of the background picture
    let xf = [1, 1, 0, 0];
    if (bgType === 1 && bg.w && bg.h) {
      const ao = this.w / this.h, ab = bg.w / bg.h;
      xf = ab > ao ? [ao / ab, 1, (1 - ao / ab) / 2, 0] : [1, ab / ao, 0, (1 - ab / ao) / 2];
    }
    const L = s.layout;
    this.pass(this.progs.comp, null, {
      uBgType: bgType, uBgColor: bg.color || [0, 0, 0], uBgXf: xf,
      uFg: L.pip ? [L.x, L.y, L.w, L.h] : [0, 0, 1, 1], uPip: L.pip ? 1 : 0, uRadius: L.pip ? 0.03 : 0, uAspect: this.w / this.h,
      uSepLo: s.sepLo, uSepHi: s.sepHi, uSpill: s.spill, uKeyDir: s.key.dir, uMatte: s.matte ? 1 : 0, uKeyed: s.keyed ? 1 : 0, uHold: s.hold ? 1 : 0,
    }, { uCam: this.cam, uMask: maskTex ? maskTex.tex : this.cam, uBg: this.bg, uBgBlur: this.blurA.tex });
    if (s.grab) s.grab(this.read());
  }

  /** The frame just drawn, as ImageData (top row first). */
  read() {
    const gl = this.gl, w = this.w, h = this.h;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const out = new ImageData(w, h), row = w * 4;
    for (let y = 0; y < h; y++) out.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    return out;
  }

  destroy() {
    try { this.freeTargets(); this.gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
  }
}
