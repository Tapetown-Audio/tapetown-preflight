import { readAscii } from "../utils/reader.js";

const IGNORED_FILENAMES = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini",
  ".localized",
]);

const IGNORED_EXTENSIONS = new Set([
  ".asd",      // Ableton analysis
  ".reapeaks", // Reaper peak cache
  ".pkf",      // Adobe Audition peak cache
  ".ovw",      // Cubase/Pro Tools overview
  ".wfm",
  ".tmp",
  ".bak",
]);

const DAW_PROJECT_EXTENSIONS = new Set([
  ".als",
  ".ptx",
  ".ptf",
  ".rpp",
  ".cpr",
  ".song",
  ".flp",
  ".logicx",
  ".band",
]);

const DOCUMENT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".pdf",
  ".rtf",
  ".doc",
  ".docx",
  ".csv",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);

/**
 * Extract lowercase extension including dot, or empty string.
 * @param {string} filename
 * @returns {string}
 */
export function getExtension(filename) {
  const base = getBasename(filename).toLowerCase();
  const idx = base.lastIndexOf(".");
  if (idx <= 0) return "";
  return base.slice(idx);
}

/**
 * Extract basename from a filename or path.
 * @param {string} filename
 * @returns {string}
 */
export function getBasename(filename) {
  const normalized = String(filename || "").replace(/\\/g, "/");
  const parts = normalized.split("/");
  return parts[parts.length - 1] || normalized;
}

/**
 * Check if a file is an OS junk file, DAW peak cache, or non-audio document
 * commonly dragged along when dropping an entire session folder.
 *
 * @param {string} filename
 * @returns {{ ignore: boolean, reason: string | null, category: "os-junk" | "daw-cache" | "daw-project" | "document" | null }}
 */
export function classifyNonAudioFile(filename) {
  const base = getBasename(filename);
  const lower = base.toLowerCase();
  const ext = getExtension(base);

  if (lower.startsWith("._") || IGNORED_FILENAMES.has(lower)) {
    return { ignore: true, reason: "Operating system metadata file", category: "os-junk" };
  }
  if (IGNORED_EXTENSIONS.has(ext)) {
    return { ignore: true, reason: "DAW waveform/analysis cache file", category: "daw-cache" };
  }
  if (DAW_PROJECT_EXTENSIONS.has(ext)) {
    return { ignore: true, reason: "DAW project file (not exported audio)", category: "daw-project" };
  }
  if (DOCUMENT_EXTENSIONS.has(ext)) {
    return { ignore: true, reason: "Non-audio document/note file", category: "document" };
  }
  return { ignore: false, reason: null, category: null };
}

/**
 * Inspect magic bytes (falling back to file extension) to determine audio container.
 *
 * @param {Uint8Array} headerBytes First 64 bytes of file
 * @param {string} filename
 * @returns {{ container: string, lossless: boolean | null, supportedPcm: boolean, label: string }}
 */
export function detectContainer(headerBytes, filename) {
  const ext = getExtension(filename);

  if (headerBytes.length >= 12) {
    const id0 = readAscii(headerBytes, 0, 4);
    const id8 = readAscii(headerBytes, 8, 4);

    if ((id0 === "RIFF" || id0 === "RF64" || id0 === "BW64") && id8 === "WAVE") {
      return {
        container: "wav",
        lossless: true,
        supportedPcm: true,
        label: id0 === "RF64" || id0 === "BW64" ? "WAV (RF64)" : "WAV",
      };
    }

    if (id0 === "FORM" && (id8 === "AIFF" || id8 === "AIFC")) {
      return {
        container: "aiff",
        lossless: true,
        supportedPcm: true,
        label: id8,
      };
    }

    if (id0 === "fLaC") {
      return { container: "flac", lossless: true, supportedPcm: false, label: "FLAC" };
    }

    if (id0 === "OggS") {
      return { container: "ogg", lossless: false, supportedPcm: false, label: "OGG / Opus" };
    }

    if (id0 === "MThd") {
      return { container: "midi", lossless: null, supportedPcm: false, label: "MIDI" };
    }

    // ISO Base Media / MP4 / M4A (AAC or ALAC)
    if (readAscii(headerBytes, 4, 4) === "ftyp") {
      const brand = readAscii(headerBytes, 8, 4).trim();
      return {
        container: "m4a",
        lossless: false,
        supportedPcm: false,
        label: brand ? `M4A/MP4 (${brand})` : "M4A / AAC",
      };
    }

    // ID3v2 MP3 tag
    if (readAscii(headerBytes, 0, 3) === "ID3") {
      return { container: "mp3", lossless: false, supportedPcm: false, label: "MP3" };
    }

    // Raw MPEG audio frame sync (MP3 / MP2)
    if (headerBytes[0] === 0xff && (headerBytes[1] & 0xe0) === 0xe0 && (headerBytes[1] & 0x06) !== 0x00) {
      return { container: "mp3", lossless: false, supportedPcm: false, label: "MP3" };
    }

    // ASF / WMA
    if (headerBytes[0] === 0x30 && headerBytes[1] === 0x26 && headerBytes[2] === 0xb2 && headerBytes[3] === 0x75) {
      return { container: "wma", lossless: false, supportedPcm: false, label: "WMA" };
    }

    // CAF (Apple Core Audio Format)
    if (id0 === "caff") {
      return { container: "caf", lossless: true, supportedPcm: false, label: "CAF" };
    }
  }

  // Fallback by extension if bytes didn't match known headers
  if (ext === ".mp3") return { container: "mp3", lossless: false, supportedPcm: false, label: "MP3" };
  if (ext === ".m4a" || ext === ".aac" || ext === ".mp4") return { container: "m4a", lossless: false, supportedPcm: false, label: "M4A / AAC" };
  if (ext === ".ogg" || ext === ".opus") return { container: "ogg", lossless: false, supportedPcm: false, label: "OGG / Opus" };
  if (ext === ".wma") return { container: "wma", lossless: false, supportedPcm: false, label: "WMA" };
  if (ext === ".flac") return { container: "flac", lossless: true, supportedPcm: false, label: "FLAC" };
  if (ext === ".wav" || ext === ".bwf") return { container: "wav-invalid", lossless: null, supportedPcm: false, label: "Invalid WAV" };
  if (ext === ".aif" || ext === ".aiff" || ext === ".aifc") return { container: "aiff-invalid", lossless: null, supportedPcm: false, label: "Invalid AIFF" };

  return { container: "unknown", lossless: null, supportedPcm: false, label: ext ? ext.slice(1).toUpperCase() : "Unknown" };
}
