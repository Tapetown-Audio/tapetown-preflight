const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB streaming slice
const MIN_DB = -144;
const CLIP_RUN_THRESHOLD = 3; // >= 3 consecutive full-scale samples = hard clip event
const DUAL_MONO_MAX_DIFF = 1e-4; // -80 dBFS difference tolerance

/**
 * Convert linear amplitude to dBFS (clamped at -144 dBFS).
 * @param {number} linear
 * @returns {number}
 */
export function linearToDb(linear) {
  if (!Number.isFinite(linear) || linear <= 0) return MIN_DB;
  const db = 20 * Math.log10(linear);
  return db < MIN_DB ? MIN_DB : db;
}

/**
 * Analyze PCM audio data in streaming chunks without loading the entire file into RAM.
 *
 * @param {import('../utils/reader.js').SliceReader} reader
 * @param {{
 *   sampleRate: number,
 *   bitDepth: number,
 *   channels: number,
 *   sampleType: "pcm" | "float",
 *   endianness: "little" | "big",
 *   blockAlign: number,
 *   dataOffset: number,
 *   dataSize: number,
 *   frameCount: number,
 *   container?: string
 * }} header
 * @param {{ chunkBytes?: number, onProgress?: (fraction: number) => void }} [options]
 */
export async function analyzePcmStream(reader, header, options = {}) {
  const {
    sampleRate,
    bitDepth,
    channels,
    sampleType,
    endianness,
    blockAlign,
    dataOffset,
    dataSize,
    frameCount,
    container = "wav",
  } = header;

  const isLE = endianness === "little";
  const bytesPerSample = Math.ceil(bitDepth / 8);
  const requestedChunk = Math.max(blockAlign * 1024, options.chunkBytes || DEFAULT_CHUNK_BYTES);
  const chunkBytes = Math.floor(requestedChunk / blockAlign) * blockAlign;
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;

  // Clip threshold in normalized linear amplitude
  let fullScaleThreshold = 0.999999;
  if (sampleType === "pcm") {
    if (bitDepth === 8) fullScaleThreshold = 127 / 128 - 1e-6;
    else if (bitDepth === 16) fullScaleThreshold = 32767 / 32768 - 1e-7;
    else if (bitDepth === 24) fullScaleThreshold = 8388607 / 8388608 - 1e-9;
    else if (bitDepth === 32) fullScaleThreshold = 2147483647 / 2147483648 - 1e-10;
  }

  // Per-channel running accumulators
  const chPeak = new Float64Array(channels);
  const chSum = new Float64Array(channels);
  const chSumSq = new Float64Array(channels);
  const chClipRun = new Int32Array(channels);
  const chMaxClipRun = new Int32Array(channels);
  const chClipEvents = new Int32Array(channels);
  const chClippedSamples = new Float64Array(channels);
  const chOverZeroSamples = new Float64Array(channels);

  // Stereo / dual-mono accumulators
  let maxLRDiff = 0;
  let sumLRDiffSq = 0;
  let sumLRProduct = 0;

  // 400 ms RMS blocks for active RMS + 3-second short-term peak RMS (EBU-style proxy)
  const blockFramesTarget = Math.max(1, Math.round(sampleRate * 0.4));
  let blockFramesAccum = 0;
  let blockSumSq = 0;
  /** @type {number[]} */
  const blockMeanSquares = [];

  let totalFramesRead = 0;
  let fileOffset = dataOffset;
  const dataEnd = dataOffset + dataSize;

  while (fileOffset < dataEnd) {
    const remaining = dataEnd - fileOffset;
    const toRead = Math.min(chunkBytes, remaining);
    const bytes = await reader.readSlice(fileOffset, toRead);
    if (bytes.length < blockAlign) break;

    const framesInChunk = Math.floor(bytes.length / blockAlign);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let bytePos = 0;
    for (let f = 0; f < framesInChunk; f++) {
      let frameSumSq = 0;
      let sampleL = 0;
      let sampleR = 0;

      for (let ch = 0; ch < channels; ch++) {
        let s = 0;

        if (sampleType === "float") {
          if (bitDepth === 32) {
            s = view.getFloat32(bytePos, isLE);
          } else if (bitDepth === 64) {
            s = view.getFloat64(bytePos, isLE);
          }
          if (!Number.isFinite(s)) s = 0;
        } else {
          // Integer PCM
          if (bitDepth === 16) {
            s = view.getInt16(bytePos, isLE) / 32768;
          } else if (bitDepth === 24) {
            let v;
            if (isLE) {
              v = bytes[bytePos] | (bytes[bytePos + 1] << 8) | (bytes[bytePos + 2] << 16);
            } else {
              v = (bytes[bytePos] << 16) | (bytes[bytePos + 1] << 8) | bytes[bytePos + 2];
            }
            if (v & 0x800000) v |= 0xff000000;
            s = v / 8388608;
          } else if (bitDepth === 32) {
            s = view.getInt32(bytePos, isLE) / 2147483648;
          } else if (bitDepth === 8) {
            // WAV 8-bit PCM is unsigned (0..255), AIFF 8-bit PCM is signed (-128..127)
            s = container === "wav" ? (bytes[bytePos] - 128) / 128 : view.getInt8(bytePos) / 128;
          }
        }

        bytePos += bytesPerSample;

        const absS = s < 0 ? -s : s;
        if (absS > chPeak[ch]) chPeak[ch] = absS;
        chSum[ch] += s;
        const sSq = s * s;
        chSumSq[ch] += sSq;
        frameSumSq += sSq;

        if (channels === 2) {
          if (ch === 0) sampleL = s;
          else sampleR = s;
        }

        // Clipping detection
        if (absS >= fullScaleThreshold) {
          chClippedSamples[ch]++;
          if (sampleType === "float" && absS > 1.000001) {
            chOverZeroSamples[ch]++;
          }
          chClipRun[ch]++;
          if (chClipRun[ch] === CLIP_RUN_THRESHOLD) {
            chClipEvents[ch]++;
          }
          if (chClipRun[ch] > chMaxClipRun[ch]) {
            chMaxClipRun[ch] = chClipRun[ch];
          }
        } else if (chClipRun[ch] > 0) {
          chClipRun[ch] = 0;
        }
      }

      if (channels === 2) {
        const diff = Math.abs(sampleL - sampleR);
        if (diff > maxLRDiff) maxLRDiff = diff;
        sumLRDiffSq += diff * diff;
        sumLRProduct += sampleL * sampleR;
      }

      blockSumSq += frameSumSq / channels;
      blockFramesAccum++;
      if (blockFramesAccum >= blockFramesTarget) {
        blockMeanSquares.push(blockSumSq / blockFramesAccum);
        blockSumSq = 0;
        blockFramesAccum = 0;
      }
    }

    totalFramesRead += framesInChunk;
    fileOffset += framesInChunk * blockAlign;

    if (onProgress && dataSize > 0) {
      onProgress(Math.min(1, (fileOffset - dataOffset) / dataSize));
    }
  }

  // Final partial 400ms block (if at least 50ms of audio or the entire file is < 400ms)
  if (blockFramesAccum > 0 && (blockMeanSquares.length === 0 || blockFramesAccum >= sampleRate * 0.05)) {
    blockMeanSquares.push(blockSumSq / blockFramesAccum);
  }

  const effectiveFrames = Math.max(1, totalFramesRead);
  let peakLinear = 0;
  let totalSumSq = 0;
  let maxDcOffset = 0;
  let totalClippedSamples = 0;
  let totalOverZeroSamples = 0;
  let totalClipEvents = 0;
  let maxConsecutiveClips = 0;
  const channelDcOffsets = [];
  const channelPeakDb = [];

  for (let ch = 0; ch < channels; ch++) {
    if (chPeak[ch] > peakLinear) peakLinear = chPeak[ch];
    channelPeakDb.push(round2(linearToDb(chPeak[ch])));
    totalSumSq += chSumSq[ch];

    const dc = Math.abs(chSum[ch] / effectiveFrames);
    channelDcOffsets.push(round5(dc));
    if (dc > maxDcOffset) maxDcOffset = dc;

    totalClippedSamples += chClippedSamples[ch];
    totalOverZeroSamples += chOverZeroSamples[ch];
    totalClipEvents += chClipEvents[ch];
    if (chMaxClipRun[ch] > maxConsecutiveClips) maxConsecutiveClips = chMaxClipRun[ch];
  }

  const peakDb = linearToDb(peakLinear);
  const rmsLinear = Math.sqrt(totalSumSq / (effectiveFrames * channels));
  const rmsDb = linearToDb(rmsLinear);

  // Active RMS: average mean-square of blocks above -60 dBFS (1e-6 mean square)
  const gateThresholdSq = 1e-6;
  let activeSum = 0;
  let activeCount = 0;
  for (let i = 0; i < blockMeanSquares.length; i++) {
    if (blockMeanSquares[i] >= gateThresholdSq) {
      activeSum += blockMeanSquares[i];
      activeCount++;
    }
  }
  const activeRmsLinear = activeCount > 0 ? Math.sqrt(activeSum / activeCount) : rmsLinear;
  const activeRmsDb = linearToDb(activeRmsLinear);

  // 3-second short-term max RMS (sliding window of 7 x 400ms = 2.8s, or whole file if shorter)
  const windowBlocks = Math.min(7, Math.max(1, blockMeanSquares.length));
  let maxShortTermSq = 0;
  if (blockMeanSquares.length > 0) {
    let winSum = 0;
    for (let i = 0; i < blockMeanSquares.length; i++) {
      winSum += blockMeanSquares[i];
      if (i >= windowBlocks) {
        winSum -= blockMeanSquares[i - windowBlocks];
      }
      if (i >= windowBlocks - 1) {
        const avg = winSum / windowBlocks;
        if (avg > maxShortTermSq) maxShortTermSq = avg;
      }
    }
  }
  const maxShortTermRmsDb = linearToDb(Math.sqrt(maxShortTermSq));

  const isSilent = totalFramesRead === 0 || peakDb <= -80;
  const crestFactorDb = isSilent ? 0 : Math.max(0, peakDb - activeRmsDb);
  const peakToShortTermDb = isSilent ? 0 : Math.max(0, peakDb - maxShortTermRmsDb);

  // Stereo / dual-mono metrics
  let isDualMono = false;
  let stereoCorrelation = null;
  let maxStereoDiffDb = null;

  if (channels === 2 && !isSilent) {
    const denom = Math.sqrt(chSumSq[0] * chSumSq[1]);
    stereoCorrelation = denom > 0 ? round4(Math.max(-1, Math.min(1, sumLRProduct / denom))) : 0;
    maxStereoDiffDb = round2(linearToDb(maxLRDiff));
    const diffRms = Math.sqrt(sumLRDiffSq / effectiveFrames);
    if (maxLRDiff <= DUAL_MONO_MAX_DIFF || (diffRms <= 1e-5 && stereoCorrelation >= 0.99999)) {
      isDualMono = true;
    }
  }

  return {
    framesAnalyzed: totalFramesRead,
    expectedFrames: frameCount,
    peakLinear: round6(peakLinear),
    peakDb: round2(peakDb),
    channelPeakDb,
    rmsDb: round2(rmsDb),
    activeRmsDb: round2(activeRmsDb),
    maxShortTermRmsDb: round2(maxShortTermRmsDb),
    headroomDb: round2(-peakDb),
    crestFactorDb: round2(crestFactorDb),
    peakToShortTermDb: round2(peakToShortTermDb),
    clippedSamples: totalClippedSamples,
    overZeroSamples: totalOverZeroSamples,
    clipEvents: totalClipEvents,
    maxConsecutiveClips,
    dcOffset: round5(maxDcOffset),
    dcOffsetPercent: round2(maxDcOffset * 100),
    dcOffsetDb: round2(linearToDb(maxDcOffset)),
    channelDcOffsets,
    isSilent,
    isDualMono,
    stereoCorrelation,
    maxStereoDiffDb,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}
function round4(n) {
  return Math.round(n * 10000) / 10000;
}
function round5(n) {
  return Math.round(n * 100000) / 100000;
}
function round6(n) {
  return Math.round(n * 1000000) / 1000000;
}
