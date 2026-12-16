/// <reference types="node" />
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  serverTimestamp,
  Timestamp,
  type DocumentData,
  type DocumentReference,
  type DocumentSnapshot,
  type Query,
  type QuerySnapshot,
} from 'firebase/firestore';
import { OperationType } from '../firebase.ts';
import { BLOOD_TYPES } from '../types.ts';
import {
  approveBloodBankAccount,
  buildBankApprovalData,
  revokeOrDeclineBloodBankAccount,
  type ApprovalAccountInput,
  type ApprovalFirestoreAdapter,
} from './adminApproval.ts';

interface MockStore {
  docs: Record<string, Record<string, unknown>>;
  bloodRequests: Array<{ id: string; data: Record<string, unknown> }>;
  failGetPath?: string;
  failSetPath?: string;
  failUpdatePath?: string;
  failDeletePath?: string;
  failListBloodRequests?: boolean;
}

function makeFakeAdapter(store: MockStore) {
  const loggedErrors: Array<{ error: unknown; operationType: OperationType; path: string | null }> = [];
  const fixedNow = Timestamp.fromMillis(1_700_000_000_000);

  const makeRef = (path: string) =>
    ({ path, id: path.split('/').pop() || '' }) as unknown as DocumentReference<DocumentData>;

  const adapter: ApprovalFirestoreAdapter = {
    docRef: (col, ...segments) => makeRef([col, ...segments].join('/')),
    bloodRequestsByRequesterQuery: (requesterId) =>
      ({ requesterId }) as unknown as Query<DocumentData>,
    getDoc: async (ref) => {
      if (store.failGetPath === ref.path) {
        throw new Error(`Missing or insufficient permissions at ${ref.path}`);
      }
      const data = store.docs[ref.path];
      return {
        id: ref.id,
        ref,
        exists: () => Boolean(data),
        data: () => (data ? { ...data } : undefined),
      } as unknown as DocumentSnapshot<DocumentData>;
    },
    setDoc: async (ref, data) => {
      if (store.failSetPath === ref.path) {
        throw new Error(`Missing or insufficient permissions at ${ref.path}`);
      }
      store.docs[ref.path] = { ...data };
    },
    updateDoc: async (ref, data) => {
      if (store.failUpdatePath === ref.path) {
        throw new Error(`Missing or insufficient permissions at ${ref.path}`);
      }
      if (!store.docs[ref.path]) {
        const req = store.bloodRequests.find((r) => `blood_requests/${r.id}` === ref.path);
        if (!req) {
          throw new Error(`No document to update: ${ref.path}`);
        }
        req.data = { ...req.data, ...data };
        return;
      }
      store.docs[ref.path] = { ...store.docs[ref.path], ...data };
    },
    deleteDoc: async (ref) => {
      if (store.failDeletePath === ref.path) {
        throw new Error(`Missing or insufficient permissions at ${ref.path}`);
      }
      delete store.docs[ref.path];
    },
    getDocs: async () => {
      if (store.failListBloodRequests) {
        throw new Error('Missing or insufficient permissions on blood_requests query');
      }
      return {
        docs: store.bloodRequests.map((r) => ({
          id: r.id,
          ref: makeRef(`blood_requests/${r.id}`),
          data: () => ({ ...r.data }),
        })),
      } as unknown as QuerySnapshot<DocumentData>;
    },
    logError: (error, operationType, path) => {
      loggedErrors.push({ error, operationType, path });
    },
    nowTimestamp: () => fixedNow,
    serverTime: () => fixedNow,
  };

  return { adapter, loggedErrors };
}

function makeSampleEntry(uid = 'bank_uid_1'): ApprovalAccountInput {
  return {
    uid,
    user: null,
    verified: null,
    request: {
      hospitalId: uid,
      hospitalName: 'Lahore Central Blood Bank',
      licenseNumber: 'PBHC-9912',
      city: 'Lahore',
      applicantName: 'Dr. Sara Khan',
      applicantEmail: 'sara@example.org',
      phoneNumber: '+92 300 1234567',
      bloodType: 'O+',
      hospitalLocationAddress: 'Mall Road, Lahore',
      hospitalLatitude: 31.5204,
      hospitalLongitude: 74.3587,
      status: 'pending',
      createdAt: Timestamp.fromMillis(1_699_000_000_000),
      updatedAt: Timestamp.fromMillis(1_699_000_000_000),
    },
    bank: null,
    displayName: 'Lahore Central Blood Bank',
    contactName: 'Dr. Sara Khan',
    contactEmail: 'sara@example.org',
    phoneNumber: '+92 300 1234567',
    bloodType: 'O+',
  };
}

