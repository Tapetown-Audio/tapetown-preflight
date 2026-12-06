# Integrating `@tapetown/preflight-core` into `artists.tapetownstudio.com` ("I studiet")

`@tapetown/preflight-core` is a pure, zero-dependency ES module with full TypeScript definitions (`src/index.d.ts`). It runs 100% locally in the client's browser before any files are uploaded to `artists.tapetownstudio.com`, catching unconsolidated stems, sample rate mismatches, MP3s, clipped bounces, and bus-limited mixes before they burn upload bandwidth or studio setup time.

---

## 1. Install / Import Options

Pick whichever fits the `artists.tapetownstudio.com` build setup:

### Option A: Copy `packages/preflight-core/src/` directly into your app
Copy the folder into e.g. `src/lib/preflight-core/` and import directly:

```ts
import {
  analyzeSessionBatch,
  analyzeAudioFile,
  type BatchAnalysisResult,
} from "@/lib/preflight-core/index.js";
```

### Option B: Workspace / local file dependency in `package.json`
```json
{
  "dependencies": {
    "@tapetown/preflight-core": "file:../tapetown-preflight/packages/preflight-core"
  }
}
```
Then import anywhere in TypeScript or JavaScript:

```ts
import {
  analyzeSessionBatch,
  analyzeAudioFile,
  formatTextReport,
  formatMarkdownReport,
  type BatchAnalysisResult,
} from "@tapetown/preflight-core";
```

---

## 2. Copy-Paste Pre-Upload Check Hook (React / TypeScript)

Drop this directly in front of your client multitrack or mastering upload step. It streams each `File` in 4 MB slices so multi-gigabyte 96 kHz / 24-bit folders will not freeze or crash the browser tab.

```tsx
import { useState } from "react";
import {
  analyzeSessionBatch,
  type BatchAnalysisResult,
  type PreflightMode,
} from "@tapetown/preflight-core";

export function useUploadPreflight() {
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState({ pct: 0, fileName: "" });
  const [result, setResult] = useState<BatchAnalysisResult | null>(null);

  async function runPreflight(files: FileList | File[], mode: PreflightMode | "auto" = "auto") {
    setScanning(true);
    setProgress({ pct: 0, fileName: "" });

    try {
      const report = await analyzeSessionBatch(files, mode, {
        onFileProgress({ fileIndex, fileCount, fileName, fraction }) {
          const overall = (fileIndex + fraction) / Math.max(1, fileCount);
          setProgress({ pct: Math.round(overall * 100), fileName });
        },
      });
      setResult(report);
      return report;
    } finally {
      setScanning(false);
    }
  }

  return { scanning, progress, result, runPreflight, clear: () => setResult(null) };
}
```

---

## 3. Recommended Upload-Flow Policy for Client Portals

Use `report.status` (`"pass" | "warn" | "fail"`) to guide the artist smoothly without creating dead ends:

```ts
const report = await runPreflight(selectedFiles, projectType === "mastering" ? "mastering" : "multitrack");

if (report.status === "pass") {
  // Proceed directly to upload; attach report.textReport or report.markdownReport
  // to the project metadata so Rasmus / Gustav see session specs immediately.
  await uploadFiles(selectedFiles, { preflightReport: report.textReport });
} else if (report.status === "warn") {
  // Show warnings (e.g. dual-mono stereo, 16-bit, generic names, missing rough mix)
  // with two clear actions: "Go back and fix" or "Upload anyway".
} else {
  // status === "fail" (e.g. mixed sample rates, unconsolidated track lengths,
  // lossy MP3 stems, consecutive digital clipping, crushed mastering bounce).
  // Highlight the exact failing tracks + plain-English fix tips and require an
  // explicit confirmation checkbox before allowing upload override.
}
```

---

## 4. Single-File Check Example (e.g. Mastering Delivery Dropzone)

