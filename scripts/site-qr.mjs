#!/usr/bin/env node
/**
 * One QR code per pilot location, so scans can be counted by place.
 *
 *   npm run qr:site -- east_la_library
 *   npm run qr:site -- east_la_library https://connectlaapp.netlify.app
 *
 * Writes docs/qr/<location>.svg and .png. The code holds the app's address and
 * the location's name, and nothing about who scans it. The app reads the name
 * once and takes it out of the address bar.
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import QRCode from 'qrcode'

const [site, base = 'https://connectlaapp.netlify.app'] = process.argv.slice(2)
if (!site || !/^[a-z0-9][a-z0-9_]{1,40}$/.test(site)) {
  console.error('Give the location as lowercase letters, numbers and underscores, like east_la_library.')
  process.exit(1)
}
const url = new URL('/', base)
url.search = new URLSearchParams({ utm_source: site, utm_medium: 'qr', utm_campaign: 'community_pilot' }).toString()

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'qr', site)
const options = { errorCorrectionLevel: 'Q', margin: 4, width: 1200 }
writeFileSync(out + '.svg', await QRCode.toString(url.href, { ...options, type: 'svg' }))
await QRCode.toFile(out + '.png', url.href, options)
console.log(`${url.href}\n  docs/qr/${site}.svg\n  docs/qr/${site}.png`)
