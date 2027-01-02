/** Contacts, accounts and passwords that a text for an AI provider must not carry. Names are not recognised. */
const SENSITIVE_PATTERNS = [
  /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g, // IBAN
  /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g,             // credit card
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,       // email
  /(?:geslo|password|lozinka|passwort)\s*[:=]\s*\S+/gi,        // password patterns
  /(?<![\w])(?:(?:\+|00)\s?386\s?(?:\(0\)\s?)?|0)[1-9]\d?(?:[\s/.-]?\d){6,7}(?!\d)/g, // SI phone numbers
]

export function maskContacts(text: string | null | undefined): string {
  return SENSITIVE_PATTERNS.reduce((masked, pattern) => masked.replace(pattern, '[ODSTRANJENO]'), text ?? '')
}

// "Slovenska cesta 12", "Ulica heroja Tineta 4 a", "Cesta 12"
const STREET = /(?:\p{Lu}[\p{L}.]{0,30}\s){0,3}(?:ulica|ul\.|cesta|c\.|pot|trg|naselje|nabrežje|drevored)(?:\s\p{L}{1,30}){0,3}\s\d{1,4}(?:\s?[a-z](?!\p{L}))?/giu

/** Also a street with a house number, where the address is of no use to the model. */
export const maskContactsAndStreet = (text: string | null | undefined): string => maskContacts(text).replace(STREET, '[ODSTRANJENO]')
