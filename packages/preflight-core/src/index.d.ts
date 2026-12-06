export type PreflightMode = "multitrack" | "mastering";
export type RequestedMode = PreflightMode | "auto";
export type PreflightStatus = "pass" | "warn" | "fail";
export type IssueSeverity = "info" | "warn" | "fail";

export interface CustomSliceInput {
  name?: string;
  size: number;
  type?: string;
  mimeType?: string;
  relativePath?: string;
  readSlice: (offset: number, length: number) => Promise<Uint8Array>;
}

export interface NamedBytesInput {
  name: string;
  type?: string;
  relativePath?: string;
  bytes?: Uint8Array | ArrayBuffer;
  data?: Uint8Array | ArrayBuffer;
  file?: File | Blob;
}

export type AudioInput =
  | File
  | Blob
  | Uint8Array
  | ArrayBuffer
  | CustomSliceInput
  | NamedBytesInput;

export interface AudioHeaderInfo {
  container: "wav" | "aiff";
  sampleRate: number;
  bitDepth: number;
  validBitsPerSample: number;
  channels: number;
  sampleType: "pcm" | "float";
  endianness: "little" | "big";
  frameCount: number;
  durationSeconds: number;
}

export interface PcmMetrics {
  framesAnalyzed: number;
  expectedFrames: number;
  peakLinear: number;
  peakDb: number;
  channelPeakDb: number[];
  rmsDb: number;
  activeRmsDb: number;
  maxShortTermRmsDb: number;
  headroomDb: number;
  crestFactorDb: number;
  peakToShortTermDb: number;
  clippedSamples: number;
  overZeroSamples: number;
  clipEvents: number;
  maxConsecutiveClips: number;
  dcOffset: number;
  dcOffsetPercent: number;
  dcOffsetDb: number;
  channelDcOffsets: number[];
  isSilent: boolean;
  isDualMono: boolean;
  stereoCorrelation: number | null;
  maxStereoDiffDb: number | null;
}

export interface PreflightIssue {
  code: string;
  severity: IssueSeverity;
  title: string;
  detail: string;
  fix: string;
  affectedFiles?: string[];
}

export interface FileAnalysisResult {
  name: string;
  relativePath: string;
  size: number;
  container: string;
  formatLabel: string;
  lossless: boolean | null;
  supportedPcm: boolean;
  isRoughMix: boolean;
  header: AudioHeaderInfo | null;
  metrics: PcmMetrics | null;
  parseError: string | null;
  status: PreflightStatus;
  issues: PreflightIssue[];
}

export interface IgnoredFileResult {
  name: string;
  relativePath: string;
  size: number;
  category: "os-junk" | "daw-cache" | "daw-project" | "document" | null;
  reason: string | null;
}

export interface BatchSummary {
  mode: PreflightMode;
  fileCount: number;
  pcmFileCount: number;
  passCount: number;
  warnCount: number;
  failCount: number;
  totalBytes: number;
  sampleRates: number[];
  bitDepths: string[];
  referenceDurationSeconds: number | null;
  hasRoughMix: boolean;
}

export interface BatchAnalysisResult {
  status: PreflightStatus;
  mode: PreflightMode;
  requestedMode: RequestedMode;
  summary: BatchSummary;
  batchIssues: PreflightIssue[];
  files: FileAnalysisResult[];
  ignoredFiles: IgnoredFileResult[];
  textReport: string;
  markdownReport: string;
}

export interface AnalyzeFileOptions {
  mode?: PreflightMode;
  chunkBytes?: number;
  onProgress?: (fraction: number) => void;
}

export interface FileProgressEvent {
  fileIndex: number;
  fileCount: number;
  fileName: string;
  fraction: number;
}

export interface AnalyzeBatchOptions {
  chunkBytes?: number;
  durationToleranceSeconds?: number;
  checkRoughMix?: boolean;
  onFileProgress?: (info: FileProgressEvent) => void;
}

export function analyzeAudioFile(
  input: AudioInput,
  options?: AnalyzeFileOptions
): Promise<FileAnalysisResult>;

export function analyzeSessionBatch(
  inputs: Iterable<AudioInput>,
  mode?: RequestedMode,
  options?: AnalyzeBatchOptions
): Promise<BatchAnalysisResult>;

export function formatTextReport(batchResult: BatchAnalysisResult): string;
export function formatMarkdownReport(batchResult: BatchAnalysisResult): string;
export function formatDuration(seconds: number): string;
export function formatSampleRate(hz: number): string;
export function isGenericTrackName(filename: string): boolean;
export function isRoughMixName(filename: string): boolean;
export function detectContainer(
  headerBytes: Uint8Array,
  filename: string
): {
  container: string;
  lossless: boolean | null;
  supportedPcm: boolean;
  label: string;
};
export function classifyNonAudioFile(filename: string): {
  ignore: boolean;
  reason: string | null;
  category: "os-junk" | "daw-cache" | "daw-project" | "document" | null;
};
