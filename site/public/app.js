import {
  analyzeSessionBatch,
  formatDuration,
  formatSampleRate,
} from "./core/index.js";

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const folderInput = document.getElementById("folder-input");
const pickFilesBtn = document.getElementById("pick-files-btn");
const pickFolderBtn = document.getElementById("pick-folder-btn");
const modeButtons = Array.from(document.querySelectorAll(".mode-btn"));
const filterButtons = Array.from(document.querySelectorAll(".filter-btn"));

const progressBox = document.getElementById("progress-box");
const progressLabel = document.getElementById("progress-label");
const progressPct = document.getElementById("progress-pct");
const progressFill = document.getElementById("progress-fill");

const resultsSection = document.getElementById("results-section");
const summaryBar = document.getElementById("summary-bar");
const verdictBadge = document.getElementById("verdict-badge");
const verdictTitle = document.getElementById("verdict-title");
const summaryStats = document.getElementById("summary-stats");
const batchIssuesEl = document.getElementById("batch-issues");
const filesThead = document.getElementById("files-thead");
const filesTbody = document.getElementById("files-tbody");
const ignoredNote = document.getElementById("ignored-note");
const modeIndicator = document.getElementById("mode-indicator");

const countAll = document.getElementById("count-all");
const countIssues = document.getElementById("count-issues");
const countPass = document.getElementById("count-pass");

const copyReportBtn = document.getElementById("copy-report-btn");
const downloadReportBtn = document.getElementById("download-report-btn");
const clearBtn = document.getElementById("clear-btn");

let selectedMode = "auto";
let activeFilter = "all";
let currentFiles = [];
let lastResult = null;
let runToken = 0;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

function badgeClass(sev) {
  if (sev === "fail") return "badge badge-fail";
  if (sev === "warn") return "badge badge-warn";
  if (sev === "info") return "badge badge-info";
  return "badge badge-pass";
}

function badgeText(sev) {
  if (sev === "fail") return "FAIL";
  if (sev === "warn") return "WARN";
  if (sev === "info") return "INFO";
  return "PASS";
}

// Recursively traverse dropped folders via FileSystemEntry API when available
async function readEntryFiles(entry, pathPrefix = "") {
  if (!entry) return [];
  if (entry.isFile) {
    return new Promise((resolve) => {
      entry.file(
        (file) => {
          resolve([
            {
              name: file.name,
              relativePath: pathPrefix ? `${pathPrefix}/${file.name}` : file.name,
              file,
            },
          ]);
        },
        () => resolve([])
      );
    });
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const collected = [];
    const readBatch = () =>
      new Promise((resolve) => {
        reader.readEntries(
          async (entries) => {
            if (!entries || entries.length === 0) {
              resolve();
              return;
            }
            for (const child of entries) {
              const nextPrefix = pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name;
              const childFiles = await readEntryFiles(child, nextPrefix);
              collected.push(...childFiles);
            }
            await readBatch();
            resolve();
          },
          () => resolve()
        );
      });
    await readBatch();
    return collected;
  }
  return [];
}

async function extractDroppedFiles(dataTransfer) {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const hasEntries = items.some((it) => typeof it.webkitGetAsEntry === "function");

  if (hasEntries) {
    const all = [];
    for (const item of items) {
      if (item.kind !== "file") continue;
      const entry = item.webkitGetAsEntry();
      if (entry) {
        const files = await readEntryFiles(entry);
        all.push(...files);
      } else {
        const f = item.getAsFile();
        if (f) all.push(f);
      }
    }
    if (all.length > 0) return all;
  }

  return Array.from(dataTransfer.files || []);
}