test('approveBloodBankAccount completes all core stages and syncs optional blood_requests', async () => {
  const uid = 'bank_uid_1';
  const store: MockStore = {
    docs: {
      [`hospital_verification_requests/${uid}`]: {
        hospitalId: uid,
        hospitalName: 'Lahore Central Blood Bank',
        licenseNumber: 'PBHC-9912',
        city: 'Lahore',
        status: 'pending',
      },
    },
    bloodRequests: [
      { id: 'req_1', data: { requesterId: uid, isVerifiedHospital: false } },
      { id: 'req_2', data: { requesterId: uid, isVerifiedHospital: true } },
    ],
  };
  const { adapter, loggedErrors } = makeFakeAdapter(store);
  const progressLabels: string[] = [];

  const result = await approveBloodBankAccount({
    entry: makeSampleEntry(uid),
    adminUid: 'ZUIT81be6Tgsjh3c9d0uJqHfXG02',
    adapter,
    onStageChange: (label) => progressLabels.push(label),
  });

  assert.equal(result.ok, true);
  assert.equal(result.coreCompleted, true);
  assert.equal(result.optionalSyncWarning, false);
  assert.equal(loggedErrors.length, 0);
  assert.equal(store.docs[`users/${uid}`].role, 'blood_bank');
  assert.equal(store.docs[`blood_banks/${uid}`].verified, true);
  assert.equal(store.docs[`hospital_verification_requests/${uid}`].status, 'approved');
  assert.equal(store.docs[`verified_hospitals/${uid}`].hospitalId, uid);
  assert.equal(store.bloodRequests[0].data.isVerifiedHospital, true);
  assert.ok(progressLabels.length >= 8);
  assert.equal(result.stages.some((s) => s.id === 'sync_update_requests' && s.status === 'completed'), true);
});

test('approveBloodBankAccount diagnoses exact failing GET read without masking', async () => {
  const uid = 'bank_uid_read_fail';
  const store: MockStore = {
    docs: {},
    bloodRequests: [],
    failGetPath: `blood_banks/${uid}`,
  };
  const { adapter, loggedErrors } = makeFakeAdapter(store);

  const result = await approveBloodBankAccount({
    entry: makeSampleEntry(uid),
    adminUid: 'ZUIT81be6Tgsjh3c9d0uJqHfXG02',
    adapter,
  });

  assert.equal(result.ok, false);
  assert.equal(result.coreCompleted, false);
  assert.equal(result.failingOperation?.operationType, OperationType.GET);
  assert.equal(result.failingOperation?.path, `blood_banks/${uid}`);
  assert.equal(loggedErrors.length, 1);
  assert.equal(loggedErrors[0].operationType, OperationType.GET);
  assert.equal(loggedErrors[0].path, `blood_banks/${uid}`);
  assert.equal(store.docs[`verified_hospitals/${uid}`], undefined);
});

test('approveBloodBankAccount diagnoses exact failing core write', async () => {
  const uid = 'bank_uid_write_fail';
  const store: MockStore = {
    docs: {
      [`hospital_verification_requests/${uid}`]: { status: 'pending' },
    },
    bloodRequests: [],
    failSetPath: `blood_banks/${uid}`,
  };
  const { adapter, loggedErrors } = makeFakeAdapter(store);

  const result = await approveBloodBankAccount({
    entry: makeSampleEntry(uid),
    adminUid: 'ZUIT81be6Tgsjh3c9d0uJqHfXG02',
    adapter,
  });

  assert.equal(result.ok, false);
  assert.equal(result.coreCompleted, false);
  assert.equal(result.failingOperation?.operationType, OperationType.CREATE);
  assert.equal(result.failingOperation?.path, `blood_banks/${uid}`);
  assert.equal(loggedErrors.length, 1);
  assert.equal(loggedErrors[0].operationType, OperationType.CREATE);
  assert.equal(loggedErrors[0].path, `blood_banks/${uid}`);
  assert.equal(store.docs[`verified_hospitals/${uid}`], undefined);
});

