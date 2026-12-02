import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { imageName, Problem } from "./store.js";
export const maxImage = 8 * 1024 * 1024;
export const imageTypes = ["image/jpeg", "image/png", "image/webp"];
export async function convert(bytes: Buffer) {
  if (bytes.length > maxImage) throw new Problem(413, "IMAGE_SIZE", "Фото превышает 8 МБ");
  try {
    const pipeline = sharp(bytes);
    const { format } = await pipeline.metadata();
    if (!imageTypes.includes(`image/${format}`)) throw Error();
    return await pipeline
      .rotate()
      .resize(400, 400, { fit: "cover" })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw new Problem(400, "IMAGE_FORMAT", "Не удалось прочитать фото");
  }
}
export function storeImage(dir: string, id: number | bigint, bytes: Buffer) {
  const name = imageName(id);
  writeFileSync(join(dir, name), bytes, { flag: "wx" });
  return name;
}
export function removeImage(dir: string, name: string | null) {
  if (name && existsSync(join(dir, name))) unlinkSync(join(dir, name));
}
