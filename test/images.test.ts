import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtemp, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {promisify} from "node:util";
import {
  ClipboardUnavailableError,
  ImageAttachmentLimits,
  ImageMagickUnavailableError,
  ImageNormalizationError,
  isSupportedImageFile,
  normalizeImageBatch,
  normalizeImageBuffer,
  normalizeImageFile,
  readClipboardImages,
  resolveLocalFilePath,
  writeImageToClipboard,
  type ClipboardRunner,
  type MagickRunner,
} from "../src/images.js";

const execFileAsync = promisify(execFile);

async function isMagickAvailable(): Promise<boolean> {
  try {
    await execFileAsync("magick", ["-version"]);
    return true;
  } catch {
    return false;
  }
}

test("isSupportedImageFile accepts supported raster formats and rejects non-images", () => {
  for (const name of [
    "photo.png",
    "photo.JPG",
    "photo.jpeg",
    "photo.webp",
    "anim.gif",
    "scan.tif",
    "scan.tiff",
    "iphone.heic",
    "iphone.heif",
    "bitmap.bmp",
  ]) {
    assert.equal(isSupportedImageFile(`/tmp/${name}`), true, `expected ${name} to be supported`);
  }
  for (const name of ["doc.pdf", "notes.txt", "vector.svg", "clip.mp4", "noext"]) {
    assert.equal(isSupportedImageFile(`/tmp/${name}`), false, `expected ${name} to be rejected`);
  }
});

test("normalizeImageFile resizes opaque images to <=1536 px, strips metadata, and encodes JPEG", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-img-opaque-"));
  const filePath = join(dir, "photo.jpg");
  await writeFile(filePath, Buffer.from("fake-jpg"));

  const calls: string[][] = [];
  const runner: MagickRunner = async (args) => {
    calls.push(args);
    if (args[0] === "identify") {
      // format: "%w %h %[opaque]"
      return Buffer.from("3072 1536 True\n");
    }
    // encode call: return small jpeg bytes
    return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x02]);
  };

  const result = await normalizeImageFile(filePath, {runner, id: "att-1"});
  assert.equal(result.id, "att-1");
  assert.equal(result.mediaType, "image/jpeg");
  assert.equal(result.fileName, "att-1.jpg");
  assert.equal(result.width, 1536);
  assert.equal(result.height, 768);
  assert.equal(result.byteSize, 6);

  assert.equal(calls.length, 2);
  // First call probes first frame with auto-orient
  assert.equal(calls[0]?.[0], "identify");
  assert.ok(calls[0]?.some((arg) => arg.endsWith("[0]")));
  // Second call bakes EXIF orientation, strips metadata, resizes, encodes jpeg at quality 85
  const encodeArgs = calls[1]!;
  assert.ok(encodeArgs.includes("-auto-orient"));
  assert.ok(encodeArgs.includes("-strip"));
  assert.ok(encodeArgs.includes("-resize"));
  assert.ok(encodeArgs.includes("1536x1536>"));
  assert.ok(encodeArgs.includes("-quality"));
  assert.ok(encodeArgs.includes("85"));
  assert.equal(encodeArgs.at(-1), "jpeg:-");
});

test("normalizeImageFile preserves alpha channel as PNG and flattens animated GIF via [0]", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-img-alpha-"));
  const filePath = join(dir, "anim.gif");
  await writeFile(filePath, Buffer.from("fake-gif"));

  const calls: string[][] = [];
  const runner: MagickRunner = async (args) => {
    calls.push(args);
    if (args[0] === "identify") {
      return Buffer.from("800 600 False\n");
    }
    return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  };

  const result = await normalizeImageFile(filePath, {runner, id: "att-gif"});
  assert.equal(result.mediaType, "image/png");
  assert.equal(result.fileName, "att-gif.png");
  assert.equal(result.width, 800);
  assert.equal(result.height, 600);
  assert.ok(calls[1]?.some((arg) => arg === `${filePath}[0]`));
  assert.equal(calls[1]?.at(-1), "png:-");
});

