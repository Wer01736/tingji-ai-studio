import {
  DEFAULT_ENGINEERING_TERMS,
  DEFAULT_USER_PROMPT,
  MAX_CUSTOM_PROMPT_LENGTH,
  MAX_TERMS_LENGTH,
} from '../server/prompt.mjs'

export {
  DEFAULT_ENGINEERING_TERMS,
  DEFAULT_USER_PROMPT,
  MAX_CUSTOM_PROMPT_LENGTH,
  MAX_TERMS_LENGTH,
}

const termsKey = 'tingji.terms.v1'
const customPromptKey = 'tingji.customPrompt.v1'

let volatileTerms: string | undefined
let volatilePrompt: string | undefined

function readStored(
  key: string,
  fallback: string,
  volatileValue: string | undefined,
): string {
  if (volatileValue !== undefined) return volatileValue
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : raw
  } catch {
    return fallback
  }
}

function writeStored(
  key: string,
  value: string,
  maxLen: number,
  setVolatile: (v: string | undefined) => void,
): boolean {
  const clean = value.trim().slice(0, maxLen)
  try {
    localStorage.setItem(key, clean)
    setVolatile(undefined)
    return true
  } catch {
    setVolatile(clean)
    return false
  }
}

export function getTerms(): string {
  return readStored(termsKey, DEFAULT_ENGINEERING_TERMS, volatileTerms)
}

export function saveTerms(value: string): boolean {
  return writeStored(termsKey, value, MAX_TERMS_LENGTH, (v) => {
    volatileTerms = v
  })
}

export function resetTerms(): string {
  saveTerms(DEFAULT_ENGINEERING_TERMS)
  return DEFAULT_ENGINEERING_TERMS
}

export function getCustomPrompt(): string {
  return readStored(customPromptKey, DEFAULT_USER_PROMPT, volatilePrompt)
}

export function saveCustomPrompt(value: string): boolean {
  return writeStored(customPromptKey, value, MAX_CUSTOM_PROMPT_LENGTH, (v) => {
    volatilePrompt = v
  })
}

export function resetCustomPrompt(): string {
  saveCustomPrompt(DEFAULT_USER_PROMPT)
  return DEFAULT_USER_PROMPT
}

export function hasCustomPromptOverride(): boolean {
  return getCustomPrompt().trim() !== DEFAULT_USER_PROMPT.trim()
}

export function mergeTerms(baseTerms: string, extraTerms: string): string {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const chunk of [baseTerms, extraTerms]) {
    for (const raw of chunk.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line || seen.has(line)) continue
      seen.add(line)
      merged.push(line)
    }
  }
  const out: string[] = []
  let len = 0
  for (const item of merged) {
    const nextLen = len + (out.length ? 1 : 0) + item.length
    if (nextLen > MAX_TERMS_LENGTH) break
    out.push(item)
    len = nextLen
  }
  return out.join('\n')
}
