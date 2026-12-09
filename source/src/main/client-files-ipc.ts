import { ipcMain, nativeImage, shell } from "electron";
import { statSync } from "node:fs";
import { extname, isAbsolute } from "node:path";

/**
 * Opening files and drawing thumbnails for the "记忆" and "相册与文件"
 * settings pages. The page only gets paths the backend listed, but the
 * main process checks every path again: absolute, local, existing, and of
 * a type the library keeps, so nothing else can be started from here.
 */

const DOCUMENTS = [".txt", ".md", ".pdf", ".docx"];
const IMAGES = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
const VIDEOS = [".mp4", ".mov", ".avi", ".webm", ".mpeg", ".mpg"];
export const OPEN_EXTENSIONS = new Set([...DOCUMENTS, ...IMAGES, ...VIDEOS]);
export const THUMBNAIL_EXTENSIONS = new Set([...IMAGES, ...VIDEOS]);
const MAX_PATH_CHARS = 1024;
const MIN_EDGE = 32;
const MAX_EDGE = 512;

type Stat = (path: string) => { isFile(): boolean; isDirectory(): boolean };

export type LocalPathCheck =
  | { ok: true; path: string; directory: boolean }
  | { ok: false; error: "invalid" | "missing" | "type" };

export function checkLocalPath(
  value: unknown,
  allowDirectory: boolean,
  extensions: Set<string>,
  stat: Stat = statSync,
): LocalPathCheck {
  if (
    typeof value !== "string"
    || !value
    || value.length > MAX_PATH_CHARS
    || value.includes("\0")
    || !isAbsolute(value)
    || value.startsWith("\\\\")
    || value.startsWith("//")
  ) {
    return { ok: false, error: "invalid" };
  }
  let info: ReturnType<Stat>;
  try {
    info = stat(value);
  } catch {
    return { ok: false, error: "missing" };
  }
  if (info.isDirectory()) {
    return allowDirectory ? { ok: true, path: value, directory: true } : { ok: false, error: "invalid" };
  }
  if (!info.isFile()) return { ok: false, error: "invalid" };
  if (!extensions.has(extname(value).toLowerCase())) return { ok: false, error: "type" };
  return { ok: true, path: value, directory: false };
}

export function thumbnailEdge(size: unknown) {
  const value = typeof size === "number" && Number.isFinite(size) ? Math.round(size) : 160;
  return Math.max(MIN_EDGE, Math.min(MAX_EDGE, value));
}

export async function openLocalFile(value: unknown, stat?: Stat) {
  const checked = checkLocalPath(value, true, OPEN_EXTENSIONS, stat);
  if (!checked.ok) return { ok: false, error: checked.error };
  const failure = await shell.openPath(checked.path);
  if (!failure) return { ok: true };
  // No program is set for this type: show the file in its folder instead.
  if (!checked.directory) shell.showItemInFolder(checked.path);
  return { ok: false, error: "no_app", shownInFolder: !checked.directory };
}

export async function localThumbnail(value: unknown, size: unknown, stat?: Stat) {
  const checked = checkLocalPath(value, false, THUMBNAIL_EXTENSIONS, stat);
  if (!checked.ok) return { ok: false, error: checked.error };
  const edge = thumbnailEdge(size);
  let image: Electron.NativeImage | null = null;
  try {
    image = await nativeImage.createThumbnailFromPath(checked.path, { width: edge, height: edge });
  } catch {
    image = null;
  }
  if ((!image || image.isEmpty()) && [".png", ".jpg", ".jpeg"].includes(extname(checked.path).toLowerCase())) {
    // Systems without shell thumbnails can still shrink PNG and JPEG.
    const full = nativeImage.createFromPath(checked.path);
    if (!full.isEmpty()) {
      const { width, height } = full.getSize();
      image = width >= height ? full.resize({ width: Math.min(edge, width) }) : full.resize({ height: Math.min(edge, height) });
    }
  }
  if (!image || image.isEmpty()) return { ok: false, error: "empty" };
  return { ok: true, dataUrl: image.toDataURL() };
}

export function registerClientFilesIpc(): () => void {
  ipcMain.handle("rinne-files:open", (_event, path: unknown) => openLocalFile(path));
  ipcMain.handle("rinne-files:thumbnail", (_event, path: unknown, size: unknown) => localThumbnail(path, size));
  return () => {
    ipcMain.removeHandler("rinne-files:open");
    ipcMain.removeHandler("rinne-files:thumbnail");
  };
}
