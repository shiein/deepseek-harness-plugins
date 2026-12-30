import { readFileSync } from 'node:fs'

// src/ and lib/ have the same depth relative to the installed package.
const manifest = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'))
if (typeof manifest.version !== 'string' || !manifest.version) throw new Error('Missing ACP adapter version')
export const adapterVersion: string = manifest.version
