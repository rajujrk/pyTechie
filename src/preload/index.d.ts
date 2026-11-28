export interface PyTechieBridge {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>
  on(channel: string, cb: (payload: never) => void): () => void
  pathForFile(file: File): string
}

declare global {
  interface Window {
    api: PyTechieBridge
  }
}
