# Security Specification & Dirty Dozen Invariants

## Core Invariants
1. User profiles (`/users/{userId}`) contain PII (`email`) and are strictly readable and writable only by the verified owner (`request.auth.uid == userId && email_verified == true`) or Admin.
2. Saved Garage entries (`/users/{userId}/garage/{motorcycleId}`) enforce owner UID parity (`ownerId == request.auth.uid`), valid path IDs, strict key allowlists (`hasAll`/`hasOnly`), status enum enforcement, and server `request.time` timestamps.
3. Launch discoveries (`/launchDiscoveries/{discoveryId}`) expose only `'applied'` launches publicly; `'pending'`/`'rejected'` drafts and all mutations are restricted strictly to Admin (`vaibhavspofficial@gmail.com` with `email_verified == true`).
4. Agent execution logs (`/agentRuns/{runId}`) and Benchmark mutations (`/benchmarkRuns/{runId}`) are strictly Admin-only writes; terminal `'applied'`/`'rejected'` statuses on discoveries cannot be arbitrarily overwritten by non-admins.
5. `allow list` blocks never call `get()` or `exists()` and enforce query-level bounds directly via `resource.data` or verified admin email token.

## Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read of `/users/u1`
2. Authenticated non-owner read of `/users/u2` (PII isolation)
3. Spoofed `email_verified: false` write to `/users/u1`
4. Shadow update adding `isAdmin: true` ghost key to `/users/u1`
5. Client-forged timestamp (`createdAt` != `request.time`) on `/users/u1/garage/bike_1`
6. Cross-user garage write (`ownerId: 'victim_uid'` under `/users/attacker_uid/garage/bike_1`)
7. Oversized `notes` (>1000 chars) or junk ID (>128 chars) on `/users/u1/garage/bike_1`
8. Invalid `statusTag: 'Hacked'` on `/users/u1/garage/bike_1`
9. Non-admin write to `/launchDiscoveries/disc_1`
10. Unverified admin email spoof (`email_verified: false`, `email: 'vaibhavspofficial@gmail.com'`) listing `/agentRuns`
11. Non-admin `list` query attempting to read `'pending'` launch discoveries
12. Non-admin write to `/benchmarkRuns/bench_1`
