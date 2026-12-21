/**
 * webm.js — WebM (Matroska) tools for LEGENDS live replays and clips.
 * Pure JavaScript on Uint8Arrays: no DOM, so it runs in browsers and in Node tests.
 *
 *  • WebmIndexer     reads a MediaRecorder WebM stream while it is being recorded, chunk by
 *                    chunk, and notes the header, every cluster and every video key frame.
 *  • buildReplayHead builds the start of the stored replay (SeekHead, an Info with the real
 *                    Duration, the Tracks) in exactly the space the recording reserved for it,
 *                    plus the Cues (seek index) appended at the end. Browsers' recordings have
 *                    neither a duration nor an index; the stored file is a normal seekable WebM.
 *  • readReplayIndex / cutClip
 *                    copy a time range out of a stored replay without re-encoding: from the key
 *                    frame at or before the start, re-timed to start at 0, with its own Cues.
 *
 * Stored replay layout (RESERVE bytes are kept free in front of the recorded clusters):
 *   [EBML header][Segment id + 8-byte size][SeekHead · Info · Tracks · Void][clusters…][Cues]
 * Every recorded byte from the first cluster on sits exactly `reserve` bytes later in the
 * stored file. That is what lets a replay be uploaded in equal-sized parts while it is being
 * recorded (R2 multipart uploads need equal parts): only the first part, which holds the
 * rebuilt header, and the last one, which ends with the Cues, wait for the end of the live.
 * Recorders write each cluster with an "unknown" size; once a cluster has ended its real size
 * is written over that field (same 8 bytes, see `patches`), so the stored file is a plain WebM
 * with every size known.
 */

export const ID = {
  EBML: 0x1A45DFA3, DocType: 0x4282,
  Segment: 0x18538067,
  SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
  Info: 0x1549A966, TimecodeScale: 0x2AD7B1, Duration: 0x4489, MuxingApp: 0x4D80, WritingApp: 0x5741,
  Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackType: 0x83, CodecID: 0x86,
  Video: 0xE0, PixelWidth: 0xB0, PixelHeight: 0xBA,
  Cluster: 0x1F43B675, Timecode: 0xE7, SimpleBlock: 0xA3, BlockGroup: 0xA0, Block: 0xA1, ReferenceBlock: 0xFB,
  Cues: 0x1C53BB6B, CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7, CueTrack: 0xF7,
  CueClusterPosition: 0xF1, CueRelativePosition: 0xF0,
  Void: 0xEC, Tags: 0x1254C367, Chapters: 0x1043A770, Attachments: 0x1941A469,
};
// Level-1 elements: one of these ends a cluster of unknown size.
const TOP_LEVEL = new Set([ID.SeekHead, ID.Info, ID.Tracks, ID.Cluster, ID.Cues, ID.Tags, ID.Chapters, ID.Attachments]);

/** Space kept free in front of the recorded clusters for the rebuilt header. */
export const RESERVE = 4096;

export class WebmError extends Error {}

/* ═══════════════ Reading EBML ═══════════════ */

/** Element id at b[p] (marker bits kept, as ids are written): { id, len } or null if incomplete. */
export function readId(b, p) {
  if (p >= b.length) return null;
  const first = b[p];
  let len = 1, mask = 0x80;
  while (len <= 4 && !(first & mask)) { len++; mask >>= 1; }
  if (len > 4) throw new WebmError(`Bad element id at ${p}`);
  if (p + len > b.length) return null;
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + b[p + i];
  return { id, len };
}

/** Element size at b[p]: { size, len, unknown } (size -1 when unknown) or null if incomplete. */
export function readSize(b, p) {
  if (p >= b.length) return null;
  const first = b[p];
  let len = 1, mask = 0x80;
  while (len <= 8 && !(first & mask)) { len++; mask >>= 1; }
  if (len > 8) throw new WebmError(`Bad element size at ${p}`);
  if (p + len > b.length) return null;
  let v = first & (mask - 1), ones = v === mask - 1;
  for (let i = 1; i < len; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xff) ones = false; }
  return ones ? { size: -1, len, unknown: true } : { size: v, len, unknown: false };
}

