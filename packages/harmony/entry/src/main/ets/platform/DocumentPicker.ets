import { common } from '@kit.AbilityKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { PickedFile } from '../model/new-attachments';

// Files of any kind picked through the system's document picker (FilePicker), which grants the app
// these files alone for as long as it runs: no storage permission. Up to `max`; none when the user
// backs out or the picker cannot open. Each with its name and size, read here without its bytes.
export async function pickFiles(context: common.UIAbilityContext, max: number): Promise<PickedFile[]> {
  if (max <= 0) return [];
  try {
    const documents = new picker.DocumentViewPicker(context);
    const uris = await documents.select({ maxSelectNumber: max });
    const out: PickedFile[] = [];
    for (const uri of uris) {
      out.push({ uri: uri, name: nameOf(uri), size: sizeOf(uri) });
    }
    return out;
  } catch (error) {
    console.error(`[antumi] file pick failed: ${(error as BusinessError).message}`);
    return [];
  }
}

function nameOf(uri: string): string {
  try {
    const name = new fileUri.FileUri(uri).name;
    if (name.length > 0) return name;
  } catch (error) {
    console.info(`[antumi] picked file unnamed: ${(error as BusinessError).message}`);
  }
  const last = uri.split('/').pop() ?? '';
  try {
    return decodeURIComponent(last);
  } catch (error) {
    return last;
  }
}

// -1 where it cannot be told; reading it then finds out.
function sizeOf(uri: string): number {
  try {
    const file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
    try {
      return fileIo.statSync(file.fd).size;
    } finally {
      fileIo.closeSync(file);
    }
  } catch (error) {
    console.info(`[antumi] picked file size unknown: ${(error as BusinessError).message}`);
    return -1;
  }
}

const READ_PIECE = 1024 * 1024;

// A picked file's bytes, read when it is sent; it throws where the file can no longer be read, and
// stops past `limit` (core's per-file limit), which it reports as too large rather than reading on.
export function readPickedFile(uri: string, limit: number): Uint8Array {
  const file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = fileIo.statSync(file.fd).size;
    if (size > limit) throw new Error('too large');
    const bytes = new Uint8Array(size);
    // Read on from the file's own position, a piece at a time: a read's offset is a position in the
    // file, while what it reads lands at the start of the buffer given.
    const piece = new ArrayBuffer(Math.min(Math.max(size, 1), READ_PIECE));
    let read = 0;
    while (read < size) {
      const got = fileIo.readSync(file.fd, piece, { length: Math.min(piece.byteLength, size - read) });
      if (got <= 0) break;
      bytes.set(new Uint8Array(piece, 0, got), read);
      read += got;
    }
    return read === size ? bytes : bytes.slice(0, read);
  } finally {
    fileIo.closeSync(file);
  }
}
