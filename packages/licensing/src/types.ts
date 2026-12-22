export type ExpiryMode = 'hard_lock' | 'safe_mode';
export type SubscriptionStatus = 'trial' | 'active' | 'past_due' | 'suspended' | 'cancelled';

export interface LicensePayload {
  /**
   * Discriminator inside the signed bytes. Licences and key sets share one envelope
   * and may share a signing key, so without it a signature made for one kind of
   * document could be presented as the other.
   */
  type: 'license';
  license_id: string;
  /** Non-negative safe integer (at most 2^53 - 1). */
  revision: number;
  client_id: string;
  product: string;
  installation_id: string;
  subscription_status: SubscriptionStatus;
  modules: string[];
  /** Non-negative safe integer per limit; null means "unlimited". */
  limits: Record<string, number | null>;
  issued_at: string;
  valid_until: string;
  grace_until: string;
  expiry_mode: ExpiryMode;
  claims: Record<string, unknown>;
}

export interface LicenseEnvelope {
  format: 1;
  key_id: string;
  payload: LicensePayload;
  signature: string;
}

export interface Signer {
  keyId: string;
  privateKeyPem: string;
}

export interface PublicKeyEntry {
  key_id: string;
  public_key: string;
  active_from: string;
  active_until: string | null;
}

/**
 * A trusted key set as a host stores it. `issued_at` is the issue time of the set
 * this trust came from (or of the pinned root set); a newer set must carry a later
 * one, which is what stops an old, still-verifiable set from being replayed.
 */
export interface KeySet {
  issued_at: string;
  keys: PublicKeyEntry[];
  /** Optional end of this set's trust (UTC). From then on a licence or check answer is refused as `expired_keyset` until a newer set is accepted. Absent: no expiry, as before. */
  expires_at?: string;
}

export interface KeySetPayload {
  /** Discriminator inside the signed bytes; see LicensePayload.type. */
  type: 'keyset';
  issued_at: string;
  keys: PublicKeyEntry[];
  /** See KeySet.expires_at. Part of the signed bytes. */
  expires_at?: string;
}

export interface SignedKeySet {
  format: 1;
  key_id: string;
  payload: KeySetPayload;
  signature: string;
}
