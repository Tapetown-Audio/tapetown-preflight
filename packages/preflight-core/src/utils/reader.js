/**
 * Unified async slice reader that works identically in browsers (File/Blob)
 * and Node.js (Uint8Array, ArrayBuffer, Buffer, or custom slice adapters)
 * without ever loading full multi-hundred-MB WAV/AIFF files into memory.
 */

/**
 * @typedef {Object} SliceReader
 * @property {string} name
 * @property {number} size
 * @property {string} mimeType
 * @property {string} relativePath
 * @property {(offset: number, length: number) => Promise<Uint8Array>} readSlice
 */

/**
 * Normalize a browser File, Blob, Uint8Array, ArrayBuffer, or custom input
 * into a streaming SliceReader.
 *
 * @param {File | Blob | Uint8Array | ArrayBuffer | { name?: string, size?: number, type?: string, relativePath?: string, bytes?: Uint8Array | ArrayBuffer, data?: Uint8Array | ArrayBuffer, file?: File | Blob, readSlice?: (offset: number, length: number) => Promise<Uint8Array> }} input
 * @returns {SliceReader}
 */
export function normalizeInput(input) {
  if (!input) {
    throw new TypeError("Audio input is required.");
  }

  // Wrapper around a File/Blob or custom readSlice
  if (typeof input === "object" && typeof input.readSlice === "function" && typeof input.size === "number") {
    return {
      name: String(input.name || "untitled"),
      size: input.size,
      mimeType: String(input.mimeType || input.type || ""),
      relativePath: String(input.relativePath || input.name || "untitled"),
      readSlice: async (offset, length) => {
        const clampedOffset = Math.max(0, Math.min(offset, input.size));
        const clampedLength = Math.max(0, Math.min(length, input.size - clampedOffset));
        if (clampedLength === 0) return new Uint8Array(0);
        const res = await input.readSlice(clampedOffset, clampedLength);
        return res instanceof Uint8Array ? res : new Uint8Array(res);
      },
    };
  }

  // Wrapper { name, file }
  if (typeof input === "object" && input.file && typeof input.file.slice === "function") {
    const blob = input.file;
    const name = String(input.name || blob.name || "untitled");
    const relativePath = String(input.relativePath || blob.webkitRelativePath || name);
    return blobToReader(blob, name, relativePath);
  }

  // Native Browser File or Blob
  if (typeof Blob !== "undefined" && input instanceof Blob) {
    const name = String(input.name || "untitled");
    const relativePath = String(input.webkitRelativePath || name);
    return blobToReader(input, name, relativePath);
  }

  // Duck-typed Blob/File (e.g. cross-realm or mocked Blob)
  if (typeof input === "object" && typeof input.slice === "function" && typeof input.size === "number" && typeof input.arrayBuffer === "function") {
    const name = String(input.name || "untitled");
    const relativePath = String(input.webkitRelativePath || name);
    return blobToReader(input, name, relativePath);
  }

  // Wrapper { name, bytes | data }
  if (typeof input === "object" && (input.bytes || input.data)) {
    const raw = input.bytes || input.data;
    const u8 = toUint8Array(raw);
    const name = String(input.name || "untitled");
    return bytesToReader(u8, name, String(input.type || ""), String(input.relativePath || name));
  }

  // Direct ArrayBuffer or TypedArray / Node Buffer
  if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
    const u8 = toUint8Array(input);
    return bytesToReader(u8, "untitled.wav", "", "untitled.wav");
  }

  throw new TypeError("Unsupported audio input type. Pass a File, Blob, Uint8Array, ArrayBuffer, or { name, bytes }.");
}

function blobToReader(blob, name, relativePath) {
  const size = blob.size;
  return {
    name,
    size,
    mimeType: String(blob.type || ""),
    relativePath,
    async readSlice(offset, length) {
      const start = Math.max(0, Math.min(offset, size));
      const end = Math.max(start, Math.min(start + length, size));
      if (end <= start) return new Uint8Array(0);
      const ab = await blob.slice(start, end).arrayBuffer();
      return new Uint8Array(ab);
    },
  };
}

function bytesToReader(u8, name, mimeType, relativePath) {
  const size = u8.byteLength;
  return {
    name,
    size,
    mimeType,
    relativePath,
    async readSlice(offset, length) {
      const start = Math.max(0, Math.min(offset, size));
      const end = Math.max(start, Math.min(start + length, size));
      if (end <= start) return new Uint8Array(0);
      return u8.subarray(start, end);
    },
  };
}

function toUint8Array(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  throw new TypeError("Expected Uint8Array or ArrayBuffer.");
}

/**
 * Read 4 ASCII bytes from a Uint8Array.
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @returns {string}
 */
export function readAscii(bytes, offset, length = 4) {
  let out = "";
  const end = Math.min(bytes.length, offset + length);
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}
