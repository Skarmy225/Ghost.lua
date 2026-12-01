# AI support specification implementation — 2026-12-01

Status: **CODE PATCHED - NOT VERIFIED in the deployed service**. Local implementation is tested; the running Northflank service is unchanged.

## Acceptance map

| Spec area | Implementation | Evidence / remaining boundary |
| --- | --- | --- |
| A: owner-bound tools | `account.js`, `tools.js`, ticket HWID handler | Identity mismatch/extra parameters rejected; masks, plan gating, expiry links and confirmation tested with mocks |
| B: knowledge | `knowledge.js`, `knowledge.config.json`, admin reload | BM25, notes priority, non-executing status parser; actual public crawl loaded 21 passages from four pages, zero source failures; status retrieval succeeded |
| C: uploads | `attachments.js`, `support-storage.js` | Four/8 MiB/signature/CDN/log rules; private-storage and expiry mocked; real Tesseract read a generated image; live storage not configured |
| D: guard | `guard.js` | Spec's text red-team cases, OCR injection text, secret patterns and link spoofing tests pass; native image pixels are not regex scanned |
| E: model flow | `ai.js`, `support-prompt.txt` | Real local HTTP fake-provider roundtrip, four-call budget, secret isolation, output rejection and cancellation tested |
| F: quotas | `settings.js`, ticket creation, SQL usage RPC | Thirty/customer/day across tickets persists in encrypted state; three simultaneous tickets and fourth rejection tested; database atomic RPC mocked |
| G: audit | `support-storage.js`, SQL migration | Recursive redaction and empty-success responses tested; audit requires backend credential/migration |
| H: config/docs | README, SECURITY, env example, source/download config | Operator setup, all vars, current APIs, constraints and remaining activation inputs documented |
| I: tests | Existing security regressions plus six new focused test files | 90 tests passed; all source/test/tool syntax checks passed; no real customer mutation |

## Deliberate compatibility decisions

- Preserve the flattened working Lithium checkout, Node 24, current application, owner and existing test restrictions. The spec assumes an older nested folder/Node22 setup.
- `support-bot` was branched from the current Lithium release. A fetched `origin/main` is the old Ghost application and contains no website/Supabase tree. It was inspected, not merged: that merge would reintroduce unrelated Ghost systems. Main was not modified.
- Keep two slash commands. The reload action lives under `/admin → Functions → Ticket support → Knowledge / integrations`, with the same owner authorization as the existing management GUI.
- Staff messages continue to hand off rather than keep AI running alongside staff. The model pipeline can wrap explicit staff notes but does not ingest private staff discussion automatically.
- Keep Request staff, the requested help-panel design, original-panel close confirmation and transcript controls. Add only the privacy reminder and required settings/integration controls.
- Hard limits are 20 attempts per ticket and four-second minimum spacing even if an old saved setting is higher/lower. Existing global budget, encrypted keys and destination choices are preserved.
- Use fixed-project service credentials separately from the legacy scoped-reader setting. No service-role key can be entered in Discord or redirected through Bot website settings.
- Keep actual Discord source links in the search index, but replace them with a source label in model context because the requested output allowlist excludes Discord channel URLs/other IDs.
- Empty download/source-channel allowlists remain empty until their real approved values are supplied. No guessed installer path, digest or channel ID is activated.

## Needed before activation

1. Review and approve applying `supabase/migrations/202612010001_support_ai_security.sql` to the exact Lithium project, then verify the existing identity/reset RPCs and grants.
2. Privately provision its `SUPABASE_SERVICE_ROLE_KEY` in Northflank. The saved support bootstrap contains no Supabase credential. Do not send secrets in chat.
3. Confirm public FAQ/rules/announcement channel IDs for `knowledge.config.json`. Local Discord read-only lookup failed with network error 40333; no server changes were made.
4. Supply approved installer bucket/object path, actual SHA-256 and allowed plans for `downloads.json`. External approved Microsoft items may use `plans:["*"]` without an account lookup.
5. Build/test Docker where available and approve a controlled deployment with a fresh encrypted-state snapshot. No Docker executable is available in this workspace. Test new buttons, DB integration, upload retention and memory use in test channels after deployment.

No Supabase migration/data mutation, Northflank deployment/configuration change, production panel post, real reset or real download link generation occurred during this implementation. Hosting cost is unchanged by this code-only work; storage/AI usage and any future hosting change must be reviewed before activation.

Selective delegation followed the workspace adaptive-routing instruction: one helper owned guard/attachments, another owned data tools/migrations; the parent owned model/ticket/admin integration, reviewed boundaries, and reran the combined tests. No Roblox sources or BloxStrike vault records were changed for this unrelated Discord task.
