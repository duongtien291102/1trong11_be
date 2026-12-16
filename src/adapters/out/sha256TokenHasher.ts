import { createHash, timingSafeEqual } from 'node:crypto'
import type { TokenHasher } from '../../application/ports/tokenHasher.js'

export class Sha256TokenHasher implements TokenHasher {
  hash(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex')
  }

  verify(expectedHash: string, providedToken: string): boolean {
    const providedHash = this.hash(providedToken)
    const a = Buffer.from(expectedHash, 'hex')
    const b = Buffer.from(providedHash, 'hex')
    return a.length === b.length && timingSafeEqual(a, b)
  }
}
