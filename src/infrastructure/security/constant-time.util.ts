/**
 * @description Compares a candidate secret against an expected secret in constant time using SHA-256 digests
 * and byte-by-byte XOR accumulation so neither secret length nor prefix matches leak via timing side channels.
 * @param candidateSecret Candidate secret string supplied by an incoming request or form submission.
 * @param expectedSecret Expected configured secret string from the Worker environment.
 * @returns Promise resolving to true when both secrets are non-empty strings with identical SHA-256 digests; false otherwise.
 */
export async function verifySecretConstantTime(candidateSecret: string, expectedSecret: string): Promise<boolean> {
  if (typeof candidateSecret !== "string" || typeof expectedSecret !== "string" || expectedSecret.length === 0) {
    return false;
  }

  // Hash both inputs with SHA-256 to normalize arbitrary-length secrets into fixed 32-byte digests before XOR comparison.
  const textEncoder = new TextEncoder();
  const candidateDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(candidateSecret)));
  const expectedDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", textEncoder.encode(expectedSecret)));

  let differenceMask = 0;
  for (let byteIndex = 0; byteIndex < candidateDigest.length; byteIndex++) {
    differenceMask |= candidateDigest[byteIndex] ^ expectedDigest[byteIndex];
  }

  return differenceMask === 0;
}
