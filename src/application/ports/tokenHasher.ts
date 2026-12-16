export interface TokenHasher {
  hash(token: string): string
  verify(expectedHash: string, providedToken: string): boolean
}