const readUint = (b, p, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[p + i]; return v; };
function readFloat(b, p, n) {
  const dv = new DataView(b.buffer, b.byteOffset + p, n);
  return n === 4 ? dv.getFloat32(0) : dv.getFloat64(0);
}
const readString = (b, p, n) => { let s = ''; for (let i = 0; i < n && b[p + i]; i++) s += String.fromCharCode(b[p + i]); return s; };

/** Children of a fully buffered element payload b[start, end): [{ id, start, end, data }]. */
function children(b, start, end) {
  const out = [];
  let p = start;
  while (p < end) {
    const i = readId(b, p); if (!i) break;
    const s = readSize(b, p + i.len); if (!s || s.unknown) break;
    const data = p + i.len + s.len;
    out.push({ id: i.id, start: p, data, end: data + s.size });
    p = data + s.size;
  }
  return out;
}

/** The parts of a block payload we need: track, timecode (relative to the cluster), flags. */
function blockHead(b, p) {
  const t = readSize(b, p); // track number is a vint like a size
  if (!t || t.unknown) return null;
  if (p + t.len + 3 > b.length) return null;
  const rel = ((b[p + t.len] << 8) | b[p + t.len + 1]) << 16 >> 16; // signed 16-bit
  return { track: t.size, trackLen: t.len, rel, flags: b[p + t.len + 2] };
}

function parseInfo(b, start, end) {
  const info = { timecodeScale: 1000000, duration: null };
  for (const c of children(b, start, end)) {
    if (c.id === ID.TimecodeScale) info.timecodeScale = readUint(b, c.data, c.end - c.data);
    if (c.id === ID.Duration) info.duration = readFloat(b, c.data, c.end - c.data);
  }
  return info;
}
function parseTracks(b, start, end) {
  const tracks = [];
  for (const e of children(b, start, end)) {
    if (e.id !== ID.TrackEntry) continue;
    const t = { number: 0, type: 0, codec: '', width: 0, height: 0 };
    for (const c of children(b, e.data, e.end)) {
      if (c.id === ID.TrackNumber) t.number = readUint(b, c.data, c.end - c.data);
      if (c.id === ID.TrackType) t.type = readUint(b, c.data, c.end - c.data);
      if (c.id === ID.CodecID) t.codec = readString(b, c.data, c.end - c.data);
      if (c.id === ID.Video) for (const v of children(b, c.data, c.end)) {
        if (v.id === ID.PixelWidth) t.width = readUint(b, v.data, v.end - v.data);
        if (v.id === ID.PixelHeight) t.height = readUint(b, v.data, v.end - v.data);
      }
    }
    tracks.push(t);
  }
  return tracks;
}
function docTypeOf(b, start, end) {
  for (const c of children(b, start, end)) if (c.id === ID.DocType) return readString(b, c.data, c.end - c.data);
  return '';
}

/* ═══════════════ Writing EBML ═══════════════ */

function idBytes(id) {
  const out = [];
  for (let x = id; x > 0; x = Math.floor(x / 256)) out.unshift(x % 256);
  return out;
}
/** Size vint; minimal length unless `len` is given (an all-ones value means "unknown", so it is avoided). */
function sizeBytes(n, len = 0) {
  if (!len) { len = 1; while (len < 8 && n >= 2 ** (7 * len) - 1) len++; }
  if (n >= 2 ** (7 * len) - 1) throw new WebmError(`Size ${n} does not fit ${len} bytes`);
  const out = new Array(len);
  let x = n;
  for (let i = len - 1; i >= 0; i--) { out[i] = x % 256; x = Math.floor(x / 256); }
  out[0] |= 0x80 >> (len - 1);
  return out;
}
function uintBytes(n, fixed = 0) {
  const out = [];
  let x = Math.max(0, Math.floor(n));
  do { out.unshift(x % 256); x = Math.floor(x / 256); } while (x > 0);
  while (out.length < fixed) out.unshift(0);
  return out;
}
function floatBytes(v) {
  const dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, v);
  return [...new Uint8Array(dv.buffer)];
}
const strBytes = s => [...s].map(ch => ch.charCodeAt(0) & 0x7f);
/** An element as a byte array; payload is an array of numbers or a Uint8Array. */
function el(id, payload) { return [...idBytes(id), ...sizeBytes(payload.length), ...payload]; }
const uintEl = (id, n, fixed) => el(id, uintBytes(n, fixed));

