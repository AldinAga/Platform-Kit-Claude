# Platform Kit (faza 0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nov repo `platform-kit` sa paketom `@platform/licensing` (format licence v1, Ed25519 potpisivanje i verifikacija, evaluacija stanja, rotacija ključeva, resolver sa sigurnim režimom, test vektori, specifikacija formata) i paketom `@platform/money`, objavljenim na privatni Verdaccio registar.

**Architecture:** pnpm workspace sa dva paketa, bez runtime zavisnosti osim `node:crypto`. Svaka odgovornost je zaseban fajl sa čistim funkcijama (canonicalize → potpis → evaluacija → resolver), pa se testiraju izolovano. Test vektori su deterministički (Ed25519 je deterministički), generišu se skriptom i test proverava da se commitovani fajl poklapa sa ponovnim generisanjem. Paketi se grade u ESM i CJS jer ih koriste i CommonJS NestJS servisi i ESM frontendi.

**Tech Stack:** TypeScript 5.5+, Node ≥ 20 (`node:crypto` Ed25519), pnpm 9.6.0, Vitest, tsup (dual ESM/CJS + `.d.ts`), Verdaccio 6 u Dockeru.

**Spec:** `docs/superpowers/specs/2026-10-10-licensing-platform-design.md` (§3, §4.1–§4.3, §6.4, §15 faza 0, §16 red „Test vektori")

## Global Constraints

- Repo: `D:\Claude\Platform Kit`, grana `master`, git inicijalizovan u Tasku 1. Putanje sa razmakom uvek pod navodnicima.
- `engines.node`: `>=20`; `packageManager`: `pnpm@9.6.0`; TypeScript `^5.5.3`.
- `@platform/licensing` nema runtime zavisnosti; kriptografija isključivo iz `node:crypto`.
- Potpis: Ed25519 nad kanonskim JSON-om payload-a po RFC 8785 (JCS). Binarni podaci (potpisi, javni ključevi) su base64url bez paddinga.
- Javni ključ = sirovih 32 bajta, base64url. Privatni ključ = PKCS#8 PEM.
- Svi vremenski podaci su ISO 8601 UTC sa sufiksom `Z`.
- Format licence: `format: 1`. Podrazumevana tolerancija sata: `600_000` ms (10 min).
- Kodovi razloga su engleski identifikatori; paket nema korisničkih poruka (srpske poruke prave proizvodi).
- Komentari na engleskom, objašnjavaju zašto, ne šta.
- Test koji tvrdi da provera radi mora pasti kad se ta provera ukloni; pri reviewu svakog taska izvršilac privremeno briše proveru i potvrđuje pad.
- Novac je u celobrojnim minor jedinicama.
- Commit poruke: imperativan naslov, telo objašnjava zašto, završava se sa `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Odstupanje od spec-a §15:** `@platform/time` se ne pravi u fazi 0. Izvor `@pos/time` je prazan placeholder (`export {}`) bez ponašanja koje bi se premeštalo; paket nastaje kad prvi proizvod zatraži stvarnu funkciju. OpenAPI opis API-ja dolazi u fazi 1, zajedno sa endpointima koje opisuje.

## Review Focus

1. **Srpska slova i drugi ne-ASCII znakovi u `claims` i ID-jevima:** potpis i verifikacija moraju uspeti (`ć`, `đ`, `ž`, emoji). Test u Tasku 1 (canonicalize) i vektor `diacritics_in_claims` u Tasku 6.
2. **Granice vremena:** `now == valid_until` je `VALID`, `now == grace_until` je `GRACE`, milisekundu kasnije `EXPIRED`. Testovi u Tasku 3 i vektori u Tasku 6.
3. **Neispravan datum u payload-u** (`"valid_until": "sutra"`, `grace_until` pre `valid_until`): stanje `INVALID / bad_dates`, nikad `EXPIRED` ili `VALID`. Test u Tasku 3.
4. **Brojevi koje JCS ne može da predstavi** (`NaN`, `Infinity`, `undefined`, funkcija): `canonicalize` baca grešku umesto tihog potpisa nečeg drugog. Test u Tasku 1.
5. **Ključ van perioda važenja:** licenca potpisana ključem čiji `active_until` je pre `issued_at` (ili `active_from` posle) je `INVALID / unknown_key`. Test u Tasku 3.

---

## File Structure

```text
D:\Claude\Platform Kit\
  package.json                 workspace root (scripts: build, test, typecheck)
  pnpm-workspace.yaml
  tsconfig.base.json
  .gitignore  .npmrc.example  README.md
  packages/licensing/
    package.json  tsconfig.json  tsup.config.ts
    SPEC.md                    format licence v1 za implementacije u drugim jezicima
    src/index.ts               javni izvoz
    src/canonicalize.ts        RFC 8785 kanonski JSON
    src/base64url.ts           base64url bez paddinga
    src/types.ts               LicensePayload, LicenseEnvelope, ExpiryMode, …
    src/signing.ts             generisanje ključeva, potpis i verifikacija omotnice
    src/keyset.ts              skup javnih ključeva, potpisan skup, rotacija
    src/evaluate.ts            evaluateLicense → VALID | GRACE | EXPIRED | INVALID
    src/resolver.ts            odluka po modulu i akciji, siguran režim
    src/*.test.ts              testovi uz svaki fajl
    scripts/generate-vectors.ts
    vectors/license-v1.json    commitovani test vektori
    test/vectors.test.ts
  packages/money/
    package.json  tsconfig.json  tsup.config.ts
    src/types.ts  src/currency.ts  src/money.ts  src/formatter.ts  src/index.ts  src/*.test.ts
  infra/verdaccio/
    docker-compose.yml  config.yaml  README.md
```

---

### Task 1: Repo, workspace i kanonski JSON

**Files:**

- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `README.md`
- Create: `packages/licensing/package.json`, `packages/licensing/tsconfig.json`, `packages/licensing/tsup.config.ts`
- Create: `packages/licensing/src/canonicalize.ts`, `packages/licensing/src/base64url.ts`, `packages/licensing/src/index.ts`
- Test: `packages/licensing/src/canonicalize.test.ts`, `packages/licensing/src/base64url.test.ts`

**Interfaces:**

- Produces: `canonicalize(value: unknown): string`; `toBase64Url(bytes: Uint8Array): string`; `fromBase64Url(text: string): Uint8Array` (baca `Error` na znak van base64url alfabeta).

- [ ] **Step 1: Scaffold.** `git init -b master` u `D:\Claude\Platform Kit`. Root `package.json`: `private: true`, `packageManager: "pnpm@9.6.0"`, `engines.node: ">=20"`, skripte `build`/`test`/`typecheck` koje pozivaju `pnpm -r <script>`. `pnpm-workspace.yaml`: `packages/*`. `tsconfig.base.json`: `strict: true`, `target: ES2022`, `module: NodeNext`, `moduleResolution: NodeNext`, `declaration: true`. `.gitignore`: `node_modules/`, `dist/`, `.env`. Paket `@platform/licensing`, verzija `0.1.0`, `"type": "module"`, `exports` sa `import` (`dist/index.js`), `require` (`dist/index.cjs`) i `types` (`dist/index.d.ts`); `files: ["dist", "SPEC.md", "vectors"]`; `publishConfig.registry` se ne upisuje (registar dolazi iz `.npmrc`). `tsup.config.ts`: `entry: ['src/index.ts']`, `format: ['esm','cjs']`, `dts: true`, `clean: true`. Dev zavisnosti: `typescript`, `vitest`, `tsup`, `@types/node`.

- [ ] **Step 2: Write the failing tests**

```ts
// canonicalize.test.ts
it('sorts keys by UTF-16 code units, recursively', () => {
  expect(canonicalize({ b: 1, a: { d: true, c: null } })).toBe('{"a":{"c":null,"d":true},"b":1}');
});
it('keeps array order and serializes numbers like ES2015 JSON', () => {
  expect(canonicalize([3, 1.5, -0, 1e21])).toBe('[3,1.5,0,1e+21]');
});
it('passes non-ASCII text through unescaped', () => {
  expect(canonicalize({ naziv: 'Ćevapdžinica Đurđa 🍽' })).toBe('{"naziv":"Ćevapdžinica Đurđa 🍽"}');
});
it.each([NaN, Infinity, -Infinity, undefined, () => 1, 10n])('rejects %s', (v) => {
  expect(() => canonicalize({ x: v })).toThrow();
});
it('rejects undefined at the top level', () => {
  expect(() => canonicalize(undefined)).toThrow();
});

// base64url.test.ts
it('round-trips bytes without padding', () => {
  const bytes = new Uint8Array([0, 251, 255, 1]);
  expect(toBase64Url(bytes)).toBe('APv_AQ');
  expect(Array.from(fromBase64Url('APv_AQ'))).toEqual([0, 251, 255, 1]);
});
it('rejects characters outside the alphabet', () => {
  expect(() => fromBase64Url('AP+/AQ==')).toThrow();
});
```

- [ ] **Step 3: Run tests to verify they fail**
      Run: `pnpm --filter @platform/licensing test`
      Expected: FAIL (`canonicalize` / `toBase64Url` not defined)

- [ ] **Step 4: Implement `canonicalize` in `src/canonicalize.ts` and base64url helpers in `src/base64url.ts`.** `canonicalize`: `null`, boolean i string kroz `JSON.stringify`; broj kroz `JSON.stringify` posle provere `Number.isFinite`; niz element po element; objekat sa ključevima sortiranim podrazumevanim `Array.prototype.sort` (poredi UTF-16 kodne jedinice, kako JCS traži); sve ostalo (`undefined`, funkcija, `bigint`, `symbol`, ne-konačan broj) baca `TypeError`. Objekat sa vrednošću `undefined` takođe baca grešku (ne preskače ključ), da potpisani i poslati JSON ne bi mogli da se razlikuju. base64url preko `Buffer.from(...).toString('base64url')`, uz proveru regexom `/^[A-Za-z0-9_-]*$/` pri dekodiranju. `index.ts` izvozi oba.

- [ ] **Step 5: Run tests to verify they pass**
      Run: `pnpm install && pnpm --filter @platform/licensing test`
      Expected: PASS (12 testova: 10 za `canonicalize`, 2 za base64url)

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "Scaffold platform-kit and add RFC 8785 canonical JSON"
```

---

### Task 2: Tipovi licence, ključevi, potpis i verifikacija

**Files:**

- Create: `packages/licensing/src/types.ts`, `packages/licensing/src/signing.ts`
- Modify: `packages/licensing/src/index.ts`
- Test: `packages/licensing/src/signing.test.ts`

**Interfaces:**

- Consumes: `canonicalize`, `toBase64Url`, `fromBase64Url` (Task 1).
- Produces:

```ts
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
export function generateSigningKeyPair(): { publicKey: string; privateKeyPem: string };
export function signPayload<T>(
  payload: T,
  signer: Signer
): { format: 1; key_id: string; payload: T; signature: string };
export function verifyPayloadSignature(
  payload: unknown,
  signature: string,
  publicKey: string
): boolean;
export function signLicense(payload: LicensePayload, signer: Signer): LicenseEnvelope; // = signPayload
```

- [ ] **Step 1: Write the failing tests**

```ts
const payload: LicensePayload = {
  license_id: 'lic-1',
  revision: 1,
  client_id: 'c-1',
  product: 'hotel',
  installation_id: 'inst-1',
  subscription_status: 'active',
  modules: ['hotel.core'],
  limits: { rooms: 40, users: null },
  issued_at: '2026-10-10T08:00:00Z',
  valid_until: '2026-11-09T08:00:00Z',
  grace_until: '2026-11-16T08:00:00Z',
  expiry_mode: 'safe_mode',
  claims: { property_name: 'Vila Lipa — Tara' },
};

it('signs and verifies a license', () => {
  const { publicKey, privateKeyPem } = generateSigningKeyPair();
  const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem });
  expect(env.format).toBe(1);
  expect(env.key_id).toBe('sig-1');
  expect(verifyPayloadSignature(env.payload, env.signature, publicKey)).toBe(true);
});
it('public key is 32 raw bytes in base64url', () => {
  expect(fromBase64Url(generateSigningKeyPair().publicKey)).toHaveLength(32);
});
it('rejects a payload changed after signing', () => {
  const { publicKey, privateKeyPem } = generateSigningKeyPair();
  const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem });
  const tampered = { ...env.payload, modules: [...env.payload.modules, 'hotel.channels'] };
  expect(verifyPayloadSignature(tampered, env.signature, publicKey)).toBe(false);
});
it('rejects a signature from a different key', () => {
  const a = generateSigningKeyPair();
  const b = generateSigningKeyPair();
  const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem: a.privateKeyPem });
  expect(verifyPayloadSignature(env.payload, env.signature, b.publicKey)).toBe(false);
});
it('is independent of key order in the payload object', () => {
  const { publicKey, privateKeyPem } = generateSigningKeyPair();
  const env = signLicense(payload, { keyId: 'sig-1', privateKeyPem });
  const reordered = Object.fromEntries(Object.entries(env.payload).reverse());
  expect(verifyPayloadSignature(reordered, env.signature, publicKey)).toBe(true);
});
it('returns false (does not throw) for a malformed signature or key', () => {
  expect(verifyPayloadSignature(payload, '!!', generateSigningKeyPair().publicKey)).toBe(false);
  expect(verifyPayloadSignature(payload, 'AAAA', 'short')).toBe(false);
});
```

- [ ] **Step 2: Run tests to verify they fail**
      Run: `pnpm --filter @platform/licensing test signing`
      Expected: FAIL (`signLicense` not defined)

- [ ] **Step 3: Implement `src/types.ts` and `src/signing.ts`.** Ključevi: `crypto.generateKeyPairSync('ed25519')`; javni ključ izvezen kao JWK, `x` je već base64url sirovih 32 bajta; privatni `export({ type: 'pkcs8', format: 'pem' })`. Potpis: `crypto.sign(null, Buffer.from(canonicalize(payload), 'utf8'), privateKey)`. Verifikacija uvozi javni ključ preko `crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' })` i vraća `false` za svaku grešku u parsiranju ključa, potpisa ili kanonizacije. Ne baca izuzetke, jer pozivalac grešku tretira kao „nevažeće", ne kao pad.

- [ ] **Step 4: Run tests to verify they pass**
      Run: `pnpm --filter @platform/licensing test signing`
      Expected: PASS (6 testova)

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Add licence v1 types and Ed25519 signing"
```

---

### Task 3: Evaluacija licence

**Files:**

- Create: `packages/licensing/src/keyset.ts` (samo `KeySet`, `PublicKeyEntry`, `findKey`; potpisani skup je Task 4), `packages/licensing/src/evaluate.ts`
- Modify: `packages/licensing/src/index.ts`
- Test: `packages/licensing/src/evaluate.test.ts`, `packages/licensing/src/keyset.test.ts`

**Interfaces:**

- Consumes: `LicenseEnvelope`, `LicensePayload`, `verifyPayloadSignature`, `signLicense`, `generateSigningKeyPair` (Task 2).
- Produces:

```ts
export interface PublicKeyEntry {
  key_id: string;
  public_key: string;
  active_from: string;
  active_until: string | null;
}
export interface KeySet {
  keys: PublicKeyEntry[];
}
export function findKey(keySet: KeySet, keyId: string, at: Date): PublicKeyEntry | null;
// active_from <= at && (active_until === null || at <= active_until)

export type LicenseState = 'VALID' | 'GRACE' | 'EXPIRED' | 'INVALID';
export type InvalidReason =
  | 'bad_format'
  | 'unknown_key'
  | 'bad_signature'
  | 'wrong_installation'
  | 'stale_revision'
  | 'bad_dates'
  | 'clock_rollback';
export interface VerifierMemory {
  highestRevision: number;
  maxIssuedAt: string | null;
  lastServerTime: string | null;
}
export const EMPTY_MEMORY: VerifierMemory; // { highestRevision: 0, maxIssuedAt: null, lastServerTime: null }
export interface EvaluateInput {
  envelope: unknown;
  installationId: string;
  keySet: KeySet;
  memory: VerifierMemory;
  now: Date;
  clockToleranceMs?: number;
}
export type LicenseEvaluation =
  | { state: 'INVALID'; reason: InvalidReason }
  | { state: 'VALID' | 'GRACE' | 'EXPIRED'; payload: LicensePayload; memory: VerifierMemory };
export function evaluateLicense(input: EvaluateInput): LicenseEvaluation;
```

**Pravila, ovim redom (prvi pogodak pobeđuje):**

1. `envelope` nije objekat, `format !== 1`, ili nedostaje ili je pogrešnog tipa neko polje iz `LicensePayload` → `bad_format`. Nepoznata polja se ignorišu.
2. `findKey(keySet, key_id, new Date(payload.issued_at))` je `null` → `unknown_key` (neparsiv `issued_at` ovde takođe daje `unknown_key`, jer se ključ ne može vezati za trenutak).
3. Potpis ne prolazi → `bad_signature`.
4. `payload.installation_id !== installationId` → `wrong_installation`.
5. `payload.revision < memory.highestRevision` → `stale_revision`.
6. `valid_until` ili `grace_until` nije parsiv datum, ili je `grace_until < valid_until` → `bad_dates`.
7. `reference = max(issued_at, memory.maxIssuedAt, memory.lastServerTime)`; ako je `now < reference - tolerance` → `clock_rollback`.
8. Stanje: `subscription_status` `suspended` ili `cancelled` → `EXPIRED`; inače `now <= valid_until` → `VALID`; `now <= grace_until` → `GRACE`; inače `EXPIRED`.
9. Vraćena `memory`: `highestRevision = max(memory.highestRevision, revision)`, `maxIssuedAt = max(memory.maxIssuedAt, issued_at)`, `lastServerTime` nepromenjen (puni ga transport iz odgovora servera, faza 1).

- [ ] **Step 1: Write the failing tests** (helper `issue(overrides)` potpisuje `payload` iz Taska 2 sa ključem `sig-1` aktivnim od `2026-01-01T00:00:00Z`, `active_until: null`)

```ts
const at = (s: string) => new Date(s);
it('is VALID before valid_until and at exactly valid_until', () => {
  expect(evaluateLicense(input({ now: at('2026-11-09T08:00:00Z') })).state).toBe('VALID');
});
it('is GRACE after valid_until and at exactly grace_until', () => {
  expect(evaluateLicense(input({ now: at('2026-11-09T08:00:00.001Z') })).state).toBe('GRACE');
  expect(evaluateLicense(input({ now: at('2026-11-16T08:00:00Z') })).state).toBe('GRACE');
});
it('is EXPIRED one millisecond after grace_until', () => {
  expect(evaluateLicense(input({ now: at('2026-11-16T08:00:00.001Z') })).state).toBe('EXPIRED');
});
it.each(['suspended', 'cancelled'] as const)('treats %s as EXPIRED while dates are valid', (s) => {
  expect(evaluateLicense(input({ envelope: issue({ subscription_status: s }) })).state).toBe(
    'EXPIRED'
  );
});
it('keeps past_due VALID', () => {
  expect(
    evaluateLicense(input({ envelope: issue({ subscription_status: 'past_due' }) })).state
  ).toBe('VALID');
});
it.each([
  ['bad_format', { envelope: { ...issue(), format: 2 } }],
  ['bad_format', { envelope: 'not an object' }],
  ['unknown_key', { keySet: { keys: [] } }],
  ['unknown_key', { keySet: keyActive('2026-10-11T00:00:00Z', null) }], // not yet active at issued_at
  ['unknown_key', { keySet: keyActive('2026-01-01T00:00:00Z', '2026-10-09T00:00:00Z') }], // retired before issued_at
  ['bad_signature', { envelope: tamper(issue(), { modules: ['hotel.core', 'hotel.channels'] }) }],
  ['wrong_installation', { installationId: 'inst-2' }],
  [
    'stale_revision',
    { envelope: issue({ revision: 4 }), memory: { ...EMPTY_MEMORY, highestRevision: 5 } },
  ],
  ['bad_dates', { envelope: issue({ valid_until: 'sutra' }) }],
  ['bad_dates', { envelope: issue({ grace_until: '2026-11-01T00:00:00Z' }) }],
  ['clock_rollback', { now: at('2026-10-10T07:49:59Z') }], // 10 min + 1 s before issued_at
  [
    'clock_rollback',
    {
      memory: { ...EMPTY_MEMORY, lastServerTime: '2026-10-20T00:00:00Z' },
      now: at('2026-10-15T00:00:00Z'),
    },
  ],
])('returns INVALID/%s', (reason, overrides) => {
  expect(evaluateLicense(input(overrides))).toEqual({ state: 'INVALID', reason });
});
it('tolerates a clock up to 10 minutes behind issued_at', () => {
  expect(evaluateLicense(input({ now: at('2026-10-10T07:50:00Z') })).state).toBe('VALID');
});
it('accepts unknown payload fields and unknown module keys', () => {
  expect(
    evaluateLicense(
      input({
        envelope: issue({ modules: ['hotel.core', 'future.module'], extra_field: 1 } as never),
      })
    ).state
  ).toBe('VALID');
});
it('advances memory to the highest revision and issued_at seen', () => {
  const r = evaluateLicense(input({ envelope: issue({ revision: 7 }) }));
  expect(r.state !== 'INVALID' && r.memory).toEqual({
    highestRevision: 7,
    maxIssuedAt: '2026-10-10T08:00:00Z',
    lastServerTime: null,
  });
});
// keyset.test.ts
it('findKey honours active_from and active_until inclusively', () => {
  /* boundaries at exactly active_from and active_until return the entry; 1 ms outside returns null */
});
```

- [ ] **Step 2: Run tests to verify they fail**
      Run: `pnpm --filter @platform/licensing test evaluate keyset`
      Expected: FAIL (`evaluateLicense` not defined)

- [ ] **Step 3: Implement `findKey` in `src/keyset.ts` and `evaluateLicense` in `src/evaluate.ts`** po gornjim pravilima. Datumi se porede kao milisekunde (`Date.parse`); neparsiv datum je `NaN` i mora pasti na proveri, nikad tiho proći poređenje (`NaN <= x` je `false`, pa provere pišite tako da `NaN` vodi u grešku, ne u `VALID`).

- [ ] **Step 4: Run tests to verify they pass**
      Run: `pnpm --filter @platform/licensing test evaluate keyset`
      Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Evaluate licences into VALID, GRACE, EXPIRED or INVALID"
```

