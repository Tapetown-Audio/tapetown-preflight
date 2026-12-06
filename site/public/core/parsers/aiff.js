import { readAscii } from "../utils/reader.js";

/**
 * Decode an 80-bit big-endian IEEE 754 extended precision float (used for AIFF sampleRate).
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @returns {number}
 */
export function readExtended80(bytes, offset) {
  const exponSign = (bytes[offset] << 8) | bytes[offset + 1];
  const sign = (exponSign & 0x8000) ? -1 : 1;
  const expon = exponSign & 0x7fff;

  const hiMant =
    ((bytes[offset + 2] << 24) >>> 0) +
    (bytes[offset + 3] << 16) +
    (bytes[offset + 4] << 8) +
    bytes[offset + 5];
  const loMant =
    ((bytes[offset + 6] << 24) >>> 0) +
    (bytes[offset + 7] << 16) +
    (bytes[offset + 8] << 8) +
    bytes[offset + 9];

  if (expon === 0 && hiMant === 0 && loMant === 0) return 0;
  if (expon === 0x7fff) return NaN;

  const exp = expon - 16383;
  const value = hiMant * Math.pow(2, exp - 31) + loMant * Math.pow(2, exp - 63);
  return sign * value;
}

/**
 * Parse an AIFF or AIFC header using streaming slices only.
 *
 * @param {import('../utils/reader.js').SliceReader} reader
 */
export async function parseAiffHeader(reader) {
  if (reader.size < 12) {
    return { ok: false, error: "File is too small to be a valid AIFF file." };
  }

  const head = await reader.readSlice(0, 12);
  const formId = readAscii(head, 0, 4);
  const aiffType = readAscii(head, 8, 4);
  if (formId !== "FORM" || (aiffType !== "AIFF" && aiffType !== "AIFC")) {
    return { ok: false, error: "Missing FORM/AIFF header." };
  }

  let offset = 12;
  let comm = null;
  let ssndDataOffset = -1;
  let ssndDataSize = 0;
  let maxChunks = 512;

  while (offset + 8 <= reader.size && maxChunks-- > 0) {
    const chunkHead = await reader.readSlice(offset, 8);
    if (chunkHead.length < 8) break;
    const chunkView = new DataView(chunkHead.buffer, chunkHead.byteOffset, chunkHead.byteLength);
    const chunkId = readAscii(chunkHead, 0, 4);
    const chunkSize = chunkView.getUint32(4, false);
    const payloadOffset = offset + 8;

    if (chunkId === "COMM") {
      const readLen = Math.min(chunkSize, 64);
      const commBytes = await reader.readSlice(payloadOffset, readLen);
      if (commBytes.length < 18) {
        return { ok: false, error: "Truncated AIFF COMM chunk." };
      }
      const dv = new DataView(commBytes.buffer, commBytes.byteOffset, commBytes.byteLength);
      const channels = dv.getUint16(0, false);
      const numSampleFrames = dv.getUint32(2, false);
      const bitDepth = dv.getUint16(6, false);
      const sampleRate = Math.round(readExtended80(commBytes, 8));
      let compressionType = "NONE";
      if (aiffType === "AIFC" && commBytes.length >= 22) {
        compressionType = readAscii(commBytes, 18, 4);
      }

      let sampleType = "pcm";
      let endianness = "big";
      if (compressionType === "NONE" || compressionType === "twos" || compressionType === "raw ") {
        sampleType = "pcm";
        endianness = "big";
      } else if (compressionType === "sowt") {
        sampleType = "pcm";
        endianness = "little";
      } else if (compressionType === "fl32" || compressionType === "FL32") {
        sampleType = "float";
        endianness = "big";
      } else if (compressionType === "fl64" || compressionType === "FL64") {
        sampleType = "float";
        endianness = "big";
      } else {
        sampleType = "compressed";
      }

      comm = {
        channels,
        numSampleFrames,
        bitDepth,
        sampleRate,
        compressionType,
        sampleType,
        endianness,
      };
    } else if (chunkId === "SSND") {
      const ssndHead = await reader.readSlice(payloadOffset, 8);
      if (ssndHead.length < 8) {
        return { ok: false, error: "Truncated AIFF SSND chunk." };
      }
      const dv = new DataView(ssndHead.buffer, ssndHead.byteOffset, ssndHead.byteLength);
      const ssndOffset = dv.getUint32(0, false);
      ssndDataOffset = payloadOffset + 8 + ssndOffset;
      const declaredPayload = Math.max(0, chunkSize - 8 - ssndOffset);
      const available = Math.max(0, reader.size - ssndDataOffset);
      ssndDataSize = Math.min(declaredPayload, available);
      if (comm) break;
    }

    const padded = chunkSize + (chunkSize % 2);
    if (payloadOffset + padded <= offset) break;
    offset = payloadOffset + padded;
  }

  if (!comm) {
    return { ok: false, error: "AIFF file is missing a COMM chunk." };
  }
  if (comm.sampleType === "compressed") {
    return {
      ok: false,
      compressedAiff: true,
      error: `AIFC file uses compressed codec "${comm.compressionType}". Export uncompressed PCM WAV or AIFF.`,
    };
  }
  if (comm.channels < 1 || !Number.isFinite(comm.sampleRate) || comm.sampleRate < 1 || comm.bitDepth < 8) {
    return { ok: false, error: "AIFF header contains invalid channel count, sample rate, or bit depth." };
  }
  if (ssndDataOffset < 0) {
    return { ok: false, error: "AIFF file is missing an SSND chunk." };
  }

  const bytesPerSample = Math.ceil(comm.bitDepth / 8);
  const blockAlign = comm.channels * bytesPerSample;
  const maxFramesFromData = Math.floor(ssndDataSize / blockAlign);
  const frameCount = comm.numSampleFrames > 0 ? Math.min(comm.numSampleFrames, maxFramesFromData) : maxFramesFromData;
  const durationSeconds = frameCount / comm.sampleRate;

  return {
    ok: true,
    container: "aiff",
    label: aiffType,
    sampleRate: comm.sampleRate,
    bitDepth: comm.bitDepth,
    validBitsPerSample: comm.bitDepth,
    channels: comm.channels,
    sampleType: comm.sampleType,
    endianness: comm.endianness,
    blockAlign,
    dataOffset: ssndDataOffset,
    dataSize: frameCount * blockAlign,
    frameCount,
    durationSeconds,
  };
}