/** A Void element of exactly n bytes (n ≥ 2). */
function voidEl(n) {
  if (n < 2) throw new WebmError('Not enough room for the replay header');
  const sizeLen = n >= 9 ? 8 : 1;
  const out = new Uint8Array(n);
  out[0] = ID.Void;
  out.set(sizeBytes(n - 1 - sizeLen, sizeLen), 1);
  return out;
}

function concatBytes(list) {
  const total = list.reduce((a, x) => a + x.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const x of list) { out.set(x, p); p += x.length; }
  return out;
}

/* ═══════════════ WebmIndexer — a recording as it is being made ═══════════════ */

/**
 * Feed it the recorder's chunks in order. push() returns
 *   cues       video key frames found in that chunk:
 *              { t (timecode units), cluster (raw offset of the Cluster), rel (offset of the block
 *              inside the cluster's payload), at (raw offset of the block) }
 *   patches    clusters that ended in that chunk: { at, size } — write `size` as an 8-byte size
 *              at raw offset `at` (over the cluster's "unknown" size); see applyPatches
 *   safeEnd    the stream can be cut there and stay valid (every byte before it belongs to a
 *              complete element)
 *   closedEnd  bytes before it are final: complete, and every cluster that starts before it has
 *              its patch (the open cluster's size is only known once it ends)
 *   open       the open cluster, { sizeAt, data }, for closingPatch() at the end of a recording
 *   lastTime   the latest block time, and `header` once it is known.
 */
export class WebmIndexer {
  constructor() {
    this.total = 0;
    this.buf = new Uint8Array(0);
    this.bufAt = 0;          // raw offset of buf[0]
    this.pos = 0;            // raw offset of the next element to read
    this.inSegment = false;
    this.cluster = null;     // { pos, data, tc, end, sizeAt, patch }
    this.h = { ebmlHeader: null, docType: '', segmentStart: -1, segmentData: -1, info: null, tracks: null, tracksBytes: null };
    this.header = null;
    this.video = null;       // video track number
    this.safeEnd = 0;
    this.lastTime = -1;      // latest block time (timecode units)
    this.cues = [];
  }

  push(chunk) {
    const add = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    const merged = new Uint8Array(this.buf.length + add.length);
    merged.set(this.buf); merged.set(add, this.buf.length);
    this.buf = merged;
    this.total += add.length;
    this.drop();
    const out = { cues: [], patches: [] };
    this.parse(out);
    this.drop();
    return { ...out, safeEnd: this.safeEnd, closedEnd: this.closedEnd, open: this.open, lastTime: this.lastTime, header: this.header };
  }
  /** Bytes before this are final (see push). */
  get closedEnd() { return this.cluster?.patch ? this.cluster.pos : this.safeEnd; }
  /** The open cluster whose size is still to be written, or null. */
  get open() { return this.cluster?.patch ? { sizeAt: this.cluster.sizeAt, data: this.cluster.data } : null; }
  closeCluster(at, out) {
    const c = this.cluster;
    this.cluster = null;
    if (c.patch) out.patches.push({ at: c.sizeAt, size: at - c.data });
  }
  /** Bytes before `pos` are never needed again. */
  drop() {
    if (this.pos <= this.bufAt) return;
    const cut = Math.min(this.pos - this.bufAt, this.buf.length);
    this.buf = this.buf.subarray(cut);
    this.bufAt += cut;
  }
  get timecodeScale() { return this.h.info?.timecodeScale || 1000000; }
  /** Milliseconds from timecode units. */
  ms(units) { return units * this.timecodeScale / 1e6; }

