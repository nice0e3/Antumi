import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { image } from '@kit.ImageKit';
import { fileIo } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';

// A picture the user picked, ready to upload: JPEG bytes no larger than core takes, and its size.
export interface PickedPhoto {
  bytes: Uint8Array;
  width: number;
  height: number;
  // Its file's name in the gallery, '' where the picker gives none.
  name: string;
}

function nameOf(uri: string): string {
  const last = uri.split('/').pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch (error) {
    return last;
  }
}

// Core takes up to 10 MB; a phone photo is re-encoded well under that, at most 2560 px on its long
// side, as the Android app sends at 0.8 quality.
const MAX_SIDE = 2560;
const MAX_BYTES = 10 * 1024 * 1024;

function readAll(uri: string): ArrayBuffer {
  const file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = fileIo.statSync(file.fd).size;
    const buffer = new ArrayBuffer(size);
    let read = 0;
    while (read < size) {
      const got = fileIo.readSync(file.fd, buffer, { offset: read, length: size - read });
      if (got <= 0) break;
      read += got;
    }
    return read === size ? buffer : buffer.slice(0, read);
  } finally {
    fileIo.closeSync(file);
  }
}

async function prepare(uri: string): Promise<PickedPhoto | null> {
  const source = image.createImageSource(readAll(uri));
  try {
    const info = await source.getImageInfo();
    const scale = Math.min(1, MAX_SIDE / Math.max(info.size.width, info.size.height));
    const width = Math.max(1, Math.round(info.size.width * scale));
    const height = Math.max(1, Math.round(info.size.height * scale));
    const pixels = await source.createPixelMap({ desiredSize: { width: width, height: height } });
    const packer = image.createImagePacker();
    try {
      const packed = await packer.packToData(pixels, { format: 'image/jpeg', quality: 80 });
      if (packed.byteLength > MAX_BYTES) return null;
      return { bytes: new Uint8Array(packed), width: width, height: height, name: nameOf(uri) };
    } finally {
      packer.release();
      pixels.release();
    }
  } finally {
    source.release();
  }
}

// Pictures picked through the system's own picker, which hands over only those picked: the app
// needs no permission to the gallery. Up to `max`; none when the user backs out.
export async function pickPhotos(max: number): Promise<PickedPhoto[]> {
  try {
    const picker = new photoAccessHelper.PhotoViewPicker();
    const result = await picker.select({ MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE, maxSelectNumber: max });
    const out: PickedPhoto[] = [];
    for (const uri of result.photoUris) {
      const photo = await prepare(uri);
      if (photo !== null) out.push(photo);
    }
    return out;
  } catch (error) {
    console.error(`[antumi] photo pick failed: ${(error as BusinessError).message}`);
    return [];
  }
}

// A picture for the app's background: picked from the gallery, scaled to at most 2048 px on its
// long side and kept as the app's own file, so it stays when the original is gone. A new one
// replaces the last (a new name each time, so the page draws the new one). The path, or null when
// the user picked none or it could not be read.
const BACKDROP_SIDE = 2048;

export async function pickBackdrop(dir: string): Promise<string | null> {
  try {
    const picker = new photoAccessHelper.PhotoViewPicker();
    const result = await picker.select({ MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE, maxSelectNumber: 1 });
    if (result.photoUris.length === 0) return null;
    const source = image.createImageSource(readAll(result.photoUris[0]));
    try {
      const info = await source.getImageInfo();
      const scale = Math.min(1, BACKDROP_SIDE / Math.max(info.size.width, info.size.height));
      const pixels = await source.createPixelMap({ desiredSize: {
        width: Math.max(1, Math.round(info.size.width * scale)), height: Math.max(1, Math.round(info.size.height * scale))
      } });
      const packer = image.createImagePacker();
      try {
        const packed = await packer.packToData(pixels, { format: 'image/jpeg', quality: 88 });
        const path = `${dir}/backdrop-${Date.now()}.jpg`;
        const file = fileIo.openSync(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
        try {
          fileIo.writeSync(file.fd, packed);
        } finally {
          fileIo.closeSync(file);
        }
        clearBackdrops(dir, path);
        return path;
      } finally {
        packer.release();
        pixels.release();
      }
    } finally {
      source.release();
    }
  } catch (error) {
    console.error(`[antumi] backdrop pick failed: ${(error as BusinessError).message}`);
    return null;
  }
}

// Every kept background picture but `keep` ('' for none) goes.
export function clearBackdrops(dir: string, keep: string): void {
  try {
    for (const name of fileIo.listFileSync(dir)) {
      const path = `${dir}/${name}`;
      if (name.startsWith('backdrop-') && name.endsWith('.jpg') && path !== keep) fileIo.unlinkSync(path);
    }
  } catch (error) {
    console.info(`[antumi] old backgrounds not cleared: ${(error as BusinessError).message}`);
  }
}