---

### Task 4: Potpisan skup ključeva i rotacija

**Files:**

- Modify: `packages/licensing/src/keyset.ts`, `packages/licensing/src/index.ts`
- Test: `packages/licensing/src/keyset.test.ts`

**Interfaces:**

- Consumes: `signPayload`, `verifyPayloadSignature` (Task 2); `KeySet`, `PublicKeyEntry`, `findKey` (Task 3).
- Produces:

```ts
export interface KeySetPayload {
  issued_at: string;
  keys: PublicKeyEntry[];
}
export interface SignedKeySet {
  format: 1;
  key_id: string;
  payload: KeySetPayload;
  signature: string;
}
export function signKeySet(payload: KeySetPayload, signer: Signer): SignedKeySet;
export type KeySetAcceptance =
  | { ok: true; keySet: KeySet }
  | { ok: false; reason: 'bad_format' | 'unknown_key' | 'bad_signature' };
export function acceptKeySet(signed: unknown, trusted: KeySet): KeySetAcceptance;
```

Pravilo (spec §6.4): novi skup se prihvata samo ako ga je potpisao ključ iz **trenutno poverenog** skupa, aktivan u trenutku `payload.issued_at`. Prihvaćen skup **zamenjuje** povereni (stari ključ ostaje samo ako je u novom skupu).

