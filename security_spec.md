# DineFlow Firestore Security Specification

## 1. Data Invariants
- Every subcollection document under `/restaurants/{restaurantId}/...` must carry a matching `restaurantId` field equal to the parent `{restaurantId}` path segment.
- Private user profiles (`/users/{uid}`) contain PII (`email`, `phone`) and are strictly readable and writable only by the owner (`request.auth.uid == uid`) or a verified Super Admin.
- Privilege escalation is impossible: clients cannot write to `/admins/{uid}`, cannot self-assign `role` in `/restaurants/{restaurantId}/staff/{staffUid}`, and cannot activate their own restaurant status (`pending` -> `active`) without Super Admin authority.
- Document IDs must match `^[a-zA-Z0-9_\-]+$` and stay `<= 128` characters.
- All create/update timestamps (`createdAt`, `updatedAt`, `issuedAt`) must match `request.time`.
- Audit logs (`/restaurants/{restaurantId}/auditLogs/{logId}`) are strictly append-only (never updated or deleted from client SDKs).
- Orders in terminal states (`completed` or `cancelled`) reject subsequent non-admin status transitions.
- Every `allow list` query enforces resource/role checks on the server side without trusting client filtering.

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Unverified Admin Email Spoof**: Signed-in user with `email: "anasnp992@gmail.com"` and `email_verified: false` attempts to update `/subscriptionPlans/starter` → DENIED.
2. **Self-Role Escalation**: Authenticated waiter updates their own `/restaurants/rest_1/staff/{uid}` changing `role` to `owner` → DENIED.
3. **Cross-Tenant Order Snooping**: Customer A lists `/restaurants/rest_1/orders` without matching `customerId` and without staff role → DENIED.
4. **Cross-User PII Read**: User B calls `get` on `/users/user_a` → DENIED.
5. **Shadow Field Injection on Create**: Creating `/restaurants/rest_1/orders/ord_x` with extra field `isPaidOverride: true` → DENIED by `keys().hasOnly(...)`.
6. **Value Poisoning on Update**: Updating order `totalAmount` to a string or negative number → DENIED by `isValidOrder(incoming())`.
7. **ID Poisoning**: Creating a document with a 300-character ID or invalid characters (`../hack`) → DENIED by `isValidId()`.
8. **Timestamp Forgery**: Creating an order with client-forged `createdAt` far in the past instead of `serverTimestamp()` → DENIED by `incoming().createdAt == request.time`.
9. **Terminal State Reopening**: Updating an order whose existing `status == 'completed'` back to `'preparing'` as non-admin staff → DENIED.
10. **Audit Log Tampering**: Staff attempts `update` or `delete` on `/restaurants/rest_1/auditLogs/log_1` → DENIED.
11. **Restaurant Self-Approval**: Restaurant owner creates or updates `/restaurants/rest_new` setting `status: 'active'` directly → DENIED (must be `'pending'` on create; only Super Admin can change status).
12. **Unbounded Array Injection**: Creating an order with `items.size() > 40` or a product with `addons.size() > 8` → DENIED.
