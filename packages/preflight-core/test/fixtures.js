/**
 * Programmatic synthetic WAV & AIFF generators for automated unit tests.
 * Zero binary fixtures needed on disk; exact sample math is reproducible.
 */

function writeAscii(u8, offset, str) {
  for (let i = 0; i < str.length; i++) {
    u8[offset + i] = str.charCodeAt(i);
  }
}

/**
 * Generate a synthetic WAV file Uint8Array from per-channel sample generator.
 *
 * @param {{
 *   sampleRate?: number,
 *   bitDepth?: 16 | 24 | 32,
 *   sampleType?: "pcm" | "float",
 *   channels?: number,
 *   durationSeconds?: number,
 *   extensible?: boolean,
 *   includeJunkChunk?: boolean,
 *   sampleAt?: (frame: number, channel: number, sampleRate: number) => number
 * }} opts
 * @returns {Uint8Array}
 */
export function makeWav(opts = {}) {
  const sampleRate = opts.sampleRate ?? 48000;
  const bitDepth = opts.bitDepth ?? 24;
  const sampleType = opts.sampleType ?? (bitDepth === 32 ? "float" : "pcm");
  const channels = opts.channels ?? 1;
  const durationSeconds = opts.durationSeconds ?? 1.0;
  const extensible = Boolean(opts.extensible);
  const includeJunkChunk = Boolean(opts.includeJunkChunk);
  const sampleAt = opts.sampleAt ?? ((frame, ch, sr) => {
    const freq = ch === 0 ? 220 : 330;
    return 0.35 * Math.sin((2 * Math.PI * freq * frame) / sr);
  });

  const frameCount = Math.round(sampleRate * durationSeconds);
  const bytesPerSample = bitDepth / 8;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frameCount * blockAlign;

  const junkPayloadSize = includeJunkChunk ? 16 : 0;
  const junkTotalSize = includeJunkChunk ? 8 + junkPayloadSize : 0;
  const fmtPayloadSize = extensible ? 40 : 16;
  const fmtTotalSize = 8 + fmtPayloadSize;
  const dataTotalSize = 8 + dataSize + (dataSize % 2);
  const riffSize = 4 + junkTotalSize + fmtTotalSize + dataTotalSize;

  const buf = new Uint8Array(8 + riffSize);
  const dv = new DataView(buf.buffer);

  writeAscii(buf, 0, "RIFF");
  dv.setUint32(4, riffSize, true);
  writeAscii(buf, 8, "WAVE");

  let pos = 12;

  if (includeJunkChunk) {
    writeAscii(buf, pos, "JUNK");
    dv.setUint32(pos + 4, junkPayloadSize, true);
    pos += 8 + junkPayloadSize;
  }

  writeAscii(buf, pos, "fmt ");
  dv.setUint32(pos + 4, fmtPayloadSize, true);
  pos += 8;

  const formatTag = extensible ? 0xfffe : sampleType === "float" ? 3 : 1;
  dv.setUint16(pos + 0, formatTag, true);
  dv.setUint16(pos + 2, channels, true);
  dv.setUint32(pos + 4, sampleRate, true);
  dv.setUint32(pos + 8, sampleRate * blockAlign, true);
  dv.setUint16(pos + 12, blockAlign, true);
  dv.setUint16(pos + 14, bitDepth, true);

  if (extensible) {
    dv.setUint16(pos + 16, 22, true); // cbSize
    dv.setUint16(pos + 18, bitDepth, true); // validBitsPerSample
    dv.setUint32(pos + 20, channels === 2 ? 3 : 4, true); // channelMask
    const guid = sampleType === "float"
      ? [0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71]
      : [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
    buf.set(guid, pos + 24);
  }
  pos += fmtPayloadSize;

  writeAscii(buf, pos, "data");
  dv.setUint32(pos + 4, dataSize, true);
  pos += 8;

  for (let f = 0; f < frameCount; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const s = sampleAt(f, ch, sampleRate);
      if (sampleType === "float" && bitDepth === 32) {
        dv.setFloat32(pos, s, true);
      } else if (bitDepth === 16) {
        const clamped = Math.max(-1, Math.min(32767 / 32768, s));
        const intVal = Math.round(clamped * 32768);
        dv.setInt16(pos, Math.max(-32768, Math.min(32767, intVal)), true);
      } else if (bitDepth === 24) {
        const clamped = Math.max(-1, Math.min(8388607 / 8388608, s));
        let intVal = Math.round(clamped * 8388608);
        intVal = Math.max(-8388608, Math.min(8388607, intVal));
        if (intVal < 0) intVal += 0x1000000;
        buf[pos] = intVal & 0xff;
        buf[pos + 1] = (intVal >> 8) & 0xff;
        buf[pos + 2] = (intVal >> 16) & 0xff;
      } else if (bitDepth === 32 && sampleType === "pcm") {
        const clamped = Math.max(-1, Math.min(2147483647 / 2147483648, s));
        dv.setInt32(pos, Math.round(clamped * 2147483648), true);
      }
      pos += bytesPerSample;
    }
  }

  return buf;
}