- [ ] **Step 1: Write the failing tests**

```ts
it('accepts a key set signed by a trusted key and returns the new keys', () => {
  const r = acceptKeySet(
    signKeySet({ issued_at: '2026-10-10T00:00:00Z', keys: [k1Entry, k2Entry] }, k1Signer),
    trusted([k1Entry])
  );
  expect(r).toEqual({ ok: true, keySet: { keys: [k1Entry, k2Entry] } });
});
it('rejects a key set signed by an untrusted key', () => {
  expect(acceptKeySet(signKeySet(payloadWith([k2Entry]), k2Signer), trusted([k1Entry]))).toEqual({
    ok: false,
    reason: 'unknown_key',
  });
});
it('rejects a key set whose keys were changed after signing', () => {
  const s = signKeySet(payloadWith([k1Entry]), k1Signer);
  const forged = { ...s, payload: { ...s.payload, keys: [k1Entry, attackerEntry] } };
  expect(acceptKeySet(forged, trusted([k1Entry]))).toEqual({ ok: false, reason: 'bad_signature' });
});
it('rejects a key set signed by a trusted key that was retired before issued_at', () => {
  /* reason 'unknown_key' */
});
it('rejects malformed input', () => {
  expect(acceptKeySet({ format: 1 }, trusted([k1Entry]))).toEqual({
    ok: false,
    reason: 'bad_format',
  });
});
```

