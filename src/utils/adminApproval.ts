import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  deleteDoc,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Query,
  type QuerySnapshot,
  type DocumentSnapshot,
  type Timestamp,
} from 'firebase/firestore';
import { geohashForLocation } from 'geofire-common';
import { handleFirestoreError, OperationType } from '../firebase.ts';
import {
  BLOOD_TYPES,
  type BloodBankRecord,
  type BloodType,
  type HospitalVerificationRequest,
  type UserProfile,
  type VerifiedHospital,
} from '../types.ts';
import {
  DEFAULT_BLOOD_UNIT_PRICE_PKR,
  isValidPhoneNumber,
  VALIDATION_LIMITS,
} from './bloodCompatibility.ts';
import { isWithinPakistan, PAKISTAN_CENTER } from './geolocation.ts';

export interface ApprovalAccountInput {
  uid: string;
  user: UserProfile | null;
  verified: VerifiedHospital | null;
  request: HospitalVerificationRequest | null;
  bank: BloodBankRecord | null;
  displayName: string;
  contactName: string;
  contactEmail: string;
  phoneNumber: string;
  bloodType: BloodType;
}

export type ApprovalStageStatus = 'completed' | 'skipped' | 'warning' | 'failed';

export interface ApprovalStageReport {
  id: string;
  label: string;
  phase: 'inspect' | 'core' | 'optional_sync';
  operationType: OperationType;
  path: string;
  status: ApprovalStageStatus;
  detail: string;
}

export interface ApprovalWorkflowResult {
  ok: boolean;
  coreCompleted: boolean;
  optionalSyncWarning: boolean;
  headline: string;
  stages: ApprovalStageReport[];
  failingOperation?: {
    stageId: string;
    label: string;
    operationType: OperationType;
    path: string;
    message: string;
  };
}

export interface ApprovalFirestoreAdapter {
  getDoc: (ref: DocumentReference<DocumentData>) => Promise<DocumentSnapshot<DocumentData>>;
  setDoc: (ref: DocumentReference<DocumentData>, data: Record<string, unknown>) => Promise<void>;
  updateDoc: (ref: DocumentReference<DocumentData>, data: Record<string, unknown>) => Promise<void>;
  deleteDoc: (ref: DocumentReference<DocumentData>) => Promise<void>;
  getDocs: (q: Query<DocumentData>) => Promise<QuerySnapshot<DocumentData>>;
  docRef: (path: string, ...segments: string[]) => DocumentReference<DocumentData>;
  bloodRequestsByRequesterQuery: (requesterId: string) => Query<DocumentData>;
  logError: (error: unknown, operationType: OperationType, path: string | null) => void;
  nowTimestamp?: () => Timestamp;
  serverTime: () => unknown;
}

export function createFirestoreApprovalAdapter(db: Firestore): ApprovalFirestoreAdapter {
  return {
    getDoc: (ref) => getDoc(ref),
    setDoc: (ref, data) => setDoc(ref, data),
    updateDoc: (ref, data) => updateDoc(ref, data),
    deleteDoc: (ref) => deleteDoc(ref),
    getDocs: (q) => getDocs(q),
    docRef: (path, ...segments) => doc(db, path, ...segments),
    bloodRequestsByRequesterQuery: (requesterId) =>
      query(collection(db, 'blood_requests'), where('requesterId', '==', requesterId), limit(250)),
    logError: (error, operationType, path) => {
      try {
        handleFirestoreError(error, operationType, path);
      } catch {
        // Logged structurally via handleFirestoreError
      }
    },
    serverTime: () => serverTimestamp(),
  };
}

class StageExecutionError extends Error {
  readonly stageId: string;
  readonly label: string;
  readonly phase: ApprovalStageReport['phase'];
  readonly operationType: OperationType;
  readonly path: string;
  readonly causeError: unknown;

  constructor(params: {
    stageId: string;
    label: string;
    phase: ApprovalStageReport['phase'];
    operationType: OperationType;
    path: string;
    causeError: unknown;
  }) {
    const rawMsg =
      params.causeError instanceof Error ? params.causeError.message : String(params.causeError);
    super(`${params.label} (${params.operationType} ${params.path}): ${rawMsg}`);
    this.stageId = params.stageId;
    this.label = params.label;
    this.phase = params.phase;
    this.operationType = params.operationType;
    this.path = params.path;
    this.causeError = params.causeError;
  }
}

function formatErrMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function resolveAccountPayloads(entry: ApprovalAccountInput) {
  const resolvedName = (typeof entry.displayName === 'string' ? entry.displayName : '')
    .trim()
    .slice(0, VALIDATION_LIMITS.hospitalNameMax);
  const safeBankName = resolvedName.length >= 2 ? resolvedName : 'Verified Blood Bank';

  const rawPhoneCandidates = [
    entry.phoneNumber,
    entry.bank?.phoneNumber,
    entry.user?.phoneNumber,
    entry.request?.phoneNumber,
  ];
  const matchedPhone = rawPhoneCandidates
    .map((candidate) =>
      typeof candidate === 'string' ? candidate.replace(/\s+/g, ' ').trim() : ''
    )
    .find((candidate) => isValidPhoneNumber(candidate));
  const safePhone = matchedPhone || '+92 300 0000000';
  const safeBloodType: BloodType = BLOOD_TYPES.includes(entry.bloodType) ? entry.bloodType : 'O+';

  const userLat = entry.user?.hospitalLatitude;
  const userLng = entry.user?.hospitalLongitude;
  const reqLat = entry.request?.hospitalLatitude;
  const reqLng = entry.request?.hospitalLongitude;
  const userCoordsValid =
    typeof userLat === 'number' &&
    typeof userLng === 'number' &&
    isWithinPakistan({ lat: userLat, lng: userLng });
  const requestCoordsValid =
    typeof reqLat === 'number' &&
    typeof reqLng === 'number' &&
    isWithinPakistan({ lat: reqLat, lng: reqLng });
  const hasPakistanCoords = userCoordsValid || requestCoordsValid;
  const lat = userCoordsValid ? userLat : requestCoordsValid ? reqLat : PAKISTAN_CENTER.lat;
  const lng = userCoordsValid ? userLng : requestCoordsValid ? reqLng : PAKISTAN_CENTER.lng;

  const userAddr =
    typeof entry.user?.hospitalLocationAddress === 'string'
      ? entry.user.hospitalLocationAddress.trim()
      : '';
  const reqAddr =
    typeof entry.request?.hospitalLocationAddress === 'string'
      ? entry.request.hospitalLocationAddress.trim()
      : '';
  const cleanCity =
    typeof entry.request?.city === 'string'
      ? entry.request.city.trim().slice(0, VALIDATION_LIMITS.cityMax)
      : '';
  const safeCity = cleanCity.length > 0 ? cleanCity : undefined;
  const fallbackCityAddr = safeCity ? `${safeBankName}, ${safeCity}` : `${safeBankName}, Pakistan`;
  const safeAddress = (
    userAddr.length >= 2 ? userAddr : reqAddr.length >= 2 ? reqAddr : fallbackCityAddr
  ).slice(0, VALIDATION_LIMITS.locationAddressMax);

  const cleanFullName = (typeof entry.contactName === 'string' ? entry.contactName : safeBankName)
    .trim()
    .slice(0, VALIDATION_LIMITS.fullNameMax);
  const safeFullName = cleanFullName.length >= 2 ? cleanFullName : 'Blood Bank Coordinator';
  const cleanEmail = (typeof entry.contactEmail === 'string' ? entry.contactEmail : '').trim();
  const safeEmail =
    cleanEmail.length >= 3 && cleanEmail.length <= 254 ? cleanEmail : undefined;

  const cleanLicense =
    typeof entry.request?.licenseNumber === 'string'
      ? entry.request.licenseNumber.trim().slice(0, VALIDATION_LIMITS.licenseMax)
      : '';
  const safeLicense = cleanLicense && cleanLicense !== 'N/A' ? cleanLicense : undefined;

  return {
    safeBankName,
    safePhone,
    safeBloodType,
    hasPakistanCoords,
    lat,
    lng,
    safeAddress,
    safeFullName,
    safeEmail,
    safeLicense,
    safeCity,
  };
}

export function createServerInitialBloodInventory(
  serverTime: () => unknown = () => serverTimestamp()
): Record<
  BloodType,
  { units: number; pricePerUnit: number; exchangeAllowed: boolean; updatedAt: unknown }
> {
  const inventory = {} as Record<
    BloodType,
    { units: number; pricePerUnit: number; exchangeAllowed: boolean; updatedAt: unknown }
  >;
  BLOOD_TYPES.forEach((bt) => {
    inventory[bt] = {
      units: 0,
      pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR,
      exchangeAllowed: true,
      updatedAt: serverTime(),
    };
  });
  return inventory;
}

