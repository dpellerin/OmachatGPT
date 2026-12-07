import {execFile, spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {chmod, mkdir, mkdtemp, rm, stat, writeFile} from "node:fs/promises";
import {extname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {stateDir} from "./state.js";
import type {DraftImageAttachment} from "./types.js";

export const ImageAttachmentLimits = {
  maxAttachmentsPerMessage: 5,
  maxLongestEdge: 1536,
  maxEncodedByteSize: 5 * 1024 * 1024,
  maxReplayedEarlierImages: 3,
  maxCombinedReplayBytes: 10 * 1024 * 1024,
  supportedFileExtensions: new Set([
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "tif",
    "tiff",
    "heic",
    "heif",
    "bmp",
  ]),
} as const;

export type ImageNormalizationErrorCode =
  | "unsupportedType"
  | "unreadableOrCorrupt"
  | "exceedsByteSizeLimit";

export class ImageNormalizationError extends Error {
  readonly code: ImageNormalizationErrorCode;

  constructor(code: ImageNormalizationErrorCode, message?: string) {
    super(message || code);
    this.name = "ImageNormalizationError";
    this.code = code;
  }
}

export class ImageMagickUnavailableError extends Error {
  constructor(
    message = "ImageMagick (magick) is not installed. Install imagemagick to attach images.",
  ) {
    super(message);
    this.name = "ImageMagickUnavailableError";
  }
}

export class ClipboardUnavailableError extends Error {
  constructor(
    message = "wl-clipboard (wl-paste / wl-copy) is not installed. Install wl-clipboard to paste or copy images.",
  ) {
    super(message);
    this.name = "ClipboardUnavailableError";
  }
}

export type MagickRunner = (args: string[]) => Promise<Buffer>;

export type ClipboardRunner = (
  command: "wl-paste" | "wl-copy",
  args: string[],
  stdin?: Buffer,
) => Promise<Buffer>;

export type ClipboardImageReadResult =
  | {kind: "none"}
  | {kind: "filePaths"; filePaths: string[]}
  | {kind: "imageData"; mediaType: string; data: Buffer};

const PREFERRED_CLIPBOARD_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/gif",
  "image/bmp",
  "image/tiff",
] as const;

const MIME_TO_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
};

export interface NormalizeImageOptions {
  id?: string;
  maxLongestEdge?: number;
  maxEncodedByteSize?: number;
  runner?: MagickRunner;
}

export interface ImageAttachmentBatchResult {
  accepted: DraftImageAttachment[];
  skippedUnsupported: number;
  skippedCorrupt: number;
  skippedOversized: number;
  skippedOverLimit: number;
  notice: string | null;
}

function execFileBuffer(command: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {encoding: "buffer", maxBuffer: 64 * 1024 * 1024},
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
      },
    );
  });
}

export function defaultMagickRunner(args: string[]): Promise<Buffer> {
  return execFileBuffer("magick", args);
}

function isEnoent(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT",
  );
}

async function runMagick(runner: MagickRunner, args: string[]): Promise<Buffer> {
  try {
    return await runner(args);
  } catch (error) {
    if (isEnoent(error)) {
      throw new ImageMagickUnavailableError();
    }
    throw error;
  }
}

export function isSupportedImageFile(filePath: string): boolean {
  const ext = extname(filePath).replace(/^\./, "").toLowerCase();
  return Boolean(ext && ImageAttachmentLimits.supportedFileExtensions.has(ext));
}

