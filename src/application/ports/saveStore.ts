export interface SaveStore {
  get(id: string): Promise<string | null>
  put(id: string, serialized: string): Promise<void>
}
