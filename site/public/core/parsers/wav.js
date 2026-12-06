import { readAscii } from "../utils/reader.js";

// WAVE_FORMAT_EXTENSIBLE SubFormat GUIDs (first 16 bytes)
const GUID_PCM = [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
const GUID_IEEE_FLOAT = [0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

function guidEquals(bytes, offset, expected) {
  if (offset + 16 > bytes.length) return false;
  for (let i = 0; i < 16; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

/**
 * Parse a WAV / BWF / RF64 header using streaming slices only.
 * Never reads audio sample data into memory.
 *
 * @param {import('../utils/reader.js').SliceReader} reader
 */
export async function parseWavHeader(reader) {
  if (reader.size < 12) {
    return { ok: false, error: "File is too small to be a valid WAV file." };
  }

  const head = await reader.readSlice(0, 12);
  const riffId = readAscii(head, 0, 4);
  const waveId = readAscii(head, 8, 4);
  if (!((riffId === "RIFF" || riffId === "RF64" || riffId === "BW64") && waveId === "WAVE")) {
    return { ok: false, error: "Missing RIFF/WAVE header." };
  }

  let offset = 12;
  let fmt = null;
  let dataOffset = -1;
  let dataSize = 0;
  let ds64DataSize = null;
  let hasBext = false;
  let maxChunks = 512;

  while (offset + 8 <= reader.size && maxChunks-- > 0) {
    const chunkHead = await reader.readSlice(offset, 8);
    if (chunkHead.length < 8) break;
    const chunkView = new DataView(chunkHead.buffer, chunkHead.byteOffset, chunkHead.byteLength);
    const chunkId = readAscii(chunkHead, 0, 4);
    let chunkSize = chunkView.getUint32(4, true);
    const payloadOffset = offset + 8;

    if (chunkId === "ds64" && chunkSize >= 24) {
      const dsBytes = await reader.readSlice(payloadOffset, Math.min(chunkSize, 64));
      if (dsBytes.length >= 24) {
        const dv = new DataView(dsBytes.buffer, dsBytes.byteOffset, dsBytes.byteLength);
        const low = dv.getUint32(8, true);
        const high = dv.getUint32(12, true);
        ds64DataSize = high * 4294967296 + low;
      }
    } else if (chunkId === "bext") {
      hasBext = true;
    } else if (chunkId === "fmt ") {
      const fmtReadLen = Math.min(chunkSize, 64);
      const fmtBytes = await reader.readSlice(payloadOffset, fmtReadLen);
      if (fmtBytes.length < 16) {
        return { ok: false, error: "Truncated WAV fmt chunk." };
      }
      const dv = new DataView(fmtBytes.buffer, fmtBytes.byteOffset, fmtBytes.byteLength);
      const rawAudioFormat = dv.getUint16(0, true);
      const channels = dv.getUint16(2, true);
      const sampleRate = dv.getUint32(4, true);
      const byteRate = dv.getUint32(8, true);
      const blockAlign = dv.getUint16(12, true);
      const bitsPerSample = dv.getUint16(14, true);

      let sampleType = "unknown";
      let validBitsPerSample = bitsPerSample;

      if (rawAudioFormat === 1) {
        sampleType = "pcm";
      } else if (rawAudioFormat === 3) {
        sampleType = "float";
      } else if (rawAudioFormat === 0xfffe && fmtBytes.length >= 40) {
        validBitsPerSample = dv.getUint16(18, true) || bitsPerSample;
        if (guidEquals(fmtBytes, 24, GUID_PCM)) {
          sampleType = "pcm";
        } else if (guidEquals(fmtBytes, 24, GUID_IEEE_FLOAT)) {
          sampleType = "float";
        } else {
          sampleType = "compressed";
        }
      } else {
        sampleType = "compressed";
      }

      fmt = {
        rawAudioFormat,
        sampleType,
        channels,
        sampleRate,
        byteRate,
        blockAlign,
        bitsPerSample,
        validBitsPerSample,
      };
    } else if (chunkId === "data") {
      dataOffset = payloadOffset;
      if (chunkSize === 0xffffffff && ds64DataSize !== null) {
        dataSize = ds64DataSize;
      } else {
        dataSize = chunkSize;
      }
      // Clamp dataSize to actual available bytes in file in case of truncated header
      const available = Math.max(0, reader.size - dataOffset);
      if (dataSize > available) {
        dataSize = available;
      }
      // Once both fmt and data are found, we can stop scanning chunks
      if (fmt) break;
    }

    // Advance to next chunk (padded to even byte boundary)
    let advance = chunkSize;
    if (chunkId === "data" && chunkSize === 0xffffffff && ds64DataSize !== null) {
      advance = ds64DataSize;
    }
    const padded = advance + (advance % 2);
    if (payloadOffset + padded <= offset) break; // safety guard
    offset = payloadOffset + padded;
  }

  if (!fmt) {
    return { ok: false, error: "WAV file is missing a fmt chunk." };
  }
  if (fmt.sampleType === "compressed" || fmt.sampleType === "unknown") {
    return {
      ok: false,
      compressedWav: true,
      error: `WAV container uses compressed or unsupported encoding (format tag 0x${fmt.rawAudioFormat.toString(16)}). Export uncompressed PCM or 32-bit float WAV.`,
    };
  }
  if (fmt.channels < 1 || fmt.sampleRate < 1 || fmt.bitsPerSample < 8) {
    return { ok: false, error: "WAV header contains invalid channel count, sample rate, or bit depth." };
  }
  if (dataOffset < 0) {
    return { ok: false, error: "WAV file is missing a data chunk." };
  }

  const bytesPerSample = Math.ceil(fmt.bitsPerSample / 8);
  const blockAlign = fmt.blockAlign || fmt.channels * bytesPerSample;
  if (blockAlign <= 0) {
    return { ok: false, error: "Invalid WAV block alignment." };
  }

  const frameCount = Math.floor(dataSize / blockAlign);
  const durationSeconds = frameCount / fmt.sampleRate;

  return {
    ok: true,
    container: "wav",
    label: riffId === "RF64" || riffId === "BW64" ? "WAV (RF64)" : hasBext ? "BWF WAV" : "WAV",
    sampleRate: fmt.sampleRate,
    bitDepth: fmt.bitsPerSample,
    validBitsPerSample: fmt.validBitsPerSample,
    channels: fmt.channels,
    sampleType: fmt.sampleType, // "pcm" | "float"
    endianness: "little",
    blockAlign,
    dataOffset,
    dataSize: frameCount * blockAlign,
    frameCount,
    durationSeconds,
  };
}