  parse(out) {
    for (;;) {
      if (this.pos <= this.total) this.safeEnd = Math.max(this.safeEnd, this.pos);
      if (this.pos < this.bufAt) throw new WebmError('Indexer fell behind its buffer');
      const b = this.buf, at = this.pos - this.bufAt;
      if (at >= b.length) return;
      const i = readId(b, at); if (!i) return;
      const s = readSize(b, at + i.len); if (!s) return;
      const hdr = i.len + s.len, id = i.id;
      const whole = () => !s.unknown && at + hdr + s.size <= b.length;

      if (!this.inSegment) {
        if (id === ID.EBML) {
          if (!whole()) return;
          this.h.ebmlHeader = b.slice(at, at + hdr + s.size);
          this.h.docType = docTypeOf(b, at + hdr, at + hdr + s.size);
          this.pos += hdr + s.size;
        } else if (id === ID.Segment) {
          this.h.segmentStart = this.pos; this.h.segmentData = this.pos + hdr;
          this.inSegment = true; this.pos += hdr;
        } else {
          if (s.unknown) throw new WebmError('Unexpected element before the Segment');
          this.pos += hdr + s.size;
        }
        continue;
      }

      // A cluster of unknown size ends at the next level-1 element; a known size ends by itself.
      if (this.cluster && (TOP_LEVEL.has(id) || this.pos >= this.cluster.end)) this.closeCluster(this.pos, out);

      if (id === ID.Cluster) {
        if (!this.header) this.makeHeader(this.pos);
        this.cluster = {
          pos: this.pos, data: this.pos + hdr, tc: 0, end: s.unknown ? Infinity : this.pos + hdr + s.size,
          // An unknown size written in 8 bytes can be replaced by the real size in place.
          sizeAt: this.pos + i.len, patch: s.unknown && s.len === 8,
        };
        this.pos += hdr;
        continue;
      }
      if (this.cluster && id === ID.Timecode) {
        if (!whole()) return;
        this.cluster.tc = readUint(b, at + hdr, s.size);
        this.pos += hdr + s.size;
        continue;
      }
      if (this.cluster && id === ID.SimpleBlock) {
        if (s.unknown) throw new WebmError('SimpleBlock of unknown size');
        const bh = blockHead(b, at + hdr); if (!bh) return;
        this.block(bh.track, this.cluster.tc + bh.rel, !!(bh.flags & 0x80), out);
        this.pos += hdr + s.size;
        continue;
      }
      if (this.cluster && id === ID.BlockGroup) {
        if (!whole()) return;
        let bh = null, ref = false;
        for (const c of children(b, at + hdr, at + hdr + s.size)) {
          if (c.id === ID.Block) bh = blockHead(b, c.data);
          if (c.id === ID.ReferenceBlock) ref = true;
        }
        if (bh) this.block(bh.track, this.cluster.tc + bh.rel, !ref, out);
        this.pos += hdr + s.size;
        continue;
      }
      if (id === ID.Info || id === ID.Tracks) {
        if (!whole()) return;
        if (id === ID.Info) this.h.info = parseInfo(b, at + hdr, at + hdr + s.size);
        else { this.h.tracks = parseTracks(b, at + hdr, at + hdr + s.size); this.h.tracksBytes = b.slice(at, at + hdr + s.size); }
        this.pos += hdr + s.size;
        continue;
      }
      if (s.unknown) throw new WebmError(`Element 0x${id.toString(16)} of unknown size`);
      this.pos += hdr + s.size; // SeekHead, Void, Cues, Tags, PrevSize … are not needed
    }
  }
  block(track, time, key, out) {
    if (time > this.lastTime) this.lastTime = time;
    if (track !== this.video || !key) return;
    const cue = { t: time, cluster: this.cluster.pos, rel: this.pos - this.cluster.data, at: this.pos };
    this.cues.push(cue); out.cues.push(cue);
  }
  makeHeader(firstCluster) {
    const { ebmlHeader, docType, segmentStart, segmentData, info, tracks, tracksBytes } = this.h;
    if (!ebmlHeader || !tracksBytes || segmentData < 0) throw new WebmError('The recording has no WebM header');
    if (!/^(webm|matroska)$/.test(docType)) throw new WebmError(`Not a WebM recording (${docType || 'no DocType'})`);
    const v = tracks.find(t => t.type === 1), a = tracks.find(t => t.type === 2);
    this.video = v ? v.number : null;
    this.header = {
      ebmlHeader, docType, segmentStart, segmentData, firstCluster,
      timecodeScale: info?.timecodeScale || 1000000,
      tracksBytes, tracks,
      video: v ? { number: v.number, codec: v.codec, width: v.width, height: v.height } : null,
      audio: a ? { number: a.number, codec: a.codec } : null,
    };
  }
}

/* ═══════════════ The stored replay ═══════════════ */

/** The patch that ends the open cluster (push().open) where the recording ends, or null. */
export const closingPatch = (open, rawEnd) => (open ? { at: open.sizeAt, size: rawEnd - open.data } : null);

