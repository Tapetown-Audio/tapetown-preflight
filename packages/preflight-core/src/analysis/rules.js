import { isGenericTrackName, isRoughMixName } from "./naming.js";

const STANDARD_SAMPLE_RATES = new Set([44100, 48000, 88200, 96000, 176400, 192000]);
const DURATION_TOLERANCE_SECONDS = 0.05; // 50 ms consolidation tolerance

/**
 * Compute worst status from a list of issue severities.
 * @param {Array<{ severity: "pass" | "info" | "warn" | "fail" }>} issues
 * @returns {"pass" | "warn" | "fail"}
 */
export function worstStatus(issues) {
  let hasWarn = false;
  for (const issue of issues) {
    if (issue.severity === "fail") return "fail";
    if (issue.severity === "warn") hasWarn = true;
  }
  return hasWarn ? "warn" : "pass";
}

/**
 * Format duration in seconds as MM:SS.mmm
 * @param {number} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00.000";
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  const mStr = String(mins).padStart(2, "0");
  const sStr = secs.toFixed(3).padStart(6, "0");
  return `${mStr}:${sStr}`;
}

/**
 * Format sample rate in kHz cleanly (e.g. 44.1 kHz, 48 kHz, 96 kHz).
 * @param {number} hz
 * @returns {string}
 */
export function formatSampleRate(hz) {
  if (!Number.isFinite(hz) || hz <= 0) return "Unknown";
  const khz = hz / 1000;
  return Number.isInteger(khz) ? `${khz} kHz` : `${khz.toFixed(1)} kHz`;
}

/**
 * Evaluate per-file rules for a single analyzed audio file.
 *
 * @param {object} fileResult Raw file analysis result
 * @param {"multitrack" | "mastering"} mode
 * @returns {{ status: "pass" | "warn" | "fail", issues: Array<{ code: string, severity: "info" | "warn" | "fail", title: string, detail: string, fix: string }> }}
 */
