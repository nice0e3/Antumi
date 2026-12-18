import { webview, WebNetErrorList } from '@kit.ArkWeb';
import { http } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { filePreviewPath, isPreviewUrl, PREVIEW_SCHEME, previewHeaders, previewMimeType } from './FilePreview';

// The page names a file as antumi-preview://file/<escaped path>, the scheme desktop main serves.
// A file of this machine is read here; one of the backend's is fetched from the host's own origin,
// which knows the way there (docs/REMOTE.md). WebResourceHandler answers asynchronously, so the
// remote fetch may take its time where the old onInterceptRequest answer could not.

// The same ceiling desktop main applies: a preview is a glance, not a way to hand the page a
// multi-gigabyte buffer.
const MAX_BYTES = 32 * 1024 * 1024;

// Registers the preview scheme before the web engine starts; a standard, secure, fetchable scheme
// is what the page's <iframe src> needs, and what the handler then answers.
export function registerPreviewScheme(): void {
  const scheme: webview.WebCustomScheme = {
    schemeName: PREVIEW_SCHEME,
    isSupportCORS: true,
    isSupportFetch: true,
    isStandard: true,
    isSecure: true,
    isCodeCacheSupported: true
  };
  try {
    webview.WebviewController.customizeSchemes([scheme]);
  } catch (error) {
    // A late call (the engine already up) is the failure mode; previews then never answer.
    console.error(`[antumi] registering the preview scheme failed: ${JSON.stringify(error)}`);
  }
}

export class PreviewScheme {
  // The host's origin, and whether the backend's files are reached through it rather than by a
  // path of this machine.
  private origin: string = '';
  private remote: boolean = false;

  setTarget(origin: string, remote: boolean): void {
    this.origin = origin;
    this.remote = remote;
  }

  // One handler per Web: the controller of a rebuilt Web takes its own.
  attach(controller: webview.WebviewController): void {
    const handler = new webview.WebSchemeHandler();
    handler.onRequestStart((request: webview.WebSchemeHandlerRequest, resourceHandler: webview.WebResourceHandler): boolean => {
      const path = filePreviewPath(request.getRequestUrl());
      if (path === null) {
        // Not ours to answer after all: the request goes to the network instead.
        if (!isPreviewUrl(request.getRequestUrl())) return false;
        resourceHandler.didFail(WebNetErrorList.ERR_FILE_NOT_FOUND);
        return true;
      }
      if (this.remote) {
        this.serveRemote(path, resourceHandler);
      } else {
        this.serveLocal(path, resourceHandler);
      }
      return true;
    });
    controller.setWebSchemeHandler(PREVIEW_SCHEME, handler);
  }

  private deliver(mimeType: string, bytes: ArrayBuffer, resourceHandler: webview.WebResourceHandler): void {
    const response = new webview.WebSchemeHandlerResponse();
    response.setNetErrorCode(WebNetErrorList.NET_OK);
    response.setStatus(200);
    response.setMimeType(mimeType);
    for (const header of previewHeaders()) {
      response.setHeaderByName(header.headerKey, header.headerValue, true);
    }
    resourceHandler.didReceiveResponse(response);
    resourceHandler.didReceiveResponseBody(bytes);
    resourceHandler.didFinish();
  }

  // A file that vanishes between stat and open, or opens and fails to read, is a missing preview.
  private serveLocal(path: string, resourceHandler: webview.WebResourceHandler): void {
    let bytes: ArrayBuffer | null = null;
    try {
      const stat = fs.statSync(path);
      if (stat.isFile() && stat.size <= MAX_BYTES) {
        const file = fs.openSync(path, fs.OpenMode.READ_ONLY);
        try {
          bytes = new ArrayBuffer(stat.size);
          fs.readSync(file.fd, bytes);
        } finally {
          try {
            fs.closeSync(file);
          } catch (error) {
            // An already-broken handle; nothing left to close.
          }
        }
      }
    } catch (error) {
      bytes = null;
    }
    if (bytes === null) {
      resourceHandler.didFail(WebNetErrorList.ERR_FILE_NOT_FOUND);
      return;
    }
    this.deliver(previewMimeType(path), bytes, resourceHandler);
  }

  // The host reads the backend's machine and answers with the file's bytes; the mime is taken from
  // the asked path, as the local branch does, so nothing of the answer needs parsing here.
  private serveRemote(path: string, resourceHandler: webview.WebResourceHandler): void {
    const client = http.createHttp();
    client.request(`${this.origin}/antumi/preview?path=${encodeURIComponent(path)}`, {
      method: http.RequestMethod.GET,
      expectDataType: http.HttpDataType.ARRAY_BUFFER,
      connectTimeout: 4000,
      readTimeout: 30000
    }).then((response: http.HttpResponse) => {
      client.destroy();
      if (response.responseCode === 200 && response.result instanceof ArrayBuffer) {
        this.deliver(previewMimeType(path), response.result, resourceHandler);
        return;
      }
      resourceHandler.didFail(response.responseCode === 404
        ? WebNetErrorList.ERR_FILE_NOT_FOUND
        : WebNetErrorList.ERR_FAILED);
    }).catch(() => {
      client.destroy();
      resourceHandler.didFail(WebNetErrorList.ERR_CONNECTION_FAILED);
    });
  }
}
