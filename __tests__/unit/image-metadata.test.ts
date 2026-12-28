/** @jest-environment node */
import sharp from 'sharp'
import { removeImageMetadata } from '@/lib/image-metadata'

const mockUpload = jest.fn()
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ storage: { from: () => ({ upload: (...a: any[]) => mockUpload(...a), getPublicUrl: (path: string) => ({ data: { publicUrl: `https://x/${path}` } }) }) } }),
}))
jest.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: 'https://x', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'x' } }))

type Format = 'jpeg' | 'png' | 'webp'

/** A photo with a position, a device name and a rotation, like one from a phone. */
const photo = (format: Format, options = {}) =>
  sharp({ create: { width: 40, height: 20, channels: 3, background: '#c63' } })
    .composite([{ input: { create: { width: 10, height: 10, channels: 3, background: '#06c' } }, left: 0, top: 0 }])
    .withIccProfile('srgb')
    .withExif({ IFD0: { Make: 'SecretPhone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '46/1 3/1 0/1' } })
    .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/">SecretEdit</x:xmpmeta>')
    .withMetadata({ orientation: 6 })
    [format](options)
    .toBuffer()

const clean = async (bytes: Uint8Array, type = 'image/jpeg') =>
  Buffer.from(await (await removeImageMetadata(new File([new Uint8Array(bytes)], 'a', { type }))).arrayBuffer())
const pixels = (bytes: Buffer) => sharp(bytes).raw().toBuffer()

describe.each<[string, Format, object]>([
  ['JPEG', 'jpeg', {}],
  ['progressive JPEG', 'jpeg', { progressive: true }],
  ['PNG', 'png', {}],
  ['WebP', 'webp', {}],
])('%s', (_name, format, options) => {
  it('loses the hidden data and keeps the picture', async () => {
    const original = await photo(format, options)
    expect(original.includes('SecretPhone')).toBe(true) // the sample is a real one
    expect((await sharp(original).metadata()).orientation).toBe(6)
    const result = await clean(original, `image/${format}`)

    expect(result.includes('SecretPhone')).toBe(false)
    expect(result.includes('SecretEdit')).toBe(false)
    expect((await pixels(result)).equals(await pixels(original))).toBe(true)
    const meta = await sharp(result).metadata()
    expect(meta.xmp).toBeUndefined()
    if (format !== 'png') expect(meta.orientation).toBe(6)
    expect(Boolean(meta.icc)).toBe(true)
  })
})

it('drops a second picture that a phone adds after the first one', async () => {
  const original = await photo('jpeg')
  const result = await clean(Buffer.concat([original, original]))
  expect(result.includes('SecretPhone')).toBe(false)
  expect(result.equals(await clean(original))).toBe(true)
})

it('drops the thumbnail and its extension from the JFIF header', async () => {
  const picture = await sharp(await photo('jpeg')).jpeg().toBuffer()
  const plainHeader = Buffer.concat([Buffer.from([0xff, 0xe0, 0, 16]), Buffer.from('JFIF\0'), Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0])])
  const withHeaders = (...headers: Buffer[]) => Buffer.concat([picture.subarray(0, 2), ...headers, picture.subarray(2)])
  const thumbnail = Buffer.from('SecretPhoto!')
  const jfif = Buffer.concat([plainHeader, thumbnail])
  jfif.writeUInt16BE(16 + thumbnail.length, 2)
  jfif.set([2, 2], 16)
  const jfxx = Buffer.concat([Buffer.from([0xff, 0xe0, 0, 20]), Buffer.from('JFXX\0\x10'), thumbnail])
  const result = await clean(withHeaders(jfif, jfxx))

  expect(result.includes('SecretPhoto')).toBe(false)
  expect(result.equals(withHeaders(plainHeader))).toBe(true)
})

it.each([
  ['png', 'caBX', 33], // after IHDR
  ['webp', 'C2PA', 12],
] as const)('drops a content-credentials block from %s', async (format, type, at) => {
  const original = await photo(format)
  const size = Buffer.alloc(4)
  if (format === 'png') size.writeUInt32BE(10)
  else size.writeUInt32LE(10)
  const data = Buffer.from('SecretEdit')
  const block = format === 'png' ? [size, Buffer.from(type), data, Buffer.alloc(4)] : [Buffer.from(type), size, data]
  const result = await clean(Buffer.concat([original.subarray(0, at), ...block, original.subarray(at)]), `image/${format}`)
  expect(result.includes(type)).toBe(false)
  expect(result.equals(await clean(original))).toBe(true)
})

it('goes by the content when the declared type is wrong', async () => {
  expect((await clean(await photo('jpeg'), 'image/png')).includes('SecretPhone')).toBe(false)
})

it('leaves other files alone', async () => {
  const audio = new File(['abc'], 'a.webm', { type: 'audio/webm' })
  expect(await removeImageMetadata(audio)).toBe(audio)
})

describe('uploadFile', () => {
  const { uploadFile } = require('@/lib/storage')
  beforeEach(() => mockUpload.mockReset().mockImplementation(async (path: string) => ({ data: { path }, error: null })))

  it('sends the cleaned photo', async () => {
    const file = new File([new Uint8Array(await photo('jpeg'))], 'a.jpg', { type: 'image/jpeg' })
    expect((await uploadFile('inquiry-attachments', 'p/a.jpg', file)).url).toBe('https://x/p/a.jpg')
    const sent: File = mockUpload.mock.calls[0][1]
    expect(sent.type).toBe('image/jpeg')
    expect(Buffer.from(await sent.arrayBuffer()).includes('SecretPhone')).toBe(false)
  })

  it('sends nothing when the photo cannot be cleaned', async () => {
    const broken = new File([new Uint8Array([0xff, 0xd8, 1, 2, 3])], 'a.jpg', { type: 'image/jpeg' })
    expect(await uploadFile('inquiry-attachments', 'p', broken)).toEqual({ url: null, error: 'Slika je poškodovana.' })
    expect(mockUpload).not.toHaveBeenCalled()
  })
})
