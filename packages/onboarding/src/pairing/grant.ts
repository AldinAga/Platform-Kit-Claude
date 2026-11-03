// Pure types, no imports: browser-safe, so it is exported through ./pairing as well as ./pairing/node.

/** Who is allowed to redeem a grant: the cloud, or one specific on-premises gateway. */
export type AuthorityRef = { kind: 'local'; deviceId: string } | { kind: 'cloud' };

/** A pairing grant: what a code, once claimed, entitles a device to become. */
export interface Grant {
  id: string;
  tenantId: string;
  locationId: string | null;
  productKey: string;
  deviceType: string;
  authority: AuthorityRef;
  stationId: string | null;
  displayName: string | null;
  expiresAt: Date;
  claimedAt: Date | null;
  /** Set by the store on a successful claim (the store mints the device). */
  claimedDeviceId: string | null;
}

/**
 * Why a claim failed. When several apply, the first in this order is reported, so the answer
 * does not depend on the implementation; the union lists them in that order.
 *
 * `refused` is reserved for a product's own predicates (the `Extra` claim options), for example
 * POS binding a claim to a gateway announcement. It ranks last: a product predicate is only
 * consulted for a claim the base contract would let through. A refused claim, like every other
 * failure, modifies nothing.
 */
export type ClaimFailure = 'not_found' | 'used' | 'expired' | 'wrong_authority' | 'tenant_mismatch' | 'refused';

export type ClaimResult = { ok: true; grant: Grant } | { ok: false; reason: ClaimFailure };

/**
 * Options for one claim. `expectedTenantId`, when given, must equal the grant's tenant; it is how
 * a caller binds the claim to its authenticated tenant instead of trusting the code alone.
 * `Extra` carries a product's own predicates, checked in the same conditional write and answered
 * with `refused`. Keep Extra's members optional: the conformance suite exercises only the base
 * contract and never passes them, so their absence must mean "no extra condition".
 */
export type ClaimOptions<Extra extends object = {}> = { expectedTenantId?: string } & Extra;

/**
 * Storage contract for claiming a grant. `claim` MUST be one atomic conditional write (a single
 * UPDATE ... WHERE code_hash = $hash AND claimed_at IS NULL AND expires_at > $now AND authority
 * matches AND (tenant matches when expectedTenantId is given) AND (any Extra predicate) ...
 * RETURNING), never read-then-write, so two concurrent claims of one code cannot both win. A
 * failed claim MUST NOT modify the grant: it stays claimable by whoever is entitled to it.
 * Expiry and `claimedAt` use the `now` argument, never the store's own clock, so callers and the
 * conformance suite decide the instant.
 */
export interface GrantStore<Extra extends object = {}> {
  claim(codeHash: string, by: AuthorityRef, now: Date, opts?: ClaimOptions<Extra>): Promise<ClaimResult>;
}