test('approveBloodBankAccount keeps core verification intact when blood_requests LIST fails', async () => {
  const uid = 'bank_uid_list_fail';
  const store: MockStore = {
    docs: {
      [`hospital_verification_requests/${uid}`]: { status: 'pending' },
    },
    bloodRequests: [],
    failListBloodRequests: true,
  };
  const { adapter, loggedErrors } = makeFakeAdapter(store);

  const result = await approveBloodBankAccount({
    entry: makeSampleEntry(uid),
    adminUid: 'ZUIT81be6Tgsjh3c9d0uJqHfXG02',
    adapter,
  });

  assert.equal(result.ok, true);
  assert.equal(result.coreCompleted, true);
  assert.equal(result.optionalSyncWarning, true);
  assert.equal(result.failingOperation?.operationType, OperationType.LIST);
  assert.equal(result.failingOperation?.path, 'blood_requests');
  assert.equal(store.docs[`verified_hospitals/${uid}`].hospitalId, uid);
  assert.equal(store.docs[`users/${uid}`].role, 'blood_bank');
  assert.equal(store.docs[`blood_banks/${uid}`].verified, true);
  assert.equal(store.docs[`hospital_verification_requests/${uid}`].status, 'approved');
  assert.equal(loggedErrors.length, 1);
  assert.equal(loggedErrors[0].operationType, OperationType.LIST);
});

test('approveBloodBankAccount keeps core verification intact when blood_requests UPDATE fails', async () => {
  const uid = 'bank_uid_req_update_fail';
  const store: MockStore = {
    docs: {
      [`hospital_verification_requests/${uid}`]: { status: 'pending' },
    },
    bloodRequests: [
      { id: 'req_broken', data: { requesterId: uid, isVerifiedHospital: false } },
    ],
    failUpdatePath: 'blood_requests/req_broken',
  };
  const { adapter, loggedErrors } = makeFakeAdapter(store);

  const result = await approveBloodBankAccount({
    entry: makeSampleEntry(uid),
    adminUid: 'ZUIT81be6Tgsjh3c9d0uJqHfXG02',
    adapter,
  });

  assert.equal(result.ok, true);
  assert.equal(result.coreCompleted, true);
  assert.equal(result.optionalSyncWarning, true);
  assert.equal(result.failingOperation?.operationType, OperationType.UPDATE);
  assert.equal(result.failingOperation?.path, 'blood_requests/req_broken');
  assert.equal(store.docs[`verified_hospitals/${uid}`].hospitalId, uid);
  assert.equal(loggedErrors[0].operationType, OperationType.UPDATE);
  assert.equal(loggedErrors[0].path, 'blood_requests/req_broken');
});

test('revokeOrDeclineBloodBankAccount revokes core verification even if blood_requests sync fails', async () => {
  const uid = 'bank_uid_revoke';
  const store: MockStore = {
    docs: {
      [`verified_hospitals/${uid}`]: { hospitalId: uid },
      [`blood_banks/${uid}`]: { bankId: uid, verified: true },
      [`hospital_verification_requests/${uid}`]: { status: 'approved' },
    },
    bloodRequests: [],
    failListBloodRequests: true,
  };
  const { adapter } = makeFakeAdapter(store);

  const result = await revokeOrDeclineBloodBankAccount({
    entry: makeSampleEntry(uid),
    adapter,
  });

  assert.equal(result.ok, true);
  assert.equal(result.coreCompleted, true);
  assert.equal(result.optionalSyncWarning, true);
  assert.equal(store.docs[`verified_hospitals/${uid}`], undefined);
  assert.equal(store.docs[`blood_banks/${uid}`].verified, false);
  assert.equal(store.docs[`hospital_verification_requests/${uid}`].status, 'rejected');
});

