import { Timestamp } from 'firebase/firestore';

export const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
export type BloodType = (typeof BLOOD_TYPES)[number];

export type CanonicalUserRole = 'personal' | 'blood_bank';
export type LegacyUserRole = 'donor' | 'hospital' | 'requester';
export type UserRole = CanonicalUserRole | LegacyUserRole;

export type UrgencyLevel = 'Critical' | 'Urgent' | 'Scheduled';
export type RequestStatus = 'active' | 'fulfilled' | 'cancelled';
export type PledgeStatus = 'pledged' | 'on_the_way' | 'completed' | 'cancelled' | 'declined';

export type StockStatus = 'In Stock' | 'Low Stock' | 'Out of Stock';
export type BloodOrderType = 'buy' | 'exchange';
export type BloodOrderStatus = 'reserved' | 'pending_swap' | 'completed' | 'declined' | 'expired' | 'cancelled';

export function isBloodBankRole(role?: UserRole | string | null): boolean {
  return role === 'blood_bank' || role === 'hospital';
}

export function isPersonalRole(role?: UserRole | string | null): boolean {
  return !isBloodBankRole(role);
}

export function getDisplayRoleLabel(role?: UserRole | string | null): 'Personal' | 'Blood Bank' {
  return isBloodBankRole(role) ? 'Blood Bank' : 'Personal';
}

export interface UserProfile {
  uid: string;
  role: UserRole;
  fullName: string;
  phoneNumber: string;
  bloodType: BloodType;
  hospitalName?: string;
  hospitalLocationAddress?: string;
  hospitalLatitude?: number;
  hospitalLongitude?: number;
  hospitalLocationPromptSeen?: boolean;
  isAlsoDonor?: boolean;
  email?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface BloodStockEntry {
  units: number;
  pricePerUnit: number;
  exchangeAllowed: boolean;
  updatedAt: Timestamp;
}

export type BloodInventoryMap = Record<BloodType, BloodStockEntry>;

export interface BloodBankRecord {
  bankId: string;
  bankName: string;
  phoneNumber: string;
  licenseNumber?: string;
  city?: string;
  locationAddress: string;
  latitude: number;
  longitude: number;
  geohash: string;
  verified: boolean;
  inventory: BloodInventoryMap;
  stockUpdatedAt: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface BloodOrder {
  id: string;
  orderCode: string;
  receiptId?: string;
  orderType: BloodOrderType;
  status: BloodOrderStatus;
  buyerId: string;
  buyerName: string;
  buyerPhone: string;
  buyerBloodType: BloodType;
  bloodBankId: string;
  bloodBankName: string;
  bloodBankPhone: string;
  bloodBankAddress: string;
  bloodTypeRequested: BloodType;
  units: number;
  unitPrice?: number;
  totalPrice?: number;
  expiresAt?: Timestamp;
  replacementDonorName?: string;
  replacementDonorBloodType?: BloodType;
  isSelfReplacementDonor?: boolean;
  crossMatchConfirmed?: boolean;
  doctorSlipNote?: string;
  declineReason?: string;
  buyerRole?: CanonicalUserRole;
  buyerStockSynced?: boolean;
  buyerStockSyncedAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  completedAt?: Timestamp;
}

export type DirectTradeDirection = 'buy' | 'sell';
export type DirectTradeCounterpartyType = 'walk_in' | 'blood_bank' | 'walk_in_donor';
export type DirectTradeSettlementType = 'cash' | 'exchange';

export interface BloodBankTransaction {
  id: string;
  txCode: string;
  receiptId?: string;
  bankId: string;
  direction: DirectTradeDirection;
  counterpartyType: DirectTradeCounterpartyType;
  counterpartyBankId?: string;
  counterpartyName: string;
  counterpartyPhone: string;
  settlementType: DirectTradeSettlementType;
  bloodType: BloodType;
  units: number;
  unitPrice?: number;
  totalPrice?: number;
  exchangeBloodType?: BloodType;
  exchangeUnits?: number;
  crossMatchConfirmed?: boolean;
  note?: string;
  donorCategory?: 'voluntary' | 'replacement';
  replacementPatientName?: string;
  donorCnic?: string;
  donorAge?: number;
  donorWeightKg?: number;
  donorHemoglobin?: number;
  lastDonationWindow?: 'first_time' | '90_plus_days';
  bagBatchId?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface DonorCooldown {
  donorId: string;
  lastRequestId: string;
  requesterId: string;
  completedAt: Timestamp;
  cooldownUntil: Timestamp;
  updatedAt: Timestamp;
}

export interface DonorActivePledge {
  donorId: string;
  requestId: string;
  updatedAt: Timestamp;
}

export interface VerifiedHospital {
  hospitalId: string;
  hospitalName: string;
  verifiedBy: string;
  verifiedAt: Timestamp;
}

export interface HospitalVerificationRequest {
  hospitalId: string;
  hospitalName: string;
  licenseNumber: string;
  city: string;
  applicantName?: string;
  applicantEmail?: string;
  phoneNumber?: string;
  bloodType?: BloodType;
  hospitalLocationAddress?: string;
  hospitalLatitude?: number;
  hospitalLongitude?: number;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface BloodRequest {
  id: string;
  requesterId: string;
  requesterName: string;
  requesterRole: UserRole;
  isVerifiedHospital: boolean;
  bloodTypeNeeded: BloodType;
  unitsRequired: number;
  unitsRemaining: number;
  unitsFulfilled?: number;
  urgencyLevel: UrgencyLevel;
  medicalReason: string;
  patientName?: string;
  contactNumber: string;
  hospitalName: string;
  locationAddress: string;
  latitude: number;
  longitude: number;
  geohash: string;
  status: RequestStatus;
  alertCode?: string;
  arrivalNote?: string;
  pledgedCount?: number;
  scheduledFor?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface BloodPledge {
  id: string;
  requestId: string;
  requesterId: string;
  donorId: string;
  donorName: string;
  donorPhone: string;
  donorBloodType: BloodType;
  status: PledgeStatus;
  declineReason?: string;
  matchCode?: string;
  etaMinutes?: number;
  arrivingAt?: Timestamp;
  preScreenConfirmed?: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface DonorPledgeMirror {
  id: string;
  requestId: string;
  donorId: string;
  hospitalName: string;
  bloodTypeNeeded: BloodType;
  status: PledgeStatus;
  declineReason?: string;
  matchCode?: string;
  alertCode?: string;
  etaMinutes?: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface DonorDeclinedRequest {
  id: string;
  requestId: string;
  donorId: string;
  hospitalName: string;
  bloodTypeNeeded: BloodType;
  reason: string;
  isCustomReason?: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface NearbyClinic {
  id: string;
  name: string;
  kind: 'Hospital' | 'Clinic';
  address?: string;
  coords: Coordinates;
  distanceKm?: number;
}