/**
 * Writes cluster sizes into `bytes`, which hold the recording from raw offset `start` (changed in
 * place and returned). A size field split between two pieces is written into each piece.
 */
export function applyPatches(bytes, start, patches) {
  const end = start + bytes.length;
  for (const p of patches) {
    if (!p || p.at + 8 <= start || p.at >= end) continue;
    const field = sizeBytes(p.size, 8);
    for (let i = 0; i < 8; i++) {
      const q = p.at + i - start;
      if (q >= 0 && q < bytes.length) bytes[q] = field[i];
    }
  }
  return bytes;
}

function cuesElement(cues, track, position) {
  const points = cues.map(c => el(ID.CuePoint, [
    ...uintEl(ID.CueTime, c.t),
    ...el(ID.CueTrackPositions, [
      ...uintEl(ID.CueTrack, track),
      ...uintEl(ID.CueClusterPosition, position(c.cluster)),
      ...uintEl(ID.CueRelativePosition, c.rel),
    ]),
  ]));
  return Uint8Array.from(el(ID.Cues, points.flat()));
}

/* Header of a WebM file: EBML header, Segment (8-byte size) and SeekHead · Info · Tracks,
   padded with a Void. Positions are relative to the Segment payload. The Info always has the
   same length (Duration is a float64) and seek positions use 8 bytes each, so the header's
   size never depends on the values written into it. */
const seekEl = (id, pos) => el(ID.Seek, [...el(ID.SeekID, idBytes(id)), ...uintEl(ID.SeekPosition, pos, 8)]);
const SEEKHEAD_LEN = el(ID.SeekHead, [...seekEl(ID.Info, 0), ...seekEl(ID.Tracks, 0), ...seekEl(ID.Cues, 0)]).length;
function infoEl(timecodeScale, durationUnits, app) {
  return el(ID.Info, [
    ...uintEl(ID.TimecodeScale, timecodeScale),
    ...el(ID.MuxingApp, strBytes(app)),
    ...el(ID.WritingApp, strBytes(app)),
    ...el(ID.Duration, floatBytes(durationUnits)),
  ]);
}
/** The smallest header length for these pieces (with a 2-byte Void). */
function minHeadLength(ebmlHeader, tracksBytes, timecodeScale, app) {
  return ebmlHeader.length + 12 + SEEKHEAD_LEN + infoEl(timecodeScale, 0, app).length + tracksBytes.length + 2;
}
function fileHead({ ebmlHeader, tracksBytes, timecodeScale, durationUnits, segmentSize, cuesPos, length, app }) {
  const segData = ebmlHeader.length + 12;
  const info = infoEl(timecodeScale, durationUnits, app);
  const infoPos = SEEKHEAD_LEN, tracksPos = infoPos + info.length;
  const seekHead = el(ID.SeekHead, [...seekEl(ID.Info, infoPos), ...seekEl(ID.Tracks, tracksPos), ...seekEl(ID.Cues, cuesPos)]);
  const fill = length - (segData + seekHead.length + info.length + tracksBytes.length);
  if (fill < 2) throw new WebmError('Not enough room for the replay header');
  return concatBytes([ebmlHeader, Uint8Array.from([...idBytes(ID.Segment), ...sizeBytes(segmentSize, 8)]),
    Uint8Array.from(seekHead), Uint8Array.from(info), tracksBytes, voidEl(fill)]);
}

/**
 * The rebuilt start of a stored replay and the Cues that end it.
 *   header  — WebmIndexer.header
 *   rawEnd  — where the recording ends (WebmIndexer.safeEnd at the end of the live)
 *   cues    — every cue point, lastTime — the latest block time (timecode units)
 * Returns { head (exactly header.firstCluster + reserve bytes), tail (the Cues), total, durationMs }.
 * The stored file = head + recording[firstCluster, rawEnd) (with every patch applied) + tail.
 */
