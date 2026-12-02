export interface PyTechieBridge {
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>
  on(channel: string, cb: (payload: never) => void): () => void
  pathForFile(file: File): string
  /** process.platform of the main process: 'darwin', 'win32' or 'linux' */
  platform: string
  /** the system spell checker */
  spell: { misspelled(words: string[]): boolean[]; suggest(word: string): string[] }
}

declare global {
  interface Window {
    api: PyTechieBridge
  }
}