export function buildBankApprovalData(
  entry: ApprovalAccountInput,
  serverTime: () => unknown = () => serverTimestamp()
): Record<string, unknown> {
  const data = resolveAccountPayloads(entry);
  const bankPayload: Record<string, unknown> = {
    bankId: entry.uid,
    bankName: data.safeBankName,
    phoneNumber: data.safePhone,
    locationAddress:
      data.safeAddress.length >= 2 ? data.safeAddress : `${data.safeBankName}, Pakistan`,
    latitude: data.lat,
    longitude: data.lng,
    geohash: geohashForLocation([data.lat, data.lng]),
    verified: true,
    inventory: createServerInitialBloodInventory(serverTime),
    stockUpdatedAt: serverTime(),
    createdAt: serverTime(),
    updatedAt: serverTime(),
  };
  if (data.safeLicense) {
    bankPayload.licenseNumber = data.safeLicense;
  }
  if (data.safeCity) {
    bankPayload.city = data.safeCity;
  }
  return bankPayload;
}

async function runStage<T>(
  stages: ApprovalStageReport[],
  params: {
    id: string;
    label: string;
    phase: ApprovalStageReport['phase'];
    operationType: OperationType;
    path: string;
    onStageChange?: (label: string) => void;
    run: () => Promise<T>;
    successDetail: (result: T) => string;
  }
): Promise<T> {
  params.onStageChange?.(params.label);
  try {
    const result = await params.run();
    stages.push({
      id: params.id,
      label: params.label,
      phase: params.phase,
      operationType: params.operationType,
      path: params.path,
      status: 'completed',
      detail: params.successDetail(result),
    });
    return result;
  } catch (err) {
    const message = formatErrMessage(err);
    stages.push({
      id: params.id,
      label: params.label,
      phase: params.phase,
      operationType: params.operationType,
      path: params.path,
      status: 'failed',
      detail: message,
    });
    throw new StageExecutionError({
      stageId: params.id,
      label: params.label,
      phase: params.phase,
      operationType: params.operationType,
      path: params.path,
      causeError: err,
    });
  }
}

async function syncBloodRequestsVerificationFlag(params: {
  uid: string;
  isVerifiedHospital: boolean;
  stages: ApprovalStageReport[];
  adapter: ApprovalFirestoreAdapter;
  onStageChange?: (label: string) => void;
}): Promise<{ syncedCount: number; warning?: ApprovalWorkflowResult['failingOperation'] }> {
  const { uid, isVerifiedHospital, stages, adapter, onStageChange } = params;
  const listStageLabel = 'Query optional blood_requests records';
  onStageChange?.(listStageLabel);

  let reqDocs: QuerySnapshot<DocumentData>['docs'] = [];
  try {
    const snap = await adapter.getDocs(adapter.bloodRequestsByRequesterQuery(uid));
    reqDocs = snap.docs;
    stages.push({
      id: 'sync_list_requests',
      label: listStageLabel,
      phase: 'optional_sync',
      operationType: OperationType.LIST,
      path: 'blood_requests',
      status: 'completed',
      detail: `Found ${reqDocs.length} historical request(s) for account`,
    });
  } catch (err) {
    const message = formatErrMessage(err);
    stages.push({
      id: 'sync_list_requests',
      label: listStageLabel,
      phase: 'optional_sync',
      operationType: OperationType.LIST,
      path: 'blood_requests',
      status: 'warning',
      detail: `Skipped optional sync (${OperationType.LIST} blood_requests): ${message}`,
    });
    adapter.logError(err, OperationType.LIST, 'blood_requests');
    return {
      syncedCount: 0,
      warning: {
        stageId: 'sync_list_requests',
        label: listStageLabel,
        operationType: OperationType.LIST,
        path: 'blood_requests',
        message,
      },
    };
  }

  const docsToUpdate = reqDocs.filter(
    (reqDoc) => reqDoc.data()?.isVerifiedHospital !== isVerifiedHospital
  );

  if (docsToUpdate.length === 0) {
    stages.push({
      id: 'sync_update_requests',
      label: 'Sync optional blood_requests badge',
      phase: 'optional_sync',
      operationType: OperationType.UPDATE,
      path: 'blood_requests',
      status: 'skipped',
      detail: 'No blood_requests records needed badge updates',
    });
    return { syncedCount: 0 };
  }

  let updatedCount = 0;
  onStageChange?.(`Sync optional blood_requests (${docsToUpdate.length})`);

  for (const reqDoc of docsToUpdate) {
    const reqPath = `blood_requests/${reqDoc.id}`;
    try {
      await adapter.updateDoc(reqDoc.ref, {
        isVerifiedHospital,
        updatedAt: adapter.serverTime(),
      });
      updatedCount += 1;
    } catch (err) {
      const message = formatErrMessage(err);
      stages.push({
        id: 'sync_update_requests',
        label: 'Sync optional blood_requests badge',
        phase: 'optional_sync',
        operationType: OperationType.UPDATE,
        path: reqPath,
        status: 'warning',
        detail: `Updated ${updatedCount}/${docsToUpdate.length}; stopped at ${OperationType.UPDATE} ${reqPath}: ${message}`,
      });
      adapter.logError(err, OperationType.UPDATE, reqPath);
      return {
        syncedCount: updatedCount,
        warning: {
          stageId: 'sync_update_requests',
          label: 'Sync optional blood_requests badge',
          operationType: OperationType.UPDATE,
          path: reqPath,
          message,
        },
      };
    }
  }

  stages.push({
    id: 'sync_update_requests',
    label: 'Sync optional blood_requests badge',
    phase: 'optional_sync',
    operationType: OperationType.UPDATE,
    path: 'blood_requests',
    status: 'completed',
    detail: `Updated isVerifiedHospital=${String(isVerifiedHospital)} on ${updatedCount} request(s)`,
  });

  return { syncedCount: updatedCount };
}

