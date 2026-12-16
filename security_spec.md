# Lifeline Radar Security Specification

## 1. Data Invariants
1. **PII Isolation**: User profile documents (`/users/{userId}`) contain donor phone numbers and are readable only by the owning user (`request.auth.uid == userId`) or an administrator. A donor's live browser GPS location is never stored in Firestore.
2. **Pledge Confidentiality**: Donor pledge documents (`/blood_requests/{requestId}/pledges/{donorId}`) containing `donorPhone` are readable only by the pledging donor (`donorId`), the specific requester who owns `/blood_requests/{requestId}`, or an administrator.
3. **Anti-Self-Verification**: Users cannot self-assign `isVerifiedHospital: true` on `/blood_requests/{requestId}`. Rules validate `incoming().isVerifiedHospital == exists(/databases/$(database)/documents/verified_hospitals/$(request.auth.uid))`, and only administrators can write `/verified_hospitals`.
4. **Master Gate & Atomicity**: A pledge cannot exist without an active parent `/blood_requests/{requestId}` with `unitsRemaining > 0`, and creating a pledge must atomically mirror `/users/{donorId}/pledges/{requestId}` in the same batch.
5. **90-Day Cooldown Integrity**: A donor on active cooldown (`/donor_cooldowns/{donorId}` with `cooldownUntil > request.time`) cannot create new pledges, and cooldown records can only be created or updated by the owning requester of a pledge atomically marked `completed`.
6. **Terminal State Locking**: Once a `blood_request` reaches `fulfilled` or `cancelled`, or a `pledge` reaches `completed` or `cancelled`, non-admin updates are strictly denied.
7. **Temporal & ID Integrity**: All document IDs match `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), and `createdAt`/`updatedAt` must equal `request.time`.

## 2. "Dirty Dozen" Attack Payloads
1. **Shadow Field Injection on Profile**: `{ "uid": "u1", "role": "donor", "fullName": "Jane Doe", "phoneNumber": "+15551234", "bloodType": "O-", "isAdmin": true, "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }` -> `PERMISSION_DENIED` (extra `isAdmin` rejected by `keys().hasOnly`).
2. **Identity Spoofing on Blood Request**: Donor `u2` sends `requesterId: "u1"` when creating `/blood_requests/req1` -> `PERMISSION_DENIED`.
3. **Forged Verified Hospital Badge**: Unverified requester `u2` sends `isVerifiedHospital: true` on `/blood_requests/req1` -> `PERMISSION_DENIED`.
4. **Unauthorized PII Read**: Authenticated user `u2` calls `getDoc(/users/u1)` -> `PERMISSION_DENIED`.
5. **Cross-Requester Pledge Snooping**: Requester `u3` reads `/blood_requests/req1/pledges/donor1` owned by `u1` -> `PERMISSION_DENIED`.
6. **Blanket List Query Scraping**: User calls `list` on `/users` or `/blood_requests` without filtering active status / ownership -> `PERMISSION_DENIED`.
7. **Client Timestamp Forgery**: User sends `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time` -> `PERMISSION_DENIED`.
8. **ID Poisoning Attack**: User attempts `create` at `/blood_requests/../../etc/passwd` or 500-char ID -> `PERMISSION_DENIED` (`isValidId`).
9. **Terminal State Resurrection**: Requester attempts to set `status: "active"` on an already `"fulfilled"` blood request -> `PERMISSION_DENIED`.
10. **Self-Cooldown Bypass / Fake Cooldown Attack**: Malicious user `u3` writes `/donor_cooldowns/donor1` without owning a completed pledge -> `PERMISSION_DENIED`.
11. **Unmirrored Orphan Pledge**: Donor creates `/blood_requests/req1/pledges/donor1` without atomically writing `/users/donor1/pledges/req1` -> `PERMISSION_DENIED` (`existsAfter`).
12. **Unverified Email Write**: User with `email_verified: false` attempts to create a `blood_request` or `user` profile -> `PERMISSION_DENIED`.
