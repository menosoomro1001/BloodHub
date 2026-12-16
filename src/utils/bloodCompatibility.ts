import { Timestamp } from 'firebase/firestore';
import { distanceBetween } from 'geofire-common';
import { BLOOD_TYPES, type BloodRequest, type BloodType, type UrgencyLevel } from '../types.ts';

/**
 * Medically accurate Red Blood Cell (RBC) Donor -> Compatible Recipient matrix.
 * Key = Donor Blood Type, Value = Recipient Blood Types the donor can safely donate to.
 */
export const DONOR_COMPATIBILITY_MAP: Record<BloodType, BloodType[]> = {
  'O-': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
  'O+': ['O+', 'A+', 'B+', 'AB+'],
  'A-': ['A-', 'A+', 'AB-', 'AB+'],
  'A+': ['A+', 'AB+'],
  'B-': ['B-', 'B+', 'AB-', 'AB+'],
  'B+': ['B+', 'AB+'],
  'AB-': ['AB-', 'AB+'],
  'AB+': ['AB+'],
};

export function isDonorCompatible(donorType: BloodType, recipientTypeNeeded: BloodType): boolean {
  return DONOR_COMPATIBILITY_MAP[donorType].includes(recipientTypeNeeded);
}

export function getCompatibleRecipients(donorType: BloodType): BloodType[] {
  return DONOR_COMPATIBILITY_MAP[donorType];
}

export function getCompatibleDonorsFor(recipientTypeNeeded: BloodType): BloodType[] {
  return (Object.keys(DONOR_COMPATIBILITY_MAP) as BloodType[]).filter((donor) =>
    DONOR_COMPATIBILITY_MAP[donor].includes(recipientTypeNeeded)
  );
}

export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km)) return '—';
  if (km < 1) {
    return `${Math.max(0.1, Number(km.toFixed(1)))} km`;
  }
  return `${km.toFixed(1)} km`;
}

