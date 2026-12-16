import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SaveStore } from '../../application/ports/saveStore.js'

export class FileSaveStore implements SaveStore {
  private readonly savesDir: string
  private readonly maxFiles: number

  constructor(savesDir: string, maxFiles = 200) {
    this.savesDir = savesDir
    this.maxFiles = maxFiles
  }

  async get(id: string): Promise<string | null> {
    try {
      return await readFile(join(this.savesDir, `${id}.json`), 'utf8')
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw err
    }
  }

  async put(id: string, serialized: string): Promise<void> {
    await mkdir(this.savesDir, { recursive: true })
    const target = join(this.savesDir, `${id}.json`)
    const temp = join(this.savesDir, `${id}.tmp-${Date.now()}`)
    await writeFile(temp, serialized, 'utf8')
    await rename(temp, target)
    await this.pruneOldFiles()
  }

  private async pruneOldFiles(): Promise<void> {
    const entries = await readdir(this.savesDir)
    const jsonFiles = entries.filter(name => name.endsWith('.json'))
    if (jsonFiles.length <= this.maxFiles) return

    const withTimes = await Promise.all(
      jsonFiles.map(async name => {
        const full = join(this.savesDir, name)
        const info = await stat(full)
        return { full, mtimeMs: info.mtimeMs }
      }),
    )
    withTimes.sort((a, b) => a.mtimeMs - b.mtimeMs)
    const toRemove = withTimes.slice(0, withTimes.length - this.maxFiles)
    await Promise.all(toRemove.map(item => unlink(item.full).catch(() => undefined)))
  }
}