- [ ] **Step 2: Run to verify fail** — Run: `pnpm --filter @platform/licensing test keyset` — Expected: FAIL (`acceptKeySet` not defined)
- [ ] **Step 3: Implement `signKeySet` and `acceptKeySet` in `src/keyset.ts`** (`signKeySet` = `signPayload`).
- [ ] **Step 4: Run to verify pass** — Run: `pnpm --filter @platform/licensing test keyset` — Expected: PASS
- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Accept rotated key sets only through the chain of trust"
```

---

### Task 5: Resolver po akciji sa sigurnim režimom

**Files:**

- Create: `packages/licensing/src/resolver.ts`
- Modify: `packages/licensing/src/index.ts`
- Test: `packages/licensing/src/resolver.test.ts`

**Interfaces:**

- Consumes: `LicenseEvaluation` (Task 3).
- Produces:

```ts
export interface AccessRequest {
  module: string;
  action: string;
}
export type AccessReason =
  | 'ok'
  | 'grace'
  | 'invalid_license'
  | 'module_not_licensed'
  | 'expired_hard_lock'
  | 'safe_mode_allowed'
  | 'safe_mode_blocked';
export interface AccessDecision {
  allowed: boolean;
  reason: AccessReason;
}
export function createAccessResolver(opts: {
  safeModeAllowed: ReadonlySet<string>;
}): (evaluation: LicenseEvaluation, request: AccessRequest) => AccessDecision;
```

**Pravila (prvi pogodak):** `INVALID` → `{false, invalid_license}`; modul nije u `payload.modules` → `{false, module_not_licensed}`; `VALID` → `{true, ok}`; `GRACE` → `{true, grace}`; `EXPIRED` + `hard_lock` → `{false, expired_hard_lock}`; `EXPIRED` + `safe_mode` + akcija u `safeModeAllowed` → `{true, safe_mode_allowed}`; inače `{false, safe_mode_blocked}`.

- [ ] **Step 1: Write the failing tests** — jedan `it` po redu tabele, plus:

```ts
it('denies an unlicensed module even in VALID', () => {
  expect(resolve(valid(['hotel.core']), { module: 'hotel.channels', action: 'sync' })).toEqual({
    allowed: false,
    reason: 'module_not_licensed',
  });
});
it('in safe mode allows only listed actions of licensed modules', () => {
  const r = createAccessResolver({ safeModeAllowed: new Set(['stay.check_out']) });
  expect(
    r(expiredSafe(['hotel.core']), { module: 'hotel.core', action: 'stay.check_out' })
  ).toEqual({ allowed: true, reason: 'safe_mode_allowed' });
  expect(r(expiredSafe(['hotel.core']), { module: 'hotel.core', action: 'stay.check_in' })).toEqual(
    { allowed: false, reason: 'safe_mode_blocked' }
  );
});
it('hard lock denies even actions listed as safe', () => {
  const r = createAccessResolver({ safeModeAllowed: new Set(['stay.check_out']) });
  expect(
    r(expiredHard(['hotel.core']), { module: 'hotel.core', action: 'stay.check_out' })
  ).toEqual({ allowed: false, reason: 'expired_hard_lock' });
});
```

- [ ] **Step 2: Run to verify fail** — Run: `pnpm --filter @platform/licensing test resolver` — Expected: FAIL
- [ ] **Step 3: Implement `createAccessResolver` in `src/resolver.ts`.**
- [ ] **Step 4: Run to verify pass** — Run: `pnpm --filter @platform/licensing test resolver` — Expected: PASS
- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "Decide access per action, with safe mode for expired licences"
```

