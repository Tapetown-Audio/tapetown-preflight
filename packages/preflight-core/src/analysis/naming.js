import { getBasename, getExtension } from "../parsers/detect.js";

const GENERIC_NAME_PATTERNS = [
  /^(audio|track|trk|rec|recording|stem|bus|aux|channel|ch|input|in|take|clip|region|untitled|new[\s_-]*track|insert|bounce|export|file|sound|sample)[\s._#-]*\d*$/i,
  /^\d+[\s._-]*(audio|track|trk|rec|take|clip|region|untitled)[\s._#-]*\d*$/i,
  /^(audio|track)[\s._-]*\d+[\s._-]+\d+$/i, // e.g. Audio 1_01
  /^\d{1,3}$/,                              // e.g. 01.wav, 12.wav
  /^[a-z]\d{1,2}$/i,                        // e.g. A1.wav, T02.wav
];

const ROUGH_MIX_PATTERNS = [
  /\brough[\s._-]*(mix)?\b/i,
  /\broughmix\b/i,
  /\bref(erence)?[\s._-]*(mix)?\b/i,
  /\bdemo[\s._-]*(mix)?\b/i,
  /\bboard[\s._-]*mix\b/i,
  /\bmonitor[\s._-]*mix\b/i,
  /\bguide[\s._-]*mix\b/i,
  /\bpre[\s._-]*mix\b/i,
  /\bfull[\s._-]*mix\b/i,
  /\bband[\s._-]*mix\b/i,
  /\brough\b/i,
];

/**
 * Strip directory and extension from a filename.
 * @param {string} filename
 * @returns {string}
 */
export function stripExtension(filename) {
  const base = getBasename(filename);
  const ext = getExtension(base);
  return ext ? base.slice(0, -ext.length) : base;
}

/**
 * Detect default / unlabelled DAW track names like "Audio 1.wav" or "Track 03.wav".
 *
 * @param {string} filename
 * @returns {boolean}
 */
export function isGenericTrackName(filename) {
  const stem = stripExtension(filename).trim();
  if (!stem) return true;
  return GENERIC_NAME_PATTERNS.some((re) => re.test(stem));
}

/**
 * Detect whether a filename looks like a reference / rough mix included with multitracks.
 * Normalizes underscores, hyphens, dots, and whitespace to spaces before word matching
 * so names like "00_Rough_Mix.wav" or "Song-roughmix.mp3" match reliably.
 *
 * @param {string} filename
 * @returns {boolean}
 */
export function isRoughMixName(filename) {
  const stem = stripExtension(filename).trim();
  if (!stem) return false;
  const normalized = stem.replace(/[_.\-\s]+/g, " ");
  return ROUGH_MIX_PATTERNS.some((re) => re.test(normalized));
}
