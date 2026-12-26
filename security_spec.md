# DineFlow Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Default Deny**: Any unmatched path is denied (`allow read, write: if false;`).
2. **Verified Identity**: All mutations require `request.auth != null && request.auth.token.email_verified == true`.
3. **Admin Escalation Prevention**: Users cannot write to `/admins/{userId}` or set `role: 'admin'` in `/users/{userId}`. Only verified bootstrapped admin (`fyntrictech@gmail.com` with `email_verified == true`) or existing `/admins/{uid}` docs can manage admin grants or catalog entities.
4. **PII Isolation**: `email`, `phone`, and saved delivery addresses live in `/users/{userId}/private/{docId}` and `/users/{userId}/addresses/{addressId}` and are strictly readable only by `isOwner(userId) || isAdmin()`.
5. **Order Isolation & Integrity**:
   - Orders (`/orders/{orderId}`) must reference an existing `/restaurants/{restaurantId}`.
   - Customers can only create orders with `customerUid == request.auth.uid`, `status == 'new'` (or `'waiting_for_waiter'` for `dine_in`), `paymentStatus == 'unpaid'`, and `request.time` timestamps.
   - Customers can only list/get orders where `resource.data.customerUid == request.auth.uid`.
   - Terminal orders (`completed`, `delivered`, `cancelled`, `rejected`) are locked against non-admin edits.
6. **Subcollection Master Gate**:
   - `/orders/{orderId}/items/{itemId}` derives ownership via `get(/databases/$(database)/documents/orders/$(orderId)).data.customerUid` (or `getAfter` on atomic batch creation).
   - `/users/{userId}/addresses/{addressId}` checks `exists(/databases/$(database)/documents/users/$(userId))` and `isOwner(userId)`.

## 2. The "Dirty Dozen" Payloads (Expected: `PERMISSION_DENIED`)
1. **Unauthenticated order read**: `GET /orders/ord_1` without auth.
2. **Spoofed email without `email_verified`**: token `{ email: "fyntrictech@gmail.com", email_verified: false }` attempting write to `/restaurants/rest_1`.
3. **Self-promotion in `/users/{uid}`**: creating `/users/u1` with `{ role: "admin" }`.
4. **Admin doc creation by non-admin**: user `u1` creating `/admins/u1`.
5. **Shadow field on Order**: creating `/orders/ord_1` with extra key `isFreeOrder: true` (rejected by `keys().hasOnly(...)`).
6. **Cross-user PII read**: `u2` reading `/users/u1/private/profile`.
7. **Cross-user order list**: `u2` running `list /orders` without `where('customerUid', '==', 'u2')`.
8. **Client-forged timestamp**: creating `/orders/ord_1` with past `createdAt` instead of `request.time`.
9. **Identity spoofing on Order**: `u2` creating `/orders/ord_1` with `customerUid: "u1"`.
10. **Status shortcutting on Order**: `u1` creating `/orders/ord_1` with `status: "completed"` and `paymentStatus: "paid"`.
11. **Terminal state mutation**: `u1` updating an order whose status is `"delivered"` back to `"new"`.
12. **Oversized ID / Resource poisoning**: writing `/orders/${'a'.repeat(500)}` or `customerName` > 100 chars.