---

### Task 6: Test vektori i specifikacija formata

**Files:**

- Create: `packages/licensing/scripts/generate-vectors.ts`, `packages/licensing/vectors/license-v1.json`, `packages/licensing/test/vectors.test.ts`, `packages/licensing/SPEC.md`
- Modify: `packages/licensing/package.json` (skripta `vectors: "tsx scripts/generate-vectors.ts"`, dev zavisnost `tsx`)

**Interfaces:**

- Consumes: `signLicense`, `evaluateLicense`, `EMPTY_MEMORY`, `KeySet` (Tasks 2–3).
- Produces: `export function buildVectors(): VectorFile` iz `scripts/generate-vectors.ts`, gde je

```ts
interface VectorFile {
  format: 1;
  warning: string;
  trusted_keys: KeySet;
  cases: Array<{
    name: string;
    envelope: unknown;
    input: { installation_id: string; memory: VerifierMemory; now: string };
    expect: { state: LicenseState; reason?: InvalidReason };
  }>;
}
```

Ključ za vektore je deterministički i **samo za testove**: PKCS#8 DER = heks prefiks `302e020100300506032b657004220420` + 32-bajtno seme `000102…1f`, pa PEM. `warning` polje glasi: `"TEST KEY ONLY. Never trust key_id 'test-vector-key' in production."` Ed25519 je deterministički, pa isto seme daje iste potpise pri svakom generisanju.

