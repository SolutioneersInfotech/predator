# Repair a Windows checkout with contract digest mismatches

The canonical contract files are stored and checked out with LF line endings. Runtime Futures validation hashes the raw bytes of `contracts/futures-v1/openapi.json`; the v1 generator hashes the raw bytes of its OpenAPI and schema files. A checkout made before `.gitattributes` was added may still contain CRLF files.

## Safe repair

1. Stop the local Predator process. Do not delete the checkout, `.env`, database directory, Docker volumes, or any other local state.
2. Save any intended source changes separately. Keep `.env` and other local environment files untouched.
3. Fetch the branch containing the `.gitattributes` fix and update the existing working tree. Check for edits in the contract trees first and save any that need to be kept. Then remove and restore only those tracked files so Git actually rematerializes them using the new attributes:

   ```powershell
   git fetch origin
   git switch <fix-branch>
   git diff -- contracts/v1 contracts/futures-v1
   # Preserve any needed changes before continuing.
   git ls-files contracts/v1 contracts/futures-v1 | ForEach-Object { Remove-Item -LiteralPath $_ }
   git restore --source=HEAD --worktree -- contracts/v1 contracts/futures-v1
   ```

   Do not continue until any intended edits are preserved. The removal command enumerates only tracked files in the two contract directories; untracked files, `.env`, and other local state are not targets. The subsequent restore recreates those files with the pinned LF endings.
4. Confirm attributes and checkout line endings:

   ```powershell
   git check-attr text eol -- contracts/v1/D03-openapi.yaml contracts/v1/D03-contracts-v1.schema.json contracts/futures-v1/openapi.json
   git ls-files --eol contracts
   ```

   `eol` should be `lf` and each listed contract file should report `w/lf`.
5. Reinstall dependencies from the lockfile if needed, then run `npm run build`, `npm test`, `node scripts/check-generation.mjs`, and `node scripts/check-futures-generation.mjs`.

This procedure does not change digest pins, regenerate expected hashes, overwrite environment files, or touch database volumes. If validation still fails, retain the error and inspect the exact tracked-file diff and byte endings before taking further action.