async function runCheck(files) {
  if (!files || files.length === 0) return;
  currentFiles = files;
  const myToken = ++runToken;

  progressBox.hidden = false;
  progressLabel.textContent = `Preparing ${files.length} file${files.length === 1 ? "" : "s"}...`;
  progressPct.textContent = "0%";
  progressFill.style.width = "0%";

  try {
    const result = await analyzeSessionBatch(files, selectedMode, {
      onFileProgress({ fileIndex, fileCount, fileName, fraction }) {
        if (myToken !== runToken) return;
        const overall = (fileIndex + fraction) / Math.max(1, fileCount);
        const pct = Math.round(overall * 100);
        progressLabel.textContent = `Scanning ${fileIndex + 1}/${fileCount}: ${fileName}`;
        progressPct.textContent = `${pct}%`;
        progressFill.style.width = `${pct}%`;
      },
    });

    if (myToken !== runToken) return;
    lastResult = result;
    progressBox.hidden = true;
    renderResults(result);
  } catch (err) {
    if (myToken !== runToken) return;
    progressBox.hidden = true;
    resultsSection.hidden = false;
    summaryBar.className = "summary-bar status-fail";
    verdictBadge.className = "badge badge-fail";
    verdictBadge.textContent = "ERROR";
    verdictTitle.textContent = "Could not finish analysis";
    summaryStats.innerHTML = `<span>${escapeHtml(err && err.message ? err.message : String(err))}</span>`;
    batchIssuesEl.hidden = true;
    filesTbody.innerHTML = "";
  }
}

function renderResults(result) {
  resultsSection.hidden = false;
  const { status, mode, summary, batchIssues, files, ignoredFiles } = result;

  summaryBar.className = `summary-bar status-${status}`;
  verdictBadge.className = badgeClass(status);
  verdictBadge.textContent = badgeText(status);

  if (status === "pass") {
    verdictTitle.textContent =
      mode === "mastering"
        ? "Stereo mix looks ready for mastering"
        : "Multitracks look ready for mixing";
  } else if (status === "warn") {
    verdictTitle.textContent = "Check warnings before sending";
  } else {
    verdictTitle.textContent = "Fix flagged issues before sending";
  }

  const statItems = [
    `${summary.fileCount} audio file${summary.fileCount === 1 ? "" : "s"}`,
    `${summary.passCount} pass / ${summary.warnCount} warn / ${summary.failCount} fail`,
    formatBytes(summary.totalBytes),
  ];
  if (summary.sampleRates.length > 0) {
    statItems.push(summary.sampleRates.map(formatSampleRate).join(" + "));
  }
  if (summary.bitDepths.length > 0) {
    statItems.push(summary.bitDepths.join(" + "));
  }
  if (mode === "multitrack" && summary.referenceDurationSeconds != null) {
    statItems.push(`Session length ${formatDuration(summary.referenceDurationSeconds)}`);
  }
  summaryStats.innerHTML = statItems.map((s) => `<span>${escapeHtml(s)}</span>`).join("");

  modeIndicator.textContent =
    mode === "mastering"
      ? "Checked as: Stereo Mix for Mastering"
      : "Checked as: Multitracks / Stems for Mixing";

  // Session-level issues
  if (batchIssues.length > 0) {
    batchIssuesEl.hidden = false;
    batchIssuesEl.innerHTML = batchIssues
      .map(
        (issue) => `
      <div class="issue-card sev-${escapeHtml(issue.severity)}">
        <div class="issue-title">
          <span class="${badgeClass(issue.severity)}">${badgeText(issue.severity)}</span>
          <span>${escapeHtml(issue.title)}</span>
        </div>
        <div class="issue-detail">${escapeHtml(issue.detail)}</div>
        <div class="issue-fix">Fix: ${escapeHtml(issue.fix)}</div>
      </div>`
      )
      .join("");
  } else {
    batchIssuesEl.hidden = true;
    batchIssuesEl.innerHTML = "";
  }

  // Counts for filter buttons
  const issueCount = files.filter((f) => f.status !== "pass").length;
  countAll.textContent = String(files.length);
  countIssues.textContent = String(issueCount);
  countPass.textContent = String(summary.passCount);

  renderTable(result);

  // Ignored non-audio files note
  if (ignoredFiles.length > 0) {
    ignoredNote.hidden = false;
    const preview = ignoredFiles
      .slice(0, 8)
      .map((f) => f.name)
      .join(", ");
    const more = ignoredFiles.length > 8 ? ` (+${ignoredFiles.length - 8} more)` : "";
    ignoredNote.textContent = `Skipped ${ignoredFiles.length} non-audio file${ignoredFiles.length === 1 ? "" : "s"} from folder: ${preview}${more}.`;
  } else {
    ignoredNote.hidden = true;
    ignoredNote.textContent = "";
  }
}

