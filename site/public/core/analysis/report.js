import { formatDuration, formatSampleRate } from "./rules.js";

function statusTag(status) {
  if (status === "fail") return "FAIL";
  if (status === "warn") return "WARN";
  return "PASS";
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

/**
 * Generate a clean plain-text Pre-Flight Report bands can paste straight into an email
 * to any mixing or mastering engineer.
 *
 * @param {object} batchResult Result from analyzeSessionBatch()
 * @returns {string}
 */
export function formatTextReport(batchResult) {
  const { status, mode, summary, batchIssues, files, ignoredFiles } = batchResult;
  const modeLabel = mode === "mastering" ? "Stereo Mix for Mastering" : "Multitracks / Stems for Mixing";
  const lines = [];

  lines.push(`AUDIO PRE-FLIGHT REPORT [${statusTag(status)}]`);
  lines.push(`Mode: ${modeLabel}`);
  lines.push(
    `Files: ${summary.fileCount} checked (${summary.passCount} pass, ${summary.warnCount} warn, ${summary.failCount} fail) | Total size: ${formatBytes(summary.totalBytes)}`
  );

  if (summary.sampleRates.length > 0) {
    lines.push(
      `Format: ${summary.sampleRates.map(formatSampleRate).join(", ")} | ${summary.bitDepths.join(", ")}${
        summary.referenceDurationSeconds != null && mode === "multitrack"
          ? ` | Session length: ${formatDuration(summary.referenceDurationSeconds)}`
          : ""
      }`
    );
  }

  if (mode === "multitrack") {
    lines.push(`Rough mix included: ${summary.hasRoughMix ? "Yes" : "Not detected"}`);
  }

  if (batchIssues.length > 0) {
    lines.push("");
    lines.push("SESSION CHECKS:");
    for (const issue of batchIssues) {
      lines.push(`- [${statusTag(issue.severity)}] ${issue.title}`);
      lines.push(`  Fix: ${issue.fix}`);
    }
  }

  const flaggedFiles = files.filter((f) => f.issues.some((i) => i.severity === "fail" || i.severity === "warn"));
  if (flaggedFiles.length > 0) {
    lines.push("");
    lines.push("TRACKS TO REVIEW:");
    for (const f of flaggedFiles) {
      lines.push(`- [${statusTag(f.status)}] ${f.name}`);
      for (const issue of f.issues) {
        if (issue.severity === "fail" || issue.severity === "warn") {
          lines.push(`  * ${issue.title} -> ${issue.fix}`);
        }
      }
    }
  }

  lines.push("");
  lines.push("FILE SUMMARY:");
  for (const f of files) {
    if (f.supportedPcm && f.header && f.metrics) {
      const ch = f.header.channels === 1 ? "Mono" : f.header.channels === 2 ? "Stereo" : `${f.header.channels}ch`;
      const bits = `${f.header.bitDepth}b${f.header.sampleType === "float" ? "f" : ""}`;
      const peak = f.metrics.isSilent ? "SILENT" : `peak ${f.metrics.peakDb.toFixed(1)} dBFS`;
      const extra = mode === "mastering" && !f.metrics.isSilent
        ? `, active RMS ${f.metrics.activeRmsDb.toFixed(1)} dBFS, crest ${f.metrics.crestFactorDb.toFixed(1)} dB`
        : "";
      lines.push(
        `  [${statusTag(f.status)}] ${f.name} | ${formatSampleRate(f.header.sampleRate)} ${bits} ${ch} | ${formatDuration(f.header.durationSeconds)} | ${peak}${extra}`
      );
    } else {
      lines.push(`  [${statusTag(f.status)}] ${f.name} | ${f.formatLabel} (${formatBytes(f.size)})`);
    }
  }

  if (ignoredFiles && ignoredFiles.length > 0) {
    lines.push("");
    lines.push(`Ignored non-audio files (${ignoredFiles.length}): ${ignoredFiles.map((f) => f.name).join(", ")}`);
  }

  lines.push("");
  lines.push("Checked locally in browser via prep.tapetownstudio.com (no files uploaded).");

  return lines.join("\n");
}

/**
 * Generate a Markdown Pre-Flight Report (useful for client portals, issue trackers, or notes).
 *
 * @param {object} batchResult Result from analyzeSessionBatch()
 * @returns {string}
 */
export function formatMarkdownReport(batchResult) {
  const { status, mode, summary, batchIssues, files } = batchResult;
  const modeLabel = mode === "mastering" ? "Stereo Mix for Mastering" : "Multitracks / Stems for Mixing";
  const lines = [];

  lines.push(`## Audio Pre-Flight Report: **${statusTag(status)}**`);
  lines.push("");
  lines.push(`- **Mode:** ${modeLabel}`);
  lines.push(`- **Files:** ${summary.fileCount} (${summary.passCount} pass, ${summary.warnCount} warn, ${summary.failCount} fail)`);
  if (summary.sampleRates.length > 0) {
    lines.push(`- **Sample rates:** ${summary.sampleRates.map(formatSampleRate).join(", ")}`);
    lines.push(`- **Bit depths:** ${summary.bitDepths.join(", ")}`);
  }
  if (mode === "multitrack") {
    lines.push(`- **Rough mix detected:** ${summary.hasRoughMix ? "Yes" : "No"}`);
  }

  if (batchIssues.length > 0) {
    lines.push("");
    lines.push("### Session Checks");
    for (const issue of batchIssues) {
      lines.push(`- **${statusTag(issue.severity)}:** ${issue.title} (${issue.fix})`);
    }
  }

  lines.push("");
  lines.push("### Files");
  if (mode === "mastering") {
    lines.push("| Status | File | Format | Length | Peak | Active RMS | Crest | Notes |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  } else {
    lines.push("| Status | File | Format | Length | Peak | DC Offset | Notes |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  }

  for (const f of files) {
    const notes = f.issues.length > 0 ? f.issues.map((i) => i.title).join("; ") : "Ready";
    if (f.supportedPcm && f.header && f.metrics) {
      const ch = f.header.channels === 1 ? "Mono" : f.header.channels === 2 ? "Stereo" : `${f.header.channels}ch`;
      const fmt = `${formatSampleRate(f.header.sampleRate)} / ${f.header.bitDepth}-bit${f.header.sampleType === "float" ? "f" : ""} / ${ch}`;
      const len = formatDuration(f.header.durationSeconds);
      const peak = f.metrics.isSilent ? "Silent" : `${f.metrics.peakDb.toFixed(1)} dBFS`;
      if (mode === "mastering") {
        const rms = f.metrics.isSilent ? "-" : `${f.metrics.activeRmsDb.toFixed(1)} dBFS`;
        const crest = f.metrics.isSilent ? "-" : `${f.metrics.crestFactorDb.toFixed(1)} dB`;
        lines.push(`| ${statusTag(f.status)} | \`${f.name}\` | ${fmt} | ${len} | ${peak} | ${rms} | ${crest} | ${notes} |`);
      } else {
        const dc = `${f.metrics.dcOffsetPercent.toFixed(2)}%`;
        lines.push(`| ${statusTag(f.status)} | \`${f.name}\` | ${fmt} | ${len} | ${peak} | ${dc} | ${notes} |`);
      }
    } else {
      if (mode === "mastering") {
        lines.push(`| ${statusTag(f.status)} | \`${f.name}\` | ${f.formatLabel} | - | - | - | - | ${notes} |`);
      } else {
        lines.push(`| ${statusTag(f.status)} | \`${f.name}\` | ${f.formatLabel} | - | - | - | ${notes} |`);
      }
    }
  }

  return lines.join("\n");
}
