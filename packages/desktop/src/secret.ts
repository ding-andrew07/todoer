/** The part of Electron's safeStorage used here. Windows ties what it encrypts to the user's account. */
export interface Vault {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(text: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string }>;
}

/** The address goes in as well, so the password cannot be sent elsewhere by editing the settings file. */
export async function seal(vault: Vault, address: string, password: string): Promise<string> {
  if (!await vault.isAsyncEncryptionAvailable()) throw new Error('This computer cannot keep a password safely, so it was not saved.');
  return (await vault.encryptStringAsync(JSON.stringify({ address, password }))).toString('base64');
}

/** Null when it cannot be read here, or belongs to another address. */
export async function unseal(vault: Vault, address: string, secret: string): Promise<string | null> {
  try {
    const { result } = await vault.decryptStringAsync(Buffer.from(secret, 'base64'));
    const saved = JSON.parse(result) as { address?: unknown; password?: unknown };
    return saved.address === address && typeof saved.password === 'string' ? saved.password : null;
  } catch {
    return null;
  }
}
