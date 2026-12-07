import {execFile} from "node:child_process";
import {randomUUID} from "node:crypto";
import {stat} from "node:fs/promises";
import {extname} from "node:path";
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

export type MagickRunner = (args: string[]) => Promise<Buffer>;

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

export function defaultMagickRunner(args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "magick",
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

  for (const filePath of filePaths) {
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