test('regression: UID TvL5TLatuicqZSl5e6x8khkGN7h2 Larkana payload matches isValidBloodBank and uses serverTimestamp() on all 8 inventory entries', async () => {
  const uid = 'TvL5TLatuicqZSl5e6x8khkGN7h2';
  const larkanaEntry: ApprovalAccountInput = {
    uid,
    user: null,
    verified: null,
    request: {
      hospitalId: uid,
      hospitalName: 'Larkana Regional Blood Bank',
      licenseNumber: 'SHCC-LRK-4082',
      city: 'Larkana',
      applicantName: 'Dr. Imran Bhutto',
      applicantEmail: 'larkana.bloodbank@example.org',
      phoneNumber: '+92 333 7512345',
      bloodType: 'B+',
      hospitalLocationAddress: 'Station Road, near Chandka Medical College, Larkana',
      hospitalLatitude: 27.559,
      hospitalLongitude: 68.212,
      status: 'pending',
      createdAt: Timestamp.fromMillis(1_700_000_000_000),
      updatedAt: Timestamp.fromMillis(1_700_000_000_000),
    },
    bank: null,
    displayName: 'Larkana Regional Blood Bank',
    contactName: 'Dr. Imran Bhutto',
    contactEmail: 'larkana.bloodbank@example.org',
    phoneNumber: '+92 333 7512345',
    bloodType: 'B+',
  };

  const bankPayload = buildBankApprovalData(larkanaEntry);
  const expectedServerTs = serverTimestamp();

  const requiredKeys = [
    'bankId',
    'bankName',
    'phoneNumber',
    'locationAddress',
    'latitude',
    'longitude',
    'geohash',
    'verified',
    'inventory',
    'stockUpdatedAt',
    'createdAt',
    'updatedAt',
  ];
  const allowedKeys = new Set([...requiredKeys, 'licenseNumber', 'city']);

  const payloadKeys = Object.keys(bankPayload);
  for (const key of requiredKeys) {
    assert.ok(payloadKeys.includes(key), `Missing required isValidBloodBank key: ${key}`);
  }
  for (const key of payloadKeys) {
    assert.ok(allowedKeys.has(key), `Unexpected key in isValidBloodBank payload: ${key}`);
  }

  assert.equal(bankPayload.bankId, uid);
  assert.match(String(bankPayload.bankId), /^[a-zA-Z0-9_\-]+$/);
  assert.equal(typeof bankPayload.bankName, 'string');
  assert.ok(
    (bankPayload.bankName as string).length >= 2 && (bankPayload.bankName as string).length <= 140
  );
  assert.match(String(bankPayload.phoneNumber), /^([+\s\-()]*[0-9]){6,}[+\s\-()]*$/);
  assert.equal(bankPayload.licenseNumber, 'SHCC-LRK-4082');
  assert.equal(bankPayload.city, 'Larkana');
  assert.equal(typeof bankPayload.locationAddress, 'string');
  assert.ok(
    (bankPayload.locationAddress as string).length >= 2 &&
      (bankPayload.locationAddress as string).length <= 220
  );
  assert.equal(typeof bankPayload.latitude, 'number');
  assert.equal(typeof bankPayload.longitude, 'number');
  assert.ok((bankPayload.latitude as number) >= 23.5 && (bankPayload.latitude as number) <= 37.2);
  assert.ok((bankPayload.longitude as number) >= 60.8 && (bankPayload.longitude as number) <= 77.9);
  assert.match(String(bankPayload.geohash), /^[0-9a-z]+$/);
  assert.ok((bankPayload.geohash as string).length >= 4 && (bankPayload.geohash as string).length <= 16);
  assert.equal(bankPayload.verified, true);

  assert.deepEqual(bankPayload.stockUpdatedAt, expectedServerTs);
  assert.deepEqual(bankPayload.createdAt, expectedServerTs);
  assert.deepEqual(bankPayload.updatedAt, expectedServerTs);

  const inventory = bankPayload.inventory as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(inventory).sort(), [...BLOOD_TYPES].sort());

  for (const bt of BLOOD_TYPES) {
    const stockEntry = inventory[bt];
    assert.ok(stockEntry, `Missing blood type entry for ${bt}`);
    assert.deepEqual(
      Object.keys(stockEntry).sort(),
      ['exchangeAllowed', 'pricePerUnit', 'units', 'updatedAt']
    );
    assert.equal(typeof stockEntry.units, 'number');
    assert.ok((stockEntry.units as number) >= 0 && (stockEntry.units as number) <= 999);
    assert.equal(typeof stockEntry.pricePerUnit, 'number');
    assert.ok((stockEntry.pricePerUnit as number) >= 0 && (stockEntry.pricePerUnit as number) <= 500000);
    assert.equal(typeof stockEntry.exchangeAllowed, 'boolean');
    assert.deepEqual(stockEntry.updatedAt, expectedServerTs);
    assert.equal(stockEntry.updatedAt instanceof Timestamp, false);
  }

  // Verify approveBloodBankAccount writes the exact serverTimestamp-backed bank payload
  const store: MockStore = {
    docs: {
      [`hospital_verification_requests/${uid}`]: {
        ...larkanaEntry.request,
      },
    },
    bloodRequests: [],
  };
  const { adapter, loggedErrors } = makeFakeAdapter(store);
  adapter.serverTime = () => serverTimestamp();

  const result = await approveBloodBankAccount({
    entry: larkanaEntry,
    adminUid: 'ZUIT81be6Tgsjh3c9d0uJqHfXG02',
    adapter,
  });

  assert.equal(result.ok, true);
  assert.equal(loggedErrors.length, 0);
  const writtenBank = store.docs[`blood_banks/${uid}`];
  assert.ok(writtenBank);
  assert.deepEqual(writtenBank.stockUpdatedAt, expectedServerTs);
  assert.deepEqual(writtenBank.createdAt, expectedServerTs);
  assert.deepEqual(writtenBank.updatedAt, expectedServerTs);
  const writtenInventory = writtenBank.inventory as Record<string, Record<string, unknown>>;
  for (const bt of BLOOD_TYPES) {
    assert.deepEqual(writtenInventory[bt].updatedAt, expectedServerTs);
  }
});