Slučajevi (tačno ovi nazivi): `valid`, `boundary_valid_until` (VALID), `grace`, `boundary_grace_until` (GRACE), `expired_hard_lock`, `expired_safe_mode`, `suspended_is_expired`, `unknown_fields_and_modules` (VALID), `diacritics_in_claims` (VALID; `claims.naziv = "Ćevapdžinica Đurđa — Šabac"`), `bad_format_version`, `unknown_key`, `key_not_yet_active`, `bad_signature`, `wrong_installation`, `stale_revision`, `bad_dates`, `clock_rollback`, `future_issued_at` (`clock_rollback`).

- [ ] **Step 1: Write the failing test**

```ts
const file = JSON.parse(
  readFileSync(new URL('../vectors/license-v1.json', import.meta.url), 'utf8')
);
it('committed vectors match a fresh generation', () => {
  expect(buildVectors()).toEqual(file);
});
it.each(file.cases)('$name', (c) => {
  const r = evaluateLicense({
    envelope: c.envelope,
    installationId: c.input.installation_id,
    keySet: file.trusted_keys,
    memory: c.input.memory,
    now: new Date(c.input.now),
  });
  expect(r.state).toBe(c.expect.state);
  if (c.expect.reason) expect(r).toMatchObject({ reason: c.expect.reason });
});
it('covers every InvalidReason at least once', () => {
  const reasons = new Set(file.cases.map((c) => c.expect.reason).filter(Boolean));
  expect([...reasons].sort()).toEqual([
    'bad_dates',
    'bad_format',
    'bad_signature',
    'clock_rollback',
    'stale_revision',
    'unknown_key',
    'wrong_installation',
  ]);
});
```

