import { MAX_AVATAR_DATA_URL_CHARS, type AvatarImageDataUrl } from "@t3tools/contracts/settings";
import { createCanvas, readImageColorSpace } from "./imageCanvas";
import {
  encodeCanvas,
  isHeicImageFile,
  MAX_COMPRESSIBLE_SOURCE_BYTES,
  prepareImageForAttachment,
  readFileAsDataUrl,
} from "./imageCompression";

const SIZE = 128;

export async function encodeAvatarDataUrl(file: File): Promise<AvatarImageDataUrl> {
  if (file.size > MAX_COMPRESSIBLE_SOURCE_BYTES) throw new Error("Avatar image too large");
  let source = file;
  if (isHeicImageFile(file)) {
    const prepared = await prepareImageForAttachment(file, MAX_COMPRESSIBLE_SOURCE_BYTES, {
      resize: false,
    });
    if (!prepared.ok) throw new Error(prepared.reason);
    source = prepared.file;
  }

  const colorSpace = await readImageColorSpace(source);
  const surface = createCanvas(SIZE, SIZE, colorSpace);
  if (!surface) throw new Error("Avatar canvas unavailable");
  const bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    surface.context.imageSmoothingQuality = "high";
    surface.context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      SIZE,
      SIZE,
    );
  } finally {
    bitmap.close();
  }

  for (const mime of ["image/webp", "image/jpeg"]) {
    for (const quality of [0.94, 0.85, 0.75, 0.6, 0.45]) {
      const blob = await encodeCanvas(surface.canvas, colorSpace, quality, mime).catch(() => null);
      if (!blob || blob.type !== mime) break;
      const url = await readFileAsDataUrl(blob);
      if (url.length <= MAX_AVATAR_DATA_URL_CHARS) return url;
    }
  }
  throw new Error("Could not encode avatar within size limit");
}