/**
 * Encode a positive integer sample rate into 80-bit IEEE 754 extended precision float (big-endian).
 */
function encodeExtended80(value) {
  const out = new Uint8Array(10);
  if (value <= 0) return out;
  let exp = Math.floor(Math.log2(value));
  const norm = value / Math.pow(2, exp); // [1, 2)
  const hiMant = Math.floor(norm * Math.pow(2, 31)) >>> 0;
  const rem = norm * Math.pow(2, 31) - hiMant;
  const loMant = Math.floor(rem * Math.pow(2, 32)) >>> 0;
  const biasedExp = exp + 16383;
  const dv = new DataView(out.buffer);
  dv.setUint16(0, biasedExp & 0x7fff, false);
  dv.setUint32(2, hiMant, false);
  dv.setUint32(6, loMant, false);
  return out;
}

/**
 * Generate a synthetic uncompressed AIFF file (16-bit or 24-bit big-endian PCM).
 */
export function makeAiff(opts = {}) {
  const sampleRate = opts.sampleRate ?? 48000;
  const bitDepth = opts.bitDepth ?? 24;
  const channels = opts.channels ?? 2;
  const durationSeconds = opts.durationSeconds ?? 1.0;
  const sampleAt = opts.sampleAt ?? ((frame, ch, sr) => {
    const freq = ch === 0 ? 220 : 330;
    return 0.35 * Math.sin((2 * Math.PI * freq * frame) / sr);
  });

  const frameCount = Math.round(sampleRate * durationSeconds);
  const bytesPerSample = bitDepth / 8;
  const dataSize = frameCount * channels * bytesPerSample;
  const commSize = 18;
  const ssndSize = 8 + dataSize;
  const formSize = 4 + (8 + commSize) + (8 + ssndSize) + (ssndSize % 2);

  const buf = new Uint8Array(8 + formSize);
  const dv = new DataView(buf.buffer);

  writeAscii(buf, 0, "FORM");
  dv.setUint32(4, formSize, false);
  writeAscii(buf, 8, "AIFF");

  let pos = 12;
  writeAscii(buf, pos, "COMM");
  dv.setUint32(pos + 4, commSize, false);
  pos += 8;
  dv.setUint16(pos, channels, false);
  dv.setUint32(pos + 2, frameCount, false);
  dv.setUint16(pos + 6, bitDepth, false);
  buf.set(encodeExtended80(sampleRate), pos + 8);
  pos += commSize;

  writeAscii(buf, pos, "SSND");
  dv.setUint32(pos + 4, ssndSize, false);
  pos += 8;
  dv.setUint32(pos, 0, false); // offset
  dv.setUint32(pos + 4, 0, false); // blockSize
  pos += 8;

  for (let f = 0; f < frameCount; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const s = sampleAt(f, ch, sampleRate);
      if (bitDepth === 16) {
        const clamped = Math.max(-1, Math.min(32767 / 32768, s));
        dv.setInt16(pos, Math.max(-32768, Math.min(32767, Math.round(clamped * 32768))), false);
      } else if (bitDepth === 24) {
        const clamped = Math.max(-1, Math.min(8388607 / 8388608, s));
        let intVal = Math.round(clamped * 8388608);
        intVal = Math.max(-8388608, Math.min(8388607, intVal));
        if (intVal < 0) intVal += 0x1000000;
        buf[pos] = (intVal >> 16) & 0xff;
        buf[pos + 1] = (intVal >> 8) & 0xff;
        buf[pos + 2] = intVal & 0xff;
      }
      pos += bytesPerSample;
    }
  }

  return buf;
}

/**
 * Generate minimal header bytes for non-WAV formats (MP3, M4A, OGG, FLAC).
 */
export function makeFakeFormat(kind) {
  const buf = new Uint8Array(128);
  if (kind === "mp3") {
    writeAscii(buf, 0, "ID3");
    buf[3] = 3;
  } else if (kind === "mp3-sync") {
    buf[0] = 0xff;
    buf[1] = 0xfb;
    buf[2] = 0x90;
  } else if (kind === "m4a") {
    buf[3] = 20;
    writeAscii(buf, 4, "ftyp");
    writeAscii(buf, 8, "M4A ");
  } else if (kind === "ogg") {
    writeAscii(buf, 0, "OggS");
  } else if (kind === "flac") {
    writeAscii(buf, 0, "fLaC");
  }
  return buf;
}

/**
 * Generate a dynamic music-like signal (kick-like transients + harmonic bed)
 * with controllable peak and crest factor for mastering tests.
 */
export function makeDynamicMixSample(peakLinear = 0.5) {
  return (frame, ch, sr) => {
    const t = frame / sr;
    // Short transient pulse every 0.5s + low-level harmonic sustain
    const beatPhase = t % 0.5;
    const env = Math.exp(-beatPhase * 28);
    const toneA = Math.sin(2 * Math.PI * (ch === 0 ? 110 : 165) * t);
    const toneB = Math.sin(2 * Math.PI * (ch === 0 ? 440 : 554.37) * t);
    return peakLinear * (0.85 * env * toneA + 0.12 * toneB);
  };
}