/**
 * Mirrors firestore.rules `match /blood_banks/{bankId} allow create` admin branch:
 * - isValidId(bankId)
 * - isAdmin() (adminUid ZUIT81be6Tgsjh3c9d0uJqHfXG02 / menowork1@gmail.com)
 * - isValidBloodBank(incoming(), bankId)
 * - isValidPakistanLat(incoming().latitude)
 * - isValidPakistanLng(incoming().longitude)
 */
function assertMatchesBloodBanksCreateRules(
  payload: Record<string, unknown>,
  expectedBankId: string,
  expectedServerTs = serverTimestamp()
): void {
  assert.equal(typeof expectedBankId, 'string');
  assert.ok(expectedBankId.length >= 1 && expectedBankId.length <= 128);
  assert.match(expectedBankId, /^[a-zA-Z0-9_\-]+$/);

  const requiredKeys = [
    'bankId',
    'bankName',
    'phoneNumber',
    'locationAddress',
    'latitude',
    'longitude',
    'geohash',
    'verified',
    'inventory',
    'stockUpdatedAt',
    'createdAt',
    'updatedAt',
  ];
  const allowedKeys = new Set([...requiredKeys, 'licenseNumber', 'city']);
  const payloadKeys = Object.keys(payload);

  for (const key of requiredKeys) {
    assert.ok(payloadKeys.includes(key), `Missing required isValidBloodBank key: ${key}`);
  }
  for (const key of payloadKeys) {
    assert.ok(allowedKeys.has(key), `Unexpected key disallowed by isValidBloodBank: ${key}`);
  }

  assert.equal(payload.bankId, expectedBankId);
  assert.match(String(payload.bankId), /^[a-zA-Z0-9_\-]+$/);

  assert.equal(typeof payload.bankName, 'string');
  assert.ok(
    (payload.bankName as string).length >= 2 && (payload.bankName as string).length <= 140,
    'bankName must be 2..140 chars'
  );

  assert.equal(typeof payload.phoneNumber, 'string');
  assert.ok(
    (payload.phoneNumber as string).length >= 6 && (payload.phoneNumber as string).length <= 30,
    'phoneNumber must be 6..30 chars'
  );
  assert.match(String(payload.phoneNumber), /^([+\s\-()]*[0-9]){6,}[+\s\-()]*$/);

  if ('licenseNumber' in payload) {
    assert.equal(typeof payload.licenseNumber, 'string');
    assert.ok((payload.licenseNumber as string).length <= 80);
  }
  if ('city' in payload) {
    assert.equal(typeof payload.city, 'string');
    assert.ok((payload.city as string).length <= 100);
  }

  assert.equal(typeof payload.locationAddress, 'string');
  assert.ok(
    (payload.locationAddress as string).length >= 2 &&
      (payload.locationAddress as string).length <= 220,
    'locationAddress must be 2..220 chars'
  );

  assert.equal(typeof payload.latitude, 'number');
  assert.ok(Number.isFinite(payload.latitude as number));
  assert.ok(
    (payload.latitude as number) >= -90 && (payload.latitude as number) <= 90,
    'latitude must satisfy global range'
  );
  assert.ok(
    (payload.latitude as number) >= 23.5 && (payload.latitude as number) <= 37.2,
    'latitude must satisfy isValidPakistanLat [23.5, 37.2]'
  );

  assert.equal(typeof payload.longitude, 'number');
  assert.ok(Number.isFinite(payload.longitude as number));
  assert.ok(
    (payload.longitude as number) >= -180 && (payload.longitude as number) <= 180,
    'longitude must satisfy global range'
  );
  assert.ok(
    (payload.longitude as number) >= 60.8 && (payload.longitude as number) <= 77.9,
    'longitude must satisfy isValidPakistanLng [60.8, 77.9]'
  );

  assert.equal(typeof payload.geohash, 'string');
  assert.ok((payload.geohash as string).length >= 4 && (payload.geohash as string).length <= 16);
  assert.match(String(payload.geohash), /^[0-9a-z]+$/);

  assert.equal(typeof payload.verified, 'boolean');

  assert.equal(typeof payload.inventory, 'object');
  assert.ok(payload.inventory !== null);
  const inventory = payload.inventory as Record<string, unknown>;
  assert.deepEqual(Object.keys(inventory).sort(), [...BLOOD_TYPES].sort());

  for (const bt of BLOOD_TYPES) {
    const stockEntry = inventory[bt] as Record<string, unknown> | undefined;
    assert.ok(stockEntry && typeof stockEntry === 'object', `Missing inventory entry for ${bt}`);
    assert.deepEqual(
      Object.keys(stockEntry).sort(),
      ['exchangeAllowed', 'pricePerUnit', 'units', 'updatedAt']
    );
    assert.equal(typeof stockEntry.units, 'number');
    assert.ok((stockEntry.units as number) >= 0 && (stockEntry.units as number) <= 999);
    assert.equal(typeof stockEntry.pricePerUnit, 'number');
    assert.ok(
      (stockEntry.pricePerUnit as number) >= 0 && (stockEntry.pricePerUnit as number) <= 500000
    );
    assert.equal(typeof stockEntry.exchangeAllowed, 'boolean');
    assert.deepEqual(stockEntry.updatedAt, expectedServerTs);
    assert.equal(stockEntry.updatedAt instanceof Timestamp, false);
  }

  assert.deepEqual(payload.stockUpdatedAt, expectedServerTs);
  assert.deepEqual(payload.createdAt, expectedServerTs);
  assert.deepEqual(payload.updatedAt, expectedServerTs);
}

