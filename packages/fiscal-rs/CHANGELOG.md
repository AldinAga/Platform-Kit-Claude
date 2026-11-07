# Changelog

## Unreleased

- Package scaffold: the PFR wire types, the compliance constants, `PfrEndpoint`, `FiscalProvider`
  and `FiscalProviderError` with a brand that survives duplicated copies of the class
  (`isFiscalProviderError`).
- `vectors/pfr-v1.json`: the behaviour recorded from the POS code before extraction, shipped so
  adopters can compare against the published copy.