export function buildReplayHead(header, { rawEnd, cues, lastTime, reserve = RESERVE, app = 'LEGENDS', frameMs = 40 }) {
  if (!header) throw new WebmError('Nothing was recorded');
  if (rawEnd <= header.firstCluster) throw new WebmError('Nothing was recorded');
  const E = header.ebmlHeader.length, segData = E + 12;
  const scale = header.timecodeScale;
  const position = rawPos => rawPos + reserve - segData;
  const kept = cues.filter(c => (c.at ?? c.cluster) < rawEnd); // a key frame cut off by a crash is left out
  const tail = cuesElement(kept, header.video?.number || 1, position);
  const total = rawEnd + reserve + tail.length;
  const durationUnits = Math.max(0, lastTime) + frameMs * 1e6 / scale;
  const head = fileHead({
    ebmlHeader: header.ebmlHeader, tracksBytes: header.tracksBytes, timecodeScale: scale, durationUnits,
    segmentSize: total - segData, cuesPos: rawEnd + reserve - segData, length: header.firstCluster + reserve, app,
  });
  return { head, tail, total, durationMs: durationUnits * scale / 1e6 };
}

/**
 * Byte ranges of the recording that make up part n (1-based) of a stored replay, for parts
 * after the first: part n holds stored bytes [(n-1)·P, n·P), i.e. recorded bytes shifted by reserve.
 */
export function partRawRange(n, partSize, reserve = RESERVE) {
  if (n < 2) throw new WebmError('Part 1 holds the rebuilt header');
  return [(n - 1) * partSize - reserve, n * partSize - reserve];
}

/* ═══════════════ Clips from a stored replay ═══════════════ */

/**
 * Reads what cutting needs from a stored WebM: header pieces and the key frame index.
 * source = { size, read(start, end) → Promise<Uint8Array> } (end exclusive).
 */
export async function readReplayIndex(source, { maxScan = 300 * 1024 * 1024 } = {}) {
  const first = await source.read(0, Math.min(source.size, 256 * 1024));
  let p = 0;
  const e = readId(first, 0), es = e && readSize(first, e.len);
  if (!e || e.id !== ID.EBML || !es) throw new WebmError('Not a WebM file');
  const ebmlHeader = first.slice(0, e.len + es.len + es.size);
  const docType = docTypeOf(first, e.len + es.len, ebmlHeader.length);
  p = ebmlHeader.length;
  const sg = readId(first, p), ss = sg && readSize(first, p + sg.len);
  if (!sg || sg.id !== ID.Segment || !ss) throw new WebmError('Not a WebM file');
  const segData = p + sg.len + ss.len;
  const segEnd = ss.unknown ? source.size : Math.min(source.size, segData + ss.size);
  p = segData;
  let info = null, tracks = null, tracksBytes = null, cuesRel = null, firstCluster = null;
  while (p < first.length) {
    const i = readId(first, p), s = i && readSize(first, p + i.len);
    if (!i || !s) break;
    const data = p + i.len + s.len, end = data + s.size;
    if (i.id === ID.Cluster) { firstCluster = p; break; }
    if (s.unknown || end > first.length) break;
    if (i.id === ID.Info) info = parseInfo(first, data, end);
    if (i.id === ID.Tracks) { tracks = parseTracks(first, data, end); tracksBytes = first.slice(p, end); }
    if (i.id === ID.SeekHead) for (const sk of children(first, data, end)) {
      if (sk.id !== ID.Seek) continue;
      let sid = null, spos = null;
      for (const c of children(first, sk.data, sk.end)) {
        if (c.id === ID.SeekID) sid = readUint(first, c.data, c.end - c.data);
        if (c.id === ID.SeekPosition) spos = readUint(first, c.data, c.end - c.data);
      }
      if (sid === ID.Cues) cuesRel = spos;
    }
    p = end;
  }
  if (!tracks || firstCluster == null) throw new WebmError('The replay header could not be read');
  const scale = info?.timecodeScale || 1000000;
  const v = tracks.find(t => t.type === 1);
  const index = {
    ebmlHeader, docType, segmentData: segData, segmentEnd: segEnd, firstCluster, timecodeScale: scale,
    durationMs: info?.duration != null ? info.duration * scale / 1e6 : null,
    tracks, tracksBytes, video: v || null, cues: [], cuesAt: null,
  };
  if (cuesRel != null) {
    const at = segData + cuesRel;
    const h = await source.read(at, Math.min(source.size, at + 16));
    const ci = readId(h, 0), cs = ci && readSize(h, ci.len);
    if (ci && ci.id === ID.Cues && cs && !cs.unknown) {
      const all = await source.read(at, Math.min(source.size, at + ci.len + cs.len + cs.size));
      for (const cp of children(all, ci.len + cs.len, all.length)) {
        if (cp.id !== ID.CuePoint) continue;
        let t = null, track = null, cluster = null, rel = 0;
        for (const c of children(all, cp.data, cp.end)) {
          if (c.id === ID.CueTime) t = readUint(all, c.data, c.end - c.data);
          if (c.id === ID.CueTrackPositions) for (const x of children(all, c.data, c.end)) {
            if (x.id === ID.CueTrack) track = readUint(all, x.data, x.end - x.data);
            if (x.id === ID.CueClusterPosition) cluster = segData + readUint(all, x.data, x.end - x.data);
            if (x.id === ID.CueRelativePosition) rel = readUint(all, x.data, x.end - x.data);
          }
        }
        if (t != null && cluster != null && (!v || track == null || track === v.number)) index.cues.push({ t, cluster, rel });
      }
      index.cuesAt = at;
    }
  }
  if (!index.cues.length) {
    // No seek index (not a LEGENDS replay): find the key frames by reading the clusters.
    if (source.size > maxScan) throw new WebmError('This video has no seek index, so clips can\'t be cut from it.');
    const ix = new WebmIndexer();
    const STEP = 2 * 1024 * 1024;
    for (let at = 0; at < segEnd; at += STEP) ix.push(await source.read(at, Math.min(segEnd, at + STEP)));
    index.cues = ix.cues;
    if (index.durationMs == null && ix.lastTime >= 0) index.durationMs = ix.ms(ix.lastTime) + 40;
  }
  index.cues.sort((a, b) => a.t - b.t);
  return index;
}

