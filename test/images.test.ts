import { randomBytes } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import { fitImages } from '@earendil-works/pi-durable/images/fit'
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node'
import { DEFAULT_IMAGE_LIMITS } from '@earendil-works/pi-durable/tools'
import { expect, it } from 'vitest'
import { storedImages } from '../lib/images.ts'

function noisyPng(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const rows = randomBytes((width * 3 + 1) * height)
  for (let row = 0; row < height; row++) rows[row * (width * 3 + 1)] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

it('stores a screenshot-sized PNG of a few megabytes as a JPEG under 1 MB, at most 1568 px wide', async () => {
  const png = noisyPng(1672, 941)
  expect(png.length).toBeGreaterThan(2 * 1024 * 1024)
  const images = storedImages(await createNodePhotonImages({ worker: false }))
  const fitted = await fitImages(
    [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }],
    DEFAULT_IMAGE_LIMITS,
    images,
  )
  if (fitted.kind !== 'fitted') throw new Error('expected the image to be fitted')
  const image = fitted.content[0]
  if (image.type !== 'image') throw new Error('expected an image')
  expect(image.mimeType).toBe('image/jpeg')
  expect(image.data.length).toBeLessThanOrEqual(1024 * 1024)
  const width = Number(/to (\d+)x\d+\./.exec(fitted.notes.join(' '))?.[1])
  expect(width).toBeLessThanOrEqual(1568)
})