export function formatTimeAgo(ts?: Timestamp | null): string {
  if (!ts) return 'Just now';
  const ms = Date.now() - ts.toMillis();
  if (ms < 60_000) return 'Just now';
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? '' : 's'} ago`;
  const days = Math.floor(hrs / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

export function getCooldownDaysRemaining(cooldownUntil?: Timestamp | null): number {
  if (!cooldownUntil) return 0;
  const diffMs = cooldownUntil.toMillis() - Date.now();
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

export const URGENCY_PRIORITY: Record<UrgencyLevel, number> = {
  Critical: 0,
  Urgent: 1,
  Scheduled: 2,
};

export interface ClinicRequestGroup<T extends BloodRequest & { distanceKm: number | null }> {
  clinicKey: string;
  hospitalName: string;
  locationAddress: string;
  latitude: number;
  longitude: number;
  isVerifiedHospital: boolean;
  contactNumber: string;
  distanceKm: number | null;
  highestUrgency: UrgencyLevel;
  bloodTypesSummary: BloodType[];
  compatibleCount: number;
  totalUnitsRemaining: number;
  latestCreatedMillis: number;
  requests: T[];
}

export function normalizeClinicName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function getCompatibilityRank(
  donorBloodType: BloodType | undefined,
  neededBloodType: BloodType
): number {
  if (!donorBloodType) return 1;
  if (neededBloodType === donorBloodType) return 0;
  if (isDonorCompatible(donorBloodType, neededBloodType)) return 1;
  return 2;
}

export function compareRequestsByStatusAndBloodType<T extends BloodRequest>(
  a: T,
  b: T,
  donorBloodType?: BloodType,
  getResponseRank?: (req: T) => number
): number {
  // 1. Urgency status (Critical -> Urgent -> Scheduled)
  const urgencyDiff = URGENCY_PRIORITY[a.urgencyLevel] - URGENCY_PRIORITY[b.urgencyLevel];
  if (urgencyDiff !== 0) return urgencyDiff;

  // 2. Compatibility referenced from the user's selected blood type (exact match -> compatible -> non-compatible)
  if (donorBloodType) {
    const compatDiff =
      getCompatibilityRank(donorBloodType, a.bloodTypeNeeded) -
      getCompatibilityRank(donorBloodType, b.bloodTypeNeeded);
    if (compatDiff !== 0) return compatDiff;
  }

  // 3. Blood Type order
  const btDiff = BLOOD_TYPES.indexOf(a.bloodTypeNeeded) - BLOOD_TYPES.indexOf(b.bloodTypeNeeded);
  if (btDiff !== 0) return btDiff;

  // 4. Optional donor response status rank (open -> pledged/on_the_way -> declined)
  if (getResponseRank) {
    const respDiff = getResponseRank(a) - getResponseRank(b);
    if (respDiff !== 0) return respDiff;
  }

  // 5. Most recently created first
  return (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0);
}

function buildCanonicalClinicKey(req: Pick<BloodRequest, 'hospitalName' | 'latitude' | 'longitude'>): string {
  const norm = normalizeClinicName(req.hospitalName) || 'clinic';
  const latBucket = Math.round(req.latitude * 1000);
  const lngBucket = Math.round(req.longitude * 1000);
  return `${norm}@${latBucket},${lngBucket}`;
}

function clusterRequestsByLocation<T extends BloodRequest>(requests: T[]): T[][] {
  const clusters: T[][] = [];
  requests.forEach((req) => {
    const normName = normalizeClinicName(req.hospitalName);
    const match = clusters.find((cluster) => {
      const anchor = cluster[0];
      const samePin =
        distanceBetween([anchor.latitude, anchor.longitude], [req.latitude, req.longitude]) <= 0.025;
      if (samePin) return true;
      return (
        normalizeClinicName(anchor.hospitalName) === normName &&
        distanceBetween([anchor.latitude, anchor.longitude], [req.latitude, req.longitude]) <= 0.15
      );
    });
    if (match) {
      match.push(req);
    } else {
      clusters.push([req]);
    }
  });
  return clusters;
}

export function buildStableClinicKeyLookup<T extends BloodRequest>(requests: T[]): Map<string, string> {
  const map = new Map<string, string>();
  const clusters = clusterRequestsByLocation(requests);
  clusters.forEach((cluster) => {
    const keyAnchor = [...cluster].sort((a, b) => a.id.localeCompare(b.id))[0];
    const stableKey = buildCanonicalClinicKey(keyAnchor);
    cluster.forEach((req) => {
      map.set(req.id, stableKey);
    });
  });
  return map;
}

export function groupRequestsByClinic<T extends BloodRequest & { distanceKm: number | null }>(
  requests: T[],
  donorBloodType?: BloodType,
  getResponseRank?: (req: T) => number,
  stableClinicKeyMap?: Map<string, string>
): ClinicRequestGroup<T>[] {
  const clusters = clusterRequestsByLocation(requests);

  const groups: ClinicRequestGroup<T>[] = clusters.map((cluster) => {
    const sorted = [...cluster].sort((a, b) =>
      compareRequestsByStatusAndBloodType(a, b, donorBloodType, getResponseRank)
    );
    const primary = sorted[0];
    const verifiedItem = sorted.find((r) => r.isVerifiedHospital);
    const minDistItem = sorted.reduce<T | null>((best, curr) => {
      if (curr.distanceKm === null) return best;
      if (!best || best.distanceKm === null || curr.distanceKm < best.distanceKm) return curr;
      return best;
    }, null);

    const uniqueBloodTypes = Array.from(new Set(sorted.map((r) => r.bloodTypeNeeded))).sort((a, b) => {
      if (donorBloodType) {
        const compatDiff =
          getCompatibilityRank(donorBloodType, a) - getCompatibilityRank(donorBloodType, b);
        if (compatDiff !== 0) return compatDiff;
      }
      return BLOOD_TYPES.indexOf(a) - BLOOD_TYPES.indexOf(b);
    });

    const compatibleCount = donorBloodType
      ? sorted.filter((r) => isDonorCompatible(donorBloodType, r.bloodTypeNeeded)).length
      : sorted.length;

    const totalUnitsRemaining = sorted.reduce((sum, r) => sum + Math.max(0, r.unitsRemaining), 0);
    const latestCreatedMillis = sorted.reduce(
      (maxMs, r) => Math.max(maxMs, r.createdAt?.toMillis() || 0),
      0
    );

    // Deterministic clinicKey anchored by unfiltered clinic cluster when provided so filtering never shifts the open modal key
    const keyAnchor = [...cluster].sort((a, b) => a.id.localeCompare(b.id))[0];
    const resolvedClinicKey =
      stableClinicKeyMap?.get(keyAnchor.id) ||
      stableClinicKeyMap?.get(primary.id) ||
      buildCanonicalClinicKey(keyAnchor);

    return {
      clinicKey: resolvedClinicKey,
      hospitalName: primary.hospitalName,
      locationAddress: primary.locationAddress,
      latitude: primary.latitude,
      longitude: primary.longitude,
      isVerifiedHospital: Boolean(verifiedItem),
      contactNumber: primary.contactNumber,
      distanceKm: minDistItem ? minDistItem.distanceKm : null,
      highestUrgency: primary.urgencyLevel,
      bloodTypesSummary: uniqueBloodTypes,
      compatibleCount,
      totalUnitsRemaining,
      latestCreatedMillis,
      requests: sorted,
    };
  });

  return groups.sort((a, b) => {
    if (a.distanceKm !== null && b.distanceKm !== null) {
      return a.distanceKm - b.distanceKm;
    }
    if (a.distanceKm !== null) return -1;
    if (b.distanceKm !== null) return 1;
    return b.latestCreatedMillis - a.latestCreatedMillis;
  });
}

export const VALIDATION_LIMITS = {
  fullNameMin: 2,
  fullNameMax: 100,
  phoneMin: 6,
  phoneMax: 30,
  phoneRegex: /^([+\s\-()]*[0-9]){6,}[+\s\-()]*$/,
  hospitalNameMin: 2,
  hospitalNameMax: 140,
  licenseMin: 2,
  licenseMax: 80,
  cityMin: 2,
  cityMax: 100,
  patientNameMin: 2,
  patientNameMax: 100,
  medicalReasonMin: 3,
  medicalReasonMax: 500,
  locationAddressMin: 2,
  locationAddressMax: 220,
  arrivalNoteMax: 160,
  unitsMin: 1,
  unitsMax: 20,
  orderUnitsMin: 1,
  orderUnitsMax: 10,
  directTradeUnitsMin: 1,
  directTradeWalkInUnitsMax: 10,
  directTradeUnitsMax: 50,
  inventoryUnitsMin: 0,
  inventoryUnitsMax: 999,
  pricePerUnitMin: 0,
  pricePerUnitMax: 500000,
  doctorSlipNoteMax: 240,
  declineReasonMax: 200,
} as const;

export const DEFAULT_BLOOD_UNIT_PRICE_PKR = 2500;
export const BUY_RESERVATION_WINDOW_MS = 2 * 60 * 60 * 1000;

export function getStockStatus(units: number): 'In Stock' | 'Low Stock' | 'Out of Stock' {
  if (!Number.isFinite(units) || units <= 0) return 'Out of Stock';
  if (units <= 2) return 'Low Stock';
  return 'In Stock';
}

export function createInitialBloodInventory(now: Timestamp) {
  const inventory = {} as Record<
    BloodType,
    { units: number; pricePerUnit: number; exchangeAllowed: boolean; updatedAt: Timestamp }
  >;
  BLOOD_TYPES.forEach((bt) => {
    inventory[bt] = {
      units: 0,
      pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR,
      exchangeAllowed: true,
      updatedAt: now,
    };
  });
  return inventory;
}

export function formatCurrencyPkr(amount?: number | null): string {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return 'PKR 0';
  if (amount === 0) return 'PKR 0 (Waived)';
  return `PKR ${Math.round(amount).toLocaleString()}`;
}

export function formatReservationCountdown(expiresAt?: Timestamp | null, nowMs = Date.now()): {
  expired: boolean;
  label: string;
  remainingMs: number;
} {
  if (!expiresAt) {
    return { expired: false, label: '2h window', remainingMs: BUY_RESERVATION_WINDOW_MS };
  }
  const remainingMs = expiresAt.toMillis() - nowMs;
  if (remainingMs <= 0) {
    return { expired: true, label: 'Expired', remainingMs: 0 };
  }
  const totalSeconds = Math.floor(remainingMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    expired: false,
    label: hours > 0 ? `${hours}h ${pad(minutes)}m ${pad(seconds)}s` : `${pad(minutes)}m ${pad(seconds)}s`,
    remainingMs,
  };
}

export function isValidPhoneNumber(phone: string): boolean {
  const trimmed = phone.trim();
  return (
    trimmed.length >= VALIDATION_LIMITS.phoneMin &&
    trimmed.length <= VALIDATION_LIMITS.phoneMax &&
    VALIDATION_LIMITS.phoneRegex.test(trimmed)
  );
}

const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function randomAlphabetChars(length: number): string {
  let out = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint32Array(length);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i += 1) {
      out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
    }
    return out;
  }
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

export function generateShortCode(prefix: string, length = 4): string {
  return `${prefix.toUpperCase()}-${randomAlphabetChars(length)}`;
}

export function generateBagBatchCode(): string {
  const year = new Date().getFullYear();
  return `BAG-${year}-${randomAlphabetChars(4)}`;
}

export function formatCnicInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 13);
  if (digits.length <= 5) return digits;
  if (digits.length <= 12) return `${digits.slice(0, 5)}-${digits.slice(5)}`;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12)}`;
}

