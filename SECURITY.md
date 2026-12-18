# Muninn Security Model — v1

- Random 256-bit vault key.
- AES-256-GCM with random 96-bit IV.
- 128-bit authentication tag.
- PBKDF2-SHA256 with 600,000 iterations.
- Independent random 256-bit recovery secret.
- Password and recovery keys wrap the vault key independently.
- Additional authenticated data binds ciphertext to vault ID,
  object purpose and data revision.
- Encrypted IndexedDB snapshot.
- Plaintext device preferences: theme, starting page and lock timeout.

Known limitations:

- No protection against compromised browser or modified frontend.
- No guarantee of JavaScript memory erasure.
- No complete protection against rollback of encrypted snapshots.
- No server-side synchronization.
- No independent security audit.
- Editor autosaves encrypted snapshots after a short pause.
- Restoring a backup over an existing vault asks for explicit
  confirmation after the backup password is verified.
- 16 MiB serialized vault limit.
- The entire vault is rewritten on every committed edit.
- Cloudflare _headers rules require equivalent server configuration
  when hosting outside Cloudflare Pages.