- [ ] **Step 2: Run to verify fail** — Run: `pnpm --filter @platform/licensing test vectors` — Expected: FAIL (fajl ne postoji)
- [ ] **Step 3: Implement `buildVectors()`** i `main` koji ga upisuje u `vectors/license-v1.json` (2 razmaka, završni novi red); pokrenite `pnpm --filter @platform/licensing vectors`.
- [ ] **Step 4: Run to verify pass** — Run: `pnpm --filter @platform/licensing test` — Expected: PASS (svi testovi paketa)
- [ ] **Step 5: Write `SPEC.md`** za implementatore u drugim jezicima: omotnica i polja (tabela iz spec-a §4.2), JCS pravila iz Taska 1, Ed25519 i base64url, format javnog ključa, pravila evaluacije 1–9 iz Taska 3 tačno tim redom, pravila resolvera iz Taska 5, rotacija iz Taska 4, i uputstvo: „implementacija je usklađena kad prolazi svaki slučaj iz `vectors/license-v1.json`".
- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "Add deterministic licence test vectors and the format spec"
```

---

### Task 7: `@platform/money`

**Files:**

- Create: `packages/money/package.json`, `packages/money/tsconfig.json`, `packages/money/tsup.config.ts`, `packages/money/src/types.ts`
- Create (kopija iz `D:\Claude\Ugostiteljski POS\repo\packages\money\src\`): `currency.ts`, `money.ts`, `formatter.ts`, `index.ts` i njihovi `*.test.ts`

**Interfaces:**

- Produces: isti javni API kao `@pos/money` (svi izvozi iz njegovog `src/index.ts`, uključujući tipove `Money` i `CurrencyCode`).

- [ ] **Step 1: Kopirajte izvor i testove** iz `@pos/money` bez izmena logike. U `src/types.ts` prenesite doslovno definicije `CurrencyCode` i `Money` iz `D:\Claude\Ugostiteljski POS\repo\packages\contracts\src\money.ts` (i samo ono od čega one zavise). Svaki `from '@pos/contracts'` zamenite sa `from './types.js'`. Paket: `@platform/money`, `0.1.0`, isti `exports`/`tsup` kao `@platform/licensing`, bez runtime zavisnosti.
- [ ] **Step 2: Run tests** — Run: `pnpm --filter @platform/money test` — Expected: PASS, isti broj testova kao `npx vitest run` u `packages/money` POS repoa (zabeležite oba broja u commit poruci).
- [ ] **Step 3: Typecheck i build oba paketa** — Run: `pnpm -r typecheck && pnpm -r build` — Expected: bez grešaka; `dist/index.js`, `dist/index.cjs`, `dist/index.d.ts` postoje u oba paketa.
- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "Port the money package from the POS as @platform/money"
```

