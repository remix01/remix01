/** @jest-environment node */
const mockUpload = jest.fn()
const mockRemove = jest.fn()
const mockPublicUrl = (bucket: string, path: string) => `https://x/storage/v1/object/public/${bucket}/${path}`
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    storage: {
      from: (bucket: string) => ({
        upload: (path: string, file: File) => mockUpload(bucket, path, file),
        remove: (paths: string[]) => mockRemove(bucket, paths),
        getPublicUrl: (path: string) => ({ data: { publicUrl: mockPublicUrl(bucket, path) } }),
      }),
    },
  }),
}))
jest.mock('@/lib/env', () => ({ env: {} }))

import { deleteProfileImages, uploadProfileImage } from '@/lib/profile-images'

// WebP header only: enough for the metadata step
const picture = (size = 12, type = 'image/webp') => {
  const bytes = new Uint8Array(size)
  bytes.set(Buffer.from('RIFF\0\0\0\0WEBP'))
  return new File([bytes], 'moja slika.webp', { type })
}

beforeEach(() => {
  mockUpload.mockReset().mockImplementation(async (_bucket, path) => ({ data: { path }, error: null }))
  mockRemove.mockReset().mockResolvedValue({ error: null })
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

it.each(['avatars', 'portfolio'] as const)('uploads to the own folder of %s, where the storage rules allow it', async (bucket) => {
  const url = await uploadProfileImage(bucket, 'user-1', picture())
  const [usedBucket, path] = mockUpload.mock.calls[0]
  expect(usedBucket).toBe(bucket)
  expect(path).toMatch(/^user-1\/[^/]+\.webp$/)
  expect(url).toBe(mockPublicUrl(bucket, path))
})

it('refuses a wrong type and a picture that is too large', async () => {
  await expect(uploadProfileImage('avatars', 'u', picture(12, 'image/heic'))).rejects.toThrow('JPG, PNG in WebP')
  await expect(uploadProfileImage('avatars', 'u', picture(6 * 1024 * 1024))).rejects.toThrow('največ 5 MB')
  expect(mockUpload).not.toHaveBeenCalled()
  await expect(uploadProfileImage('portfolio', 'u', picture(6 * 1024 * 1024))).resolves.toContain('/portfolio/u/')
})

it('gives a plain message when storage refuses the upload', async () => {
  mockUpload.mockResolvedValue({ data: null, error: { message: 'new row violates row-level security policy' } })
  await expect(uploadProfileImage('avatars', 'u', picture())).rejects.toThrow('Slike ni bilo mogoče naložiti')
})

it('deletes only files of the given bucket', async () => {
  await deleteProfileImages('avatars', [mockPublicUrl('avatars', 'u/1.jpg'), mockPublicUrl('portfolio', 'u/2.jpg'), 'https://drugje.si/a.jpg'])
  expect(mockRemove).toHaveBeenCalledWith('avatars', ['u/1.jpg'])
  mockRemove.mockClear()
  await deleteProfileImages('avatars', [])
  expect(mockRemove).not.toHaveBeenCalled()
})