function renderTable(result) {
  const { mode, files } = result;
  const filtered = files.filter((f) => {
    if (activeFilter === "issues") return f.status !== "pass";
    if (activeFilter === "pass") return f.status === "pass";
    return true;
  });

  if (mode === "mastering") {
    filesThead.innerHTML = `
      <tr>
        <th>Status</th>
        <th>File</th>
        <th>Format</th>
        <th>Length</th>
        <th>Peak</th>
        <th>Active RMS</th>
        <th>Crest / 3s Gap</th>
        <th>DC Offset</th>
      </tr>`;
  } else {
    filesThead.innerHTML = `
      <tr>
        <th>Status</th>
        <th>File</th>
        <th>Format</th>
        <th>Length</th>
        <th>Peak</th>
        <th>DC Offset</th>
      </tr>`;
  }

  if (filtered.length === 0) {
    const colSpan = mode === "mastering" ? 8 : 6;
    filesTbody.innerHTML = `<tr><td colspan="${colSpan}" class="muted">No files match this filter.</td></tr>`;
    return;
  }

  filesTbody.innerHTML = filtered
    .map((f) => {
      const roughTag = f.isRoughMix && mode === "multitrack" ? `<span class="file-tag">ROUGH MIX</span>` : "";
      const issuesHtml =
        f.issues.length > 0
          ? `<ul class="file-issues">${f.issues
              .map(
                (i) =>
                  `<li><strong>${escapeHtml(i.title)}:</strong> ${escapeHtml(i.fix)}</li>`
              )
              .join("")}</ul>`
          : "";

      if (f.supportedPcm && f.header && f.metrics) {
        const ch = f.header.channels === 1 ? "Mono" : f.header.channels === 2 ? "Stereo" : `${f.header.channels}ch`;
        const bits = `${f.header.bitDepth}-bit${f.header.sampleType === "float" ? " float" : ""}`;
        const fmt = `${formatSampleRate(f.header.sampleRate)} / ${bits} / ${ch}`;
        const len = formatDuration(f.header.durationSeconds);
        const peak = f.metrics.isSilent ? "Silent" : `${f.metrics.peakDb.toFixed(1)} dBFS`;
        const dc = `${f.metrics.dcOffsetPercent.toFixed(2)}%`;

        if (mode === "mastering") {
          const rms = f.metrics.isSilent ? "-" : `${f.metrics.activeRmsDb.toFixed(1)} dBFS`;
          const crest = f.metrics.isSilent
            ? "-"
            : `${f.metrics.crestFactorDb.toFixed(1)} / ${f.metrics.peakToShortTermDb.toFixed(1)} dB`;
          return `
            <tr>
              <td><span class="${badgeClass(f.status)}">${badgeText(f.status)}</span></td>
              <td><div class="file-name">${escapeHtml(f.name)}${roughTag}</div>${issuesHtml}</td>
              <td class="num">${escapeHtml(fmt)}</td>
              <td class="num">${escapeHtml(len)}</td>
              <td class="num">${escapeHtml(peak)}</td>
              <td class="num">${escapeHtml(rms)}</td>
              <td class="num">${escapeHtml(crest)}</td>
              <td class="num">${escapeHtml(dc)}</td>
            </tr>`;
        }

        return `
          <tr>
            <td><span class="${badgeClass(f.status)}">${badgeText(f.status)}</span></td>
            <td><div class="file-name">${escapeHtml(f.name)}${roughTag}</div>${issuesHtml}</td>
            <td class="num">${escapeHtml(fmt)}</td>
            <td class="num">${escapeHtml(len)}</td>
            <td class="num">${escapeHtml(peak)}</td>
            <td class="num">${escapeHtml(dc)}</td>
          </tr>`;
      }

      const emptyCols = mode === "mastering" ? `<td>-</td><td>-</td><td>-</td><td>-</td><td>-</td>` : `<td>-</td><td>-</td><td>-</td>`;
      return `
        <tr>
          <td><span class="${badgeClass(f.status)}">${badgeText(f.status)}</span></td>
          <td><div class="file-name">${escapeHtml(f.name)}${roughTag}</div>${issuesHtml}</td>
          <td class="num">${escapeHtml(f.formatLabel)}</td>
          ${emptyCols}
        </tr>`;
    })
    .join("");
}