---

### Task 8: Verdaccio i objava (lokalno)

**Files:**

- Create: `infra/verdaccio/docker-compose.yml`, `infra/verdaccio/config.yaml`, `infra/verdaccio/README.md`, `.npmrc.example`

**Interfaces:**

- Produces: registar na `http://localhost:4873`, oba paketa objavljena u verziji `0.1.0`.

- [ ] **Step 1: Write compose i config.** Image `verdaccio/verdaccio` sa tačnim tagom: najnoviji `6.x` koji `docker pull` razreši; zabeležite ga u compose fajl. Port `4873:4873`, volumeni za `storage` i `conf`. `config.yaml`: `@platform/*` → `access: $authenticated`, `publish: $authenticated`, **bez** `proxy` (da niko ne može podmetnuti paket sa javnog npm-a pod istim imenom); `'**'` → `proxy: npmjs`; `auth.htpasswd.max_users: 1` posle kreiranja prvog naloga. `.npmrc.example`: `@platform:registry=http://localhost:4873/`.
- [ ] **Step 2: Pokrenite registar** — Run: `docker compose -f infra/verdaccio/docker-compose.yml up -d && curl -s -o /dev/null -w "%{http_code}" http://localhost:4873/-/ping` — Expected: `200`. (Ako `docker info` padne, Docker Desktop treba ručno pokrenuti iz Start menija — vidi CLAUDE.md POS repoa.)
- [ ] **Step 3: Nalog i objava.** Napravite test nalog za lokalni registar (`npm adduser --registry http://localhost:4873`; kredencijale upišite u `infra/verdaccio/README.md` kao lokalne test vrednosti), zatim `pnpm -r publish --registry http://localhost:4873 --no-git-checks`. Expected: oba paketa `+ @platform/…@0.1.0`.
- [ ] **Step 4: Proverite potrošnju iz praznog projekta** (u scratch folderu van repoa, sa `.npmrc` iz primera):
      Run: `npm init -y && npm i @platform/licensing @platform/money && node -e "const l=require('@platform/licensing');console.log(typeof l.evaluateLicense)" && node --input-type=module -e "import {evaluateLicense} from '@platform/licensing';console.log(typeof evaluateLicense)"`
      Expected: `function` dvaput (CJS i ESM rade).
- [ ] **Step 5: README** u `infra/verdaccio/` sa koracima iz Steps 2–4 i rezervnom kopijom `storage` volumena.
- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "Run a private Verdaccio registry for platform packages"
```

---

### Task 9: Verdaccio na Synology-ju (zajedno sa korisnikom)

**Files:**

- Modify: `infra/verdaccio/README.md` (sekcija „Synology")

Pristup NAS-u ima samo korisnik; agent ne unosi lozinke niti pravi naloge na mašini koja nije localhost.

- [ ] **Step 1: Dokumentujte i dajte korisniku korake:** kopiranje `infra/verdaccio/` na NAS (npr. `/volume1/docker/verdaccio`), pokretanje kroz Container Manager → Project → „Create" iz `docker-compose.yml`, otvaranje porta 4873 samo u LAN-u (bez prosleđivanja na ruteru), kreiranje naloga (`npm adduser --registry http://<NAS-IP>:4873`), uključivanje Hyper Backup-a za folder `storage`.
- [ ] **Step 2: Korisnik objavljuje** sa svoje mašine: `pnpm -r publish --registry http://<NAS-IP>:4873 --no-git-checks`.
- [ ] **Step 3: Verify** — Run (agent, posle korisnikove potvrde): `curl -s http://<NAS-IP>:4873/@platform%2flicensing | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>console.log(JSON.parse(d)['dist-tags'].latest))"` — Expected: `0.1.0`.
- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "Document running the registry on the Synology NAS"
```