export function isValidCnic(cnic: string): boolean {
  return /^\d{5}-\d{7}-\d$/.test(cnic.trim());
}

function getReceiptTag(kind: 'buy' | 'sell' | 'swap' | 'order' | 'donor'): string {
  if (kind === 'sell') return 'SL';
  if (kind === 'swap') return 'SW';
  if (kind === 'order') return 'OR';
  if (kind === 'donor') return 'DN';
  return 'BY';
}

function getReceiptDateStamp(date = new Date()): string {
  const yy = String(date.getFullYear()).slice(-2);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}

export function generateUniqueReceiptId(
  kind: 'buy' | 'sell' | 'swap' | 'order' | 'donor' = 'buy',
  docId?: string
): string {
  const stamp = getReceiptDateStamp(new Date());
  const tag = getReceiptTag(kind);
  const cleanDoc = (docId || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const docPart = cleanDoc.slice(0, 4).padEnd(4, randomAlphabetChars(4));
  const randomPart = randomAlphabetChars(4);
  return `RCP-${stamp}-${tag}-${docPart}${randomPart}`;
}

export function getFallbackReceiptId(
  docId: string,
  kind: 'buy' | 'sell' | 'swap' | 'order' | 'donor' = 'buy',
  ts?: Timestamp | null
): string {
  const date = ts && typeof ts.toDate === 'function' ? ts.toDate() : new Date();
  const stamp = getReceiptDateStamp(date);
  const tag = getReceiptTag(kind);
  const cleanDoc = docId.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8).padEnd(8, '0');
  return `RCP-${stamp}-${tag}-${cleanDoc}`;
}

