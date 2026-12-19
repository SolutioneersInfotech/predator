# Repair a Windows checkout with contract digest mismatches

The canonical contract files are stored and checked out with LF line endings. Runtime Futures validation hashes the raw bytes of `contracts/futures-v1/openapi.json`; the v1 generator hashes the raw bytes of its OpenAPI and schema files. A checkout made before `.gitattributes` was added may still contain CRLF files.

## Safe repair

1. Stop the local Predator process. Do not delete the checkout, `.env`, database directory, Docker volumes, or any other local state.
2. Save any intended source changes separately. Keep `.env` and other local environment files untouched.
3. Fetch the branch containing the `.gitattributes` fix and update the existing working tree. For only the digest-sensitive artifacts, restore their tracked bytes with Git:

   ```powershell
   git fetch origin
   git switch <fix-branch>
   git restore --source=HEAD --worktree -- contracts/v1 contracts/futures-v1
   ```

   If those contract paths contain local edits, inspect and preserve them before restoring. The command touches only tracked files under the two contract directories.
4. Confirm attributes and checkout line endings:

   ```powershell
   git check-attr text eol -- contracts/v1/D03-openapi.yaml contracts/v1/D03-contracts-v1.schema.json contracts/futures-v1/openapi.json
   git ls-files --eol contracts
   ```

   `eol` should be `lf` and each listed contract file should report `w/lf`.
5. Reinstall dependencies from the lockfile if needed, then run `npm run build`, `npm test`, `node scripts/check-generation.mjs`, and `node scripts/check-futures-generation.mjs`.

This procedure does not change digest pins, regenerate expected hashes, overwrite environment files, or touch database volumes. If validation still fails, retain the error and inspect the exact tracked-file diff and byte endings before taking further action.