export function evaluateFileRules(fileResult, mode) {
  /** @type {Array<{ code: string, severity: "info" | "warn" | "fail", title: string, detail: string, fix: string }>} */
  const issues = [];
  const isRough = mode === "multitrack" && isRoughMixName(fileResult.name);

  // 1. Container / format checks
  if (!fileResult.supportedPcm) {
    if (fileResult.container === "flac") {
      issues.push({
        code: "FLAC_FORMAT",
        severity: "warn",
        title: "FLAC file (not uncompressed WAV/AIFF)",
        detail: `${fileResult.name} is lossless FLAC, which cannot be scanned for raw PCM peaks here and requires conversion in some DAWs.`,
        fix: "Export uncompressed 24-bit WAV (or AIFF) directly from your DAW.",
      });
    } else if (fileResult.lossless === false) {
      if (isRough) {
        issues.push({
          code: "ROUGH_MIX_LOSSY",
          severity: "info",
          title: `Rough mix in ${fileResult.formatLabel} format`,
          detail: `${fileResult.name} is a compressed ${fileResult.formatLabel} reference file. That is fine for listening reference, though a WAV bounce avoids codec artifacts.`,
          fix: "Optional: include a WAV rough mix alongside your stems.",
        });
      } else {
        issues.push({
          code: "LOSSY_FORMAT",
          severity: "fail",
          title: `Lossy ${fileResult.formatLabel} file detected`,
          detail: `${fileResult.name} is a lossy ${fileResult.formatLabel} file. Lossy compression strips audio detail and adds encoder padding that shifts track alignment.`,
          fix: "Export uncompressed 24-bit WAV or AIFF directly from your DAW session. Never convert an MP3 back into a WAV.",
        });
      }
    } else if (fileResult.parseError) {
      issues.push({
        code: "PARSE_ERROR",
        severity: "fail",
        title: "Unreadable or compressed audio file",
        detail: `${fileResult.name}: ${fileResult.parseError}`,
        fix: "Re-export this track as standard uncompressed 24-bit PCM WAV or 32-bit float WAV.",
      });
    } else {
      issues.push({
        code: "UNSUPPORTED_FORMAT",
        severity: "fail",
        title: `Unsupported format (${fileResult.formatLabel})`,
        detail: `${fileResult.name} is not a standard uncompressed WAV or AIFF file.`,
        fix: "Export uncompressed 24-bit WAV or AIFF from your DAW.",
      });
    }
    return { status: worstStatus(issues), issues };
  }

  const { header, metrics } = fileResult;

  // 2. Sample rate checks
  if (header.sampleRate < 44100) {
    issues.push({
      code: "LOW_SAMPLE_RATE",
      severity: "fail",
      title: `Sample rate below 44.1 kHz (${formatSampleRate(header.sampleRate)})`,
      detail: `${fileResult.name} is ${header.sampleRate} Hz, below standard release quality.`,
      fix: "Check your DAW export settings and export at your session's native sample rate (44.1 kHz, 48 kHz, 88.2 kHz, or 96 kHz).",
    });
  } else if (!STANDARD_SAMPLE_RATES.has(header.sampleRate)) {
    issues.push({
      code: "NON_STANDARD_SAMPLE_RATE",
      severity: "warn",
      title: `Unusual sample rate (${formatSampleRate(header.sampleRate)})`,
      detail: `${fileResult.name} uses ${header.sampleRate} Hz, which is uncommon for mixing and mastering delivery.`,
      fix: "Confirm this rate matches your recording session. Standard studio rates are 44.1, 48, 88.2, or 96 kHz.",
    });
  }

  // 3. Bit depth checks
  if (header.bitDepth <= 8) {
    issues.push({
      code: "LOW_BIT_DEPTH_8",
      severity: "fail",
      title: `8-bit audio (${header.bitDepth}-bit)`,
      detail: `${fileResult.name} is 8-bit, which has a very high noise floor.`,
      fix: "Export at 24-bit PCM (or 32-bit float) from your DAW.",
    });
  } else if (header.bitDepth === 16) {
    issues.push({
      code: "LOW_BIT_DEPTH_16",
      severity: "warn",
      title: "16-bit file (24-bit recommended)",
      detail: `${fileResult.name} is 16-bit. ${
        mode === "mastering"
          ? "16-bit mixes leave less resolution for mastering EQ and compression."
          : "24-bit multitracks preserve lower noise floors and clean headroom during mixing."
      }`,
      fix: mode === "mastering"
        ? "Bounce your stereo mix at 24-bit (or 32-bit float) with dither turned off."
        : "Export tracks at 24-bit (or 32-bit float) matching your DAW session.",
    });
  }

  // 4. Channel count checks (Mastering mode)
  if (mode === "mastering") {
    if (header.channels === 1) {
      issues.push({
        code: "MONO_MASTER_MIX",
        severity: "warn",
        title: "Mono mix file (1 channel)",
        detail: `${fileResult.name} is a mono file. Most mastering deliveries are 2-channel stereo unless a mono release is intentional.`,
        fix: "Verify your DAW master bounce is set to Stereo Out (2 channels) if you mixed in stereo.",
      });
    } else if (header.channels > 2) {
      issues.push({
        code: "MULTICHANNEL_MASTER",
        severity: "fail",
        title: `Multichannel file (${header.channels} channels)`,
        detail: `${fileResult.name} has ${header.channels} channels instead of a 2-channel stereo mix.`,
        fix: "Bounce a 2-channel stereo mix (L/R) for stereo mastering.",
      });
    }
  }

  // 5. Silence / empty track check
  if (metrics.isSilent) {
    issues.push({
      code: mode === "mastering" ? "SILENT_MASTER" : "SILENT_TRACK",
      severity: mode === "mastering" ? "fail" : "warn",
      title: "Silent or empty audio file",
      detail: `${fileResult.name} has a peak of ${metrics.peakDb.toFixed(1)} dBFS (effectively silent across ${formatDuration(header.durationSeconds)}).`,
      fix: mode === "mastering"
        ? "Check track mutes, solo states, and output routing before re-bouncing your mix."
        : "Check whether this track was accidentally muted during export, or delete empty tracks before sending.",
    });
    // Skip level/clipping/dual-mono checks on completely silent audio
    return { status: worstStatus(issues), issues };
  }

  // 6. Clipping & headroom checks
  if (metrics.overZeroSamples > 0 && metrics.peakDb > 0.1) {
    issues.push({
      code: "FLOAT_OVER_ZERO",
      severity: mode === "mastering" ? "fail" : "warn",
      title: `Exceeds 0 dBFS (${metrics.peakDb > 0 ? "+" : ""}${metrics.peakDb.toFixed(2)} dBFS in 32-bit float)`,
      detail: `${fileResult.name} peaks at +${metrics.peakDb.toFixed(2)} dBFS (${metrics.overZeroSamples} samples above full scale). Although 32-bit float retains peak data, it will clip immediately on 24-bit converters or playback if not turned down.`,
      fix: "Lower the track or mix bus gain so peaks stay below -1 dBFS (ideally -6 to -3 dBFS for mastering).",
    });
  } else if (metrics.clipEvents > 0) {
    issues.push({
      code: "DIGITAL_CLIPPING",
      severity: "fail",
      title: `Digital clipping detected (${metrics.clipEvents} event${metrics.clipEvents === 1 ? "" : "s"}, max ${metrics.maxConsecutiveClips} consecutive samples at 0 dBFS)`,
      detail: `${fileResult.name} hits full scale for ${metrics.maxConsecutiveClips} consecutive samples (${metrics.clippedSamples} total full-scale samples), indicating flat-topped clipping or hard limiting.`,
      fix: mode === "mastering"
        ? "Bypass any limiter on your master bus and lower the mix bus fader so peaks sit around -6 to -3 dBFS."
        : "Lower track gain or bypass clipping plugins before re-exporting. If clipping happened during recording, check for a cleaner take.",
    });
  } else if (mode === "mastering") {
    if (metrics.peakDb > -0.3) {
      issues.push({
        code: "LOW_HEADROOM",
        severity: "warn",
        title: `Very low headroom (peak ${metrics.peakDb.toFixed(2)} dBFS)`,
        detail: `${fileResult.name} peaks right below 0 dBFS. Inter-sample peaks may clip and a bus limiter may still be active.`,
        fix: "Disable master bus limiting and lower the master fader so peaks land between -6 dBFS and -3 dBFS.",
      });
    } else if (metrics.peakDb > -1.0) {
      issues.push({
        code: "TIGHT_HEADROOM",
        severity: "warn",
        title: `Tight headroom (peak ${metrics.peakDb.toFixed(2)} dBFS)`,
        detail: `${fileResult.name} peaks above -1.0 dBFS. Clean mixes below -1 dBFS are fine, but confirm no brickwall limiter is catching peaks.`,
        fix: "Aim for peaks between -6 dBFS and -3 dBFS with no master bus limiter.",
      });
    } else if (metrics.peakDb < -24.0) {
      issues.push({
        code: "VERY_QUIET_MIX",
        severity: "warn",
        title: `Unusually quiet mix (peak ${metrics.peakDb.toFixed(1)} dBFS)`,
        detail: `${fileResult.name} peaks below -24 dBFS.`,
        fix: "Check your master fader level. Bringing peaks into the -12 to -3 dBFS range gives a healthy signal level.",
      });
    }
  } else if (metrics.clippedSamples > 0 || metrics.peakDb >= -0.1) {
    issues.push({
      code: "HIGH_PEAK",
      severity: "warn",
      title: `Peak touching 0 dBFS (${metrics.peakDb.toFixed(2)} dBFS)`,
      detail: `${fileResult.name} reaches ${metrics.peakDb.toFixed(2)} dBFS (${metrics.clippedSamples} sample${metrics.clippedSamples === 1 ? "" : "s"} at full scale).`,
      fix: "Pull down the track clip gain or export at 24-bit with a few dB of headroom so peaks do not touch 0 dBFS.",
    });
  }

  // 7. Mastering dynamic range / over-limited check (Mode B)
  if (mode === "mastering") {
    if (
      metrics.maxShortTermRmsDb > -9.0 ||
      (metrics.peakToShortTermDb < 6.0 && metrics.maxShortTermRmsDb > -11.5)
    ) {
      issues.push({
        code: "OVER_LIMITED_MIX",
        severity: "fail",
        title: `Mix appears heavily limited (short-term RMS ${metrics.maxShortTermRmsDb.toFixed(1)} dBFS, crest ${metrics.crestFactorDb.toFixed(1)} dB)`,
        detail: `${fileResult.name} has very tight dynamics (peak-to-short-term ratio ${metrics.peakToShortTermDb.toFixed(1)} dB). A master bus limiter or heavy clipper appears to be printed into the bounce.`,
        fix: "Bypass any limiter, maximizer, or heavy clipper on the master bus and re-export. Send the limited bounce separately as a reference if you like its loudness.",
      });
    } else if (metrics.peakToShortTermDb < 7.5 || metrics.crestFactorDb < 8.5) {
      issues.push({
        code: "LOW_CREST_FACTOR",
        severity: "warn",
        title: `Tight dynamic range (crest ${metrics.crestFactorDb.toFixed(1)} dB, peak-to-short-term ${metrics.peakToShortTermDb.toFixed(1)} dB)`,
        detail: `${fileResult.name} has relatively compressed dynamics for an unmastered mix.`,
        fix: "Check if a limiter or heavy bus compression is still enabled on your master fader. Leaving natural punch gives the mastering engineer room to work.",
      });
    }
  }

  // 8. Dual-mono in stereo check
  if (header.channels === 2 && metrics.isDualMono && !isRough) {
    if (mode === "multitrack") {
      issues.push({
        code: "DUAL_MONO_STEREO",
        severity: "warn",
        title: "Dual-mono stereo file (L and R are identical)",
        detail: `${fileResult.name} is a 2-channel stereo file, but Left and Right channels are identical.`,
        fix: "Export mono sources (kick, snare, bass, lead vocal, mono guitar mic) as mono files. It cuts upload size in half and prevents pan-law issues in the mix.",
      });
    } else {
      issues.push({
        code: "DUAL_MONO_MASTER",
        severity: "warn",
        title: "Stereo file has identical Left and Right channels",
        detail: `${fileResult.name} is a 2-channel file whose Left and Right channels are identical (effectively mono).`,
        fix: "Confirm your mix is intentionally mono, or check that your DAW master bus mono button was not engaged during export.",
      });
    }
  }

  // 9. DC offset check
  if (metrics.dcOffset >= 0.02) {
    issues.push({
      code: "DC_OFFSET_HIGH",
      severity: "fail",
      title: `Severe DC offset (${metrics.dcOffsetPercent.toFixed(2)}%)`,
      detail: `${fileResult.name} has a waveform center shift of ${metrics.dcOffsetPercent.toFixed(2)}% (${metrics.dcOffsetDb.toFixed(1)} dBFS), which wastes headroom and causes clicks at edits.`,
      fix: "Apply a high-pass filter (20 to 30 Hz) or your DAW's DC offset removal tool and re-export.",
    });
  } else if (metrics.dcOffset >= 0.005) {
    issues.push({
      code: "DC_OFFSET",
      severity: "warn",
      title: `Noticeable DC offset (${metrics.dcOffsetPercent.toFixed(2)}%)`,
      detail: `${fileResult.name} shows a DC offset of ${metrics.dcOffsetPercent.toFixed(2)}% (${metrics.dcOffsetDb.toFixed(1)} dBFS).`,
      fix: "Run DC offset removal or a gentle 20 Hz high-pass filter before exporting.",
    });
  }

  // 10. Generic filename check (Multitrack mode)
  if (mode === "multitrack" && !isRough && isGenericTrackName(fileResult.name)) {
    issues.push({
      code: "GENERIC_FILENAME",
      severity: "warn",
      title: "Generic DAW track name",
      detail: `"${fileResult.name}" does not describe the instrument or mic source.`,
      fix: "Rename tracks clearly before exporting (for example 01_Kick_In.wav, 04_Bass_DI.wav, 08_Lead_Vox.wav).",
    });
  }

  return { status: worstStatus(issues), issues };
}