test('regression: failing application UID Z20nZEAa5YQu04FI3GUP3Q6ack12 (test / 033151515 / Larkana) satisfies every blood_banks create predicate', async () => {
  const uid = 'Z20nZEAa5YQu04FI3GUP3Q6ack12';
  const larkanaAddress =
    'Larkana, Larkana Taluka, Larkana District, Larkana Division, Sindh, 77150, Pakistan';

  const failingAppEntry: ApprovalAccountInput = {
    uid,
    user: {
      uid,
      role: 'blood_bank',
      fullName: 'test',
      phoneNumber: '033151515',
      bloodType: 'O+',
      hospitalName: 'test',
      hospitalLocationAddress: larkanaAddress,
      hospitalLatitude: 27.559,
      hospitalLongitude: 68.212,
      isAlsoDonor: false,
      createdAt: Timestamp.fromMillis(1_700_000_000_000),
      updatedAt: Timestamp.fromMillis(1_700_000_000_000),
    },
    verified: null,
    request: {
      hospitalId: uid,
      hospitalName: 'test',
      licenseNumber: 'N/A',
      city: 'Larkana',
      applicantName: 'test',
      phoneNumber: '033151515',
      bloodType: 'O+',
      hospitalLocationAddress: larkanaAddress,
      hospitalLatitude: 27.559,
      hospitalLongitude: 68.212,
      status: 'pending',
      createdAt: Timestamp.fromMillis(1_700_000_000_000),
      updatedAt: Timestamp.fromMillis(1_700_000_000_000),
    },
    bank: null,
    displayName: 'test',
    contactName: 'test',
    contactEmail: '',
    phoneNumber: '033151515',
    bloodType: 'O+',
  };

  const bankPayload = buildBankApprovalData(failingAppEntry);
  assertMatchesBloodBanksCreateRules(bankPayload, uid);
  assert.equal(bankPayload.bankName, 'test');
  assert.equal(bankPayload.phoneNumber, '033151515');
  assert.equal(bankPayload.locationAddress, larkanaAddress);
  assert.equal(bankPayload.latitude, 27.559);
  assert.equal(bankPayload.longitude, 68.212);
  assert.equal(bankPayload.city, 'Larkana');
  assert.equal('licenseNumber' in bankPayload, false);

  const store: MockStore = {
    docs: {
      [`users/${uid}`]: { ...failingAppEntry.user },
      [`hospital_verification_requests/${uid}`]: { ...failingAppEntry.request },
    },
    bloodRequests: [],
  };
  const { adapter, loggedErrors } = makeFakeAdapter(store);
  adapter.serverTime = () => serverTimestamp();

  const result = await approveBloodBankAccount({
    entry: failingAppEntry,
    adminUid: 'ZUIT81be6Tgsjh3c9d0uJqHfXG02',
    adapter,
  });

  assert.equal(result.ok, true);
  assert.equal(result.coreCompleted, true);
  assert.equal(loggedErrors.length, 0);

  const createdBank = store.docs[`blood_banks/${uid}`];
  assert.ok(createdBank);
  assertMatchesBloodBanksCreateRules(createdBank, uid);
});