// Mode switcher
for (const btn of modeButtons) {
  btn.addEventListener("click", () => {
    selectedMode = btn.dataset.mode || "auto";
    for (const b of modeButtons) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    if (currentFiles.length > 0) {
      runCheck(currentFiles);
    }
  });
}

// Filter switcher
for (const btn of filterButtons) {
  btn.addEventListener("click", () => {
    activeFilter = btn.dataset.filter || "all";
    for (const b of filterButtons) {
      b.setAttribute("aria-pressed", String(b === btn));
    }
    if (lastResult) {
      renderTable(lastResult);
    }
  });
}

// File / Folder pickers
pickFilesBtn.addEventListener("click", () => fileInput.click());
pickFolderBtn.addEventListener("click", () => folderInput.click());

fileInput.addEventListener("change", () => {
  const files = Array.from(fileInput.files || []);
  fileInput.value = "";
  if (files.length > 0) runCheck(files);
});

folderInput.addEventListener("change", () => {
  const files = Array.from(folderInput.files || []);
  folderInput.value = "";
  if (files.length > 0) runCheck(files);
});

// Drag and drop
["dragenter", "dragover"].forEach((ev) => {
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("is-dragover");
  });
});

["dragleave", "dragend"].forEach((ev) => {
  dropzone.addEventListener(ev, () => {
    dropzone.classList.remove("is-dragover");
  });
});

dropzone.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropzone.classList.remove("is-dragover");
  if (!e.dataTransfer) return;
  const files = await extractDroppedFiles(e.dataTransfer);
  if (files.length > 0) runCheck(files);
});

dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    if (e.target === dropzone) {
      e.preventDefault();
      fileInput.click();
    }
  }
});

// Copy report
copyReportBtn.addEventListener("click", async () => {
  if (!lastResult) return;
  const report = lastResult.textReport;
  try {
    await navigator.clipboard.writeText(report);
    const orig = copyReportBtn.textContent;
    copyReportBtn.textContent = "Copied report";
    setTimeout(() => {
      copyReportBtn.textContent = orig;
    }, 1800);
  } catch {
    // Fallback copy via temporary textarea
    const ta = document.createElement("textarea");
    ta.value = report;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    const orig = copyReportBtn.textContent;
    copyReportBtn.textContent = "Copied report";
    setTimeout(() => {
      copyReportBtn.textContent = orig;
    }, 1800);
  }
});

// Download .txt report
downloadReportBtn.addEventListener("click", () => {
  if (!lastResult) return;
  const blob = new Blob([lastResult.textReport], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `preflight-report-${lastResult.mode}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
});

// Clear results
clearBtn.addEventListener("click", () => {
  runToken++;
  currentFiles = [];
  lastResult = null;
  activeFilter = "all";
  for (const b of filterButtons) {
    b.setAttribute("aria-pressed", String(b.dataset.filter === "all"));
  }
  progressBox.hidden = true;
  resultsSection.hidden = true;
});
