/**
 * Removes hidden data (GPS position, device, time, editing history) from a photo without
 * re-encoding it. Only the rotation is kept, so the picture looks the same. Upload buckets are
 * public, so anything left in the file can be read by whoever has the link.
 */

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end))
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.length
  }
  return result
}

/** Orientation tag of the first directory; 1 (not rotated) when missing or unreadable. */
function readOrientation(tiff: Uint8Array): number {
  try {
    const data = view(tiff)
    const little = ascii(tiff, 0, 2) === 'II'
    const start = data.getUint32(4, little)
    for (let i = 0; i < data.getUint16(start, little); i++) {
      const entry = start + 2 + i * 12
      if (data.getUint16(entry, little) !== 0x0112) continue
      const value = data.getUint16(entry + 8, little)
      return value >= 1 && value <= 8 ? value : 1
    }
  } catch {
    // Damaged block: it is dropped anyway
  }
  return 1
}

/** The smallest EXIF block, holding nothing but the orientation. */
// prettier-ignore
const orientationTiff = (value: number) => new Uint8Array([
  0x4d, 0x4d, 0, 42, 0, 0, 0, 8, // big-endian, first directory at 8
  0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, // one entry: orientation
  0, 0, 0, 0,
])

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0, 0] // "Exif\0\0"

function cleanJpeg(bytes: Uint8Array) {
  const kept: Uint8Array[] = []
  let orientation = 1
  let at = 2
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw new Error('Slika je poškodovana.')
    const marker = bytes[at + 1]
    if (marker === 0xff) { at++; continue } // padding
    // End of the picture. Phones append more pictures with their own EXIF after it.
    if (marker === 0xd9) { kept.push(bytes.subarray(at, at + 2)); break }

    const length = (bytes[at + 2] << 8) | bytes[at + 3]
    if (!(length >= 2)) throw new Error('Slika je poškodovana.')
    let end = at + 2 + length

    if (marker === 0xe1 && ascii(bytes, at + 4, at + 8) === 'Exif') {
      orientation = readOrientation(bytes.subarray(at + 10, end))
    }
    if (marker === 0xda) {
      // Compressed picture data, up to the next real marker
      while (end < bytes.length && !(bytes[end] === 0xff && bytes[end + 1] !== 0 && !(bytes[end + 1] >= 0xd0 && bytes[end + 1] <= 0xd7))) end++
    }
    const isApp = marker >= 0xe0 && marker <= 0xef
    const isNeeded =
      marker === 0xee || // Adobe: how to read the colours
      (marker === 0xe2 && ascii(bytes, at + 4, at + 15) === 'ICC_PROFILE')
    if (marker === 0xe0 && length >= 16 && ascii(bytes, at + 4, at + 9) === 'JFIF\0') {
      const header = bytes.slice(at, at + 18)
      header.set([0, 16], 2) // without the thumbnail that may follow
      header.set([0, 0], 16)
      kept.push(header)
    } else if (marker !== 0xfe && (!isApp || isNeeded)) {
      kept.push(bytes.subarray(at, end))
    }
    at = end
  }
  if (orientation !== 1) {
    const tiff = orientationTiff(orientation)
    kept.unshift(new Uint8Array([0xff, 0xe1, 0, 2 + EXIF_HEADER.length + tiff.length, ...EXIF_HEADER, ...tiff]))
  }
  return join([bytes.subarray(0, 2), ...kept])
}

// Only what is needed to show the picture. Any other block, also an unknown one, is dropped.
const PNG_KEPT = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'bKGD', 'pHYs', // picture
  'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'mDCV', 'cLLI', 'sBIT', // colours
  'acTL', 'fcTL', 'fdAT', // animation
])
const WEBP_KEPT = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP'])

function cleanPng(bytes: Uint8Array) {
  const kept = [bytes.subarray(0, 8)]
  for (let at = 8; at + 12 <= bytes.length; ) {
    const end = at + 12 + view(bytes).getUint32(at)
    const type = ascii(bytes, at + 4, at + 8)
    if (PNG_KEPT.has(type)) kept.push(bytes.subarray(at, end))
    if (type === 'IEND') break
    at = end
  }
  return join(kept)
}

function cleanWebp(bytes: Uint8Array) {
  const kept: Uint8Array[] = []
  for (let at = 12; at + 8 <= bytes.length; ) {
    const type = ascii(bytes, at, at + 4)
    const size = view(bytes).getUint32(at + 4, true)
    const end = at + 8 + size + (size % 2)
    if (type === 'EXIF') {
      const start = at + 8 + (ascii(bytes, at + 8, at + 12) === 'Exif' ? EXIF_HEADER.length : 0)
      const tiff = orientationTiff(readOrientation(bytes.subarray(start, end)))
      kept.push(join([bytes.subarray(at, at + 4), new Uint8Array([tiff.length, 0, 0, 0]), tiff]))
    } else if (type === 'VP8X') {
      const header = bytes.slice(at, end)
      header[8] &= ~0x04 // says that XMP follows
      kept.push(header)
    } else if (WEBP_KEPT.has(type)) {
      kept.push(bytes.subarray(at, end))
    }
    at = end
  }
  const result = join([bytes.subarray(0, 12), ...kept])
  view(result).setUint32(4, result.length - 8, true)
  return result
}

/** Returns the photo without hidden data; files other than JPEG, PNG and WebP come back as they are. */
export async function removeImageMetadata(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file

  const bytes = new Uint8Array(await file.arrayBuffer())
  // By content: the declared type can be wrong
  const clean =
    bytes[0] === 0xff && bytes[1] === 0xd8 ? cleanJpeg
    : ascii(bytes, 1, 4) === 'PNG' ? cleanPng
    : ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP' ? cleanWebp
    : null
  return clean ? new File([clean(bytes)], file.name, { type: file.type, lastModified: file.lastModified }) : file
}