test("normalizeImageFile steps JPEG quality down and falls back to 0.75x downscale until <= maxEncodedByteSize", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-img-step-"));
  const filePath = join(dir, "huge.jpg");
  await writeFile(filePath, Buffer.from("fake-huge"));

  const attempts: Array<{resize: string | undefined; quality: string | undefined}> = [];
  const runner: MagickRunner = async (args) => {
    if (args[0] === "identify") {
      return Buffer.from("1200 800 True\n");
    }
    const resizeIdx = args.indexOf("-resize");
    const qualityIdx = args.indexOf("-quality");
    const resize = resizeIdx >= 0 ? args[resizeIdx + 1] : undefined;
    const quality = qualityIdx >= 0 ? args[qualityIdx + 1] : undefined;
    attempts.push({resize, quality});

    // Only succeed after all 5 qualities fail at 1200x800 and we downscale to 900x600 at quality 72
    if (resize === "900x600!" && quality === "72") {
      return Buffer.alloc(500);
    }
    return Buffer.alloc(2000);
  };

  const result = await normalizeImageFile(filePath, {
    runner,
    id: "att-step",
    maxEncodedByteSize: 1000,
  });

  assert.equal(result.mediaType, "image/jpeg");
  assert.equal(result.width, 900);
  assert.equal(result.height, 600);
  assert.equal(result.byteSize, 500);
  // 5 qualities at initial size (85, 72, 58, 45, 32) + 2 at downscaled size (85, 72) = 7 attempts
  assert.deepEqual(
    attempts.map((a) => a.quality),
    ["85", "72", "58", "45", "32", "85", "72"],
  );
});

test("normalizeImageFile throws exceedsByteSizeLimit when image cannot fit under byte cap", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-img-over-"));
  const filePath = join(dir, "uncompressible.png");
  await writeFile(filePath, Buffer.from("fake-png"));

  const runner: MagickRunner = async (args) => {
    if (args[0] === "identify") {
      return Buffer.from("400 400 False\n");
    }
    return Buffer.alloc(2000);
  };

  await assert.rejects(
    normalizeImageFile(filePath, {runner, maxEncodedByteSize: 1000}),
    (error: unknown) =>
      error instanceof ImageNormalizationError && error.code === "exceedsByteSizeLimit",
  );
});

test("normalizeImageFile throws ImageMagickUnavailableError when magick binary is missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-img-nomagick-"));
  const filePath = join(dir, "photo.png");
  await writeFile(filePath, Buffer.from("fake-png"));

  const runner: MagickRunner = async () => {
    const err = new Error("spawn magick ENOENT") as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  };

  await assert.rejects(
    normalizeImageFile(filePath, {runner}),
    (error: unknown) =>
      error instanceof ImageMagickUnavailableError && /imagemagick|magick/i.test(error.message),
  );
});

test("normalizeImageBatch enforces 5-image cap and formats non-blocking skip notices", async () => {
  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-img-batch-"));
  const files = [
    join(dir, "valid1.png"),
    join(dir, "bad.pdf"),
    join(dir, "corrupt.jpg"),
    join(dir, "oversized.png"),
    join(dir, "valid2.jpg"),
    join(dir, "overcap1.png"),
    join(dir, "overcap2.jpg"),
  ];
  for (const f of files) {
    await writeFile(f, Buffer.from("data"));
  }

  const runner: MagickRunner = async (args) => {
    const target = args.find((a) => a.includes(dir)) || "";
    if (target.includes("corrupt.jpg")) {
      throw new Error("corrupt image");
    }
    if (target.includes("oversized.png")) {
      if (args[0] === "identify") return Buffer.from("300 300 False\n");
      return Buffer.alloc(ImageAttachmentLimits.maxEncodedByteSize + 10);
    }
    if (args[0] === "identify") {
      return Buffer.from("600 400 True\n");
    }
    return Buffer.alloc(128);
  };

  // existingCount = 3 -> only 2 more slots available (max 5)
  const batch = await normalizeImageBatch(files, 3, {runner});
  assert.equal(batch.accepted.length, 2);
  assert.equal(batch.skippedUnsupported, 1);
  assert.equal(batch.skippedCorrupt, 1);
  assert.equal(batch.skippedOversized, 1);
  assert.equal(batch.skippedOverLimit, 2);
  assert.equal(
    batch.notice,
    "Skipped 1 unsupported file, 1 unreadable image, 1 over 5 MB, 2 over max 5 per message.",
  );
});