function scaledDimensions(
  width: number,
  height: number,
  maxLongestEdge: number,
): {width: number; height: number} {
  const longest = Math.max(width, height);
  if (longest <= maxLongestEdge) {
    return {width, height};
  }
  const ratio = maxLongestEdge / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

function downscaleDimensions(
  width: number,
  height: number,
  factor: number,
): {width: number; height: number} | null {
  const newWidth = Math.max(1, Math.round(width * factor));
  const newHeight = Math.max(1, Math.round(height * factor));
  if (newWidth >= width && newHeight >= height) return null;
  return {width: newWidth, height: newHeight};
}

export async function normalizeImageFile(
  filePath: string,
  options: NormalizeImageOptions = {},
): Promise<DraftImageAttachment> {
  if (!isSupportedImageFile(filePath)) {
    throw new ImageNormalizationError("unsupportedType");
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size <= 0) {
      throw new ImageNormalizationError("unreadableOrCorrupt");
    }
  } catch (error) {
    if (error instanceof ImageNormalizationError) throw error;
    throw new ImageNormalizationError("unreadableOrCorrupt");
  }

  const runner = options.runner ?? defaultMagickRunner;
  const id = options.id ?? randomUUID();
  const maxLongestEdge = options.maxLongestEdge ?? ImageAttachmentLimits.maxLongestEdge;
  const maxEncodedByteSize = options.maxEncodedByteSize ?? ImageAttachmentLimits.maxEncodedByteSize;
  const firstFrameInput = `${filePath}[0]`;

  let probeOutput: string;
  try {
    const raw = await runMagick(runner, [
      "identify",
      "-auto-orient",
      "-format",
      "%w %h %[opaque]\n",
      firstFrameInput,
    ]);
    probeOutput = raw.toString("utf8").trim();
  } catch (error) {
    if (error instanceof ImageMagickUnavailableError) throw error;
    throw new ImageNormalizationError("unreadableOrCorrupt");
  }

  const firstLine = probeOutput.split(/\r?\n/)[0]?.trim() || "";
  const parts = firstLine.split(/\s+/);
  const rawWidth = Number.parseInt(parts[0] || "", 10);
  const rawHeight = Number.parseInt(parts[1] || "", 10);
  const opaqueToken = (parts[2] || "").toLowerCase();
  if (!Number.isFinite(rawWidth) || rawWidth <= 0 || !Number.isFinite(rawHeight) || rawHeight <= 0) {
    throw new ImageNormalizationError("unreadableOrCorrupt");
  }
  const transparent = opaqueToken === "false";
  const initialDims = scaledDimensions(rawWidth, rawHeight, maxLongestEdge);

  if (transparent) {
    let current = initialDims;
    for (let attempt = 0; attempt < 5; attempt++) {
      const resizeArg =
        attempt === 0 ? `${maxLongestEdge}x${maxLongestEdge}>` : `${current.width}x${current.height}!`;
      let encoded: Buffer;
      try {
        encoded = await runMagick(runner, [
          firstFrameInput,
          "-auto-orient",
          "-strip",
          "-resize",
          resizeArg,
          "png:-",
        ]);
      } catch (error) {
        if (error instanceof ImageMagickUnavailableError) throw error;
        throw new ImageNormalizationError("unreadableOrCorrupt");
      }
      if (encoded.length > 0 && encoded.length <= maxEncodedByteSize) {
        return {
          id,
          mediaType: "image/png",
          width: current.width,
          height: current.height,
          byteSize: encoded.length,
          fileName: `${id}.png`,
          data: encoded,
        };
      }
      if (attempt < 4 && Math.max(current.width, current.height) > 256) {
        const smaller = downscaleDimensions(current.width, current.height, 0.75);
        if (smaller) {
          current = smaller;
          continue;
        }
      }
      break;
    }
    throw new ImageNormalizationError("exceedsByteSizeLimit");
  }

  const qualities = [85, 72, 58, 45, 32];
  let current = initialDims;
  for (let attempt = 0; attempt < 4; attempt++) {
    const resizeArg =
      attempt === 0 ? `${maxLongestEdge}x${maxLongestEdge}>` : `${current.width}x${current.height}!`;
    for (const quality of qualities) {
      let encoded: Buffer;
      try {
        encoded = await runMagick(runner, [
          firstFrameInput,
          "-auto-orient",
          "-strip",
          "-resize",
          resizeArg,
          "-quality",
          String(quality),
          "jpeg:-",
        ]);
      } catch (error) {
        if (error instanceof ImageMagickUnavailableError) throw error;
        throw new ImageNormalizationError("unreadableOrCorrupt");
      }
      if (encoded.length > 0 && encoded.length <= maxEncodedByteSize) {
        return {
          id,
          mediaType: "image/jpeg",
          width: current.width,
          height: current.height,
          byteSize: encoded.length,
          fileName: `${id}.jpg`,
          data: encoded,
        };
      }
    }
    if (attempt < 3 && Math.max(current.width, current.height) > 256) {
      const smaller = downscaleDimensions(current.width, current.height, 0.75);
      if (smaller) {
        current = smaller;
        continue;
      }
    }
    break;
  }

  throw new ImageNormalizationError("exceedsByteSizeLimit");
}

