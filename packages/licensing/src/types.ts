export type ExpiryMode = 'hard_lock' | 'safe_mode';
export type SubscriptionStatus = 'trial' | 'active' | 'past_due' | 'suspended' | 'cancelled';

export interface LicensePayload {
  license_id: string;
  revision: number;
  client_id: string;
  product: string;
  installation_id: string;
  subscription_status: SubscriptionStatus;
  modules: string[];
  /** null means "unlimited". */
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
