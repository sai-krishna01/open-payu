# Security Specification — AegisPay Gateway Firestore Rules

## 1. Data Invariants
1. **Merchant Ownership Isolation**: Every document in `/merchants/{merchantId}`, `/transactions/{transactionId}`, `/bannedDevices/{deviceId}`, and `/webhookDeliveries/{deliveryId}` belongs strictly to `ownerId == request.auth.uid` (or verified bootstrap admin `saikrishnadadi0510@gmail.com`).
2. **Email Verification Gate**: All authenticated writes require `request.auth.token.email_verified == true`.
3. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` can never be mutated on update; `createdAt` on create and `updatedAt` on update must equal `request.time`.
4. **Terminal Transaction Lock**: Transactions in terminal states (`REFUNDED`, `BLOCKED`, `EXPIRED`) cannot be overwritten by standard actions (only valid transitions like `INITIATED`/`PENDING_3DS` -> `CAPTURED`/`FAILED`, or `CAPTURED` -> `REFUNDED` are permitted).
5. **No Raw PAN / CVV Persistence**: Transaction records strictly allow only allowlisted keys (`instrumentSummary`, `tokenId`, etc.) via `hasOnly(...)` so raw card numbers or CVV fields are always rejected.
6. **Bounded Arrays & Strings**: `enabledMethods` (<= 5 items), `blockedBins` (<= 50 items), `riskReasons` (<= 10 items), and every string field has explicit `.size()` ceilings.

## 2. The Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Reading `/transactions` or creating a merchant without `request.auth`.
2. **Unverified Email Spoof**: Request with admin email `saikrishnadadi0510@gmail.com` where `email_verified == false`.
3. **Cross-Tenant Read (PII Leak)**: User B attempting `get` or `list` on User A's `/transactions` containing `customerEmail`.
4. **Owner Spoofing on Create**: User A creating a transaction with `ownerId: "user_b"`.
5. **Shadow / Ghost Field Injection (Raw PAN/CVV)**: Creating a transaction with extra field `rawCardNumber: "4242424242424242"` or `isAdmin: true`.
6. **ID Poisoning**: Creating `/transactions/{id}` where document ID contains spaces, slashes, or exceeds 128 chars.
7. **Timestamp Forgery**: Creating a transaction with client-forged `createdAt` instead of `request.time`.
8. **Immutable Field Mutation**: Updating `ownerId`, `amount`, or `createdAt` on an existing transaction.
9. **Terminal State Bypass**: Attempting to flip a `REFUNDED` or `BLOCKED` transaction back to `CAPTURED`.
10. **Value Poisoning on Update**: Updating `status` to a non-enum string or 50KB payload.
11. **Array Exhaustion Attack**: Submitting 200 items in `blockedBins` or `riskReasons`.
12. **Webhook Audit Tampering**: Attempting to update or delete an immutable `/webhookDeliveries/{deliveryId}` record.