test("real-magick smoke test: resizes >1536 px, preserves alpha PNG, encodes opaque JPEG with EXIF stripped, flattens GIF", async (t) => {
  if (!(await isMagickAvailable())) {
    t.skip("magick binary not installed");
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-img-real-"));
  const alphaPng = join(dir, "alpha.png");
  const opaqueJpg = join(dir, "opaque.jpg");
  const animGif = join(dir, "anim.gif");

  // 1. 2000x1000 PNG with semi-transparent background
  await execFileAsync("magick", [
    "-size",
    "2000x1000",
    "xc:rgba(255,0,0,0.5)",
    alphaPng,
  ]);
  const normPng = await normalizeImageFile(alphaPng);
  assert.equal(normPng.mediaType, "image/png");
  assert.equal(normPng.width, 1536);
  assert.equal(normPng.height, 768);
  assert.ok(normPng.byteSize > 0 && normPng.byteSize <= ImageAttachmentLimits.maxEncodedByteSize);

  // 2. 2000x1200 opaque JPEG with comment metadata
  await execFileAsync("magick", [
    "-size",
    "2000x1200",
    "xc:blue",
    "-set",
    "comment",
    "secret-gps-metadata",
    opaqueJpg,
  ]);
  const normJpg = await normalizeImageFile(opaqueJpg);
  assert.equal(normJpg.mediaType, "image/jpeg");
  assert.equal(normJpg.width, 1536);
  assert.equal(normJpg.height, 922);
  assert.equal(normJpg.data.includes(Buffer.from("secret-gps-metadata")), false);

  // 3. 2-frame animated GIF
  await execFileAsync("magick", [
    "-size",
    "200x100",
    "xc:red",
    "-size",
    "200x100",
    "xc:green",
    "-delay",
    "10",
    "-loop",
    "0",
    animGif,
  ]);
  const normGif = await normalizeImageFile(animGif);
  assert.equal(normGif.width, 200);
  assert.equal(normGif.height, 100);
  assert.ok(normGif.mediaType === "image/jpeg" || normGif.mediaType === "image/png");
});

test("readClipboardImages extracts raw image MIME data in priority order via wl-paste", async () => {
  const calls: Array<{command: string; args: string[]}> = [];
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const clipboardRunner: ClipboardRunner = async (command, args) => {
    calls.push({command, args});
    if (args.includes("--list-types")) {
      return Buffer.from("text/plain\nimage/jpeg\nimage/png\n");
    }
    if (args.includes("image/png")) {
      return fakePng;
    }
    return Buffer.alloc(0);
  };

  const result = await readClipboardImages({clipboardRunner});
  assert.equal(result.kind, "imageData");
  if (result.kind === "imageData") {
    assert.equal(result.mediaType, "image/png");
    assert.deepEqual(result.data, fakePng);
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.command, "wl-paste");
  assert.deepEqual(calls[0]?.args, ["--list-types"]);
  assert.deepEqual(calls[1]?.args, ["--no-newline", "--type", "image/png"]);
});

test("readClipboardImages extracts image file paths from text/uri-list and falls back to none for non-image URIs or plain text", async () => {
  // 1. text/uri-list with image + non-image file
  const uriRunner: ClipboardRunner = async (_command, args) => {
    if (args.includes("--list-types")) {
      return Buffer.from("text/uri-list\ntext/plain\n");
    }
    if (args.includes("text/uri-list")) {
      return Buffer.from("# comment\nfile:///tmp/my%20photo.png\nfile:///tmp/notes.txt\n");
    }
    return Buffer.alloc(0);
  };

  const uriResult = await readClipboardImages({clipboardRunner: uriRunner});
  assert.deepEqual(uriResult, {
    kind: "filePaths",
    filePaths: ["/tmp/my photo.png", "/tmp/notes.txt"],
  });

  // 2. text/uri-list with ONLY non-image files -> none (so Ctrl+V falls back to text paste)
  const nonImageUriRunner: ClipboardRunner = async (_command, args) => {
    if (args.includes("--list-types")) {
      return Buffer.from("text/uri-list\ntext/plain\n");
    }
    if (args.includes("text/uri-list")) {
      return Buffer.from("file:///tmp/notes.txt\nfile:///tmp/report.pdf\n");
    }
    return Buffer.alloc(0);
  };
  assert.deepEqual(await readClipboardImages({clipboardRunner: nonImageUriRunner}), {kind: "none"});

  // 3. Plain text only -> none
  const textOnlyRunner: ClipboardRunner = async () => Buffer.from("text/plain;charset=utf-8\nUTF8_STRING\n");
  assert.deepEqual(await readClipboardImages({clipboardRunner: textOnlyRunner}), {kind: "none"});

  // 4. Empty clipboard (wl-paste exits non-zero without ENOENT) -> none
  const emptyRunner: ClipboardRunner = async () => {
    const err = new Error("Nothing is copied") as NodeJS.ErrnoException;
    err.code = "1";
    throw err;
  };
  assert.deepEqual(await readClipboardImages({clipboardRunner: emptyRunner}), {kind: "none"});
});

test("readClipboardImages and writeImageToClipboard throw ClipboardUnavailableError on ENOENT", async () => {
  const enoentRunner: ClipboardRunner = async (command) => {
    const err = new Error(`spawn ${command} ENOENT`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  };

  await assert.rejects(
    readClipboardImages({clipboardRunner: enoentRunner}),
    (error: unknown) =>
      error instanceof ClipboardUnavailableError && /wl-clipboard|wl-paste|wl-copy/i.test(error.message),
  );

  await assert.rejects(
    writeImageToClipboard(Buffer.from("png"), "image/png", {clipboardRunner: enoentRunner}),
    (error: unknown) =>
      error instanceof ClipboardUnavailableError && /wl-clipboard|wl-paste|wl-copy/i.test(error.message),
  );
});

test("writeImageToClipboard sends bytes and MIME type to wl-copy", async () => {
  const calls: Array<{command: string; args: string[]; stdin?: Buffer}> = [];
  const clipboardRunner: ClipboardRunner = async (command, args, stdin) => {
    calls.push({command, args, stdin});
    return Buffer.alloc(0);
  };

  const payload = Buffer.from([1, 2, 3, 4]);
  await writeImageToClipboard(payload, "image/jpeg", {clipboardRunner});
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.command, "wl-copy");
  assert.deepEqual(calls[0]?.args, ["--type", "image/jpeg"]);
  assert.deepEqual(calls[0]?.stdin, payload);
});

test("normalizeImageBuffer normalizes raw clipboard image bytes via magickRunner", async () => {
  const calls: string[][] = [];
  const runner: MagickRunner = async (args) => {
    calls.push(args);
    if (args[0] === "identify") {
      return Buffer.from("640 480 False\n");
    }
    return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  };

  const tempParentDir = await mkdtemp(join(tmpdir(), "omachatgpt-clip-test-"));
  const result = await normalizeImageBuffer(Buffer.from("raw-png-bytes"), {
    mediaType: "image/png",
    runner,
    id: "clip-1",
    tempParentDir,
  });
  assert.equal(result.id, "clip-1");
  assert.equal(result.mediaType, "image/png");
  assert.equal(result.width, 640);
  assert.equal(result.height, 480);
  assert.equal(result.fileName, "clip-1.png");
  assert.equal(calls.length, 2);
});

test("resolveLocalFilePath decodes file:// and file://localhost/ URIs and does not throw on malformed URIs", async () => {
  assert.equal(resolveLocalFilePath("/tmp/plain 100%.png"), "/tmp/plain 100%.png");
  assert.equal(resolveLocalFilePath("file:///tmp/my%20photo.png"), "/tmp/my photo.png");
  assert.equal(resolveLocalFilePath("file://localhost/tmp/my%20photo.png"), "/tmp/my photo.png");
  // Malformed percent-encoding or remote host must not throw URIError / TypeError
  assert.doesNotThrow(() => resolveLocalFilePath("file:///tmp/%E0%A4%A.png"));
  assert.doesNotThrow(() => resolveLocalFilePath("file://remote-host/share/pic.png"));

  // A batch containing a malformed file:// URI still stages valid files cleanly
  const dir = await mkdtemp(join(tmpdir(), "omachatgpt-uri-batch-"));
  const goodPath = join(dir, "my photo.png");
  await writeFile(goodPath, Buffer.from("fake-png"));
  const runner: MagickRunner = async (args) => {
    if (args[0] === "identify") return Buffer.from("320 240 False\n");
    return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  };
  const batch = await normalizeImageBatch(
    [
      "file:///tmp/%E0%A4%A.png",
      `file://localhost${goodPath.replace(/ /g, "%20")}`,
    ],
    0,
    {runner},
  );
  assert.equal(batch.accepted.length, 1);
  assert.equal(batch.skippedCorrupt + batch.skippedUnsupported, 1);
  assert.ok(batch.notice);
});

test("normalizeImageBuffer creates a 0700 temp directory under tempParentDir (defaulting to stateDir) and cleans it up", async () => {
  const parentDir = await mkdtemp(join(tmpdir(), "omachatgpt-state-clip-"));
  const seenPaths: string[] = [];
  const runner: MagickRunner = async (args) => {
    seenPaths.push(...args);
    if (args[0] === "identify") return Buffer.from("120 80 False\n");
    return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  };

  await normalizeImageBuffer(Buffer.from("raw-png"), {
    mediaType: "image/png",
    runner,
    id: "clip-state-1",
    tempParentDir: parentDir,
  });

  const inputArg = seenPaths.find((arg) => arg.includes("clipboard.png"));
  assert.ok(inputArg, "expected magick to receive temp clipboard.png path");
  assert.ok(
    inputArg.startsWith(parentDir + "/"),
    `expected temp file under ${parentDir}, got ${inputArg}`,
  );
  const {readdir} = await import("node:fs/promises");
  assert.deepEqual(await readdir(parentDir), [], "temp dir must be cleaned up after normalization");
});