```ts
import { analyzeAudioFile } from "@tapetown/preflight-core";

async function checkMasterBounce(file: File) {
  const res = await analyzeAudioFile(file, { mode: "mastering" });

  console.log({
    status: res.status, // "pass" | "warn" | "fail"
    sampleRate: res.header?.sampleRate, // e.g. 48000
    bitDepth: res.header?.bitDepth, // e.g. 24
    peakDb: res.metrics?.peakDb, // e.g. -4.82
    activeRmsDb: res.metrics?.activeRmsDb, // e.g. -17.4
    crestFactorDb: res.metrics?.crestFactorDb, // e.g. 12.58
    clipEvents: res.metrics?.clipEvents, // 0
    issues: res.issues, // Array<{ code, severity, title, detail, fix }>
  });
}
```

---

## 5. Structured Issue Codes (for Custom UI Translations, e.g. Danish in "I studiet")

Every issue returned in `batchIssues` and `file.issues` includes a stable `code` field so `artists.tapetownstudio.com` can localize or style specific checks cleanly:

| Scope | Code | Severity | Meaning |
| --- | --- | --- | --- |
| Batch | `SAMPLE_RATE_MISMATCH` | `fail` | Mixed sample rates across multitracks in one song |
| Batch | `SAMPLE_RATE_MISMATCH_ALBUM` | `warn` | Mixed sample rates across songs in a mastering batch |
| Batch | `DURATION_MISMATCH` | `fail` | Unconsolidated stems with mismatched lengths (> 50 ms) |
| Batch | `MISSING_ROUGH_MIX` | `warn` | No rough mix filename detected in a multitrack folder |
| File | `LOSSY_FORMAT` | `fail` | MP3, M4A, OGG, or WMA audio file detected |
| File | `FLAC_FORMAT` | `warn` | Lossless FLAC (WAV/AIFF recommended for DAW import) |
| File | `PARSE_ERROR` | `fail` | Corrupted or compressed WAV/AIFF header |
| File | `LOW_SAMPLE_RATE` | `fail` | Sample rate below 44.1 kHz |
| File | `LOW_BIT_DEPTH_16` | `warn` | 16-bit file (24-bit or 32-bit float recommended) |
| File | `DIGITAL_CLIPPING` | `fail` | 3+ consecutive samples at 0 dBFS |
| File | `FLOAT_OVER_ZERO` | `fail` / `warn` | 32-bit float peaks exceeding +0.1 dBFS |
| File | `HIGH_PEAK` | `warn` | Single-sample touch at or above -0.1 dBFS (mixing) |
| File | `LOW_HEADROOM` / `TIGHT_HEADROOM` | `warn` | Mastering peak above -0.3 dBFS or -1.0 dBFS |
| File | `OVER_LIMITED_MIX` / `LOW_CREST_FACTOR` | `fail` / `warn` | Bus limiter / crushed dynamics detected in mastering mode |
| File | `DUAL_MONO_STEREO` / `DUAL_MONO_MASTER` | `warn` | Stereo file with identical L and R channels |
| File | `DC_OFFSET` / `DC_OFFSET_HIGH` | `warn` / `fail` | Waveform DC offset >= 0.5% (warn) or >= 2.0% (fail) |
| File | `SILENT_TRACK` / `SILENT_MASTER` | `warn` / `fail` | Effectively silent file (peak <= -80 dBFS) |
| File | `GENERIC_FILENAME` | `warn` | Default DAW name (`Audio 1.wav`, `Track 02.wav`, etc.) |
| File | `MONO_MASTER_MIX` / `MULTICHANNEL_MASTER` | `warn` / `fail` | Non-stereo channel count in mastering mode |

---

## 6. Saving the Report to Your Project Record

Every `analyzeSessionBatch()` result includes two pre-formatted strings ready to store or email:
- `result.textReport` - Plain-text report for email / ticket notes.
- `result.markdownReport` - Markdown summary + table for studio dashboards.
