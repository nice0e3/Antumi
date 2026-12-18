import { common } from '@kit.AbilityKit';
import { fileShare, fileUri, picker } from '@kit.CoreFileKit';

// The picker hands back a file://docs URI; SDK 26 FileUri has no path property, and full-disk access
// makes the decoded suffix the real filesystem path the renderer expects.
export function uriToPath(uri: string): string {
  const prefix = 'file://docs';
  const raw = uri.startsWith(prefix) ? uri.slice(prefix.length) : uri;
  try {
    return decodeURIComponent(raw);
  } catch (error) {
    return raw;
  }
}

// A picked folder is only usable after a restart if its grant is persisted. A persist failure is
// logged and the decoded path is still returned: M0 needs the path to try git either way.
export async function pickFolder(context: common.Context, defaultPath?: string): Promise<string | null> {
  const options = new picker.DocumentSelectOptions();
  options.selectMode = picker.DocumentSelectMode.FOLDER;
  if (defaultPath) {
    try {
      options.defaultFilePathUri = new fileUri.FileUri(defaultPath).toString();
    } catch (error) {
      console.error(`[antumi] default folder ${defaultPath} not usable: ${JSON.stringify(error)}`);
    }
  }
  const uris = await new picker.DocumentViewPicker(context).select(options);
  if (uris.length === 0) return null;
  const uri = uris[0];
  try {
    await fileShare.persistPermission([{
      uri,
      operationMode: fileShare.OperationMode.READ_MODE | fileShare.OperationMode.WRITE_MODE
    }]);
  } catch (error) {
    console.error(`[antumi] persist permission for ${uri} failed: ${JSON.stringify(error)}`);
  }
  return uriToPath(uri);
}