/**
 * Evaluate cross-file batch rules (sample rate mismatches, duration alignment, rough mix presence).
 *
 * @param {Array<object>} fileResults Evaluated per-file results
 * @param {"multitrack" | "mastering"} mode
 * @param {{ durationToleranceSeconds?: number, checkRoughMix?: boolean }} [options]
 */
export function evaluateBatchRules(fileResults, mode, options = {}) {
  const tolerance = options.durationToleranceSeconds ?? DURATION_TOLERANCE_SECONDS;
  const checkRoughMix = options.checkRoughMix !== false;
  /** @type {Array<{ code: string, severity: "info" | "warn" | "fail", title: string, detail: string, fix: string, affectedFiles?: string[] }>} */
  const batchIssues = [];

  if (fileResults.length === 0) {
    batchIssues.push({
      code: "NO_AUDIO_FILES",
      severity: "fail",
      title: "No audio files found",
      detail: "No readable audio files were selected or dropped.",
      fix: "Drop your exported WAV or AIFF files (or the whole song folder).",
    });
    return { batchIssues, summary: buildSummary(fileResults, mode, null, false) };
  }

  const pcmFiles = fileResults.filter((f) => f.supportedPcm && f.header);
  const primaryTracks = mode === "multitrack"
    ? pcmFiles.filter((f) => !f.isRoughMix)
    : pcmFiles;

  const hasRoughMix = fileResults.some((f) => f.isRoughMix);

  // 1. Sample rate consistency across batch
  if (primaryTracks.length >= 2) {
    /** @type {Map<number, string[]>} */
    const rateGroups = new Map();
    for (const f of primaryTracks) {
      const sr = f.header.sampleRate;
      if (!rateGroups.has(sr)) rateGroups.set(sr, []);
      rateGroups.get(sr).push(f.name);
    }

    if (rateGroups.size > 1) {
      const breakdown = [...rateGroups.entries()]
        .sort((a, b) => b[1].length - a[1].length)
        .map(([sr, names]) => `${formatSampleRate(sr)} (${names.length} file${names.length === 1 ? "" : "s"})`)
        .join(" vs ");

      const majorityRate = [...rateGroups.entries()].sort((a, b) => b[1].length - a[1].length)[0][0];
      const mismatchedFiles = primaryTracks
        .filter((f) => f.header.sampleRate !== majorityRate)
        .map((f) => f.name);

      batchIssues.push({
        code: mode === "multitrack" ? "SAMPLE_RATE_MISMATCH" : "SAMPLE_RATE_MISMATCH_ALBUM",
        severity: mode === "multitrack" ? "fail" : "warn",
        title: `Mixed sample rates detected: ${breakdown}`,
        detail: mode === "multitrack"
          ? `Multitracks in one song must share a single sample rate. Mismatched tracks: ${mismatchedFiles.join(", ")}.`
          : `Tracks in this release use different sample rates (${breakdown}).`,
        fix: mode === "multitrack"
          ? `Re-export every track at ${formatSampleRate(majorityRate)} (your main session rate) so nothing drifts out of sync or pitch.`
          : "Keep each song at its native mix session rate and let your mastering engineer know if the album mixes span two rates.",
        affectedFiles: mismatchedFiles,
      });

      // Also annotate the mismatched files directly in multitrack mode
      if (mode === "multitrack") {
        for (const f of primaryTracks) {
          if (f.header.sampleRate !== majorityRate) {
            f.issues.push({
              code: "SAMPLE_RATE_MISMATCH",
              severity: "fail",
              title: `Sample rate mismatch (${formatSampleRate(f.header.sampleRate)} vs session ${formatSampleRate(majorityRate)})`,
              detail: `${f.name} is ${formatSampleRate(f.header.sampleRate)}, while most tracks are ${formatSampleRate(majorityRate)}.`,
              fix: `Re-export at ${formatSampleRate(majorityRate)} so it matches the rest of the session.`,
            });
            f.status = worstStatus(f.issues);
          }
        }
      }
    }
  }

  // 2. Multitrack consolidation / exact duration alignment
  let referenceDurationSeconds = null;
  if (mode === "multitrack" && primaryTracks.length >= 2) {
    // Pick modal duration cluster within tolerance; tie-break by longest duration
    /** @type {Array<{ rep: number, members: Array<object> }>} */
    const clusters = [];
    for (const f of primaryTracks) {
      const dur = f.header.durationSeconds;
      const match = clusters.find((c) => Math.abs(c.rep - dur) <= tolerance);
      if (match) {
        match.members.push(f);
      } else {
        clusters.push({ rep: dur, members: [f] });
      }
    }
    clusters.sort((a, b) => b.members.length - a.members.length || b.rep - a.rep);
    referenceDurationSeconds = clusters[0].rep;

    const misaligned = primaryTracks.filter(
      (f) => Math.abs(f.header.durationSeconds - referenceDurationSeconds) > tolerance
    );

    if (misaligned.length > 0) {
      const names = misaligned.map((f) => {
        const diff = f.header.durationSeconds - referenceDurationSeconds;
        const sign = diff > 0 ? "+" : "-";
        return `${f.name} (${formatDuration(f.header.durationSeconds)}, ${sign}${Math.abs(diff).toFixed(2)}s)`;
      });

      batchIssues.push({
        code: "DURATION_MISMATCH",
        severity: "fail",
        title: `${misaligned.length} track${misaligned.length === 1 ? "" : "s"} not aligned to session length (${formatDuration(referenceDurationSeconds)})`,
        detail: `Unconsolidated stems detected: ${names.join("; ")}.`,
        fix: "Consolidate or render every track from bar 1 beat 1 (00:00.000) to the exact same end bar so all tracks line up automatically when dropped into a mix session.",
        affectedFiles: misaligned.map((f) => f.name),
      });

      for (const f of misaligned) {
        const diff = f.header.durationSeconds - referenceDurationSeconds;
        const direction = diff < 0 ? "shorter" : "longer";
        f.issues.push({
          code: "DURATION_MISMATCH",
          severity: "fail",
          title: `Length mismatch (${Math.abs(diff).toFixed(2)}s ${direction} than ${formatDuration(referenceDurationSeconds)})`,
          detail: `${f.name} is ${formatDuration(f.header.durationSeconds)}, whereas the session length is ${formatDuration(referenceDurationSeconds)}.`,
          fix: "Re-export this track consolidated from 00:00.000 to the exact same end point as the other tracks.",
        });
        f.status = worstStatus(f.issues);
      }
    }
  } else if (primaryTracks.length === 1) {
    referenceDurationSeconds = primaryTracks[0].header.durationSeconds;
  }

  // 3. Rough mix presence reminder (Multitrack mode)
  if (mode === "multitrack" && checkRoughMix && primaryTracks.length >= 2 && !hasRoughMix) {
    batchIssues.push({
      code: "MISSING_ROUGH_MIX",
      severity: "warn",
      title: "No rough mix detected in folder",
      detail: "None of the files look like a rough mix or reference bounce.",
      fix: "Include a rough mix (for example 00_Rough_Mix.wav) so your mixing engineer hears your intended balance, tempo, and feel.",
    });
  }

  return {
    batchIssues,
    summary: buildSummary(fileResults, mode, referenceDurationSeconds, hasRoughMix),
  };
}

function buildSummary(fileResults, mode, referenceDurationSeconds, hasRoughMix) {
  const pcmFiles = fileResults.filter((f) => f.supportedPcm && f.header);
  const sampleRates = [...new Set(pcmFiles.map((f) => f.header.sampleRate))].sort((a, b) => a - b);
  const bitDepths = [...new Set(pcmFiles.map((f) => `${f.header.bitDepth}-bit${f.header.sampleType === "float" ? " float" : ""}`))];

  let passCount = 0;
  let warnCount = 0;
  let failCount = 0;
  let totalBytes = 0;

  for (const f of fileResults) {
    totalBytes += f.size || 0;
    if (f.status === "fail") failCount++;
    else if (f.status === "warn") warnCount++;
    else passCount++;
  }

  return {
    mode,
    fileCount: fileResults.length,
    pcmFileCount: pcmFiles.length,
    passCount,
    warnCount,
    failCount,
    totalBytes,
    sampleRates,
    bitDepths,
    referenceDurationSeconds,
    hasRoughMix,
  };
}
