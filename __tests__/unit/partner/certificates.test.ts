import { certificateLabel, certificatePath, isValidCertificateFile, MAX_CERTIFICATE_SIZE_BYTES } from '@/lib/partner/certificates'

describe('certificate validation', () => {
  test('rejects invalid file type', () => {
    const file = new File(['x'], 'malware.exe', { type: 'application/x-msdownload' })
    expect(isValidCertificateFile(file)).toBe(false)
  })

  test('rejects too-large file', () => {
    const file = new File([new Uint8Array(MAX_CERTIFICATE_SIZE_BYTES + 1)], 'cert.pdf', { type: 'application/pdf' })
    expect(isValidCertificateFile(file)).toBe(false)
  })
})

describe('certificate path', () => {
  test('is in the folder of the owner, where the storage rules allow it', () => {
    expect(certificatePath('user-1', 'Potrdilo o šolanju (2024).pdf', 1700000000000)).toBe(
      'user-1/1700000000000-Potrdilo-o-solanju-2024-.pdf',
    )
    expect(certificatePath('user-1', '../user-2/a.pdf', 5).split('/')).toHaveLength(2)
  })

  test('a long name keeps its extension', () => {
    expect(certificatePath('u', `${'a'.repeat(300)}.pdf`, 5)).toMatch(/^u\/5-a{76}\.pdf$/)
  })

  test('the label is the original name', () => {
    expect(certificateLabel('1700000000000-licenca.pdf')).toBe('licenca.pdf')
  })
})