export function formatBatchSkipNotice(counts: {
  skippedUnsupported: number;
  skippedCorrupt: number;
  skippedOversized: number;
  skippedOverLimit: number;
}): string | null {
  const parts: string[] = [];
  if (counts.skippedUnsupported > 0) {
    parts.push(
      `${counts.skippedUnsupported} unsupported ${counts.skippedUnsupported === 1 ? "file" : "files"}`,
    );
  }
  if (counts.skippedCorrupt > 0) {
    parts.push(
      `${counts.skippedCorrupt} unreadable ${counts.skippedCorrupt === 1 ? "image" : "images"}`,
    );
  }
  if (counts.skippedOversized > 0) {
    parts.push(`${counts.skippedOversized} over 5 MB`);
  }
  if (counts.skippedOverLimit > 0) {
    parts.push(
      `${counts.skippedOverLimit} over max ${ImageAttachmentLimits.maxAttachmentsPerMessage} per message`,
    );
  }
  if (parts.length === 0) return null;
  return `Skipped ${parts.join(", ")}.`;
}

export function resolveLocalFilePath(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (!trimmed.startsWith("file://")) return trimmed;
  try {
    return fileURLToPath(trimmed);
  } catch {
    return trimmed;
  }
}

export async function normalizeImageBatch(
  filePaths: string[],
  existingCount = 0,
  options: Omit<NormalizeImageOptions, "id"> & {maxAttachments?: number} = {},
): Promise<ImageAttachmentBatchResult> {
  const maxAttachments = options.maxAttachments ?? ImageAttachmentLimits.maxAttachmentsPerMessage;
  let remaining = Math.max(0, maxAttachments - existingCount);
  const accepted: DraftImageAttachment[] = [];
  let skippedUnsupported = 0;
  let skippedCorrupt = 0;
  let skippedOversized = 0;
  let skippedOverLimit = 0;

  for (const rawPath of filePaths) {
    const filePath = resolveLocalFilePath(rawPath);
    if (remaining <= 0) {
      if (!isSupportedImageFile(filePath)) {
        skippedUnsupported += 1;
      } else {
        skippedOverLimit += 1;
      }
      continue;
    }
    try {
      const normalized = await normalizeImageFile(filePath, options);
      accepted.push(normalized);
      remaining -= 1;
    } catch (error) {
      if (error instanceof ImageMagickUnavailableError) {
        throw error;
      }
      if (error instanceof ImageNormalizationError) {
        if (error.code === "unsupportedType") skippedUnsupported += 1;
        else if (error.code === "unreadableOrCorrupt") skippedCorrupt += 1;
        else if (error.code === "exceedsByteSizeLimit") skippedOversized += 1;
      } else {
        skippedCorrupt += 1;
      }
    }
  }

  return {
    accepted,
    skippedUnsupported,
    skippedCorrupt,
    skippedOversized,
    skippedOverLimit,
    notice: formatBatchSkipNotice({
      skippedUnsupported,
      skippedCorrupt,
      skippedOversized,
      skippedOverLimit,
    }),
  };
}

export function defaultClipboardRunner(
  command: "wl-paste" | "wl-copy",
  args: string[],
  stdin?: Buffer,
): Promise<Buffer> {
  if (command === "wl-copy") {
    return new Promise((resolve, reject) => {
      const child = spawn("wl-copy", args, {
        stdio: ["pipe", "ignore", "ignore"],
      });
      let settled = false;
      child.on("error", (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        if (code === 0) {
          resolve(Buffer.alloc(0));
        } else {
          reject(new Error(`wl-copy exited with code ${code ?? "unknown"}`));
        }
      });
      child.stdin.on("error", () => undefined);
      if (stdin && stdin.length > 0) {
        child.stdin.end(stdin);
      } else {
        child.stdin.end();
      }
    });
  }

  return execFileBuffer("wl-paste", args);
}

