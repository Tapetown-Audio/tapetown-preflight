import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeAudioFile,
  analyzeSessionBatch,
  formatMarkdownReport,
  formatTextReport,
} from "../src/index.js";
import { makeAiff, makeDynamicMixSample, makeFakeFormat, makeWav } from "./fixtures.js";

test("Clean 24-bit 48 kHz multitrack session passes with zero warnings", async () => {
  const files = [
    { name: "00_Rough_Mix.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 2, durationSeconds: 2.0 }) },
    { name: "01_Kick_In.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 1, durationSeconds: 2.0 }) },
    { name: "02_Bass_DI.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 1, durationSeconds: 2.0 }) },
    { name: "03_Overheads.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 2, durationSeconds: 2.0 }) },
  ];

  const result = await analyzeSessionBatch(files, "multitrack");
  assert.equal(result.status, "pass");
  assert.equal(result.mode, "multitrack");
  assert.equal(result.batchIssues.length, 0);
  assert.equal(result.summary.passCount, 4);
  assert.equal(result.summary.warnCount, 0);
  assert.equal(result.summary.failCount, 0);
  assert.equal(result.summary.hasRoughMix, true);
  assert.deepEqual(result.summary.sampleRates, [48000]);
  assert.ok(result.textReport.includes("AUDIO PRE-FLIGHT REPORT [PASS]"));
  assert.ok(result.markdownReport.includes("## Audio Pre-Flight Report: **PASS**"));
});

test("WAVE_FORMAT_EXTENSIBLE with JUNK chunk and 32-bit float WAV parse cleanly", async () => {
  const extWav = makeWav({
    sampleRate: 96000,
    bitDepth: 24,
    channels: 2,
    durationSeconds: 0.5,
    extensible: true,
    includeJunkChunk: true,
  });
  const resExt = await analyzeAudioFile({ name: "01_Room_Mics.wav", bytes: extWav }, { mode: "multitrack" });
  assert.equal(resExt.status, "pass");
  assert.equal(resExt.header.sampleRate, 96000);
  assert.equal(resExt.header.bitDepth, 24);
  assert.equal(resExt.header.channels, 2);

  const floatWav = makeWav({
    sampleRate: 48000,
    bitDepth: 32,
    sampleType: "float",
    channels: 1,
    durationSeconds: 0.5,
  });
  const resFloat = await analyzeAudioFile({ name: "02_Snare_Top.wav", bytes: floatWav }, { mode: "multitrack" });
  assert.equal(resFloat.status, "pass");
  assert.equal(resFloat.header.sampleType, "float");
  assert.equal(resFloat.header.bitDepth, 32);
});

test("AIFF 24-bit 48 kHz big-endian file parses accurately", async () => {
  const aiffBytes = makeAiff({
    sampleRate: 48000,
    bitDepth: 24,
    channels: 2,
    durationSeconds: 1.5,
    sampleAt: makeDynamicMixSample(0.5),
  });
  const res = await analyzeAudioFile({ name: "Band_Song_Mix.aiff", bytes: aiffBytes }, { mode: "mastering" });
  assert.equal(res.status, "pass");
  assert.equal(res.header.container, "aiff");
  assert.equal(res.header.sampleRate, 48000);
  assert.equal(res.header.bitDepth, 24);
  assert.equal(res.header.channels, 2);
  assert.ok(Math.abs(res.header.durationSeconds - 1.5) < 0.001);
  assert.ok(res.metrics.peakDb < -4 && res.metrics.peakDb > -8);
});

test("Mismatched sample rates in multitrack mode fail batch and mismatched track", async () => {
  const files = [
    { name: "00_Rough_Mix.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 2, durationSeconds: 1.0 }) },
    { name: "01_Kick.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 1, durationSeconds: 1.0 }) },
    { name: "02_Snare.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 1, durationSeconds: 1.0 }) },
    { name: "03_Vocal.wav", bytes: makeWav({ sampleRate: 44100, bitDepth: 24, channels: 1, durationSeconds: 1.0 }) },
  ];

  const result = await analyzeSessionBatch(files, "multitrack");
  assert.equal(result.status, "fail");
  assert.ok(result.batchIssues.some((i) => i.code === "SAMPLE_RATE_MISMATCH" && i.severity === "fail"));
  const vocal = result.files.find((f) => f.name === "03_Vocal.wav");
  assert.equal(vocal.status, "fail");
  assert.ok(vocal.issues.some((i) => i.code === "SAMPLE_RATE_MISMATCH"));
});

test("Low sample rate (< 44.1 kHz) fails immediately", async () => {
  const wav = makeWav({ sampleRate: 22050, bitDepth: 24, channels: 1, durationSeconds: 0.5 });
  const res = await analyzeAudioFile({ name: "01_Voice.wav", bytes: wav }, { mode: "multitrack" });
  assert.equal(res.status, "fail");
  assert.ok(res.issues.some((i) => i.code === "LOW_SAMPLE_RATE"));
});

test("16-bit WAV warns in both multitrack and mastering modes", async () => {
  const wav = makeWav({
    sampleRate: 44100,
    bitDepth: 16,
    channels: 2,
    durationSeconds: 1.5,
    sampleAt: makeDynamicMixSample(0.5),
  });
  const resMix = await analyzeAudioFile({ name: "01_Synth.wav", bytes: wav }, { mode: "multitrack" });
  assert.equal(resMix.status, "warn");
  assert.ok(resMix.issues.some((i) => i.code === "LOW_BIT_DEPTH_16"));

  const resMaster = await analyzeAudioFile({ name: "Song_Mix.wav", bytes: wav }, { mode: "mastering" });
  assert.equal(resMaster.status, "warn");
  assert.ok(resMaster.issues.some((i) => i.code === "LOW_BIT_DEPTH_16"));
});

test("Lossy MP3, M4A, OGG fail immediately; FLAC warns; MP3 rough mix is accepted with info", async () => {
  for (const [name, kind] of [
    ["01_Guitar.mp3", "mp3"],
    ["02_Bass.mp3", "mp3-sync"],
    ["03_Keys.m4a", "m4a"],
    ["04_Synth.ogg", "ogg"],
  ]) {
    const res = await analyzeAudioFile({ name, bytes: makeFakeFormat(kind) }, { mode: "multitrack" });
    assert.equal(res.status, "fail", `${name} should fail`);
    assert.ok(res.issues.some((i) => i.code === "LOSSY_FORMAT"));
  }

  const flacRes = await analyzeAudioFile({ name: "05_Drums.flac", bytes: makeFakeFormat("flac") }, { mode: "multitrack" });
  assert.equal(flacRes.status, "warn");
  assert.ok(flacRes.issues.some((i) => i.code === "FLAC_FORMAT"));

  // Rough mix MP3 in a multitrack batch should not fail the batch
  const batch = await analyzeSessionBatch(
    [
      { name: "00_Rough_Mix.mp3", bytes: makeFakeFormat("mp3") },
      { name: "01_Kick.wav", bytes: makeWav({ durationSeconds: 1.0 }) },
      { name: "02_Bass.wav", bytes: makeWav({ durationSeconds: 1.0 }) },
    ],
    "multitrack"
  );
  assert.equal(batch.status, "pass");
  assert.equal(batch.summary.hasRoughMix, true);
});

test("Misaligned / unconsolidated track durations fail multitrack check", async () => {
  const files = [
    { name: "00_Rough_Mix.wav", bytes: makeWav({ durationSeconds: 2.0, channels: 2 }) },
    { name: "01_Kick.wav", bytes: makeWav({ durationSeconds: 2.0 }) },
    { name: "02_Snare.wav", bytes: makeWav({ durationSeconds: 2.0 }) },
    { name: "03_Guitar_Overdub.wav", bytes: makeWav({ durationSeconds: 1.4 }) },
  ];

  const res = await analyzeSessionBatch(files, "multitrack");
  assert.equal(res.status, "fail");
  assert.ok(res.batchIssues.some((i) => i.code === "DURATION_MISMATCH" && i.severity === "fail"));
  const gtr = res.files.find((f) => f.name === "03_Guitar_Overdub.wav");
  assert.equal(gtr.status, "fail");
  assert.ok(gtr.issues.some((i) => i.code === "DURATION_MISMATCH"));
});

test("Dual-mono stereo file is flagged while true stereo passes", async () => {
  const dualMono = makeWav({
    channels: 2,
    durationSeconds: 1.0,
    sampleAt: (frame, _ch, sr) => 0.4 * Math.sin((2 * Math.PI * 300 * frame) / sr),
  });
  const resDual = await analyzeAudioFile({ name: "01_Vocal_Stereo.wav", bytes: dualMono }, { mode: "multitrack" });
  assert.equal(resDual.status, "warn");
  assert.equal(resDual.metrics.isDualMono, true);
  assert.ok(resDual.issues.some((i) => i.code === "DUAL_MONO_STEREO"));

  const trueStereo = makeWav({
    channels: 2,
    durationSeconds: 1.0,
    sampleAt: (frame, ch, sr) => 0.4 * Math.sin((2 * Math.PI * (ch === 0 ? 300 : 450) * frame) / sr),
  });
  const resStereo = await analyzeAudioFile({ name: "02_Room_Stereo.wav", bytes: trueStereo }, { mode: "multitrack" });
  assert.equal(resStereo.status, "pass");
  assert.equal(resStereo.metrics.isDualMono, false);
});

test("Consecutive full-scale clipping (>= 3 samples) fails; 32-bit float over 0 dBFS warns/fails", async () => {
  const clipped = makeWav({
    bitDepth: 24,
    channels: 1,
    durationSeconds: 0.5,
    sampleAt: (frame) => {
      if (frame >= 1000 && frame < 1012) return 1.0; // 12 consecutive full-scale samples
      return 0.3 * Math.sin((2 * Math.PI * 440 * frame) / 48000);
    },
  });
  const resClip = await analyzeAudioFile({ name: "01_Snare.wav", bytes: clipped }, { mode: "multitrack" });
  assert.equal(resClip.status, "fail");
  assert.ok(resClip.metrics.clipEvents >= 1);
  assert.ok(resClip.metrics.maxConsecutiveClips >= 10);
  assert.ok(resClip.issues.some((i) => i.code === "DIGITAL_CLIPPING"));

  const floatOver = makeWav({
    bitDepth: 32,
    sampleType: "float",
    channels: 2,
    durationSeconds: 1.0,
    sampleAt: (frame, ch, sr) => {
      if (frame === 500) return 1.35; // +2.6 dBFS float overshoot
      return makeDynamicMixSample(0.4)(frame, ch, sr);
    },
  });
  const resFloatMaster = await analyzeAudioFile({ name: "Mix_Float.wav", bytes: floatOver }, { mode: "mastering" });
  assert.equal(resFloatMaster.status, "fail");
  assert.ok(resFloatMaster.metrics.overZeroSamples >= 1);
  assert.ok(resFloatMaster.issues.some((i) => i.code === "FLOAT_OVER_ZERO"));
});

test("DC offset triggers warn at 1% and fail at 4%", async () => {
  const dcWarn = makeWav({
    durationSeconds: 0.5,
    sampleAt: (frame, _ch, sr) => 0.01 + 0.2 * Math.sin((2 * Math.PI * 200 * frame) / sr),
  });
  const resWarn = await analyzeAudioFile({ name: "01_Bass.wav", bytes: dcWarn }, { mode: "multitrack" });
  assert.equal(resWarn.status, "warn");
  assert.ok(resWarn.issues.some((i) => i.code === "DC_OFFSET"));

  const dcFail = makeWav({
    durationSeconds: 0.5,
    sampleAt: (frame, _ch, sr) => 0.04 + 0.2 * Math.sin((2 * Math.PI * 200 * frame) / sr),
  });
  const resFail = await analyzeAudioFile({ name: "02_Guitar.wav", bytes: dcFail }, { mode: "multitrack" });
  assert.equal(resFail.status, "fail");
  assert.ok(resFail.issues.some((i) => i.code === "DC_OFFSET_HIGH"));
});

test("Silent / empty track warns in multitrack mode and fails in mastering mode", async () => {
  const silent = makeWav({
    channels: 2,
    durationSeconds: 1.0,
    sampleAt: () => 0,
  });
  const resTrack = await analyzeAudioFile({ name: "05_Tambourine.wav", bytes: silent }, { mode: "multitrack" });
  assert.equal(resTrack.status, "warn");
  assert.equal(resTrack.metrics.isSilent, true);
  assert.ok(resTrack.issues.some((i) => i.code === "SILENT_TRACK"));

  const resMaster = await analyzeAudioFile({ name: "Song_Master_Prep.wav", bytes: silent }, { mode: "mastering" });
  assert.equal(resMaster.status, "fail");
  assert.ok(resMaster.issues.some((i) => i.code === "SILENT_MASTER"));
});

test("Generic DAW track names trigger warning; missing rough mix triggers gentle warning", async () => {
  const files = [
    { name: "Audio 1.wav", bytes: makeWav({ durationSeconds: 1.0 }) },
    { name: "Track 02.wav", bytes: makeWav({ durationSeconds: 1.0 }) },
  ];
  const res = await analyzeSessionBatch(files, "multitrack");
  assert.equal(res.status, "warn");
  assert.ok(res.batchIssues.some((i) => i.code === "MISSING_ROUGH_MIX"));
  assert.ok(res.files.every((f) => f.issues.some((i) => i.code === "GENERIC_FILENAME")));
});

test("Mastering mode passes clean dynamic stereo mix and fails crushed/over-limited mix", async () => {
  const cleanMix = makeWav({
    sampleRate: 48000,
    bitDepth: 24,
    channels: 2,
    durationSeconds: 3.5,
    sampleAt: makeDynamicMixSample(0.5), // ~ -6 dBFS peak, healthy crest factor
  });
  const resClean = await analyzeSessionBatch([{ name: "Band - Song (Mix v3).wav", bytes: cleanMix }], "auto");
  assert.equal(resClean.mode, "mastering"); // auto-detected from 1 file
  assert.equal(resClean.status, "pass");
  assert.ok(resClean.files[0].metrics.crestFactorDb >= 10);

  // Brickwall crushed mix: square-like waveform peaking at -0.5 dBFS (RMS ~ -0.5 dBFS, crest ~ 0 dB)
  const crushedMix = makeWav({
    sampleRate: 48000,
    bitDepth: 24,
    channels: 2,
    durationSeconds: 3.5,
    sampleAt: (frame, ch, sr) => {
      const s = Math.sin(2 * Math.PI * (ch === 0 ? 180 : 240) * (frame / sr));
      return s >= 0 ? 0.94 : -0.94;
    },
  });
  const resCrushed = await analyzeSessionBatch([{ name: "Band - Song (Loud).wav", bytes: crushedMix }], "mastering");
  assert.equal(resCrushed.status, "fail");
  assert.ok(resCrushed.files[0].issues.some((i) => i.code === "OVER_LIMITED_MIX"));
});

test("Mastering mode flags tight headroom, very quiet mix, mono mix, and dual-mono mix", async () => {
  const tightMix = makeWav({
    channels: 2,
    durationSeconds: 2.0,
    sampleAt: (frame, ch, sr) => {
      // Peak right at -0.15 dBFS (~0.983) on transient hits, healthy dynamic range
      if (frame % 12000 === 100) return ch === 0 ? 0.983 : -0.983;
      return makeDynamicMixSample(0.45)(frame, ch, sr);
    },
  });
  const resTight = await analyzeAudioFile({ name: "Tight.wav", bytes: tightMix }, { mode: "mastering" });
  assert.equal(resTight.status, "warn");
  assert.ok(resTight.issues.some((i) => i.code === "LOW_HEADROOM"));

  const quietMix = makeWav({
    channels: 2,
    durationSeconds: 2.0,
    sampleAt: makeDynamicMixSample(0.03), // ~ -30 dBFS
  });
  const resQuiet = await analyzeAudioFile({ name: "Quiet.wav", bytes: quietMix }, { mode: "mastering" });
  assert.equal(resQuiet.status, "warn");
  assert.ok(resQuiet.issues.some((i) => i.code === "VERY_QUIET_MIX"));

  const monoMix = makeWav({
    channels: 1,
    durationSeconds: 2.0,
    sampleAt: makeDynamicMixSample(0.5),
  });
  const resMono = await analyzeAudioFile({ name: "MonoMix.wav", bytes: monoMix }, { mode: "mastering" });
  assert.equal(resMono.status, "warn");
  assert.ok(resMono.issues.some((i) => i.code === "MONO_MASTER_MIX"));

  const dualMonoMaster = makeWav({
    channels: 2,
    durationSeconds: 2.0,
    sampleAt: (frame, _ch, sr) => makeDynamicMixSample(0.5)(frame, 0, sr),
  });
  const resDualMaster = await analyzeAudioFile({ name: "DualMonoMix.wav", bytes: dualMonoMaster }, { mode: "mastering" });
  assert.equal(resDualMaster.status, "warn");
  assert.ok(resDualMaster.issues.some((i) => i.code === "DUAL_MONO_MASTER"));
});

test("Streaming chunked reads produce identical results and never read entire file at once", async () => {
  const wav = makeWav({
    sampleRate: 48000,
    bitDepth: 24,
    channels: 2,
    durationSeconds: 1.5,
    sampleAt: makeDynamicMixSample(0.5),
  });

  let maxSliceRequested = 0;
  let sliceCalls = 0;
  const customReader = {
    name: "Large_Stem.wav",
    size: wav.byteLength,
    async readSlice(offset, length) {
      sliceCalls++;
      if (length > maxSliceRequested) maxSliceRequested = length;
      return wav.subarray(offset, offset + length);
    },
  };

  const progressSteps = [];
  const resChunked = await analyzeAudioFile(customReader, {
    mode: "mastering",
    chunkBytes: 16384, // Force ~27 chunks across ~432 KB
    onProgress: (p) => progressSteps.push(p),
  });
  const resWhole = await analyzeAudioFile({ name: "Large_Stem.wav", bytes: wav }, { mode: "mastering" });

  assert.equal(resChunked.status, "pass");
  assert.ok(sliceCalls > 15, `Expected streaming chunks, got ${sliceCalls} slices`);
  assert.ok(maxSliceRequested <= 16384, `Expected max slice <= 16384, got ${maxSliceRequested}`);
  assert.equal(progressSteps[progressSteps.length - 1], 1);
  assert.equal(resChunked.metrics.peakDb, resWhole.metrics.peakDb);
  assert.equal(resChunked.metrics.activeRmsDb, resWhole.metrics.activeRmsDb);
  assert.equal(resChunked.metrics.crestFactorDb, resWhole.metrics.crestFactorDb);
});

test("Non-audio OS and DAW cache files are cleanly separated into ignoredFiles", async () => {
  const files = [
    { name: ".DS_Store", bytes: new Uint8Array(16) },
    { name: "01_Kick.wav.asd", bytes: new Uint8Array(32) },
    { name: "session.reapeaks", bytes: new Uint8Array(32) },
    { name: "notes.txt", bytes: new Uint8Array(24) },
    { name: "01_Kick.wav", bytes: makeWav({ durationSeconds: 1.0 }) },
    { name: "02_Bass.wav", bytes: makeWav({ durationSeconds: 1.0 }) },
    { name: "00_Rough_Mix.wav", bytes: makeWav({ durationSeconds: 1.0, channels: 2 }) },
  ];

  const res = await analyzeSessionBatch(files, "auto");
  assert.equal(res.mode, "multitrack");
  assert.equal(res.status, "pass");
  assert.equal(res.files.length, 3);
  assert.equal(res.ignoredFiles.length, 4);
  assert.ok(formatTextReport(res).includes("Ignored non-audio files (4)"));
  assert.ok(!formatTextReport(res).includes("\u2014"));
  assert.ok(!formatMarkdownReport(res).includes("\u2014"));
});

test("Single-sample 0 dBFS touch warns (HIGH_PEAK) instead of failing consecutive clipping", async () => {
  const singleTouch = makeWav({
    bitDepth: 24,
    channels: 1,
    durationSeconds: 0.5,
    sampleAt: (frame, _ch, sr) => {
      if (frame === 1000) return 1.0; // single sample at full scale
      return 0.25 * Math.sin((2 * Math.PI * 300 * frame) / sr);
    },
  });
  const res = await analyzeAudioFile({ name: "01_Percussion.wav", bytes: singleTouch }, { mode: "multitrack" });
  assert.equal(res.status, "warn");
  assert.equal(res.metrics.clipEvents, 0);
  assert.equal(res.metrics.clippedSamples, 1);
  assert.ok(res.issues.some((i) => i.code === "HIGH_PEAK"));
});

test("Corrupted / truncated WAV returns structured PARSE_ERROR without throwing", async () => {
  const badWav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x20, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x00, 0x00]);
  const res = await analyzeAudioFile({ name: "broken.wav", bytes: badWav }, { mode: "multitrack" });
  assert.equal(res.status, "fail");
  assert.ok(res.parseError);
  assert.ok(res.issues.some((i) => i.code === "PARSE_ERROR"));
});

test("Album mastering batch with mixed sample rates warns at batch level", async () => {
  const files = [
    { name: "01_Song_One.wav", bytes: makeWav({ sampleRate: 48000, bitDepth: 24, channels: 2, durationSeconds: 2.0, sampleAt: makeDynamicMixSample(0.5) }) },
    { name: "02_Song_Two.wav", bytes: makeWav({ sampleRate: 44100, bitDepth: 24, channels: 2, durationSeconds: 2.5, sampleAt: makeDynamicMixSample(0.5) }) },
  ];
  const res = await analyzeSessionBatch(files, "mastering");
  assert.equal(res.status, "warn");
  assert.ok(res.batchIssues.some((i) => i.code === "SAMPLE_RATE_MISMATCH_ALBUM" && i.severity === "warn"));
});

test("RF64 WAV with ds64 chunk parses cleanly", async () => {
  const stdWav = makeWav({ sampleRate: 48000, bitDepth: 24, channels: 2, durationSeconds: 0.5 });
  // Convert RIFF header into RF64 + ds64 chunk before fmt
  const dataSize = stdWav.byteLength - 44;
  const ds64Chunk = new Uint8Array(8 + 28);
  const dsDv = new DataView(ds64Chunk.buffer);
  ds64Chunk.set([0x64, 0x73, 0x36, 0x34], 0); // "ds64"
  dsDv.setUint32(4, 28, true);
  dsDv.setUint32(8, stdWav.byteLength + ds64Chunk.byteLength - 8, true); // riffSize low
  dsDv.setUint32(16, dataSize, true); // dataSize low
  dsDv.setUint32(24, 24000, true); // sampleCount low

  const rf64 = new Uint8Array(stdWav.byteLength + ds64Chunk.byteLength);
  rf64.set(stdWav.subarray(0, 12), 0);
  rf64.set([0x52, 0x46, 0x36, 0x34], 0); // "RF64"
  new DataView(rf64.buffer).setUint32(4, 0xffffffff, true);
  rf64.set(ds64Chunk, 12);
  rf64.set(stdWav.subarray(12), 12 + ds64Chunk.byteLength);
  // Set data chunk size to 0xffffffff so parser uses ds64 dataSize
  const dataSizePos = 12 + ds64Chunk.byteLength + 24 + 4;
  new DataView(rf64.buffer).setUint32(dataSizePos, 0xffffffff, true);

  const res = await analyzeAudioFile({ name: "01_Live_Set.wav", bytes: rf64 }, { mode: "multitrack" });
  assert.equal(res.status, "pass");
  assert.equal(res.formatLabel, "WAV (RF64)");
  assert.equal(res.header.sampleRate, 48000);
  assert.equal(res.header.frameCount, 24000);
});