/** Key frame times (ms) of an index: where a clip can start. */
export const keyframeTimes = index => index.cues.map(c => c.t * index.timecodeScale / 1e6);

/** Parse the clusters in bytes b (which start at a Cluster) into blocks with absolute times. */
function blocksIn(b) {
  const out = [];
  let p = 0, tc = 0, clusterEnd = Infinity;
  while (p < b.length) {
    const i = readId(b, p), s = i && readSize(b, p + i.len);
    if (!i || !s) break;
    const hdr = i.len + s.len;
    if (p >= clusterEnd && i.id !== ID.Cluster) clusterEnd = Infinity;
    if (i.id === ID.Cluster) { tc = 0; clusterEnd = s.unknown ? Infinity : p + hdr + s.size; p += hdr; continue; }
    if (s.unknown) break;
    const end = p + hdr + s.size;
    if (end > b.length) break; // cut off at the end of the range
    if (i.id === ID.Timecode) tc = readUint(b, p + hdr, s.size);
    else if (i.id === ID.SimpleBlock) {
      const bh = blockHead(b, p + hdr);
      if (bh) out.push({ simple: true, track: bh.track, time: tc + bh.rel, key: !!(bh.flags & 0x80), start: p, hdr, end, tcAt: p + hdr + bh.trackLen });
    } else if (i.id === ID.BlockGroup) {
      let bh = null, ref = false, tcAt = 0;
      for (const c of children(b, p + hdr, end)) {
        if (c.id === ID.Block) { bh = blockHead(b, c.data); if (bh) tcAt = c.data + bh.trackLen; }
        if (c.id === ID.ReferenceBlock) ref = true;
      }
      if (bh) out.push({ simple: false, track: bh.track, time: tc + bh.rel, key: !ref, start: p, hdr, end, tcAt });
    } else if (TOP_LEVEL.has(i.id)) break; // Cues / Tags after the last cluster
    p = end;
  }
  return out;
}

/**
 * Cut [startMs, endMs] out of a stored replay without re-encoding. The clip starts at the key
 * frame at or before startMs (its `startMs` says where exactly) and is re-timed to start at 0.
 * Returns { parts: Uint8Array[] (the file, in order), size, startMs, endMs, durationMs, width, height }.
 */