test('regression: UID Z20nZEAa5YQu04FI3GUP3Q6ack12 without user/saved coords or with stale user address still satisfies blood_banks create predicates', async () => {
  const uid = 'Z20nZEAa5YQu04FI3GUP3Q6ack12';
  const larkanaAddress =
    'Larkana, Larkana Taluka, Larkana District, Larkana Division, Sindh, 77150, Pakistan';

  const requestOnlyEntry: ApprovalAccountInput = {
    uid,
    user: {
      uid,
      role: 'blood_bank',
      fullName: 'test',
      phoneNumber: '033151515',
      bloodType: 'O+',
      hospitalName: 'test',
      hospitalLocationAddress: ' ',
      hospitalLatitude: 0,
      hospitalLongitude: 0,
      isAlsoDonor: false,
      createdAt: Timestamp.fromMillis(1_700_000_000_000),
      updatedAt: Timestamp.fromMillis(1_700_000_000_000),
    },
    verified: null,
    request: {
      hospitalId: uid,
      hospitalName: 'test',
      licenseNumber: '',
      city: '',
      phoneNumber: '033151515',
      hospitalLocationAddress: larkanaAddress,
      status: 'pending',
      createdAt: Timestamp.fromMillis(1_700_000_000_000),
      updatedAt: Timestamp.fromMillis(1_700_000_000_000),
    },
    bank: null,
    displayName: 'test',
    contactName: 'test',
    contactEmail: '',
    phoneNumber: '033151515',
    bloodType: 'O+',
  };

  const payloadWithoutCoords = buildBankApprovalData(requestOnlyEntry);
  assertMatchesBloodBanksCreateRules(payloadWithoutCoords, uid);
  assert.equal(payloadWithoutCoords.locationAddress, larkanaAddress);
  assert.equal('licenseNumber' in payloadWithoutCoords, false);
  assert.equal('city' in payloadWithoutCoords, false);

  // When request has Larkana coords and user has stale/invalid 0,0 coords, request coords are preserved
  const entryWithRequestCoords: ApprovalAccountInput = {
    ...requestOnlyEntry,
    request: {
      ...requestOnlyEntry.request!,
      hospitalLatitude: 27.559,
      hospitalLongitude: 68.212,
      city: 'Larkana',
      licenseNumber: 'SHCC-77150',
    },
  };
  const payloadWithRequestCoords = buildBankApprovalData(entryWithRequestCoords);
  assertMatchesBloodBanksCreateRules(payloadWithRequestCoords, uid);
  assert.equal(payloadWithRequestCoords.latitude, 27.559);
  assert.equal(payloadWithRequestCoords.longitude, 68.212);
  assert.equal(payloadWithRequestCoords.city, 'Larkana');
  assert.equal(payloadWithRequestCoords.licenseNumber, 'SHCC-77150');
});


