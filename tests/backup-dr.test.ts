import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate production DB and backup vault completely in temp folders before importing modules
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fyntric-dr-test-'));
const tmpDbDir = path.join(tmpRoot, 'prod-db');
const tmpVaultDir = path.join(tmpRoot, 'encrypted-vault');
fs.mkdirSync(tmpDbDir, { recursive: true });
fs.mkdirSync(tmpVaultDir, { recursive: true });

process.env.LOCAL_DB_DIR = tmpDbDir;
process.env.BACKUP_STORAGE_DIR = tmpVaultDir;
process.env.BACKUP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.BACKUP_DOWNLOAD_SECRET = 'test-signing-secret-for-dr-links-2026';

async function runTests() {
  const localDb = await import('../server/localDb.ts');
  const dr = await import('../server/backupEngine.ts');

  const cleanup = () => {
    localDb.closeLocalDb();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {}
  };

  try {
    // Seed TWO completely separate organizations
    localDb.upsertLocalDoc('restaurants', 'org-alpha', {
      restaurantId: 'org-alpha',
      name: 'Alpha Bistro',
      passwordHash: 'SHOULD_NEVER_EXPORT',
      sessionSecret: 'SECRET_123',
    });
    localDb.upsertLocalDoc('restaurants', 'org-beta', {
      restaurantId: 'org-beta',
      name: 'Beta Grill',
    });
    localDb.upsertLocalDoc('branches', 'br-a1', {
      id: 'br-a1',
      restaurantId: 'org-alpha',
      name: 'Alpha Main',
    });
    localDb.upsertLocalDoc('branches', 'br-a2', {
      id: 'br-a2',
      restaurantId: 'org-alpha',
      name: 'Alpha Airport',
    });
    localDb.upsertLocalDoc('branches', 'br-b1', {
      id: 'br-b1',
      restaurantId: 'org-beta',
      name: 'Beta Downtown',
    });
    localDb.upsertLocalDoc('tables', 'tbl-a1-1', {
      id: 'tbl-a1-1',
      restaurantId: 'org-alpha',
      branchId: 'br-a1',
      tableNumber: 'T1',
    });
    localDb.upsertLocalDoc('tables', 'tbl-a2-1', {
      id: 'tbl-a2-1',
      restaurantId: 'org-alpha',
      branchId: 'br-a2',
      tableNumber: 'A1',
    });
    localDb.upsertLocalDoc('tables', 'tbl-b1-1', {
      id: 'tbl-b1-1',
      restaurantId: 'org-beta',
      branchId: 'br-b1',
      tableNumber: 'B1',
    });
    localDb.upsertLocalDoc('orders', 'ord-a1-1', {
      id: 'ord-a1-1',
      restaurantId: 'org-alpha',
      branchId: 'br-a1',
      totalAmount: 450,
      refreshToken: 'TOP_SECRET_TOKEN',
    });
    localDb.upsertLocalDoc('orders', 'ord-a2-1', {
      id: 'ord-a2-1',
      restaurantId: 'org-alpha',
      branchId: 'br-a2',
      totalAmount: 900,
    });
    localDb.upsertLocalDoc('orders', 'ord-b1-1', {
      id: 'ord-b1-1',
      restaurantId: 'org-beta',
      branchId: 'br-b1',
      totalAmount: 700,
    });

    // TEST 1: Multi-tenant backup isolation & secret scrubbing
    const alphaBackup = dr.buildFilteredBackupPayload({
      orgId: 'org-alpha',
      includeRoles: false,
      includePermissions: false,
    });
    const betaBackup = dr.buildFilteredBackupPayload({
      orgId: 'org-beta',
      includeRoles: false,
      includePermissions: false,
    });

    assert.equal(alphaBackup.collections.branches?.length, 2, 'Alpha backup should only have 2 branches');
    assert.equal(betaBackup.collections.branches?.length, 1, 'Beta backup should only have 1 branch');
    assert.equal(alphaBackup.collections.orders?.length, 2, 'Alpha backup must not leak Beta orders');
    assert.equal(betaBackup.collections.orders?.length, 1, 'Beta backup must not leak Alpha orders');
    assert.ok(
      !JSON.stringify(alphaBackup).includes('SHOULD_NEVER_EXPORT'),
      'passwordHash must never appear in backup exports',
    );
    assert.ok(
      !JSON.stringify(alphaBackup).includes('SECRET_123'),
      'sessionSecret must never appear in backup exports',
    );
    assert.ok(
      !JSON.stringify(alphaBackup).includes('TOP_SECRET_TOKEN'),
      'refreshToken must never appear in backup exports',
    );
    console.log('PASS 1: Multi-tenant isolation & credential scrubbing');

    // Cross-org restore MUST be rejected!
    const crossOrgPreview = dr.analyzeRestorePreview(alphaBackup, {
      targetOrgId: 'org-beta',
      mode: 'merge',
    });
    assert.equal(crossOrgPreview.valid, false, 'Cross-org restore must be blocked');
    assert.equal(crossOrgPreview.securityBlocked, true, 'securityBlocked flag must be true on org mismatch');
    console.log('PASS 2: Cross-organization restore blocked');

    // TEST 2: Branch-level restore leaves sibling branch and other org untouched
    localDb.upsertLocalDoc('orders', 'ord-a1-1', {
      id: 'ord-a1-1',
      restaurantId: 'org-alpha',
      branchId: 'br-a1',
      totalAmount: 9999, // Corrupted/mutated price on br-a1
    });
    localDb.upsertLocalDoc('orders', 'ord-a2-1', {
      id: 'ord-a2-1',
      restaurantId: 'org-alpha',
      branchId: 'br-a2',
      totalAmount: 1234, // Sibling branch new value MUST remain untouched
    });

    const branchRestore = dr.executeTransactionalRestore({
      payload: alphaBackup,
      sourceLabel: 'Alpha Branch A1 restore',
      targetOrgId: 'org-alpha',
      branchIds: ['br-a1'],
      modules: ['orders'],
      mode: 'replace',
      actorUserId: 'usr-test',
      actorEmail: 'admin@test.local',
    });
    assert.equal(branchRestore.ok, true, 'Branch restore should succeed');
    assert.equal(branchRestore.verified, true, 'Branch restore must verify');
    assert.ok(branchRestore.safetySnapshotId, 'Pre-restore safety snapshot must be created');
    assert.equal(
      localDb.getLocalDoc<{ totalAmount: number }>('orders', 'ord-a1-1')?.totalAmount,
      450,
      'Branch A1 order should be restored to 450',
    );
    assert.equal(
      localDb.getLocalDoc<{ totalAmount: number }>('orders', 'ord-a2-1')?.totalAmount,
      1234,
      'Branch A2 sibling order MUST stay untouched',
    );
    assert.equal(
      localDb.getLocalDoc<{ totalAmount: number }>('orders', 'ord-b1-1')?.totalAmount,
      700,
      'Org Beta order MUST stay untouched',
    );
    console.log('PASS 3: Branch-level restore isolated cleanly');

    // TEST 3: Merge vs Replace Selected mode
    localDb.upsertLocalDoc('orders', 'ord-a1-extra', {
      id: 'ord-a1-extra',
      restaurantId: 'org-alpha',
      branchId: 'br-a1',
      totalAmount: 111,
    });
    const mergeRes = dr.executeTransactionalRestore({
      payload: alphaBackup,
      sourceLabel: 'Alpha Merge test',
      targetOrgId: 'org-alpha',
      modules: ['orders'],
      mode: 'merge',
      actorUserId: 'usr-test',
      actorEmail: 'admin@test.local',
    });
    assert.equal(mergeRes.verified, true);
    assert.ok(
      localDb.getLocalDoc('orders', 'ord-a1-extra'),
      'Merge mode must preserve extra existing record',
    );

    const replaceRes = dr.executeTransactionalRestore({
      payload: alphaBackup,
      sourceLabel: 'Alpha Replace test',
      targetOrgId: 'org-alpha',
      modules: ['orders'],
      mode: 'replace',
      actorUserId: 'usr-test',
      actorEmail: 'admin@test.local',
    });
    assert.equal(replaceRes.verified, true);
    assert.equal(
      localDb.getLocalDoc('orders', 'ord-a1-extra'),
      null,
      'Replace mode must clear removed record inside target org',
    );
    assert.ok(
      localDb.getLocalDoc('orders', 'ord-b1-1'),
      'Replace mode on Org Alpha must NOT delete Org Beta records',
    );
    console.log('PASS 4: Merge and Replace Selected modes verified');

    // TEST 4: Atomic rollback on simulated failure
    localDb.upsertLocalDoc('orders', 'ord-a1-1', {
      id: 'ord-a1-1',
      restaurantId: 'org-alpha',
      branchId: 'br-a1',
      totalAmount: 555,
    });
    const rolledBack = dr.executeTransactionalRestore({
      payload: alphaBackup,
      sourceLabel: 'Simulated failure restore',
      targetOrgId: 'org-alpha',
      modules: ['orders'],
      mode: 'replace',
      actorUserId: 'usr-test',
      actorEmail: 'admin@test.local',
      beforeCommitHook: () => {
        throw new Error('SIMULATED_DISK_ERROR');
      },
    });
    assert.equal(rolledBack.ok, false);
    assert.equal(rolledBack.verified, false);
    assert.equal(rolledBack.status, 'rolled_back');
    assert.equal(
      localDb.getLocalDoc<{ totalAmount: number }>('orders', 'ord-a1-1')?.totalAmount,
      555,
      'Database must remain unchanged at 555 after rollback',
    );
    const history = localDb.listRestoreHistory(10);
    assert.ok(
      history.some((h) => h.status === 'rolled_back'),
      'Rollback event must be logged in restore_history',
    );
    console.log('PASS 5: Transactional rollback on simulated failure verified');

    // TEST 5: Encrypted vault separation, integrity verification & tamper detection
    const snap = dr.createStoredSnapshot({
      label: 'Encrypted Integrity Test',
      triggerType: 'manual',
      orgId: 'org-alpha',
    });
    assert.equal(snap.encrypted, true);
    assert.equal(
      path.resolve(dr.getBackupVaultDir()) !== path.resolve(localDb.getLocalDataDir()),
      true,
      'Backup vault must be stored separately from production DB directory',
    );
    const okVerify = dr.verifySnapshotIntegrity(snap.id);
    assert.equal(okVerify.ok, true);
    assert.equal(okVerify.status, 'verified');

    // Tamper with ciphertext on disk and verify corruption is caught + alert raised
    const snapPath = path.join(dr.getBackupVaultDir(), snap.fileName);
    const rawEnv = JSON.parse(fs.readFileSync(snapPath, 'utf8')) as { data: string };
    rawEnv.data = 'AAAA' + rawEnv.data.slice(4);
    fs.writeFileSync(snapPath, JSON.stringify(rawEnv), 'utf8');
    const badVerify = dr.verifySnapshotIntegrity(snap.id);
    assert.equal(badVerify.ok, false);
    assert.equal(badVerify.status, 'corrupted');
    const alerts = localDb.listBackupAlerts(20);
    assert.ok(
      alerts.some((a) => a.category === 'integrity'),
      'Corrupted backup must generate an integrity alert',
    );
    console.log('PASS 6: Vault encryption, separation & tamper detection verified');

    // TEST 6: Malicious payload (prototype pollution) & duplicate detection
    const maliciousRaw = JSON.parse(
      `{"format":"${dr.BACKUP_FORMAT_VERSION}","collections":{"orders":[{"id":"ord-dup","restaurantId":"org-alpha","branchId":"br-a1","__proto__":{"polluted":true},"passwordHash":"evil"},{"id":"ord-dup","restaurantId":"org-alpha","branchId":"br-a1"}]}}`,
    ) as Record<string, unknown>;
    const malPreview = dr.analyzeRestorePreview(maliciousRaw, { targetOrgId: 'org-alpha' });
    assert.equal(malPreview.securityBlocked, true, 'Prototype pollution must be blocked');
    assert.equal(malPreview.duplicateCount, 1, 'Duplicate IDs inside backup must be detected');
    assert.ok(malPreview.strippedSecretFields >= 1, 'passwordHash must be stripped on preview');
    assert.equal(malPreview.valid, false, 'Malicious backup must not be marked valid');
    console.log('PASS 7: Malicious upload blocking & duplicate detection verified');

    // TEST 7: Signed short-lived download token verification
    const signed = dr.createSignedDownloadToken({
      kind: 'snapshot',
      snapshotId: snap.id,
      orgId: 'org-alpha',
      branchIds: [],
      modules: ['orders'],
      includeRoles: false,
      includePermissions: false,
      format: 'json',
      actorUserId: 'usr-test',
    });
    const verifiedClaims = dr.verifySignedDownloadToken(signed.token);
    assert.ok(verifiedClaims && verifiedClaims.snapshotId === snap.id);
    assert.equal(dr.verifySignedDownloadToken(signed.token + 'x'), null, 'Tampered token must fail');
    assert.equal(dr.verifySignedDownloadToken('invalid'), null, 'Malformed token must fail');
    console.log('PASS 8: Signed short-lived download tokens verified');

    // TEST 8: Native SQLite snapshot & integrity check
    const sqliteSnap = dr.createTempSqliteSnapshot();
    assert.ok(sqliteSnap && fs.existsSync(sqliteSnap.filePath));
    sqliteSnap.cleanup();
    assert.equal(localDb.checkSqliteIntegrity().ok, true);
    console.log('PASS 9: Native SQLite VACUUM INTO snapshot & integrity check verified');

    // TEST 9: Signed download token EXPIRATION verification
    const cryptoMod = await import('node:crypto');
    const expiredBody = Buffer.from(
      JSON.stringify({
        v: 1,
        kind: 'snapshot',
        snapshotId: snap.id,
        orgId: 'org-alpha',
        branchIds: [],
        modules: ['orders'],
        includeRoles: false,
        includePermissions: false,
        format: 'json',
        actorUserId: 'usr-test',
        exp: Date.now() - 10_000, // Already expired 10s ago
      }),
      'utf8',
    ).toString('base64url');
    const signingKey = cryptoMod
      .createHash('sha256')
      .update(process.env.BACKUP_DOWNLOAD_SECRET!)
      .digest();
    const expiredSig = cryptoMod.createHmac('sha256', signingKey).update(expiredBody).digest('base64url');
    assert.equal(
      dr.verifySignedDownloadToken(`${expiredBody}.${expiredSig}`),
      null,
      'Expired signed download link must be rejected even with a valid HMAC signature',
    );
    console.log('PASS 10: Signed download link expiration verified');

    // TEST 10: Tampered embedded checksum in JSON export is BLOCKED
    const tamperedAlpha = structuredClone(alphaBackup) as {
      collections: { orders?: { totalAmount?: number }[] };
      integrity?: { checksumSha256: string };
    };
    if (tamperedAlpha.collections.orders?.[0]) {
      tamperedAlpha.collections.orders[0].totalAmount = 999999;
    }
    const tamperedPreview = dr.analyzeRestorePreview(tamperedAlpha, { targetOrgId: 'org-alpha' });
    assert.equal(tamperedPreview.securityBlocked, true, 'Tampered JSON checksum must set securityBlocked=true');
    assert.equal(tamperedPreview.valid, false, 'Tampered JSON export must be rejected');
    console.log('PASS 11: Tampered embedded JSON checksum blocked');

    // TEST 11: Org-scoped relationship validation flags cross-org branch reference
    const badRelPayload = {
      format: dr.BACKUP_FORMAT_VERSION,
      exportedAt: new Date().toISOString(),
      scope: { orgId: 'org-alpha', branchIds: [], modules: ['orders'], includeRoles: false, includePermissions: false },
      collections: {
        orders: [
          {
            id: 'ord-cross-ref',
            restaurantId: 'org-alpha',
            branchId: 'br-b1', // Belongs to Org Beta, NOT Org Alpha!
            totalAmount: 100,
          },
        ],
      },
    };
    const relPreview = dr.analyzeRestorePreview(badRelPayload, { targetOrgId: 'org-alpha' });
    assert.ok(
      relPreview.relationshipIssues.some((r) => r.field === 'branchId' && r.recordId === 'ord-cross-ref'),
      'Relationship check must flag foreign org branchId',
    );
    console.log('PASS 12: Org-scoped relationship validation verified');

    // TEST 12: CSV ZIP and Full ZIP bundle structure verified via unzipSync
    const { unzipSync, strFromU8 } = await import('fflate');
    const csvZip = dr.buildCsvBundleZip(alphaBackup);
    const csvFiles = unzipSync(csvZip);
    assert.ok('orders.csv' in csvFiles && 'branches.csv' in csvFiles, 'CSV ZIP must contain per-module CSV files');
    assert.ok(!strFromU8(csvFiles['orders.csv']).includes('TOP_SECRET_TOKEN'), 'CSV must exclude secrets');

    const fullZip = dr.buildZipArchive(alphaBackup);
    const fullFiles = unzipSync(fullZip);
    assert.ok('manifest.json' in fullFiles && 'backup.json' in fullFiles && 'csv/orders.csv' in fullFiles);
    console.log('PASS 13: CSV ZIP and Full ZIP bundle contents verified');

    // TEST 13: Retention pruning (daily/weekly/monthly limits)
    const savedPolicy = dr.saveRetentionPolicy({ daily: 2, weekly: 1, monthly: 1, manual: 2, safety: 2 });
    assert.equal(savedPolicy.daily, 2);
    for (let i = 0; i < 4; i++) {
      dr.createStoredSnapshot({ label: `Manual prune ${i}`, triggerType: 'manual', orgId: 'org-alpha' });
    }
    const remainingManual = localDb.listSnapshotMeta(100).filter((s) => s.retentionTier === 'manual');
    assert.equal(remainingManual.length, 2, 'Manual snapshots must prune to retention limit');
    console.log('PASS 14: Retention policy pruning verified');

    // TEST 14: Legacy unencrypted snapshot does not block today's encrypted backup or count as lastSuccessfulBackup
    localDb.saveSnapshotMeta({
      id: `snap-daily-${new Date().toISOString().slice(0, 10)}`,
      label: 'Legacy Plaintext Daily',
      triggerType: 'daily',
      retentionTier: 'daily',
      orgId: 'all',
      createdAtMs: Date.now(),
      branchIds: [],
      modules: ['orders'],
      includeRoles: false,
      includePermissions: false,
      recordCount: 1,
      fileSizeBytes: 100,
      fileName: 'legacy-daily.json',
      formatVersion: 'dineflow-local-backup-v1',
      encrypted: false,
      checksumSha256: '',
      ciphertextSha256: '',
      verifiedAtMs: null,
      verificationStatus: 'legacy',
      storageLocation: 'legacy',
    });
    assert.equal(
      dr.hasScheduledSnapshot('daily', 'all'),
      false,
      'Legacy unencrypted daily snapshot must NOT prevent creating a new encrypted daily snapshot',
    );
    const encDaily = dr.createStoredSnapshot({ triggerType: 'daily', orgId: 'all' });
    assert.equal(encDaily.encrypted, true);
    assert.equal(dr.hasScheduledSnapshot('daily', 'all'), true);
    const dash = dr.getBackupDashboardTelemetry('all');
    assert.equal(dash.lastSuccessfulBackup?.encrypted, true, 'lastSuccessfulBackup must prefer verified encrypted snapshot');
    console.log('PASS 15: Legacy snapshot coexistence & encrypted scheduling verified');

    console.log('\nALL 15 ENTERPRISE BACKUP & DR AUDIT TESTS PASSED!');
  } finally {
    cleanup();
  }
}

runTests().catch((err) => {
  console.error('DR TEST FAILED:', err);
  process.exit(1);
});
