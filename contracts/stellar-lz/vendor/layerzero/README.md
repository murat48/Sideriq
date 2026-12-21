# Vendored LayerZero Stellar libraries (third-party, MIT)

Source: https://github.com/LayerZero-Labs/monorepo-external (commit in
`UPSTREAM_COMMIT`). Copied unmodified except:

* `src/tests` directories removed;
* `[dev-dependencies]` and `[profile.*]` sections removed from manifests;
* `path = "dependencies/..."` rewritten to sibling paths, and
  `endpoint-v2`'s workspace-inherited fields made explicit.

These are **not** SIDERIQ hackathon work. See docs/HACKATHON_CONTRIBUTIONS.md.

| Directory | Upstream path |
|---|---|
| common-utils-stellar-contracts | contracts/common/utils/stellar/common-utils |
| common-utils-macros-stellar-contracts | contracts/common/utils/stellar/common-utils-macros |
| oapp-stellar-contracts | apps/project-types/oapp-app/contracts/stellar/contracts |
| oapp-macros-stellar-contracts | apps/project-types/oapp-app/contracts/stellar/macros |
| protocol-stellar-v2/endpoint-v2 | apps/project-types/protocol-app/contracts/stellar/contracts/endpoint-v2 |
| oft-core-stellar-contracts | apps/oft-app/contracts/stellar/oft-core |
| oft-stellar-contracts | apps/oft-app/contracts/stellar/oft |
