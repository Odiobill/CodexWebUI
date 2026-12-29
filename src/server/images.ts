import type { MultipartFile } from "@fastify/multipart"
import sharp from "sharp"
import { imageBytes, imageLimit, type ImageInput } from "../shared/api.js"

export type Upload = Pick<MultipartFile, "toBuffer">
export const fieldBytes = 256 * 1024
export const multipartLimits = {
  files: imageLimit, fields: 1, parts: imageLimit + 1, fieldNameSize: 64,
  fileSize: imageBytes + 1, fieldSize: fieldBytes + 1,
}

export class ImageError extends Error {
  constructor(readonly statusCode: 413 | 415 = 415) {
    super(statusCode === 413 ? "Use up to 4 images, 10 MiB and 40 megapixels each." :
      "Could not read the image. Choose a valid PNG, JPEG or WebP file.")
  }
}

function formatOf(data: Buffer) {
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
      data.subarray(-12).equals(Buffer.from("0000000049454e44ae426082", "hex"))) return "png"
  if (data[0] === 255 && data[1] === 216 && data.at(-2) === 255 && data.at(-1) === 217) return "jpeg"
  if (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP" &&
      data.readUInt32LE(4) + 8 === data.length) return "webp"
  throw new ImageError()
}

export async function validateImage(data: Buffer): Promise<"png" | "jpeg" | "webp"> {
  if (data.length > imageBytes) throw new ImageError(413)
  const format = formatOf(data)
  try {
    const source = sharp(data, { limitInputPixels: 40_000_000, failOn: "warning" })
    const info = await source.metadata()
    if (info.format !== format || (info.pages ?? 1) > 1) throw new ImageError()
    // Metadata alone can succeed even on corrupt pixel data.
    await source.resize(1, 1).toBuffer()
    return format
  } catch (error) {
    if (error instanceof Error && error.message.includes("pixel limit")) throw new ImageError(413)
    throw new ImageError()
  }
}

export async function decodeImages(parts: AsyncIterable<Upload>): Promise<ImageInput[]> {
  const images: ImageInput[] = []
  for await (const part of parts) {
    if (images.length >= imageLimit) throw new ImageError(413)
    const data = await part.toBuffer()
    const format = await validateImage(data)
    images.push({ type: "image", url: "data:image/" + format + ";base64," + data.toString("base64") })
  }
  return images
}

export async function historyImage(url?: string) {
  if (!url || url.length > 32 + Math.ceil(imageBytes / 3) * 4) return null
  const prefix = /^data:image\/(png|jpeg|webp);base64,/.exec(url)
  if (!prefix) return null
  const encoded = url.slice(prefix[0].length)
  const data = Buffer.from(encoded, "base64")
  if (data.toString("base64") !== encoded) return null
  try { return await validateImage(data) === prefix[1] ? url : null }
  catch { return null }
}
