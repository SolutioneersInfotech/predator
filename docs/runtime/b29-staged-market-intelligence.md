# B29 staged market intelligence read-only route

The staged API can construct the existing Market Intelligence router with the
same fixed Delta TESTNET public REST adapter, exact instrument/policy checks,
bounded memory-cache quotas and publisher attribution. No additional database
role is needed; the existing dedicated current session authority checks the
exact member, tenant and revision after provider I/O, and the staged final
session fence runs before computing publication/expiry. No database transaction
is held while waiting for provider I/O. No private stream, assistant, new
source acquisition or paid operation is added.

The actual protected split config still does not admit Market Intelligence/news
rights or provider fields. Actual explicit member grants were absent in the
read-only host check; tenant entitlements and provider/news usage settings
were not verified. Missing policy returns its existing authorization denial
before any provider request. A present Gemini key is not rights or approval
to spend. Synthetic fixture-only policy and fake publisher key test qualified
data and revocation; they are never admitted through the real protected profile.

Real parity remains blocked until review of the exact authorized tenant/member
policy (TA_INTELLIGENCE_ENTITLEMENTS / TA_INTELLIGENCE_GRANTS), source/derived
display and retention rights, AI processor scope, publisher attribution,
TA_NEWS_* provider/model/expiry/display settings, TA_INTELLIGENCE_AI_PER_HOUR
budget and separate API-only secret custody. Review and explicitly bind the
minimal necessary protected config fields and comparison/rollback proof before
enabling; do not copy arbitrary environment values, keys or unapproved rights.
No production configuration, key, role, data grant or provider call is changed.
