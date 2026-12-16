import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase.ts';
import type { BloodType } from '../types.ts';
import { VALIDATION_LIMITS } from './bloodCompatibility.ts';

export interface PendingHospitalApplicationData {
  hospitalName: string;
  licenseNumber: string;
  city: string;
  applicantName: string;
  applicantEmail: string;
  phoneNumber: string;
  hospitalLocationAddress?: string;
  hospitalLatitude?: number;
  hospitalLongitude?: number;
  bloodType?: BloodType;
  submittedToFirestore?: boolean;
}

const STORAGE_PREFIX = 'lifeline_pending_hospital_app_';

export function savePendingHospitalApplication(
  uid: string,
  data: PendingHospitalApplicationData
): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${uid}`, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function getPendingHospitalApplication(
  uid: string
): PendingHospitalApplicationData | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingHospitalApplicationData>;
    if (
      typeof parsed.hospitalName === 'string' &&
      typeof parsed.licenseNumber === 'string' &&
      typeof parsed.city === 'string' &&
      typeof parsed.applicantName === 'string' &&
      typeof parsed.phoneNumber === 'string'
    ) {
      return {
        hospitalName: parsed.hospitalName,
        licenseNumber: parsed.licenseNumber,
        city: parsed.city,
        applicantName: parsed.applicantName,
        applicantEmail: typeof parsed.applicantEmail === 'string' ? parsed.applicantEmail : '',
        phoneNumber: parsed.phoneNumber,
        ...(typeof parsed.hospitalLocationAddress === 'string' && parsed.hospitalLocationAddress.trim()
          ? { hospitalLocationAddress: parsed.hospitalLocationAddress }
          : {}),
        ...(typeof parsed.hospitalLatitude === 'number' && typeof parsed.hospitalLongitude === 'number'
          ? {
              hospitalLatitude: parsed.hospitalLatitude,
              hospitalLongitude: parsed.hospitalLongitude,
            }
          : {}),
        ...(parsed.bloodType ? { bloodType: parsed.bloodType } : {}),
        ...(typeof parsed.submittedToFirestore === 'boolean'
          ? { submittedToFirestore: parsed.submittedToFirestore }
          : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearPendingHospitalApplication(uid: string): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.removeItem(`${STORAGE_PREFIX}${uid}`);
  } catch {
    // Ignore storage errors
  }
}

export async function submitHospitalVerificationApplication(
  uid: string,
  data: PendingHospitalApplicationData
): Promise<void> {
  const reqRef = doc(db, 'hospital_verification_requests', uid);
  const existing = await getDoc(reqRef);
  if (existing.exists()) {
    return;
  }

  const payload: Record<string, unknown> = {
    hospitalId: uid,
    hospitalName: data.hospitalName.trim().slice(0, VALIDATION_LIMITS.hospitalNameMax),
    licenseNumber: data.licenseNumber.trim().slice(0, VALIDATION_LIMITS.licenseMax),
    city: data.city.trim().slice(0, VALIDATION_LIMITS.cityMax),
    applicantName: data.applicantName.trim().slice(0, VALIDATION_LIMITS.fullNameMax),
    phoneNumber: data.phoneNumber.trim().slice(0, 30),
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (data.hospitalLocationAddress && data.hospitalLocationAddress.trim()) {
    payload.hospitalLocationAddress = data.hospitalLocationAddress
      .trim()
      .slice(0, VALIDATION_LIMITS.locationAddressMax);
  }
  if (
    typeof data.hospitalLatitude === 'number' &&
    typeof data.hospitalLongitude === 'number'
  ) {
    payload.hospitalLatitude = data.hospitalLatitude;
    payload.hospitalLongitude = data.hospitalLongitude;
  }

  if (data.bloodType) {
    payload.bloodType = data.bloodType;
  }

  const cleanEmail = data.applicantEmail.trim();
  if (cleanEmail.length >= 3) {
    payload.applicantEmail = cleanEmail.slice(0, 254);
  }

  await setDoc(reqRef, payload);
}