export async function approveBloodBankAccount(params: {
  entry: ApprovalAccountInput;
  adminUid: string;
  adapter: ApprovalFirestoreAdapter;
  onStageChange?: (label: string) => void;
}): Promise<ApprovalWorkflowResult> {
  const { entry, adminUid, adapter, onStageChange } = params;
  const stages: ApprovalStageReport[] = [];
  const data = resolveAccountPayloads(entry);

  try {
    // Stage 1: Inspect existing core records (no swallowed errors)
    const userPath = `users/${entry.uid}`;
    const bankPath = `blood_banks/${entry.uid}`;
    const reqPath = `hospital_verification_requests/${entry.uid}`;
    const verifiedPath = `verified_hospitals/${entry.uid}`;

    const userRef = adapter.docRef('users', entry.uid);
    const bankRef = adapter.docRef('blood_banks', entry.uid);
    const reqRef = adapter.docRef('hospital_verification_requests', entry.uid);
    const verifiedRef = adapter.docRef('verified_hospitals', entry.uid);

    const userSnap = await runStage(stages, {
      id: 'inspect_user',
      label: 'Inspect user profile',
      phase: 'inspect',
      operationType: OperationType.GET,
      path: userPath,
      onStageChange,
      run: () => adapter.getDoc(userRef),
      successDetail: (snap) => (snap.exists() ? 'Existing profile found' : 'Profile does not exist yet'),
    });

    const bankSnap = await runStage(stages, {
      id: 'inspect_bank',
      label: 'Inspect blood bank directory record',
      phase: 'inspect',
      operationType: OperationType.GET,
      path: bankPath,
      onStageChange,
      run: () => adapter.getDoc(bankRef),
      successDetail: (snap) => (snap.exists() ? 'Existing blood bank record found' : 'Directory record will be initialized'),
    });

    const reqSnap = await runStage(stages, {
      id: 'inspect_request',
      label: 'Inspect verification application',
      phase: 'inspect',
      operationType: OperationType.GET,
      path: reqPath,
      onStageChange,
      run: () => adapter.getDoc(reqRef),
      successDetail: (snap) => (snap.exists() ? 'Verification application found' : 'No application document found'),
    });

    const verifiedSnap = await runStage(stages, {
      id: 'inspect_verified',
      label: 'Inspect verified registry',
      phase: 'inspect',
      operationType: OperationType.GET,
      path: verifiedPath,
      onStageChange,
      run: () => adapter.getDoc(verifiedRef),
      successDetail: (snap) => (snap.exists() ? 'Verified entry already present' : 'Not yet in verified registry'),
    });

    // Stage 2: Core verification writes (strictly decoupled from optional blood_requests sync)
    if (!userSnap.exists()) {
      const userPayload: Record<string, unknown> = {
        uid: entry.uid,
        role: 'blood_bank',
        fullName: data.safeFullName,
        phoneNumber: data.safePhone,
        bloodType: data.safeBloodType,
        hospitalName: data.safeBankName,
        isAlsoDonor: false,
        createdAt: adapter.serverTime(),
        updatedAt: adapter.serverTime(),
      };
      if (data.safeEmail) {
        userPayload.email = data.safeEmail;
      }
      if (data.safeAddress.length >= 2) {
        userPayload.hospitalLocationAddress = data.safeAddress;
      }
      if (data.hasPakistanCoords) {
        userPayload.hospitalLatitude = data.lat;
        userPayload.hospitalLongitude = data.lng;
        userPayload.hospitalLocationPromptSeen = true;
      }

      await runStage(stages, {
        id: 'write_user',
        label: 'Create Blood Bank user profile',
        phase: 'core',
        operationType: OperationType.CREATE,
        path: userPath,
        onStageChange,
        run: () => adapter.setDoc(userRef, userPayload),
        successDetail: () => 'Created users document with role=blood_bank',
      });
    } else {
      const existingUser = userSnap.data() || {};
      const userUpdate: Record<string, unknown> = {
        role: 'blood_bank',
        hospitalName: data.safeBankName,
        updatedAt: adapter.serverTime(),
      };
      if (data.safeAddress.length >= 2 && !existingUser.hospitalLocationAddress) {
        userUpdate.hospitalLocationAddress = data.safeAddress;
      }
      if (data.hasPakistanCoords && typeof existingUser.hospitalLatitude !== 'number') {
        userUpdate.hospitalLatitude = data.lat;
        userUpdate.hospitalLongitude = data.lng;
        userUpdate.hospitalLocationPromptSeen = true;
      }

      await runStage(stages, {
        id: 'write_user',
        label: 'Update user profile role to Blood Bank',
        phase: 'core',
        operationType: OperationType.UPDATE,
        path: userPath,
        onStageChange,
        run: () => adapter.updateDoc(userRef, userUpdate),
        successDetail: () => 'Updated users document to role=blood_bank',
      });
    }

    if (!bankSnap.exists()) {
      const bankPayload = buildBankApprovalData(entry, adapter.serverTime);

      await runStage(stages, {
        id: 'write_bank',
        label: 'Initialize Blood Bank directory & stock',
        phase: 'core',
        operationType: OperationType.CREATE,
        path: bankPath,
        onStageChange,
        run: () => adapter.setDoc(bankRef, bankPayload),
        successDetail: () => 'Created blood_banks record with verified=true',
      });
    } else {
      const bankUpdate: Record<string, unknown> = {
        verified: true,
        updatedAt: adapter.serverTime(),
      };
      if (data.safeBankName && bankSnap.data()?.bankName !== data.safeBankName) {
        bankUpdate.bankName = data.safeBankName;
      }

      await runStage(stages, {
        id: 'write_bank',
        label: 'Mark Blood Bank directory record verified',
        phase: 'core',
        operationType: OperationType.UPDATE,
        path: bankPath,
        onStageChange,
        run: () => adapter.updateDoc(bankRef, bankUpdate),
        successDetail: () => 'Updated blood_banks record verified=true',
      });
    }

    if (reqSnap.exists()) {
      await runStage(stages, {
        id: 'update_request',
        label: 'Mark verification application approved',
        phase: 'core',
        operationType: OperationType.UPDATE,
        path: reqPath,
        onStageChange,
        run: () =>
          adapter.updateDoc(reqRef, {
            status: 'approved',
            updatedAt: adapter.serverTime(),
          }),
        successDetail: () => 'Updated application status to approved',
      });
    } else {
      stages.push({
        id: 'update_request',
        label: 'Mark verification application approved',
        phase: 'core',
        operationType: OperationType.UPDATE,
        path: reqPath,
        status: 'skipped',
        detail: 'No application document to update',
      });
    }

    const verifiedOp = verifiedSnap.exists() ? OperationType.UPDATE : OperationType.CREATE;
    await runStage(stages, {
      id: 'write_verified',
      label: 'Publish to verified hospitals registry',
      phase: 'core',
      operationType: verifiedOp,
      path: verifiedPath,
      onStageChange,
      run: () =>
        adapter.setDoc(verifiedRef, {
          hospitalId: entry.uid,
          hospitalName: data.safeBankName,
          verifiedBy: adminUid,
          verifiedAt: adapter.serverTime(),
        }),
      successDetail: () =>
        verifiedOp === OperationType.CREATE
          ? 'Created verified_hospitals entry'
          : 'Updated verified_hospitals entry',
    });
  } catch (err) {
    if (err instanceof StageExecutionError) {
      adapter.logError(err.causeError, err.operationType, err.path);
      return {
        ok: false,
        coreCompleted: false,
        optionalSyncWarning: false,
        headline: `Verification failed during "${err.label}" (${err.operationType} ${err.path}): ${formatErrMessage(err.causeError)}`,
        stages,
        failingOperation: {
          stageId: err.stageId,
          label: err.label,
          operationType: err.operationType,
          path: err.path,
          message: formatErrMessage(err.causeError),
        },
      };
    }
    const fallbackMessage = formatErrMessage(err);
    adapter.logError(err, OperationType.WRITE, `verified_hospitals/${entry.uid}`);
    return {
      ok: false,
      coreCompleted: false,
      optionalSyncWarning: false,
      headline: `Verification failed: ${fallbackMessage}`,
      stages,
    };
  }

  // Stage 3: Optional blood_requests synchronization (non-blocking)
  const syncResult = await syncBloodRequestsVerificationFlag({
    uid: entry.uid,
    isVerifiedHospital: true,
    stages,
    adapter,
    onStageChange,
  });

  if (syncResult.warning) {
    return {
      ok: true,
      coreCompleted: true,
      optionalSyncWarning: true,
      headline: `${data.safeBankName} approved and verified. Optional blood_requests sync failed during "${syncResult.warning.label}" (${syncResult.warning.operationType} ${syncResult.warning.path}): ${syncResult.warning.message}`,
      stages,
      failingOperation: syncResult.warning,
    };
  }

  return {
    ok: true,
    coreCompleted: true,
    optionalSyncWarning: false,
    headline:
      syncResult.syncedCount > 0
        ? `${data.safeBankName} approved and verified — Blood Bank inventory board activated and ${syncResult.syncedCount} request(s) synced.`
        : `${data.safeBankName} approved and verified — Blood Bank inventory board activated.`,
    stages,
  };
}