async function runClipboard(
  runner: ClipboardRunner,
  command: "wl-paste" | "wl-copy",
  args: string[],
  stdin?: Buffer,
): Promise<Buffer> {
  try {
    return await runner(command, args, stdin);
  } catch (error) {
    if (isEnoent(error)) {
      throw new ClipboardUnavailableError();
    }
    throw error;
  }
}

export function parseFileUriList(raw: string): string[] {
  const paths: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!trimmed.startsWith("file://")) continue;
    try {
      paths.push(fileURLToPath(trimmed));
    } catch {
      // Ignore malformed file URIs
    }
  }
  return paths;
}

export async function readClipboardImages(
  options: {clipboardRunner?: ClipboardRunner} = {},
): Promise<ClipboardImageReadResult> {
  const runner = options.clipboardRunner ?? defaultClipboardRunner;

  let typesRaw: Buffer;
  try {
    typesRaw = await runClipboard(runner, "wl-paste", ["--list-types"]);
  } catch (error) {
    if (error instanceof ClipboardUnavailableError) throw error;
    return {kind: "none"};
  }

  const available = new Set(
    typesRaw
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim().toLowerCase())
      .filter(Boolean),
  );
  if (available.size === 0) return {kind: "none"};

  if (available.has("text/uri-list")) {
    try {
      const uriRaw = await runClipboard(runner, "wl-paste", ["--no-newline", "--type", "text/uri-list"]);
      const filePaths = parseFileUriList(uriRaw.toString("utf8"));
      if (filePaths.some((p) => isSupportedImageFile(p))) {
        return {kind: "filePaths", filePaths};
      }
    } catch (error) {
      if (error instanceof ClipboardUnavailableError) throw error;
    }
  }

  for (const mimeType of PREFERRED_CLIPBOARD_IMAGE_MIME_TYPES) {
    if (!available.has(mimeType)) continue;
    try {
      const data = await runClipboard(runner, "wl-paste", ["--no-newline", "--type", mimeType]);
      if (data.length > 0) {
        return {kind: "imageData", mediaType: mimeType, data};
      }
    } catch (error) {
      if (error instanceof ClipboardUnavailableError) throw error;
    }
  }

  return {kind: "none"};
}

export async function writeImageToClipboard(
  data: Buffer,
  mediaType: string,
  options: {clipboardRunner?: ClipboardRunner} = {},
): Promise<void> {
  const runner = options.clipboardRunner ?? defaultClipboardRunner;
  await runClipboard(runner, "wl-copy", ["--type", mediaType], data);
}

export async function normalizeImageBuffer(
  data: Buffer,
  options: NormalizeImageOptions & {mediaType?: string; tempParentDir?: string} = {},
): Promise<DraftImageAttachment> {
  if (!data || data.length === 0) {
    throw new ImageNormalizationError("unreadableOrCorrupt");
  }
  const normalizedMime = (options.mediaType || "image/png").toLowerCase();
  const ext = MIME_TO_EXTENSION[normalizedMime] ?? "png";
  const parentDir = options.tempParentDir || stateDir();
  await mkdir(parentDir, {recursive: true, mode: 0o700});
  await chmod(parentDir, 0o700).catch(() => undefined);
  const dir = await mkdtemp(join(parentDir, "clip-"));
  await chmod(dir, 0o700).catch(() => undefined);
  const tempPath = join(dir, `clipboard.${ext}`);
  try {
    await writeFile(tempPath, data, {mode: 0o600});
    await chmod(tempPath, 0o600).catch(() => undefined);
    return await normalizeImageFile(tempPath, options);
  } finally {
    await rm(dir, {recursive: true, force: true}).catch(() => undefined);
  }
}
