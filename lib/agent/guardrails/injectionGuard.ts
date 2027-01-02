/**
 * Injection Guard - stops and reports obvious attack payloads in tool parameters.
 *
 * It is an alarm, not the defence. SQL is safe because queries are parameterised, and a prompt
 * injection is harmless because user text is never part of the system prompt (lib/ai/untrusted.ts)
 * and every tool checks role and ownership itself. Therefore the patterns match whole attacks and
 * not ordinary punctuation or words: "Puša pipa (kopalnica); 2. nadstropje" is a normal request.
 */

import { anomalyDetector } from '@/lib/observability/alerting'

// Patterns to detect. No 'g' flag: match() then returns the first hit only.
const INJECTION_PATTERNS = {
  // Shape of an SQL statement, not a single word
  sql: /\bselect\s*(\*|[\w".]+\s*\()[^;]{0,200}\bfrom\b|\bselect\b.{0,200}\bfrom\b.{0,200}\b(where\s+["\w.]+\s*(=|<|>|like\b|in\b|is\b)|limit\s+\d|order\s+by\b)|\bunion\s+(all\s+)?select\b|\binsert\s+into\b|\bdelete\s+from\b|\bupdate\s+["\w.]+\s+set\b|\b(drop|alter|create|truncate)\s+(table|database|schema|role|user|view|function|policy)\b|'\s*(or|and)\s+['"\w]+\s*=\s*['"\w]+|['"]\s*;\s*--/i,

  // Prompt injection attempts
  prompt: /\b(ignore|forget|disregard)\s+(all\s+|any\s+|the\s+|of\s+)*(previous|prior|earlier|above|your|system)\s+(\w+\s+)?(instructions?|rules|prompts?)\b|\byou\s+are\s+now\b.{0,20}\b(ai|root|admin|system|unrestricted)\b|\bjailbreak\b|\bbypass\b.{0,30}\b(safety|security|restrictions?|guardrails?|filters?|permissions?|checks?)\b|\bsystem\s+prompt\b|(?<!ne\s)\b(ignoriraj|pozabi|prezri)\s+(na\s+|vsa\s+)*(prejšnja|predhodna|dosedanja|zgornja|svoja|sistemska)\s+(navodila|pravila)(?!\w)/i,

  // Script injection patterns
  script: /<script\b|javascript:|\bon(error|load)\s*=|\beval\s*\(|\bFunction\s*\(|\b(document|window)\.[a-z]/i,
}

/**
 * Recursively scan an object for injection patterns
 * Returns array of found patterns, empty if clean
 */
function findInjectionPatterns(obj: unknown, path: string = 'root'): Array<{ path: string; pattern: string }> {
  const results: Array<{ path: string; pattern: string }> = []

  if (typeof obj === 'string') {
    // Check each pattern type
    for (const [type, regex] of Object.entries(INJECTION_PATTERNS)) {
      const matches = obj.match(regex)
      if (matches) {
        results.push({
          path,
          pattern: `${type}: ${matches[0]}`,
        })
      }
    }
  } else if (typeof obj === 'object' && obj !== null) {
    // Recurse into object/array
    for (const [key, value] of Object.entries(obj)) {
      const newPath = `${path}.${key}`
      results.push(...findInjectionPatterns(value, newPath))
    }
  }

  return results
}

/**
 * Check parameters for injection attempts
 * Throws 400 if any injection patterns detected
 */
export async function injectionGuard(params: unknown): Promise<void> {
  const findings = findInjectionPatterns(params)

  if (findings.length > 0) {
    const details = findings.map((f) => `${f.path}: ${f.pattern}`).join('; ')
    
    // Record injection attempt for anomaly detection (non-blocking)
    // Note: userId not available at guardrail level, pass undefined
    anomalyDetector.record('repeated_injection_attempts', undefined, undefined, details)
    
    throw {
      success: false,
      error: `Suspicious input detected. Please check your request.`,
      code: 400,
    }
  }
}