export async function cutClip(source, index, { startMs, endMs, onProgress, app = 'LEGENDS' } = {}) {
  if (!(endMs > startMs)) throw new WebmError('The clip must end after it starts');
  if (!index.video) throw new WebmError('The replay has no video');
  const scale = index.timecodeScale, toU = ms => ms * 1e6 / scale;
  const cues = index.cues;
  if (!cues.length) throw new WebmError('The replay has no key frames');
  let k = 0;
  for (let i = 0; i < cues.length; i++) if (cues[i].t <= toU(startMs)) k = i;
  const from = cues[k];
  // Read one key frame interval past the end, so audio stored just after it is included.
  const after = cues.find(c => c.t > toU(endMs + 1000) && c.cluster > from.cluster);
  const byteEnd = after ? after.cluster : (index.cuesAt || index.segmentEnd);
  const span = byteEnd - from.cluster;
  const STEP = 4 * 1024 * 1024, pieces = [];
  for (let at = from.cluster; at < byteEnd; at += STEP) {
    pieces.push(await source.read(at, Math.min(byteEnd, at + STEP)));
    onProgress?.(Math.min(1, (at + STEP - from.cluster) / span));
  }
  const b = pieces.length === 1 ? pieces[0] : concatBytes(pieces);
  const t0 = from.t, tEnd = toU(endMs);
  let started = false;
  const kept = [];
  for (const blk of blocksIn(b)) {
    if (blk.time < t0 || blk.time > tEnd) continue;
    if (blk.track === index.video.number) {
      if (!started) { if (!blk.key) continue; started = true; }
    } else if (!started) continue; // audio starts with the first video frame
    kept.push(blk);
  }
  if (!kept.length) throw new WebmError('No frames in that part of the replay');
  const last = kept.reduce((m, x) => Math.max(m, x.time), 0);
  const durationUnits = last - t0 + toU(40);

  // Clusters: a new one at each video key frame, or before a relative timecode would overflow.
  const groups = [];
  for (const blk of kept) {
    const t = blk.time - t0, g = groups.at(-1);
    if (!g || (blk.key && blk.track === index.video.number && blk !== g.blocks[0]) || t - g.tc > 30000) groups.push({ tc: t, blocks: [blk] });
    else g.blocks.push(blk);
  }
  const segData = index.ebmlHeader.length + 12;
  const clustersOut = [], clipCues = [];
  let pos = 0; // offset from the first cluster
  for (const g of groups) {
    const body = [Uint8Array.from(uintEl(ID.Timecode, g.tc))];
    let bodyLen = body[0].length;
    for (const blk of g.blocks) {
      const rel = blk.time - t0 - g.tc;
      // Cue: the cluster's offset, and the block's offset inside the cluster payload.
      if (blk.key && blk.track === index.video.number) clipCues.push({ t: blk.time - t0, cluster: pos, rel: bodyLen });
      const o = blk.tcAt - blk.start;
      if (blk.simple) { // copy the few header bytes with the new timecode; the frame itself is shared
        const head = b.slice(blk.start, blk.tcAt + 3);
        head[o] = (rel >> 8) & 0xff; head[o + 1] = rel & 0xff;
        body.push(head, b.subarray(blk.tcAt + 3, blk.end));
      } else {
        const copy = b.slice(blk.start, blk.end);
        copy[o] = (rel >> 8) & 0xff; copy[o + 1] = rel & 0xff;
        body.push(copy);
      }
      bodyLen += blk.end - blk.start;
    }
    const ch = Uint8Array.from([...idBytes(ID.Cluster), ...sizeBytes(bodyLen)]);
    clustersOut.push(ch, ...body);
    pos += ch.length + bodyLen;
  }
  const clustersLen = pos;
  const headLength = minHeadLength(index.ebmlHeader, index.tracksBytes, scale, app) + 14; // Void of 16 bytes
  const position = clusterRel => headLength - segData + clusterRel;
  const tail = cuesElement(clipCues, index.video.number, position);
  const total = headLength + clustersLen + tail.length;
  const head = fileHead({ ebmlHeader: index.ebmlHeader, tracksBytes: index.tracksBytes, timecodeScale: scale, durationUnits,
    segmentSize: total - segData, cuesPos: headLength + clustersLen - segData, length: headLength, app });
  onProgress?.(1);
  return {
    parts: [head, ...clustersOut, tail], size: total,
    startMs: t0 * scale / 1e6, endMs: (t0 + durationUnits) * scale / 1e6, durationMs: durationUnits * scale / 1e6,
    width: index.video.width, height: index.video.height,
  };
}