export async function revokeOrDeclineBloodBankAccount(params: {
  entry: ApprovalAccountInput;
  adapter: ApprovalFirestoreAdapter;
  onStageChange?: (label: string) => void;
}): Promise<ApprovalWorkflowResult> {
  const { entry, adapter, onStageChange } = params;
  const stages: ApprovalStageReport[] = [];
  const resolvedName = (entry.displayName || '').trim().slice(0, VALIDATION_LIMITS.hospitalNameMax);
  const safeBankName = resolvedName.length >= 2 ? resolvedName : 'Blood Bank Account';

  const verifiedPath = `verified_hospitals/${entry.uid}`;
  const bankPath = `blood_banks/${entry.uid}`;
  const reqPath = `hospital_verification_requests/${entry.uid}`;

  const verifiedRef = adapter.docRef('verified_hospitals', entry.uid);
  const bankRef = adapter.docRef('blood_banks', entry.uid);
  const reqRef = adapter.docRef('hospital_verification_requests', entry.uid);

  let wasVerified = Boolean(entry.verified);

  try {
    const verifiedSnap = await runStage(stages, {
      id: 'inspect_verified',
      label: 'Inspect verified registry',
      phase: 'inspect',
      operationType: OperationType.GET,
      path: verifiedPath,
      onStageChange,
      run: () => adapter.getDoc(verifiedRef),
      successDetail: (snap) => (snap.exists() ? 'Verified entry exists' : 'No verified entry found'),
    });

    const bankSnap = await runStage(stages, {
      id: 'inspect_bank',
      label: 'Inspect blood bank directory record',
      phase: 'inspect',
      operationType: OperationType.GET,
      path: bankPath,
      onStageChange,
      run: () => adapter.getDoc(bankRef),
      successDetail: (snap) => (snap.exists() ? 'Blood bank record exists' : 'No blood bank record found'),
    });

    const reqSnap = await runStage(stages, {
      id: 'inspect_request',
      label: 'Inspect verification application',
      phase: 'inspect',
      operationType: OperationType.GET,
      path: reqPath,
      onStageChange,
      run: () => adapter.getDoc(reqRef),
      successDetail: (snap) => (snap.exists() ? 'Application record exists' : 'No application record found'),
    });

    wasVerified = verifiedSnap.exists();

    if (wasVerified) {
      await runStage(stages, {
        id: 'delete_verified',
        label: 'Remove from verified hospitals registry',
        phase: 'core',
        operationType: OperationType.DELETE,
        path: verifiedPath,
        onStageChange,
        run: () => adapter.deleteDoc(verifiedRef),
        successDetail: () => 'Deleted verified_hospitals entry',
      });
    } else {
      stages.push({
        id: 'delete_verified',
        label: 'Remove from verified hospitals registry',
        phase: 'core',
        operationType: OperationType.DELETE,
        path: verifiedPath,
        status: 'skipped',
        detail: 'Not listed in verified_hospitals',
      });
    }

    if (bankSnap.exists()) {
      await runStage(stages, {
        id: 'update_bank',
        label: 'Mark Blood Bank directory record unverified',
        phase: 'core',
        operationType: OperationType.UPDATE,
        path: bankPath,
        onStageChange,
        run: () =>
          adapter.updateDoc(bankRef, {
            verified: false,
            updatedAt: adapter.serverTime(),
          }),
        successDetail: () => 'Updated blood_banks verified=false',
      });
    } else {
      stages.push({
        id: 'update_bank',
        label: 'Mark Blood Bank directory record unverified',
        phase: 'core',
        operationType: OperationType.UPDATE,
        path: bankPath,
        status: 'skipped',
        detail: 'No blood_banks record to update',
      });
    }

    if (reqSnap.exists()) {
      await runStage(stages, {
        id: 'write_request',
        label: 'Mark verification application rejected',
        phase: 'core',
        operationType: OperationType.UPDATE,
        path: reqPath,
        onStageChange,
        run: () =>
          adapter.updateDoc(reqRef, {
            status: 'rejected',
            updatedAt: adapter.serverTime(),
          }),
        successDetail: () => 'Updated application status to rejected',
      });
    } else {
      await runStage(stages, {
        id: 'write_request',
        label: 'Record rejected verification status',
        phase: 'core',
        operationType: OperationType.CREATE,
        path: reqPath,
        onStageChange,
        run: () =>
          adapter.setDoc(reqRef, {
            hospitalId: entry.uid,
            hospitalName: safeBankName,
            licenseNumber: 'N/A',
            city: 'Not specified',
            status: 'rejected',
            createdAt: adapter.serverTime(),
            updatedAt: adapter.serverTime(),
          }),
        successDetail: () => 'Created rejected verification record',
      });
    }
  } catch (err) {
    if (err instanceof StageExecutionError) {
      adapter.logError(err.causeError, err.operationType, err.path);
      return {
        ok: false,
        coreCompleted: false,
        optionalSyncWarning: false,
        headline: `Action failed during "${err.label}" (${err.operationType} ${err.path}): ${formatErrMessage(err.causeError)}`,
        stages,
        failingOperation: {
          stageId: err.stageId,
          label: err.label,
          operationType: err.operationType,
          path: err.path,
          message: formatErrMessage(err.causeError),
        },
      };
    }
    const fallbackMessage = formatErrMessage(err);
    adapter.logError(err, OperationType.DELETE, verifiedPath);
    return {
      ok: false,
      coreCompleted: false,
      optionalSyncWarning: false,
      headline: `Unable to update verification status: ${fallbackMessage}`,
      stages,
    };
  }

  const syncResult = await syncBloodRequestsVerificationFlag({
    uid: entry.uid,
    isVerifiedHospital: false,
    stages,
    adapter,
    onStageChange,
  });

  const baseSuccess = wasVerified
    ? `Verification revoked for ${safeBankName}. Removed from live Blood Banks marketplace.`
    : `Rejected Blood Bank application for ${safeBankName}.`;

  if (syncResult.warning) {
    return {
      ok: true,
      coreCompleted: true,
      optionalSyncWarning: true,
      headline: `${baseSuccess} Optional blood_requests sync failed during "${syncResult.warning.label}" (${syncResult.warning.operationType} ${syncResult.warning.path}): ${syncResult.warning.message}`,
      stages,
      failingOperation: syncResult.warning,
    };
  }

  return {
    ok: true,
    coreCompleted: true,
    optionalSyncWarning: false,
    headline: baseSuccess,
    stages,
  };
}
