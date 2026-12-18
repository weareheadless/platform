# W3 cross-strand regression logs — page owner

Date: 2026-12-18. Local only, uncommitted; no stack restart. These logs are gathered run output
(`:4348` preview proxy → `:4349` Astro dev → `:4390` content-v2 projection).

| Command | Result | Log |
| --- | --- | --- |
| `node scripts/verify-atlas-w3-enquiry.mjs` | **109/109** (19 local sink requests, 0 external) | [enquiry/run.log](../enquiry/run.log) |
| `node scripts/verify-atlas-w3-http.mjs http://127.0.0.1:4348 docs/evidence/atlas-website-readiness/w3` | **164/164** | [verify-atlas-w3-http-164.log](verify-atlas-w3-http-164.log) |
| `node scripts/verify-atlas-w2-ssr.mjs http://127.0.0.1:4348` | **61/61** | [verify-atlas-w2-ssr-61.log](verify-atlas-w2-ssr-61.log) |
| `node scripts/verify-atlas-w2-journey.mjs http://127.0.0.1:4348 --report docs/evidence/atlas-website-readiness/w2/journey-report.json` | **78/78** (software Chromium) | [verify-atlas-w2-journey-78.log](verify-atlas-w2-journey-78.log) |
| `node scripts/test-atlas-world-v4-opening.mjs` | **189 assertions** | [test-atlas-world-v4-opening-185.log](test-atlas-world-v4-opening-185.log) |
| `node scripts/test-atlas-world-v4-recovery.mjs` | **62 assertions** | [test-atlas-world-v4-recovery-62.log](test-atlas-world-v4-recovery-62.log) |
| `node scripts/test-atlas-w3-locales.mjs` | **55 assertions** | [test-atlas-w3-locales-55.log](test-atlas-w3-locales-55.log) |

Page-owner live browser proofs: opening **74/74** ([../opening/PAGE_OWNER_PROOF.md](../opening/PAGE_OWNER_PROOF.md)),
responsive **406/406** ([../responsive/README.md](../responsive/README.md)), history **40/40**
([../history/README.md](../history/README.md)), recovery **27/27** ([../recovery/PAGE_OWNER_PROOF.md](../recovery/PAGE_OWNER_PROOF.md)).
Locale kit sync from platform `4ce634c`: [../locales/KIT_SYNC.md](../locales/KIT_SYNC.md).
