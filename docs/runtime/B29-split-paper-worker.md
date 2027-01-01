# Staged split PAPER worker coordinator
This module is not wired into the existing worker entrypoint or deployment.
The injected directory, runtime, notice and scheduler ports require real-role adapters
and protected host verification. Legacy broad operator roles cannot be aliased.
No TESTNET key/store is loaded. The immutable configuration descriptor indicates
configured capabilities, not health or physical ownership.
Primary-member, tenant and PAPER-account scope is checked for dispatch; profile grants
are applied for research reads. Enabled scanners use independent dedicated shared
poll/spot admission ports. Shared cooldown is recorded for already admitted work
on withdrawal, while new admissions fail closed. PAPER and LAB scan independently;
market/research production waits for the verified kernel first-scan and owner receipt.
Strategy scheduler starts once; withdrawal closes/drains, with no fallback/provider
retry. Injected verify/receipt contracts are not themselves protected attestations.
No production role, host custody, protection, real orders or activation claim.
