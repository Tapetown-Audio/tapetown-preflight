import { normalizeInput } from "./utils/reader.js";
import { classifyNonAudioFile, detectContainer, getBasename } from "./parsers/detect.js";
import { parseWavHeader } from "./parsers/wav.js";
import { parseAiffHeader } from "./parsers/aiff.js";
import { analyzePcmStream } from "./analysis/pcm.js";
import { isGenericTrackName, isRoughMixName } from "./analysis/naming.js";
import {
  evaluateBatchRules,
  evaluateFileRules,
  formatDuration,
  formatSampleRate,
  worstStatus,
} from "./analysis/rules.js";
import { formatMarkdownReport, formatTextReport } from "./analysis/report.js";

/**
 * Analyze a single audio file (browser File/Blob, Uint8Array, ArrayBuffer, or slice adapter).
 * Audio data is read in streaming chunks so large 24-bit and 32-bit float files never exhaust memory.
 *
 * @param {File | Blob | Uint8Array | ArrayBuffer | object} input
 * @param {{ mode?: "multitrack" | "mastering", chunkBytes?: number, onProgress?: (fraction: number) => void }} [options]
 */
export async function analyzeAudioFile(input, options = {}) {
  const mode = options.mode === "mastering" ? "mastering" : "multitrack";
  const reader = normalizeInput(input);
  const name = getBasename(reader.name);
  const isRoughMix = isRoughMixName(name);

  const sniff = await reader.readSlice(0, 64);
  const detected = detectContainer(sniff, name);

  const baseResult = {
    name,
    relativePath: reader.relativePath,
    size: reader.size,
    container: detected.container,
    formatLabel: detected.label,
    lossless: detected.lossless,
    supportedPcm: false,
    isRoughMix,
    header: null,
    metrics: null,
    parseError: null,
    status: "pass",
    issues: [],
  };

  if (detected.container === "wav" || detected.container === "aiff") {
    const parsed = detected.container === "wav"
      ? await parseWavHeader(reader)
      : await parseAiffHeader(reader);

    if (!parsed.ok) {
      baseResult.parseError = parsed.error;
      if (parsed.compressedWav || parsed.compressedAiff) {
        baseResult.lossless = false;
      }
    } else {
      baseResult.supportedPcm = true;
      baseResult.formatLabel = parsed.label;
      baseResult.header = {
        container: parsed.container,
        sampleRate: parsed.sampleRate,
        bitDepth: parsed.bitDepth,
        validBitsPerSample: parsed.validBitsPerSample,
        channels: parsed.channels,
        sampleType: parsed.sampleType,
        endianness: parsed.endianness,
        frameCount: parsed.frameCount,
        durationSeconds: parsed.durationSeconds,
      };
      baseResult.metrics = await analyzePcmStream(reader, parsed, {
        chunkBytes: options.chunkBytes,
        onProgress: options.onProgress,
      });
    }
  } else if (typeof options.onProgress === "function") {
    options.onProgress(1);
  }

  const evaluated = evaluateFileRules(baseResult, mode);
  baseResult.status = evaluated.status;
  baseResult.issues = evaluated.issues;

  return baseResult;
}

/**
 * Analyze a batch of files for either multitrack mixing prep ("multitrack")
 * or stereo mastering prep ("mastering"). Passing "auto" selects "mastering"
 * for 1 audio file and "multitrack" for 2 or more audio files.
 *
 * @param {Iterable<File | Blob | Uint8Array | ArrayBuffer | object>} inputs
 * @param {"auto" | "multitrack" | "mastering"} [mode="auto"]
 * @param {{
 *   chunkBytes?: number,
 *   durationToleranceSeconds?: number,
 *   checkRoughMix?: boolean,
 *   onFileProgress?: (info: { fileIndex: number, fileCount: number, fileName: string, fraction: number }) => void
 * }} [options]
 */
export async function analyzeSessionBatch(inputs, mode = "auto", options = {}) {
  const inputArray = Array.from(inputs || []);
  const audioInputs = [];
  const ignoredFiles = [];

  for (const item of inputArray) {
    const reader = normalizeInput(item);
    const name = getBasename(reader.name);
    const nonAudio = classifyNonAudioFile(name);
    if (nonAudio.ignore) {
      ignoredFiles.push({
        name,
        relativePath: reader.relativePath,
        size: reader.size,
        category: nonAudio.category,
        reason: nonAudio.reason,
      });
    } else {
      audioInputs.push(reader);
    }
  }

  // Sort deterministically by filename for cleaner tables & reports
  audioInputs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));

  const resolvedMode =
    mode === "multitrack" || mode === "mastering"
      ? mode
      : audioInputs.length === 1
        ? "mastering"
        : "multitrack";

  const fileResults = [];
  for (let i = 0; i < audioInputs.length; i++) {
    const reader = audioInputs[i];
    const result = await analyzeAudioFile(reader, {
      mode: resolvedMode,
      chunkBytes: options.chunkBytes,
      onProgress: typeof options.onFileProgress === "function"
        ? (fraction) =>
            options.onFileProgress({
              fileIndex: i,
              fileCount: audioInputs.length,
              fileName: getBasename(reader.name),
              fraction,
            })
        : undefined,
    });
    fileResults.push(result);
  }

  const { batchIssues, summary } = evaluateBatchRules(fileResults, resolvedMode, {
    durationToleranceSeconds: options.durationToleranceSeconds,
    checkRoughMix: options.checkRoughMix,
  });

  const allIssues = [
    ...batchIssues,
    ...fileResults.flatMap((f) => f.issues),
  ];
  const overallStatus = worstStatus(allIssues);

  const batchResult = {
    status: overallStatus,
    mode: resolvedMode,
    requestedMode: mode,
    summary,
    batchIssues,
    files: fileResults,
    ignoredFiles,
    textReport: "",
    markdownReport: "",
  };

  batchResult.textReport = formatTextReport(batchResult);
  batchResult.markdownReport = formatMarkdownReport(batchResult);

  return batchResult;
}

export {
  formatTextReport,
  formatMarkdownReport,
  formatDuration,
  formatSampleRate,
  isGenericTrackName,
  isRoughMixName,
  detectContainer,
  classifyNonAudioFile,
};