export function formatReceiptDateTime(ts?: Timestamp | Date | null): string {
  const date =
    ts instanceof Date
      ? ts
      : ts && typeof ts.toDate === 'function'
        ? ts.toDate()
        : new Date();
  const dateLabel = date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${dateLabel} · ${hh}:${mm}:${ss}`;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface PrintableReceiptSpec {
  receiptId: string;
  referenceCode: string;
  title: string;
  subtitle: string;
  statusLabel: string;
  issuedAt: string;
  bankName: string;
  bankPhone?: string;
  bankAddress?: string;
  counterpartyLabel: string;
  counterpartyName: string;
  counterpartyPhone?: string;
  bloodType: string;
  units: number;
  settlementLabel: string;
  settlementValue: string;
  unitPriceLabel?: string;
  note?: string;
  crossMatchConfirmed?: boolean;
  extraRows?: Array<[string, string]>;
  complianceNote?: string;
}

export function downloadReceiptHtmlFile(spec: PrintableReceiptSpec): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const rows: Array<[string, string]> = [
    ['Unique Receipt ID', spec.receiptId],
    ['Desk / Bag Code', spec.referenceCode],
    ['Status', spec.statusLabel],
    ['Issued Date & Time', spec.issuedAt],
    ['Blood Bank', spec.bankName],
    ...(spec.bankPhone ? [['Bank Contact', spec.bankPhone] as [string, string]] : []),
    ...(spec.bankAddress ? [['Bank Location', spec.bankAddress] as [string, string]] : []),
    [spec.counterpartyLabel, spec.counterpartyName],
    ...(spec.counterpartyPhone
      ? [['Contact Phone', spec.counterpartyPhone] as [string, string]]
      : []),
    ['Blood Type & Quantity', `${spec.bloodType} — ${spec.units} unit${spec.units === 1 ? '' : 's'}`],
    [spec.settlementLabel, spec.settlementValue],
    ...(spec.unitPriceLabel ? [['Unit Rate', spec.unitPriceLabel] as [string, string]] : []),
    ...(spec.extraRows ?? []),
    ...(spec.crossMatchConfirmed !== undefined
      ? [
          [
            'Screening / Cross-Match',
            spec.crossMatchConfirmed ? 'Verified at desk' : 'Pending verification',
          ] as [string, string],
        ]
      : []),
    ...(spec.note ? [['Notes / Reference', spec.note] as [string, string]] : []),
    ...(spec.complianceNote ? [['SBTA Compliance Note', spec.complianceNote] as [string, string]] : []),
  ];

  const rowsHtml = rows
    .map(
      ([label, val]) =>
        `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(val)}</td></tr>`
    )
    .join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Receipt ${escapeHtml(spec.receiptId)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f1f5f9; color: #0f172a; margin: 0; padding: 32px 16px; }
  .sheet { max-width: 640px; margin: 0 auto; background: #ffffff; border: 1.5px solid #cbd5e1; border-radius: 14px; overflow: hidden; }
  .head { padding: 24px 28px; background: #f8fafc; border-bottom: 1.5px solid #e2e8f0; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
  .brand { font-size: 12px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #0f766e; margin-bottom: 6px; }
  h1 { margin: 0; font-size: 20px; font-weight: 800; color: #0f172a; }
  .sub { margin: 4px 0 0; font-size: 13px; color: #475569; }
  .badge { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; font-weight: 800; background: #0f172a; color: #ffffff; padding: 8px 12px; border-radius: 8px; white-space: nowrap; }
  .body { padding: 24px 28px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 0; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
  th { width: 38%; color: #64748b; font-weight: 600; padding-right: 16px; }
  td { color: #0f172a; font-weight: 600; word-break: break-word; }
  .foot { padding: 16px 28px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b; display: flex; justify-content: space-between; gap: 12px; }
  @media print { body { background: #ffffff; padding: 0; } .sheet { border: 1px solid #cbd5e1; } }
</style>
</head>
<body>
  <article class="sheet">
    <header class="head">
      <div>
        <div class="brand">Blood Hub · Official Transaction Receipt</div>
        <h1>${escapeHtml(spec.title)}</h1>
        <p class="sub">${escapeHtml(spec.subtitle)}</p>
      </div>
      <div class="badge">${escapeHtml(spec.receiptId)}</div>
    </header>
    <section class="body">
      <table>
        ${rowsHtml}
      </table>
    </section>
    <footer class="foot">
      <span>Generated by ${escapeHtml(spec.bankName)}</span>
      <span>Verify Receipt ID: ${escapeHtml(spec.receiptId)}</span>
    </footer>
  </article>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `Receipt-${spec.receiptId}.html`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatRequestCode(req: Pick<BloodRequest, 'id' | 'alertCode'>): string {
  return req.alertCode || `LR-${req.id.slice(0, 4).toUpperCase()}`;
}

export function formatMatchCode(matchCode: string | undefined, donorId: string): string {
  return matchCode || `M-${donorId.slice(0, 4).toUpperCase()}`;
}

export function getActualUnitsSupplied(
  req: Pick<BloodRequest, 'unitsRequired' | 'unitsRemaining' | 'unitsFulfilled'>
): number {
  if (typeof req.unitsFulfilled === 'number' && Number.isFinite(req.unitsFulfilled)) {
    return Math.max(0, Math.min(req.unitsRequired, req.unitsFulfilled));
  }
  return Math.max(0, req.unitsRequired - req.unitsRemaining);
}

export function buildDirectionsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${lat},${lng}`)}`;
}

export function formatScheduledDateTime(
  ts?: Timestamp | Date | { seconds: number; nanoseconds?: number } | null
): string | null {
  if (!ts) return null;
  let date: Date | null = null;
  if (ts instanceof Date) {
    date = ts;
  } else if (typeof (ts as Timestamp).toDate === 'function') {
    date = (ts as Timestamp).toDate();
  } else if (typeof (ts as { seconds?: unknown }).seconds === 'number') {
    date = new Date((ts as { seconds: number }).seconds * 1000);
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  const dateLabel = date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${dateLabel} · ${hh}:${mm}`;
}

