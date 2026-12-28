## [0.8.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.7.1...v0.8.0) (2026-12-28)

### Features

* **workspace:** Start worktrees at a pinned commit ([300bec3](https://github.com/gjtorikian/pi-workgraph/commit/300bec393299092b804055cd2177a588a7e4883e))
* **usage:** Report model calls for each worker ([05d24a7](https://github.com/gjtorikian/pi-workgraph/commit/05d24a7514fbf9d1f2d91aaf832e6255d117e873))

### Bug Fixes

* **guards:** Exclude inherited merge changes ([b7e8dc2](https://github.com/gjtorikian/pi-workgraph/commit/b7e8dc2ca1e7984f12312de8302b500ff80ae3b3))
* **workspace:** Stop retrying checkout conflicts ([22b06ed](https://github.com/gjtorikian/pi-workgraph/commit/22b06edc399efc9cbb0449b9e1fb6fb4c94aafc0))


## [0.7.1](https://github.com/gjtorikian/pi-workgraph/compare/v0.7.0...v0.7.1) (2026-12-16)

### Bug Fixes

* **leases:** Protect a retry from stale cleanup ([ef0fec8](https://github.com/gjtorikian/pi-workgraph/commit/ef0fec8e017f0ad4487cb9ba95ba557f91fa3ea2))
* **guards:** Keep leases alive during cleanup ([140456b](https://github.com/gjtorikian/pi-workgraph/commit/140456ba5ff1b296f378b0a133960c23b143cb83))
* **tiers:** Prefer the newest model version ([3d905f1](https://github.com/gjtorikian/pi-workgraph/commit/3d905f1d2d76f79f85c38b8ee9d960da4d784849))


## [0.7.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.6.0...v0.7.0) (2026-12-15)

### Features

* **workers:** Extend implementation timeouts ([8fc272d](https://github.com/gjtorikian/pi-workgraph/commit/8fc272ddd866dfac53f193c4163ec89f5c2aaf2a))
* **workspace:** Reopen retained workflow branches ([2be12f5](https://github.com/gjtorikian/pi-workgraph/commit/2be12f50761aff8f302ebf5c63d092308013a258))
* Report usage for completed child runs ([337c390](https://github.com/gjtorikian/pi-workgraph/commit/337c390be1b42f32a6236be7a07565a76fc407a2))

### Bug Fixes

* **plan:** Preserve approved steps through dispatch ([a99add7](https://github.com/gjtorikian/pi-workgraph/commit/a99add761ca02cd57e7b6ee284165f418e168e6d))
* **delivery:** Leave explicit pushes to the host ([cebe199](https://github.com/gjtorikian/pi-workgraph/commit/cebe199f7225fa2789470fe842bea4bee6506585))
* **workspace:** Keep decisions on the same checkout ([acfb66c](https://github.com/gjtorikian/pi-workgraph/commit/acfb66c59cb19eae032f6e3fdd615a58adb8441c))
* **check:** Retry failed baselines after resume ([050caeb](https://github.com/gjtorikian/pi-workgraph/commit/050caeb4be640c63221cc7cdf21dc5b212155835))

### Documentation

* Link the cross-repository development guide ([7e5a224](https://github.com/gjtorikian/pi-workgraph/commit/7e5a2243aeeb7637c8e4cdfe6602ea092cf0d1fd))


## [0.6.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.5.0...v0.6.0) (2026-12-15)

### Features

* Reserve delivery for the operator ([c08d6d3](https://github.com/gjtorikian/pi-workgraph/commit/c08d6d334ec601025f1298c7b05a8cab4b212087))


## [0.5.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.4.0...v0.5.0) (2026-12-14)

### Features

* Expose plan review and child activity ([bfde518](https://github.com/gjtorikian/pi-workgraph/commit/bfde5181349bdfcd2a258460fda6ccbe842270ae))

### Bug Fixes

* **workspace:** Move run checkouts out of .git ([37b2cb3](https://github.com/gjtorikian/pi-workgraph/commit/37b2cb39178c3c3203d7f3dd481cfee97d74b45b))
* **subagents:** Read interview request questions ([c306003](https://github.com/gjtorikian/pi-workgraph/commit/c30600309856c04499494d92286d68c304bd4b3c))
* **check:** Use the base result for unchanged work ([de57c26](https://github.com/gjtorikian/pi-workgraph/commit/de57c263116a9a11e17d0962f73307bcc3e7cb94))

### Documentation

* Preserve the workflow diagram and proof-of-success design ([268cb6b](https://github.com/gjtorikian/pi-workgraph/commit/268cb6bbe9c10d879dc154306755fc77d35be397))

### Miscellaneous Chores

* Do not sign the commits of test repositories ([046e9fb](https://github.com/gjtorikian/pi-workgraph/commit/046e9fbe748b3279d67aeaec8e77cf7768593c20))


## [0.4.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.3.1...v0.4.0) (2026-12-03)

### ⚠ BREAKING CHANGES

* The value of `workgraph_phase` is now `reviewing`. An earlier version does not know this value. Do not use an earlier version with a store that this version writes.
* Require proof of success before work closes (#11)
* beads (`bd`) is no longer used or required and existing bd graphs are not migrated. The Lease Convention bumps to version 2: key names and invariants are unchanged, but the state lives in `.workgraph/workgraph.db` (or the central store) instead of bd issue metadata. The in-session executor now offers the planner role, and planned work waits for human plan approval by default (`planApproval: "auto"` restores the previous straight-through flow).

### Features

* Rename the judging phase to reviewing ([d7596c9](https://github.com/gjtorikian/pi-workgraph/commit/d7596c9eead7bd199f4bff2f05267d9eb955107f))
* **check:** Accept the check from WORKGRAPH_CHECK ([#13](https://github.com/gjtorikian/pi-workgraph/pull/13))
* **settings:** Read a dedicated workgraph.json ([#12](https://github.com/gjtorikian/pi-workgraph/pull/12))
* Require proof of success before work closes ([#11](https://github.com/gjtorikian/pi-workgraph/pull/11))
* **plan:** Offer plan critiques through the pi-subagents bridge ([#10](https://github.com/gjtorikian/pi-workgraph/pull/10))
* **plan:** Critique high-risk plans before the human gate ([#10](https://github.com/gjtorikian/pi-workgraph/pull/10))
* **plan:** Add plan critique vocabulary, setting, and record ([#10](https://github.com/gjtorikian/pi-workgraph/pull/10))
* **tools:** answer a parked decision request and resume the issue ([134a0cb](https://github.com/gjtorikian/pi-workgraph/commit/134a0cb816afda317ba41a0ea63916320caf5925))
* Drop beads for a built-in store; add plan gate and tiers ([7a51458](https://github.com/gjtorikian/pi-workgraph/commit/7a514585f1effe6066715f580d69a8655a97175e))
* **workflow:** Support human run supervision ([48bfbaf](https://github.com/gjtorikian/pi-workgraph/commit/48bfbaf924058474e45ab1447d2b503ed5ae0a16))
* Add caller-defined finalization stage ([d9bb5c0](https://github.com/gjtorikian/pi-workgraph/commit/d9bb5c07921904d618f7ad9f8863c20c6404b767))
* **policy:** Require only model independence by default ([955d015](https://github.com/gjtorikian/pi-workgraph/commit/955d0150597957aa6b0ad5f680c3f3c15b488e41))

### Bug Fixes

* **plan:** Keep critique gaps on one line in the plan review ([#10](https://github.com/gjtorikian/pi-workgraph/pull/10))
* **workflow:** Pause for human decisions ([1a72a67](https://github.com/gjtorikian/pi-workgraph/commit/1a72a6742a4c0055daf8a3fc45d97ba3cd399dd8))
* **workspace:** Allow worktrees from dirty sources ([1e2f3cd](https://github.com/gjtorikian/pi-workgraph/commit/1e2f3cd2b88e4eee35d9a716de3a79a7e1855477))
* **workflow:** Recover from failed worker steps ([64a8de0](https://github.com/gjtorikian/pi-workgraph/commit/64a8de0d15c693d6d4cc2e5aa812eeda17067512))
* **subagents:** Wait for the child and honor its exit status ([8b9d97d](https://github.com/gjtorikian/pi-workgraph/commit/8b9d97d3d1ece11528b20b18f63815a4fd4e6a51))

### Miscellaneous Chores

* Point the lockfile at the public npm registry ([2ca091b](https://github.com/gjtorikian/pi-workgraph/commit/2ca091b5ed8f8f11d42bef1d35ad8e9208f9cb4e))
* Upgrade Pi to 1.8 and own StringEnum ([f071a63](https://github.com/gjtorikian/pi-workgraph/commit/f071a63e7b4ce38af575b622df9239ec09b349c9))
* Remove the git push guard ([#10](https://github.com/gjtorikian/pi-workgraph/pull/10))


## [0.3.1](https://github.com/gjtorikian/pi-workgraph/compare/v0.3.0...v0.3.1) (2026-09-02)

### Bug Fixes

* **subagents:** Probe pi's package store for the upstream version ([e942914](https://github.com/gjtorikian/pi-workgraph/commit/e9429140f77afb5a203115d23ad990612c0f68b8))


## [0.3.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.2.1...v0.3.0) (2026-09-02)

### Features

* Add lease-convention git push guard ([5786cb1](https://github.com/gjtorikian/pi-workgraph/commit/5786cb1c95dadf27dc9eb5e35c2c64d47039ef0f))
* **subagents:** Bridge any installed version by default ([ea28d4f](https://github.com/gjtorikian/pi-workgraph/commit/ea28d4f1e0e5376fc17819fc1e9c607ffd325754))


## [0.2.1](https://github.com/gjtorikian/pi-workgraph/compare/v0.2.0...v0.2.1) (2026-09-02)

### Bug Fixes

* **coordinator:** reset phase before lease release ([7bab621](https://github.com/gjtorikian/pi-workgraph/commit/7bab6212b04dc0816ca000487a501aff81555846))
* **in-session:** wake via followUp — nextTurn never triggers a turn in promptless RPC sessions ([7e3dde9](https://github.com/gjtorikian/pi-workgraph/commit/7e3dde9ea8d9107f7397943583f3f81e488cf1ba))


## [0.2.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.1.0...v0.2.0) (2026-08-18)

### Features

* **subagents:** Route profiles by workflow class ([a64778d](https://github.com/gjtorikian/pi-workgraph/commit/a64778d73d7e9a9529b64b3efe73eb7fe0a14f50))
* Add per-issue workflow classes ([dd8e246](https://github.com/gjtorikian/pi-workgraph/commit/dd8e246f27f468a04970b6b9e71d9eac4aee7cc8))

### Bug Fixes

* **policy:** Require independence on every axis ([21f3514](https://github.com/gjtorikian/pi-workgraph/commit/21f3514174661d3718790abb06a4b0d56bc0ef94))

### Miscellaneous Chores

* release on push instead of pull_request_target ([0a0a182](https://github.com/gjtorikian/pi-workgraph/commit/0a0a182f40090c83122b7a3ac1021b6f096cae19))


## [0.1.0](https://github.com/gjtorikian/pi-workgraph/compare/v0.0.1...v0.1.0) (2026-08-12)

### Features

* Add a planner tier ahead of implementation ([#1](https://github.com/gjtorikian/pi-workgraph/pull/1))

### Bug Fixes

* Drop null-valued headers before compaction ([#1](https://github.com/gjtorikian/pi-workgraph/pull/1))

### Miscellaneous Chores

* add release and publish workflow ([14b8cb9](https://github.com/gjtorikian/pi-workgraph/commit/14b8cb918b9246f36265ba8ca94e76c526018fe5))
* Gate shutdown assertion on the durable write ([#1](https://github.com/gjtorikian/pi-workgraph/pull/1))

