import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { File } from 'expo-file-system'

const { app, download, exists, remove, install, openURL } = vi.hoisted(() => ({
  app: { currentState: 'active' },
  download: vi.fn<(...args: Parameters<typeof File.downloadFileAsync>) => Promise<Pick<File, 'size'>>>(),
  exists: vi.fn(), remove: vi.fn(), install: vi.fn(), openURL: vi.fn()
}))

vi.mock('react-native', () => ({ AppState: app, Alert: { alert: vi.fn() }, Linking: { openURL } }))
vi.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: class {
    static downloadFileAsync = download
    contentUri = 'content://app.antumi.mobile.FileSystemFileProvider/cached_expo_files/antumi-update.apk'
    get exists() { return exists() }
    delete = remove
  }
}))
vi.mock('./android-connection', () => ({ installApk: install }))
vi.mock('./i18n', () => ({ t: (key: string) => key }))

const update = {
  version: '1.2.3', url: 'https://github.com/flyhero/antumi/releases/download/mobile-v1.2.3/Antumi-1.2.3-android-arm64-v8a.apk'
}

function pendingDownload() {
  let resolve!: (file: Pick<File, 'size'>) => void
  const promise = new Promise<Pick<File, 'size'>>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  app.currentState = 'active'
  exists.mockReturnValue(true)
  openURL.mockResolvedValue(undefined)
  install.mockResolvedValue(undefined)
})

describe('Android in-app updates', () => {
  it('reports download progress and opens the installer once after returning to the app', async () => {
    const { openApkUpdate, installDownloadedApk, useApkUpdate } = await import('./apk-update')
    const result = pendingDownload()
    download.mockReturnValue(result.promise)
    openApkUpdate(update)
    const options = download.mock.calls[0]?.[2]
    options?.onProgress?.({ bytesWritten: 50, totalBytes: -1 })
    expect(useApkUpdate.getState().stage).toEqual({ kind: 'downloading', percent: null })
    options?.onProgress?.({ bytesWritten: 50, totalBytes: 200 })
    expect(useApkUpdate.getState().stage).toEqual({ kind: 'downloading', percent: 25 })

    app.currentState = 'background'
    result.resolve({ size: 200 })
    await vi.waitFor(() => expect(useApkUpdate.getState().stage.kind).toBe('downloaded'))
    expect(install).not.toHaveBeenCalled()
    app.currentState = 'active'
    await installDownloadedApk()
    await installDownloadedApk()
    expect(install).toHaveBeenCalledExactlyOnceWith('content://app.antumi.mobile.FileSystemFileProvider/cached_expo_files/antumi-update.apk')
  })

  it('discards a download that completes just as the user cancels, then starts over', async () => {
    const { cancelApkDownload, downloadApk, openApkUpdate, useApkUpdate } = await import('./apk-update')
    const result = pendingDownload()
    download.mockReturnValueOnce(result.promise).mockResolvedValueOnce({ size: 200 })
    openApkUpdate(update)
    cancelApkDownload()
    expect(download.mock.calls[0]?.[2]?.signal?.aborted).toBe(true)
    await downloadApk()
    expect(download).toHaveBeenCalledOnce()
    result.resolve({ size: 200 })
    await vi.waitFor(() => expect(useApkUpdate.getState().stage.kind).toBe('idle'))
    expect(remove).toHaveBeenCalledOnce()
    expect(install).not.toHaveBeenCalled()

    await downloadApk()
    expect(download).toHaveBeenCalledTimes(2)
    expect(install).toHaveBeenCalledOnce()
  })

  it('retries a failed download and reuses the APK if opening the installer fails', async () => {
    const { downloadApk, downloadInBrowser, installDownloadedApk, openApkUpdate, useApkUpdate } = await import('./apk-update')
    download.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ size: 200 })
    install.mockRejectedValueOnce(new Error('installer unavailable'))
    openApkUpdate(update)
    await vi.waitFor(() => expect(useApkUpdate.getState().stage.kind).toBe('downloadFailed'))
    await downloadApk()
    expect(useApkUpdate.getState().stage.kind).toBe('installFailed')
    await installDownloadedApk(false)
    expect(useApkUpdate.getState().stage.kind).toBe('ready')
    expect(download).toHaveBeenCalledTimes(2)
    expect(install).toHaveBeenCalledTimes(2)
    downloadInBrowser(update)
    expect(openURL).toHaveBeenCalledWith(update.url)
  })
})