export async function shareBloodAlert(req: BloodRequest): Promise<'shared' | 'copied' | 'cancelled'> {
  const code = formatRequestCode(req);
  const url = `${window.location.origin}/?alert=${encodeURIComponent(req.id)}`;
  const compatible = getCompatibleDonorsFor(req.bloodTypeNeeded).join(', ');
  const scheduledLabel = req.urgencyLevel === 'Scheduled' ? formatScheduledDateTime(req.scheduledFor) : null;
  const title = `${req.urgencyLevel} ${req.bloodTypeNeeded} Blood Needed — ${req.hospitalName}`;
  const text = [
    `${req.urgencyLevel.toUpperCase()} BLOOD ALERT (${code})`,
    scheduledLabel ? `Scheduled for: ${scheduledLabel}` : null,
    `Needed: ${req.bloodTypeNeeded} (${req.unitsRemaining} unit${req.unitsRemaining === 1 ? '' : 's'} left)`,
    req.patientName ? `Patient: ${req.patientName}` : null,
    `Compatible donors: ${compatible}`,
    `Hospital: ${req.hospitalName}`,
    `Location: ${req.locationAddress}`,
    req.arrivalNote ? `Check-in: ${req.arrivalNote}` : null,
    `Contact: ${req.contactNumber}`,
  ]
    .filter(Boolean)
    .join('\n');

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text, url });
      return 'shared';
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall through to clipboard copy if Web Share is blocked in embedded iframe
    }
  }

  const clipboardText = `${text}\n\nOpen live alert: ${url}`;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(clipboardText);
    return 'copied';
  }

  const textarea = document.createElement('textarea');
  textarea.value = clipboardText;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
  return 'copied';
}
