// Web Crypto helpers shared by Deno and the Node tests.

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

export async function sha256Hex(text: string): Promise<string> {
  return [...(await sha256(text))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** 43 characters of base64url: an OAuth state, and a PKCE verifier within its 43 to 128 rule. */
export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

/** PKCE S256: challenge = BASE64URL(SHA256(verifier)), no padding. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken()
  return { verifier, challenge: base64url(await sha256(verifier)) }
}
