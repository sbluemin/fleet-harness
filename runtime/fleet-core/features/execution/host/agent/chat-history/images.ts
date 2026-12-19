import { promises as fs } from "node:fs";
import { captureReadImage, type ReadImage } from "../read-image.js";
import { scopedFile } from "./files.js";

const MAX_BYTES = 256 * 1024 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Private sibling of the display journal. Only generated image ids cross the API. */
export async function saveImage(root: string, file: string, image: ReadImage) {
  if (!ID.test(image.id)) return undefined;
  const dir = await scopedFile(root, file + ".images");
  await fs.mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const target = await scopedFile(root, `${file}.images/${image.id}`);
  const files = [];
  let total = image.bytes.length;
  for (const name of await fs.readdir(dir)) {
    if (!ID.test(name)) continue;
    const item = `${dir}/${name}`;
    const stat = await fs.lstat(item);
    if (!stat.isFile()) continue;
    files.push({ item, size: stat.size, time: stat.mtimeMs });
    total += stat.size;
  }
  let count = files.length;
  for (const old of files.sort((a, b) => a.time - b.time)) {
    if (total <= MAX_BYTES && count < 512) break;
    count--;
    await fs.unlink(old.item);
    total -= old.size;
  }
  await fs.writeFile(target, image.bytes, { mode: 0o600, flag: "wx" });
  return image.id;
}

export async function readImage(root: string, file: string, id: string) {
  if (!ID.test(id)) return null;
  const target = await scopedFile(root, `${file}.images/${id}`);
  return captureReadImage({ path: target }, [await fs.realpath(root)]);
}
