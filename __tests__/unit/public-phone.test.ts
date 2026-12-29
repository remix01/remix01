/** @jest-environment node */
import { toInternationalPhone } from '@/lib/partner/public-phone'

it.each([
  ['041 123 456', '+38641123456'],
  ['(01) 234-56-78', '+38612345678'],
  ['+386 41 123 456', '+38641123456'],
  ['0043 660 1234567', '+436601234567'],
  ['', null],
  ['041', null],
  ['pokliči me', null],
  ['+386 41 123 456; javascript:', null],
])('reads %j as %j', (input, expected) => expect(toInternationalPhone(input)).toBe(expected))
