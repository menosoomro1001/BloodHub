import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { distanceBetween } from 'geofire-common';
import { QRCodeSVG } from 'qrcode.react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  Crosshair,
  ExternalLink,
  Navigation,
  PackageCheck,
  Phone,
  Receipt,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  ShoppingBag,
  X,
  XCircle,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import {
  BLOOD_TYPES,
  type BloodBankRecord,
  type BloodBankTransaction,
  type BloodOrder,
  type BloodType,
  type Coordinates,
  type DirectTradeCounterpartyType,
  type DirectTradeDirection,
  type DirectTradeSettlementType,
  type StockStatus,
  type UserProfile,
} from '../types.ts';
import {
  buildDirectionsUrl,
  BUY_RESERVATION_WINDOW_MS,
  DEFAULT_BLOOD_UNIT_PRICE_PKR,
  formatCnicInput,
  formatCurrencyPkr,
  formatDistanceKm,
  formatTimeAgo,
  generateBagBatchCode,
  generateShortCode,
  generateUniqueReceiptId,
  getFallbackReceiptId,
  getStockStatus,
  isValidCnic,
  isValidPhoneNumber,
  VALIDATION_LIMITS,
} from '../utils/bloodCompatibility.ts';
import { detectBrowserLocation, isWithinPakistan } from '../utils/geolocation.ts';
import { AnimatedModal } from './AnimatedModal.tsx';
import { BloodOrderReceiptContent } from './BloodOrderReceiptModal.tsx';
import { ReservationCountdownBadge, useReservationExpired } from './ReservationCountdownBadge.tsx';
import { TradeReceiptContent } from './TradeReceiptModal.tsx';

interface BloodBankDirectTradeViewProps {
  profile: UserProfile;
  isVerifiedHospital: boolean;
  bankDoc: BloodBankRecord | null;
  bankLoading: boolean;
  bankError: string | null;
  directTransactions: BloodBankTransaction[];
  transactionsError: string | null;
  outgoingBankOrders: BloodOrder[];
  outgoingOrdersError: string | null;
  onGoToInventory: () => void;
  onGoToOrders: () => void;
  onGoToActivity: () => void;
}

type TradeWorkspaceMode = 'counter' | 'partners' | 'ledger';
type PartnerStockFilter = 'all' | 'in_stock' | 'exchange_only';
type LedgerFilter =
  | 'all'
  | 'walk_in'
  | 'blood_bank'
  | 'walk_in_donor'
  | 'buy'
  | 'sell'
  | 'cash'
  | 'exchange';

const SHOW_PARTNER_BLOOD_BANK_FEATURE = false;

interface PartnerBankWithDistance extends BloodBankRecord {
  distanceKm: number | null;
}

function getStockBadgeStyle(status: StockStatus): string {
  if (status === 'In Stock') {
    return 'bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]';
  }
  if (status === 'Low Stock') {
    return 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]';
  }
  return 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]';
}

async function getServerSyncedNowMs(): Promise<number> {
  if (typeof window === 'undefined') return Date.now();
  try {
    const res = await fetch(window.location.href, { method: 'HEAD', cache: 'no-store' });
    const dateHeader = res.headers.get('date');
    if (dateHeader) {
      const parsed = Date.parse(dateHeader);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  } catch {
    // Fallback cleanly to local browser clock
  }
  return Date.now();
}

function OutgoingOrderCountdownAction({
  order,
  busy,
  onCancel,
  onMarkExpired,
}: {
  order: BloodOrder;
  busy: boolean;
  onCancel: (order: BloodOrder) => void;
  onMarkExpired: (order: BloodOrder) => void;
}) {
  const isExpiredHold = useReservationExpired(
    order.expiresAt,
    order.orderType === 'buy' && order.status === 'reserved'
  );

  if (isExpiredHold) {
    return (
      <button
        type="button"
        disabled={busy}
        onClick={() => onMarkExpired(order)}
        className="bh-btn-primary bh-btn-neutral min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
      >
        <Clock className="w-3.5 h-3.5" />
        <span>{busy ? 'Updating...' : 'Mark Expired'}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => onCancel(order)}
      className="bh-btn-primary bh-btn-neutral min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg text-[#DC2626] dark:text-[#F87171] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
    >
      <XCircle className="w-3.5 h-3.5" />
      <span>{busy ? 'Cancelling...' : 'Cancel Order'}</span>
    </button>
  );
}

export function BloodBankDirectTradeView({
  profile,
  isVerifiedHospital,
  bankDoc,
  bankLoading,
  bankError,
  directTransactions,
  transactionsError,
  outgoingBankOrders,
  outgoingOrdersError,
  onGoToInventory,
  onGoToActivity,
}: BloodBankDirectTradeViewProps) {
  const [mode, setMode] = useState<TradeWorkspaceMode>('counter');

  // --- Partner Blood Banks Live Directory ---
  const [partnerBanks, setPartnerBanks] = useState<BloodBankRecord[]>([]);
  const [loadingPartners, setLoadingPartners] = useState(true);
  const [partnersError, setPartnersError] = useState<string | null>(null);
  const [gpsCoords, setGpsCoords] = useState<Coordinates | null>(null);
  const [detectingGps, setDetectingGps] = useState(false);
  const [partnerSearch, setPartnerSearch] = useState('');
  const [partnerBloodFilter, setPartnerBloodFilter] = useState<'All' | BloodType>('All');
  const [partnerStockFilter, setPartnerStockFilter] = useState<PartnerStockFilter>('all');

  // --- Walk-In / Counter Dispatch Issuance & Donor Intake Form State ---
  const [settlementType, setSettlementType] = useState<DirectTradeSettlementType>('cash');
  const [counterpartyType, setCounterpartyType] = useState<DirectTradeCounterpartyType>('walk_in');
  const direction: DirectTradeDirection = counterpartyType === 'walk_in_donor' ? 'buy' : 'sell';
  const [selectedPartnerBankId, setSelectedPartnerBankId] = useState<string>('');
  const [bloodType, setBloodType] = useState<BloodType>('O+');
  const [exchangeBloodType, setExchangeBloodType] = useState<BloodType>('A+');
  const [units, setUnits] = useState<number>(1);
  const [unitPrice, setUnitPrice] = useState<number>(DEFAULT_BLOOD_UNIT_PRICE_PKR);
  const [counterpartyName, setCounterpartyName] = useState('');
  const [counterpartyPhone, setCounterpartyPhone] = useState('');
  const [crossMatchConfirmed, setCrossMatchConfirmed] = useState(true);
  const [note, setNote] = useState('');

  // --- Walk-In Donor Specific State ---
  const [donorCategory, setDonorCategory] = useState<'voluntary' | 'replacement'>('voluntary');
  const [replacementPatientName, setReplacementPatientName] = useState('');
  const [donorCnic, setDonorCnic] = useState('');
  const [donorAge, setDonorAge] = useState('');
  const [donorWeightKg, setDonorWeightKg] = useState('');
  const [donorHemoglobin, setDonorHemoglobin] = useState('');
  const [lastDonationWindow, setLastDonationWindow] = useState<
    'first_time' | '90_plus_days' | 'under_90_days'
  >('first_time');
  const [bagBatchId, setBagBatchId] = useState(() => generateBagBatchCode());
  const [donorHealthCheck, setDonorHealthCheck] = useState(false);
  const [donorTtiConsentCheck, setDonorTtiConsentCheck] = useState(false);
  const [donorIdentityBagCheck, setDonorIdentityBagCheck] = useState(false);

  const [submittingTrade, setSubmittingTrade] = useState(false);
  const [tradeError, setTradeError] = useState('');
  const [tradeSuccessToast, setTradeSuccessToast] = useState('');
  const [latestTxReceipt, setLatestTxReceipt] = useState<BloodBankTransaction | null>(null);
  const [copiedTxCode, setCopiedTxCode] = useState(false);

  // --- Inter-Bank Order Modal State (Buying / Swapping from another Blood Bank) ---
  const [orderModalBank, setOrderModalBank] = useState<PartnerBankWithDistance | null>(null);
  const [orderModalKind, setOrderModalKind] = useState<'buy' | 'exchange'>('buy');
  const [orderBloodType, setOrderBloodType] = useState<BloodType>('O+');
  const [orderUnits, setOrderUnits] = useState<number>(1);
  const [swapOfferBloodType, setSwapOfferBloodType] = useState<BloodType>('O+');
  const [orderCourierName, setOrderCourierName] = useState('');
  const [orderCrossMatch, setOrderCrossMatch] = useState(true);
  const [orderSlipNote, setOrderSlipNote] = useState('');
  const [submittingPartnerOrder, setSubmittingPartnerOrder] = useState(false);
  const [partnerOrderError, setPartnerOrderError] = useState('');
  const [createdPartnerOrder, setCreatedPartnerOrder] = useState<BloodOrder | null>(null);

  // --- Outgoing Order Action / Stock Sync State ---
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [orderSyncToast, setOrderSyncToast] = useState('');
  const [orderSyncError, setOrderSyncError] = useState('');

  // --- Ledger Filtering & Receipt Modal ---
  const [ledgerFilter, setLedgerFilter] = useState<LedgerFilter>('all');
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [receiptModalTx, setReceiptModalTx] = useState<BloodBankTransaction | null>(null);
  const [receiptModalOrder, setReceiptModalOrder] = useState<BloodOrder | null>(null);

  const myBankName = useMemo(
    () =>
      (bankDoc?.bankName?.trim() || profile.hospitalName?.trim() || profile.fullName?.trim() || 'Verified Blood Bank'),
    [bankDoc?.bankName, profile.hospitalName, profile.fullName]
  );

  const myBankPhone = useMemo(() => {
    const candidate = bankDoc?.phoneNumber?.trim() || profile.phoneNumber?.trim() || '';
    return isValidPhoneNumber(candidate) ? candidate : '+92 300 0000000';
  }, [bankDoc?.phoneNumber, profile.phoneNumber]);

  const isBankVerifiedForTrade = Boolean(bankDoc?.verified || isVerifiedHospital);

  // Enforce PKR 0 fee whenever Unit Exchange is active
  useEffect(() => {
    if (settlementType === 'exchange') {
      setUnitPrice(0);
    }
  }, [settlementType]);

  // Subscribe to verified partner Blood Banks (needed for Partner Blood Bank dropdown in Counter Mode)
  useEffect(() => {
    const q = query(
      collection(db, 'blood_banks'),
      where('verified', '==', true),
      limit(100)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: BloodBankRecord[] = snap.docs
          .map((d) => ({
            ...(d.data() as BloodBankRecord),
            bankId: d.id,
          }))
          .filter((b) => b.bankId !== profile.uid && isWithinPakistan({ lat: b.latitude, lng: b.longitude }));
        setPartnerBanks(list);
        setPartnersError(null);
        setLoadingPartners(false);
      },
      (err) => {
        setPartnersError(err instanceof Error ? err.message : 'Unable to load partner Blood Banks.');
        setLoadingPartners(false);
        try {
          handleFirestoreError(err, OperationType.LIST, 'blood_banks');
        } catch {
          // Logged
        }
      }
    );
    return () => unsub();
  }, [profile.uid]);

  const referenceLocation: Coordinates | null = useMemo(() => {
    if (bankDoc && isWithinPakistan({ lat: bankDoc.latitude, lng: bankDoc.longitude })) {
      return { lat: bankDoc.latitude, lng: bankDoc.longitude };
    }
    return gpsCoords;
  }, [bankDoc, gpsCoords]);

  const refreshGps = useCallback(async () => {
    const controller = new AbortController();
    setDetectingGps(true);
    try {
      const res = await detectBrowserLocation(controller.signal);
      if (isWithinPakistan(res.coords)) {
        setGpsCoords(res.coords);
      }
    } catch {
      // Silent GPS fallback
    } finally {
      setDetectingGps(false);
    }
  }, []);

  const processedPartners = useMemo<PartnerBankWithDistance[]>(() => {
    const q = partnerSearch.trim().toLowerCase();
    return partnerBanks
      .map((bank) => ({
        ...bank,
        distanceKm: referenceLocation
          ? distanceBetween([referenceLocation.lat, referenceLocation.lng], [bank.latitude, bank.longitude])
          : null,
      }))
      .filter((bank) => {
        if (q) {
          const matchesQuery =
            bank.bankName.toLowerCase().includes(q) ||
            bank.locationAddress.toLowerCase().includes(q) ||
            (bank.city || '').toLowerCase().includes(q);
          if (!matchesQuery) return false;
        }
        if (partnerBloodFilter !== 'All') {
          const entry = bank.inventory?.[partnerBloodFilter];
          if (!entry || entry.units <= 0) return false;
          if (partnerStockFilter === 'exchange_only' && !entry.exchangeAllowed) return false;
        } else {
          const entries = BLOOD_TYPES.map((bt) => bank.inventory?.[bt]);
          if (partnerStockFilter === 'in_stock' && !entries.some((e) => (e?.units ?? 0) > 0)) {
            return false;
          }
          if (
            partnerStockFilter === 'exchange_only' &&
            !entries.some((e) => (e?.units ?? 0) > 0 && Boolean(e?.exchangeAllowed))
          ) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        if (a.distanceKm !== null && b.distanceKm !== null) {
          return a.distanceKm - b.distanceKm;
        }
        return (b.stockUpdatedAt?.toMillis() || 0) - (a.stockUpdatedAt?.toMillis() || 0);
      });
  }, [partnerBanks, referenceLocation, partnerSearch, partnerBloodFilter, partnerStockFilter]);

  // --- Computed Summary Metrics ---
  const metrics = useMemo(() => {
    const totalStockUnits = BLOOD_TYPES.reduce(
      (sum, bt) => sum + Math.max(0, bankDoc?.inventory?.[bt]?.units ?? 0),
      0
    );
    const inStockTypes = BLOOD_TYPES.filter((bt) => (bankDoc?.inventory?.[bt]?.units ?? 0) > 0).length;

    const directSells = directTransactions.filter((t) => t.direction === 'sell');
    const directBuys = directTransactions.filter((t) => t.direction === 'buy');

    const directSellUnits = directSells.reduce((sum, t) => sum + Math.max(0, t.units), 0);
    const directSellCashPkr = directSells
      .filter((t) => t.settlementType === 'cash')
      .reduce((sum, t) => sum + Math.max(0, t.totalPrice ?? 0), 0);
    const directSellExchangeCount = directSells.filter((t) => t.settlementType === 'exchange').length;

    const directBuyUnits = directBuys.reduce((sum, t) => sum + Math.max(0, t.units), 0);
    const directBuyCashPkr = directBuys
      .filter((t) => t.settlementType === 'cash')
      .reduce((sum, t) => sum + Math.max(0, t.totalPrice ?? 0), 0);
    const directBuyExchangeCount = directBuys.filter((t) => t.settlementType === 'exchange').length;

    const activeOutgoingOrdersCount = outgoingBankOrders.filter(
      (o) => o.status === 'reserved' || o.status === 'pending_swap'
    ).length;
    const pendingReceiptOrdersCount = outgoingBankOrders.filter(
      (o) => o.status === 'completed' && !o.buyerStockSynced
    ).length;

    return {
      totalStockUnits,
      inStockTypes,
      directSellUnits,
      directSellCashPkr,
      directSellExchangeCount,
      directBuyUnits,
      directBuyCashPkr,
      directBuyExchangeCount,
      activeOutgoingOrdersCount,
      pendingReceiptOrdersCount,
    };
  }, [bankDoc, directTransactions, outgoingBankOrders]);

  // --- Walk-In Donor Eligibility Validation ---
  const donorEligibility = useMemo(() => {
    const warnings: string[] = [];
    const ageNum = donorAge.trim() === '' ? null : Number(donorAge);
    const weightNum = donorWeightKg.trim() === '' ? null : Number(donorWeightKg);
    const hbNum = donorHemoglobin.trim() === '' ? null : Number(donorHemoglobin);

    const ageValid =
      ageNum !== null && Number.isInteger(ageNum) && ageNum >= 18 && ageNum <= 59;
    const weightValid =
      weightNum !== null && Number.isFinite(weightNum) && weightNum >= 45 && weightNum <= 300;
    const hbValid =
      hbNum !== null && Number.isFinite(hbNum) && hbNum >= 12.5 && hbNum <= 25;

    if (ageNum !== null && !ageValid) {
      warnings.push('Ineligible: Age must be between 18 and 59 years.');
    }
    if (weightNum !== null && !weightValid) {
      warnings.push('Ineligible: Weight must be at least 45 kg.');
    }
    if (hbNum !== null && !hbValid) {
      warnings.push('Ineligible: Hemoglobin must be at least 12.5 g/dL.');
    }
    if (lastDonationWindow === 'under_90_days') {
      warnings.push('SBTA Rule: Minimum 90-day waiting period required between donations.');
    }

    const vitalsAndWindowEligible =
      ageValid &&
      weightValid &&
      hbValid &&
      lastDonationWindow !== 'under_90_days';

    const checkboxesComplete =
      donorHealthCheck && donorTtiConsentCheck && donorIdentityBagCheck;

    return {
      ageNum,
      weightNum,
      hbNum,
      warnings,
      vitalsAndWindowEligible,
      checkboxesComplete,
      canSubmitDonor: vitalsAndWindowEligible && checkboxesComplete,
    };
  }, [
    donorAge,
    donorWeightKg,
    donorHemoglobin,
    lastDonationWindow,
    donorHealthCheck,
    donorTtiConsentCheck,
    donorIdentityBagCheck,
  ]);

  // --- Live Stock Impact Preview Calculations for Counter Form ---
  const isDonorMode = counterpartyType === 'walk_in_donor';
  const effectiveSettlementType: DirectTradeSettlementType = isDonorMode
    ? 'cash'
    : settlementType;
  const availableSelectedUnits = Math.max(0, bankDoc?.inventory?.[bloodType]?.units ?? 0);
  const roleMaxUnits = isDonorMode
    ? 1
    : counterpartyType === 'blood_bank'
      ? VALIDATION_LIMITS.directTradeUnitsMax
      : VALIDATION_LIMITS.directTradeWalkInUnitsMax;
  const effectiveUnitsCap = isDonorMode
    ? 1
    : availableSelectedUnits > 0
      ? Math.min(roleMaxUnits, availableSelectedUnits)
      : roleMaxUnits;

  useEffect(() => {
    setUnits((prev) => {
      const clamped = Math.max(
        VALIDATION_LIMITS.directTradeUnitsMin,
        Math.min(effectiveUnitsCap, prev)
      );
      return clamped;
    });
  }, [effectiveUnitsCap]);

  const safeUnits = isDonorMode
    ? 1
    : Math.max(
        VALIDATION_LIMITS.directTradeUnitsMin,
        Math.min(effectiveUnitsCap, Math.trunc(Number(units) || 1))
      );
  const safeUnitPrice =
    isDonorMode || effectiveSettlementType === 'exchange'
      ? 0
      : Math.max(
          VALIDATION_LIMITS.pricePerUnitMin,
          Math.min(VALIDATION_LIMITS.pricePerUnitMax, Math.trunc(Number(unitPrice) || 0))
        );
  const totalCashPkr = safeUnitPrice * safeUnits;

  const stockPreview = useMemo(() => {
    const primaryBefore = bankDoc?.inventory?.[bloodType]?.units ?? 0;
    const exchangeBefore = bankDoc?.inventory?.[exchangeBloodType]?.units ?? 0;

    if (counterpartyType === 'walk_in_donor') {
      const primaryAfter = primaryBefore + 1;
      const valid = primaryAfter <= VALIDATION_LIMITS.inventoryUnitsMax;
      return {
        valid,
        issue: !valid
          ? `Adding 1 unit exceeds the 999 unit cap for ${bloodType}.`
          : null,
        rows: [
          {
            bloodType,
            before: primaryBefore,
            after: primaryAfter,
            delta: 1,
            roleLabel: 'Receiving intake',
          },
        ],
      };
    }

    if (effectiveSettlementType === 'cash') {
      const delta = direction === 'sell' ? -safeUnits : safeUnits;
      const primaryAfter = primaryBefore + delta;
      const valid =
        direction === 'sell'
          ? primaryBefore >= safeUnits
          : primaryAfter <= VALIDATION_LIMITS.inventoryUnitsMax;
      return {
        valid,
        issue:
          !valid && direction === 'sell'
            ? `Only ${primaryBefore} unit(s) of ${bloodType} available in stock.`
            : !valid
              ? `Adding ${safeUnits} unit(s) exceeds the 999 unit cap for ${bloodType}.`
              : null,
        rows: [
          {
            bloodType,
            before: primaryBefore,
            after: primaryAfter,
            delta,
            roleLabel: direction === 'sell' ? 'Dispensing out' : 'Adding to stock',
          },
        ],
      };
    }

    // Exchange 1:1
    if (bloodType === exchangeBloodType) {
      const valid = primaryBefore >= safeUnits;
      return {
        valid,
        issue: !valid
          ? `Need at least ${safeUnits} unit(s) of ${bloodType} in stock to process this same-type exchange.`
          : null,
        rows: [
          {
            bloodType,
            before: primaryBefore,
            after: primaryBefore,
            delta: 0,
            roleLabel: `1:1 ${bloodType} exchange (net 0u)`,
          },
        ],
      };
    }

    const primaryDelta = direction === 'sell' ? -safeUnits : safeUnits;
    const exchangeDelta = direction === 'sell' ? safeUnits : -safeUnits;
    const primaryAfter = primaryBefore + primaryDelta;
    const exchangeAfter = exchangeBefore + exchangeDelta;

    let issue: string | null = null;
    if (primaryAfter < 0) {
      issue = `Only ${primaryBefore} unit(s) of ${bloodType} available to dispense.`;
    } else if (exchangeAfter < 0) {
      issue = `Only ${exchangeBefore} unit(s) of ${exchangeBloodType} available to give out in exchange.`;
    } else if (primaryAfter > VALIDATION_LIMITS.inventoryUnitsMax) {
      issue = `Receiving ${safeUnits} unit(s) exceeds the 999 unit cap for ${bloodType}.`;
    } else if (exchangeAfter > VALIDATION_LIMITS.inventoryUnitsMax) {
      issue = `Receiving ${safeUnits} unit(s) exceeds the 999 unit cap for ${exchangeBloodType}.`;
    }

    return {
      valid: !issue,
      issue,
      rows: [
        {
          bloodType,
          before: primaryBefore,
          after: primaryAfter,
          delta: primaryDelta,
          roleLabel: direction === 'sell' ? 'Dispensed out' : 'Received into stock',
        },
        {
          bloodType: exchangeBloodType,
          before: exchangeBefore,
          after: exchangeAfter,
          delta: exchangeDelta,
          roleLabel: direction === 'sell' ? 'Replacement received' : 'Given out in swap',
        },
      ],
    };
  }, [
    bankDoc,
    bloodType,
    exchangeBloodType,
    counterpartyType,
    direction,
    effectiveSettlementType,
    safeUnits,
  ]);

  const handleSelectPartnerForCounter = (partnerId: string) => {
    setSelectedPartnerBankId(partnerId);
    const partner = partnerBanks.find((b) => b.bankId === partnerId);
    if (partner) {
      setCounterpartyName(partner.bankName.slice(0, VALIDATION_LIMITS.hospitalNameMax));
      setCounterpartyPhone(partner.phoneNumber);
    }
  };

  const handleCopyCode = async (code: string) => {
    if (!code) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      setCopiedTxCode(true);
      window.setTimeout(() => setCopiedTxCode(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleSubmitDirectTrade = async (e: React.FormEvent) => {
    e.preventDefault();
    setTradeError('');
    setTradeSuccessToast('');

    if (!isBankVerifiedForTrade) {
      setTradeError('Your Blood Bank must be verified before recording counter dispatches or donor intakes.');
      return;
    }

    const cleanName = counterpartyName.trim();
    const cleanPhone = counterpartyPhone.trim();
    const cleanNote = note.trim().slice(0, VALIDATION_LIMITS.doctorSlipNoteMax);
    const cleanCnic = donorCnic.trim();
    const cleanBagBatchId = bagBatchId.trim().toUpperCase().replace(/[^A-Z0-9\-_]/g, '');
    const cleanReplacementPatient = replacementPatientName.trim().slice(0, VALIDATION_LIMITS.hospitalNameMax);

    if (counterpartyType === 'blood_bank') {
      if (!selectedPartnerBankId || selectedPartnerBankId === profile.uid) {
        setTradeError('Select a verified partner Blood Bank for this inter-bank dispatch.');
        return;
      }
    }

    if (cleanName.length < 2 || cleanName.length > VALIDATION_LIMITS.hospitalNameMax) {
      setTradeError(
        isDonorMode
          ? 'Enter the donor full name (2–140 characters).'
          : 'Enter a valid patient, recipient, or blood bank name (2–140 characters).'
      );
      return;
    }

    if (!isValidPhoneNumber(cleanPhone)) {
      setTradeError('Enter a valid contact phone number (at least 6 digits).');
      return;
    }

    if (isDonorMode) {
      if (!isValidCnic(cleanCnic)) {
        setTradeError('Enter a valid 13-digit CNIC number formatted as 42101-1234567-1.');
        return;
      }
      if (!donorEligibility.canSubmitDonor) {
        setTradeError(
          donorEligibility.warnings[0] ||
            'Verify all donor eligibility vitals, 90-day donation check, and all 3 screening checkboxes.'
        );
        return;
      }
      if (cleanBagBatchId.length < 4 || cleanBagBatchId.length > 40) {
        setTradeError('Enter a valid Bag / Batch ID (4–40 letters, digits, hyphens, or underscores).');
        return;
      }
    }

    if (!stockPreview.valid) {
      setTradeError(stockPreview.issue || 'Insufficient stock or capacity for this counter entry.');
      return;
    }

    setSubmittingTrade(true);
    try {
      const txCode = generateShortCode(isDonorMode ? 'DON' : 'ISS', 4);
      const txCollectionRef = collection(db, 'blood_bank_transactions');
      const newTxRef = doc(txCollectionRef);
      const receiptId = generateUniqueReceiptId(
        isDonorMode ? 'donor' : effectiveSettlementType === 'exchange' ? 'swap' : direction,
        newTxRef.id
      );
      const bankRef = doc(db, 'blood_banks', profile.uid);

      await runTransaction(db, async (tx) => {
        const bankSnap = await tx.get(bankRef);
        if (!bankSnap.exists()) {
          throw new Error('Your blood bank inventory profile is not initialized yet. Open Inventory & Stock first.');
        }

        const freshBank = bankSnap.data() as BloodBankRecord;
        if (!freshBank.verified) {
          throw new Error('Only verified Blood Banks can record SBTA-compliant counter entries.');
        }

        const currentInv = { ...freshBank.inventory };
        const nowTs = Timestamp.now();
        const primaryEntry = currentInv[bloodType] || {
          units: 0,
          pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR,
          exchangeAllowed: true,
          updatedAt: nowTs,
        };

        if (effectiveSettlementType === 'cash') {
          if (direction === 'sell') {
            if (primaryEntry.units < safeUnits) {
              throw new Error(`Only ${primaryEntry.units} unit(s) of ${bloodType} remain in stock.`);
            }
            currentInv[bloodType] = {
              ...primaryEntry,
              units: primaryEntry.units - safeUnits,
              updatedAt: nowTs,
            };
          } else {
            if (primaryEntry.units + safeUnits > VALIDATION_LIMITS.inventoryUnitsMax) {
              throw new Error(`Adding ${safeUnits} unit(s) exceeds the 999 unit limit for ${bloodType}.`);
            }
            currentInv[bloodType] = {
              ...primaryEntry,
              units: primaryEntry.units + safeUnits,
              updatedAt: nowTs,
            };
          }
        } else {
          const exEntry = currentInv[exchangeBloodType] || {
            units: 0,
            pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR,
            exchangeAllowed: true,
            updatedAt: nowTs,
          };

          if (bloodType === exchangeBloodType) {
            if (primaryEntry.units < safeUnits) {
              throw new Error(`Need at least ${safeUnits} unit(s) of ${bloodType} in stock for a same-type swap.`);
            }
          } else if (direction === 'sell') {
            if (primaryEntry.units < safeUnits) {
              throw new Error(`Only ${primaryEntry.units} unit(s) of ${bloodType} remain in stock.`);
            }
            if (exEntry.units + safeUnits > VALIDATION_LIMITS.inventoryUnitsMax) {
              throw new Error(`Receiving ${safeUnits} units exceeds the 999 unit limit for ${exchangeBloodType}.`);
            }
            currentInv[bloodType] = {
              ...primaryEntry,
              units: primaryEntry.units - safeUnits,
              updatedAt: nowTs,
            };
            currentInv[exchangeBloodType] = {
              ...exEntry,
              units: exEntry.units + safeUnits,
              updatedAt: nowTs,
            };
          } else {
            if (exEntry.units < safeUnits) {
              throw new Error(`Only ${exEntry.units} unit(s) of ${exchangeBloodType} available to swap out.`);
            }
            if (primaryEntry.units + safeUnits > VALIDATION_LIMITS.inventoryUnitsMax) {
              throw new Error(`Adding ${safeUnits} units exceeds the 999 unit limit for ${bloodType}.`);
            }
            currentInv[bloodType] = {
              ...primaryEntry,
              units: primaryEntry.units + safeUnits,
              updatedAt: nowTs,
            };
            currentInv[exchangeBloodType] = {
              ...exEntry,
              units: exEntry.units - safeUnits,
              updatedAt: nowTs,
            };
          }
        }

        const donorFields = isDonorMode
          ? {
              donorCategory,
              ...(donorCategory === 'replacement' && cleanReplacementPatient
                ? { replacementPatientName: cleanReplacementPatient }
                : {}),
              donorCnic: cleanCnic,
              donorAge: Math.trunc(donorEligibility.ageNum as number),
              donorWeightKg: Number(donorEligibility.weightNum),
              donorHemoglobin: Number(donorEligibility.hbNum),
              lastDonationWindow: lastDonationWindow as 'first_time' | '90_plus_days',
              bagBatchId: cleanBagBatchId,
            }
          : {};

        const txPayload: Record<string, unknown> = {
          txCode,
          receiptId,
          bankId: profile.uid,
          direction,
          counterpartyType,
          ...(counterpartyType === 'blood_bank' ? { counterpartyBankId: selectedPartnerBankId } : {}),
          counterpartyName: cleanName,
          counterpartyPhone: cleanPhone,
          settlementType: effectiveSettlementType,
          bloodType,
          units: safeUnits,
          ...(effectiveSettlementType === 'cash'
            ? {
                unitPrice: safeUnitPrice,
                totalPrice: totalCashPkr,
              }
            : {
                exchangeBloodType,
                exchangeUnits: safeUnits,
              }),
          crossMatchConfirmed: isDonorMode ? true : crossMatchConfirmed,
          ...donorFields,
          ...(cleanNote ? { note: cleanNote } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        tx.update(bankRef, {
          inventory: currentInv,
          stockUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(newTxRef, txPayload);
      });

      const nowLocal = Timestamp.now();
      const receiptRecord: BloodBankTransaction = {
        id: newTxRef.id,
        txCode,
        receiptId,
        bankId: profile.uid,
        direction,
        counterpartyType,
        ...(counterpartyType === 'blood_bank' ? { counterpartyBankId: selectedPartnerBankId } : {}),
        counterpartyName: cleanName,
        counterpartyPhone: cleanPhone,
        settlementType: effectiveSettlementType,
        bloodType,
        units: safeUnits,
        ...(effectiveSettlementType === 'cash'
          ? { unitPrice: safeUnitPrice, totalPrice: totalCashPkr }
          : { exchangeBloodType, exchangeUnits: safeUnits }),
        crossMatchConfirmed: isDonorMode ? true : crossMatchConfirmed,
        ...(isDonorMode
          ? {
              donorCategory,
              ...(donorCategory === 'replacement' && cleanReplacementPatient
                ? { replacementPatientName: cleanReplacementPatient }
                : {}),
              donorCnic: cleanCnic,
              donorAge: Math.trunc(donorEligibility.ageNum as number),
              donorWeightKg: Number(donorEligibility.weightNum),
              donorHemoglobin: Number(donorEligibility.hbNum),
              lastDonationWindow: lastDonationWindow as 'first_time' | '90_plus_days',
              bagBatchId: cleanBagBatchId,
            }
          : {}),
        ...(cleanNote ? { note: cleanNote } : {}),
        createdAt: nowLocal,
        updatedAt: nowLocal,
      };

      setLatestTxReceipt(receiptRecord);
      setReceiptModalTx(receiptRecord);
      setTradeSuccessToast(
        isDonorMode
          ? `Accepted +1u ${bloodType} donation (${cleanBagBatchId}) — Receipt ${receiptId} issued and stock added.`
          : `Issued ${safeUnits}u ${bloodType} — Receipt ${receiptId} generated and stock synced.`
      );
      setCounterpartyName('');
      setCounterpartyPhone('');
      setSelectedPartnerBankId('');
      setNote('');
      setUnits(1);
      if (isDonorMode) {
        setDonorCnic('');
        setDonorAge('');
        setDonorWeightKg('');
        setDonorHemoglobin('');
        setReplacementPatientName('');
        setLastDonationWindow('first_time');
        setBagBatchId(generateBagBatchCode());
        setDonorHealthCheck(false);
        setDonorTtiConsentCheck(false);
        setDonorIdentityBagCheck(false);
      }
    } catch (err) {
      setTradeError(
        err instanceof Error ? err.message : 'Could not complete direct transaction.'
      );
      try {
        handleFirestoreError(err, OperationType.WRITE, 'blood_bank_transactions');
      } catch {
        // Logged
      }
    } finally {
      setSubmittingTrade(false);
    }
  };

  // --- Partner Bank Direct Dispatch Shortcut ---
  const handleStartDirectSellToPartner = (partner: PartnerBankWithDistance, bt?: BloodType) => {
    setMode('counter');
    setCounterpartyType('blood_bank');
    setSelectedPartnerBankId(partner.bankId);
    setCounterpartyName(partner.bankName.slice(0, VALIDATION_LIMITS.hospitalNameMax));
    setCounterpartyPhone(partner.phoneNumber);
    if (bt) {
      setBloodType(bt);
    }
    setTradeError('');
    setTradeSuccessToast('');
  };

  // --- Inter-Bank Order Modal (Buy / Exchange from another verified Blood Bank) ---
  const openPartnerOrderModal = (
    partner: PartnerBankWithDistance,
    kind: 'buy' | 'exchange',
    preferredType?: BloodType
  ) => {
    const stockedTypes = BLOOD_TYPES.filter((bt) => {
      const entry = partner.inventory?.[bt];
      if (!entry || entry.units <= 0) return false;
      if (kind === 'exchange' && !entry.exchangeAllowed) return false;
      return true;
    });
    const chosen =
      preferredType && stockedTypes.includes(preferredType)
        ? preferredType
        : stockedTypes[0] || 'O+';

    // Default swap offer blood type to a blood type our bank currently stocks if possible
    const myStocked = BLOOD_TYPES.find((bt) => (bankDoc?.inventory?.[bt]?.units ?? 0) > 0) || chosen;

    setOrderModalBank(partner);
    setOrderModalKind(kind);
    setOrderBloodType(chosen);
    setOrderUnits(1);
    setSwapOfferBloodType(myStocked);
    setOrderCourierName(myBankName.slice(0, VALIDATION_LIMITS.fullNameMax));
    setOrderCrossMatch(true);
    setOrderSlipNote('');
    setPartnerOrderError('');
    setCreatedPartnerOrder(null);
  };

  const handleSubmitPartnerOrder = async () => {
    if (!orderModalBank) return;
    setPartnerOrderError('');

    if (!isBankVerifiedForTrade) {
      setPartnerOrderError('Only verified Blood Banks can place inter-bank orders.');
      return;
    }

    const cleanNote = orderSlipNote.trim().slice(0, VALIDATION_LIMITS.doctorSlipNoteMax);
    const cleanCourier = orderCourierName.trim().slice(0, VALIDATION_LIMITS.fullNameMax);
    if (orderModalKind === 'exchange' && cleanCourier.length < VALIDATION_LIMITS.fullNameMin) {
      setPartnerOrderError('Enter the courier or donor representative name (at least 2 characters).');
      return;
    }

    setSubmittingPartnerOrder(true);
    try {
      const freshSnap = await getDoc(doc(db, 'blood_banks', orderModalBank.bankId));
      if (!freshSnap.exists()) {
        setPartnerOrderError('Partner blood bank record is currently unavailable.');
        setSubmittingPartnerOrder(false);
        return;
      }
      const freshPartner = freshSnap.data() as BloodBankRecord;
      if (!freshPartner.verified) {
        setPartnerOrderError('This partner blood bank is not currently verified.');
        setSubmittingPartnerOrder(false);
        return;
      }
      const freshEntry = freshPartner.inventory?.[orderBloodType];
      if (!freshEntry || freshEntry.units < orderUnits) {
        setPartnerOrderError(
          `Only ${freshEntry?.units ?? 0} unit(s) of ${orderBloodType} remain at ${freshPartner.bankName}.`
        );
        setSubmittingPartnerOrder(false);
        return;
      }
      if (orderModalKind === 'exchange' && !freshEntry.exchangeAllowed) {
        setPartnerOrderError(`${freshPartner.bankName} does not allow exchanges for ${orderBloodType}.`);
        setSubmittingPartnerOrder(false);
        return;
      }

      const syncedNowMs = await getServerSyncedNowMs();
      const newOrderRef = doc(collection(db, 'blood_orders'));
      const orderCode = generateShortCode(orderModalKind === 'buy' ? 'IBY' : 'ISW', 3);
      const receiptId = generateUniqueReceiptId(
        orderModalKind === 'buy' ? 'order' : 'swap',
        newOrderRef.id
      );
      const safeBuyerName = myBankName.slice(0, VALIDATION_LIMITS.fullNameMax);
      const safeSafeBuyerName = safeBuyerName.length >= 2 ? safeBuyerName : 'Blood Bank';

      const basePayload = {
        orderCode,
        receiptId,
        orderType: orderModalKind,
        status: orderModalKind === 'buy' ? ('reserved' as const) : ('pending_swap' as const),
        buyerId: profile.uid,
        buyerRole: 'blood_bank' as const,
        buyerName: safeSafeBuyerName,
        buyerPhone: myBankPhone,
        buyerBloodType: profile.bloodType,
        bloodBankId: orderModalBank.bankId,
        bloodBankName: freshPartner.bankName,
        bloodBankPhone: freshPartner.phoneNumber,
        bloodBankAddress: freshPartner.locationAddress,
        bloodTypeRequested: orderBloodType,
        units: Math.trunc(orderUnits),
        crossMatchConfirmed: orderCrossMatch,
        ...(cleanNote ? { doctorSlipNote: cleanNote } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      let expiresAtTs: Timestamp | undefined;
      let finalPayload: Record<string, unknown>;

      if (orderModalKind === 'buy') {
        const liveUnitPrice = Math.trunc(freshEntry.pricePerUnit);
        const liveTotalPrice = liveUnitPrice * Math.trunc(orderUnits);
        expiresAtTs = Timestamp.fromMillis(syncedNowMs + BUY_RESERVATION_WINDOW_MS);
        finalPayload = {
          ...basePayload,
          unitPrice: liveUnitPrice,
          totalPrice: liveTotalPrice,
          expiresAt: expiresAtTs,
        };
      } else {
        finalPayload = {
          ...basePayload,
          replacementDonorName: cleanCourier,
          replacementDonorBloodType: swapOfferBloodType,
          isSelfReplacementDonor: false,
        };
      }

      await setDoc(newOrderRef, finalPayload);

      const nowLocal = Timestamp.fromMillis(syncedNowMs);
      setCreatedPartnerOrder({
        id: newOrderRef.id,
        orderCode,
        receiptId,
        orderType: orderModalKind,
        status: orderModalKind === 'buy' ? 'reserved' : 'pending_swap',
        buyerId: profile.uid,
        buyerRole: 'blood_bank',
        buyerName: safeSafeBuyerName,
        buyerPhone: myBankPhone,
        buyerBloodType: profile.bloodType,
        bloodBankId: orderModalBank.bankId,
        bloodBankName: freshPartner.bankName,
        bloodBankPhone: freshPartner.phoneNumber,
        bloodBankAddress: freshPartner.locationAddress,
        bloodTypeRequested: orderBloodType,
        units: Math.trunc(orderUnits),
        ...(orderModalKind === 'buy'
          ? {
              unitPrice: Math.trunc(freshEntry.pricePerUnit),
              totalPrice: Math.trunc(freshEntry.pricePerUnit) * Math.trunc(orderUnits),
              expiresAt: expiresAtTs,
            }
          : {
              replacementDonorName: cleanCourier,
              replacementDonorBloodType: swapOfferBloodType,
              isSelfReplacementDonor: false,
            }),
        crossMatchConfirmed: orderCrossMatch,
        ...(cleanNote ? { doctorSlipNote: cleanNote } : {}),
        createdAt: nowLocal,
        updatedAt: nowLocal,
      });
    } catch (err) {
      setPartnerOrderError(
        err instanceof Error ? err.message : 'Unable to place inter-bank order.'
      );
      try {
        handleFirestoreError(err, OperationType.CREATE, 'blood_orders');
      } catch {
        // Logged
      }
    } finally {
      setSubmittingPartnerOrder(false);
    }
  };

  // --- Receive Completed Inter-Bank Order Into Own Inventory ---
  const handleReceiveOrderToStock = async (order: BloodOrder) => {
    setBusyOrderId(order.id);
    setOrderSyncError('');
    setOrderSyncToast('');
    try {
      await runTransaction(db, async (tx) => {
        const orderRef = doc(db, 'blood_orders', order.id);
        const myBankRef = doc(db, 'blood_banks', profile.uid);
        const [orderSnap, bankSnap] = await Promise.all([tx.get(orderRef), tx.get(myBankRef)]);

        if (!orderSnap.exists()) {
          throw new Error('This inter-bank order could not be found.');
        }
        if (!bankSnap.exists()) {
          throw new Error('Your Blood Bank inventory record was not found.');
        }

        const freshOrder = orderSnap.data() as Omit<BloodOrder, 'id'>;
        if (freshOrder.buyerId !== profile.uid) {
          throw new Error('Only the ordering Blood Bank can receive units from this order.');
        }
        if (freshOrder.status !== 'completed') {
          throw new Error('Wait for the supplying Blood Bank to mark this order completed first.');
        }
        if (freshOrder.buyerStockSynced) {
          throw new Error('Units from this order have already been added to your inventory.');
        }

        const freshBank = bankSnap.data() as BloodBankRecord;
        const currentInv = { ...freshBank.inventory };
        const nowTs = Timestamp.now();
        const recvType = freshOrder.bloodTypeRequested;
        const recvEntry = currentInv[recvType] || {
          units: 0,
          pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR,
          exchangeAllowed: true,
          updatedAt: nowTs,
        };

        if (freshOrder.orderType === 'buy') {
          if (recvEntry.units + freshOrder.units > VALIDATION_LIMITS.inventoryUnitsMax) {
            throw new Error(`Receiving ${freshOrder.units}u of ${recvType} exceeds the 999 unit cap.`);
          }
          currentInv[recvType] = {
            ...recvEntry,
            units: recvEntry.units + freshOrder.units,
            updatedAt: nowTs,
          };
        } else {
          const giveType = freshOrder.replacementDonorBloodType;
          if (!giveType) {
            throw new Error('Swap replacement blood type is missing from this order.');
          }
          if (giveType !== recvType) {
            const giveEntry = currentInv[giveType];
            if (!giveEntry || giveEntry.units < freshOrder.units) {
              throw new Error(
                `You need at least ${freshOrder.units}u of ${giveType} in stock to settle this swap intake.`
              );
            }
            if (recvEntry.units + freshOrder.units > VALIDATION_LIMITS.inventoryUnitsMax) {
              throw new Error(`Receiving ${freshOrder.units}u of ${recvType} exceeds the 999 unit cap.`);
            }
            currentInv[recvType] = {
              ...recvEntry,
              units: recvEntry.units + freshOrder.units,
              updatedAt: nowTs,
            };
            currentInv[giveType] = {
              ...giveEntry,
              units: giveEntry.units - freshOrder.units,
              updatedAt: nowTs,
            };
          }
        }

        tx.update(myBankRef, {
          inventory: currentInv,
          stockUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.update(orderRef, {
          buyerStockSynced: true,
          buyerStockSyncedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      setOrderSyncToast(
        order.orderType === 'buy'
          ? `Received +${order.units}u ${order.bloodTypeRequested} from ${order.bloodBankName} into live inventory.`
          : `Synced swap ${order.orderCode}: +${order.units}u ${order.bloodTypeRequested} added to live inventory.`
      );
    } catch (err) {
      setOrderSyncError(
        err instanceof Error ? err.message : 'Could not receive order units into inventory.'
      );
      try {
        handleFirestoreError(err, OperationType.WRITE, `blood_orders/${order.id}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleCancelOutgoingOrder = async (order: BloodOrder) => {
    setBusyOrderId(order.id);
    setOrderSyncError('');
    setOrderSyncToast('');
    try {
      await updateDoc(doc(db, 'blood_orders', order.id), {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      setOrderSyncToast(`Cancelled outgoing inter-bank order ${order.orderCode}.`);
    } catch (err) {
      setOrderSyncError(err instanceof Error ? err.message : 'Unable to cancel order.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_orders/${order.id}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleMarkOutgoingOrderExpired = async (order: BloodOrder) => {
    setBusyOrderId(order.id);
    setOrderSyncError('');
    setOrderSyncToast('');
    try {
      await updateDoc(doc(db, 'blood_orders', order.id), {
        status: 'expired',
        updatedAt: serverTimestamp(),
      });
      setOrderSyncToast(`Marked expired reservation ${order.orderCode}.`);
    } catch (err) {
      setOrderSyncError(err instanceof Error ? err.message : 'Unable to mark order expired.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_orders/${order.id}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyOrderId(null);
    }
  };

  const filteredLedger = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return [...directTransactions]
      .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0))
      .filter((tx) => {
        if (ledgerFilter === 'walk_in' && tx.counterpartyType !== 'walk_in') return false;
        if (ledgerFilter === 'blood_bank' && tx.counterpartyType !== 'blood_bank') return false;
        if (ledgerFilter === 'walk_in_donor' && tx.counterpartyType !== 'walk_in_donor') return false;
        if (ledgerFilter === 'buy' && tx.direction !== 'buy') return false;
        if (ledgerFilter === 'sell' && tx.direction !== 'sell') return false;
        if (ledgerFilter === 'cash' && tx.settlementType !== 'cash') return false;
        if (ledgerFilter === 'exchange' && tx.settlementType !== 'exchange') return false;
        if (!q) return true;
        const resolvedReceiptId =
          tx.receiptId ||
          getFallbackReceiptId(
            tx.id,
            tx.counterpartyType === 'walk_in_donor'
              ? 'donor'
              : tx.settlementType === 'exchange'
                ? 'swap'
                : tx.direction,
            tx.createdAt
          );
        return (
          tx.txCode.toLowerCase().includes(q) ||
          resolvedReceiptId.toLowerCase().includes(q) ||
          tx.counterpartyName.toLowerCase().includes(q) ||
          tx.counterpartyPhone.toLowerCase().includes(q) ||
          tx.bloodType.toLowerCase().includes(q) ||
          (tx.bagBatchId || '').toLowerCase().includes(q) ||
          (tx.donorCnic || '').toLowerCase().includes(q) ||
          (tx.exchangeBloodType || '').toLowerCase().includes(q)
        );
      });
  }, [directTransactions, ledgerFilter, ledgerSearch]);

  const sortedOutgoingOrders = useMemo(
    () =>
      [...outgoingBankOrders].sort(
        (a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0)
      ),
    [outgoingBankOrders]
  );

  const recentCounterTrades = useMemo(
    () =>
      [...directTransactions]
        .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0))
        .slice(0, 4),
    [directTransactions]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] flex flex-wrap items-end justify-between gap-4 transition-colors duration-200">
        <div>
          <p className="text-xs font-medium text-[#0F766E] dark:text-[#2DD4BF] mb-1">
            {myBankName} · Sindh Safe Blood Transfusion Act
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
            Counter Dispatch
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            {SHOW_PARTNER_BLOOD_BANK_FEATURE
              ? 'Issue verified blood units to walk-in patients or partner blood banks with regulated screening & processing receipts or 1:1 bag exchanges.'
              : 'Issue verified blood units to walk-in patients with regulated screening & processing receipts or 1:1 bag exchanges.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onGoToInventory}
            className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
          >
            Manage Inventory
          </button>
          <button
            type="button"
            onClick={onGoToActivity}
            className="bh-btn-primary bh-btn-tactical min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
          >
            View Analytics
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <section
        aria-label="Counter Dispatch Summary Metrics"
        className={`grid gap-3.5 ${
          SHOW_PARTNER_BLOOD_BANK_FEATURE ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3'
        }`}
      >
        <div className="bh-card-shell bh-card-hover rounded-xl p-4">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            Live Available Stock
          </div>
          <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
            {bankLoading ? '—' : `${metrics.totalStockUnits}u`}
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
            {metrics.inStockTypes} of 8 types stocked
          </div>
        </div>

        <div className="bh-card-shell bh-card-hover rounded-xl p-4">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            Units Dispatched
          </div>
          <div className="text-2xl font-extrabold text-[#DC2626] dark:text-[#F87171] font-mono-tabular mt-1.5">
            {metrics.directSellUnits}u
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
            {formatCurrencyPkr(metrics.directSellCashPkr)} fees · {metrics.directSellExchangeCount} swaps
          </div>
        </div>

        <div className="bh-card-shell bh-card-hover rounded-xl p-4">
          <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
            Stock Intake &amp; Swaps
          </div>
          <div className="text-2xl font-extrabold text-[#0F766E] dark:text-[#2DD4BF] font-mono-tabular mt-1.5">
            {metrics.directBuyUnits}u
          </div>
          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
            {formatCurrencyPkr(metrics.directBuyCashPkr)} · {metrics.directBuyExchangeCount} swaps
          </div>
        </div>

        {SHOW_PARTNER_BLOOD_BANK_FEATURE && (
          <div className="bh-card-shell bh-card-hover rounded-xl p-4">
            <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
              Inter-Bank Purchases
            </div>
            <div className="text-2xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-1.5">
              {outgoingBankOrders.length}
            </div>
            <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
              {metrics.activeOutgoingOrdersCount} active · {metrics.pendingReceiptOrdersCount} ready to sync
            </div>
          </div>
        )}
      </section>

      {(bankError || transactionsError || outgoingOrdersError) && (
        <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-xs text-[#DC2626] dark:text-[#FCA5A5]">
          {bankError || transactionsError || outgoingOrdersError}
        </div>
      )}

      {/* Segmented Workspace Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
          <button
            type="button"
            onClick={() => setMode('counter')}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors duration-150 whitespace-nowrap shrink-0 ${
              mode === 'counter'
                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
            }`}
          >
            <Receipt
              className={`w-3.5 h-3.5 ${
                mode === 'counter'
                  ? 'text-[#F87171] dark:text-[#DC2626]'
                  : 'text-[#DC2626] dark:text-[#F87171]'
              }`}
            />
            <span>Walk-In Counter</span>
          </button>

          {SHOW_PARTNER_BLOOD_BANK_FEATURE && (
            <button
              type="button"
              onClick={() => setMode('partners')}
              className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors duration-150 whitespace-nowrap shrink-0 ${
                mode === 'partners'
                  ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                  : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
              }`}
            >
              <Building2
                className={`w-3.5 h-3.5 ${
                  mode === 'partners'
                    ? 'text-[#2DD4BF] dark:text-[#0F766E]'
                    : 'text-[#0F766E] dark:text-[#2DD4BF]'
                }`}
              />
              <span>Partner Blood Banks ({partnerBanks.length})</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setMode('ledger')}
            className={`min-h-[36px] px-3.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition-colors duration-150 whitespace-nowrap shrink-0 ${
              mode === 'ledger'
                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
            }`}
          >
            <PackageCheck
              className={`w-3.5 h-3.5 ${
                mode === 'ledger'
                  ? 'text-[#2DD4BF] dark:text-[#0F766E]'
                  : 'text-[#0F766E] dark:text-[#2DD4BF]'
              }`}
            />
            <span>
              {SHOW_PARTNER_BLOOD_BANK_FEATURE
                ? `Trade Ledger & Orders (${directTransactions.length + outgoingBankOrders.length})`
                : `Counter Ledger (${directTransactions.length})`}
            </span>
          </button>
        </div>

        {SHOW_PARTNER_BLOOD_BANK_FEATURE && metrics.pendingReceiptOrdersCount > 0 && mode !== 'ledger' && (
          <button
            type="button"
            onClick={() => setMode('ledger')}
            className="bh-btn-primary bh-btn-tactical min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <PackageCheck className="w-3.5 h-3.5" />
            <span>{metrics.pendingReceiptOrdersCount} Completed Purchase Ready to Sync</span>
          </button>
        )}
      </div>

      {/* MODE 1: WALK-IN & DIRECT COUNTER DESK */}
      {mode === 'counter' && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.9fr)] gap-5 items-start">
          {/* Left: Direct Transaction Form */}
          <div className="bh-bezel">
            <form
              onSubmit={(e) => void handleSubmitDirectTrade(e)}
              className="bh-card-shell rounded-[13px] overflow-hidden"
            >
              <div className="p-5 sm:p-6 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    Clinical Issuance &amp; Dispatch Desk
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                    Issues verified blood units and logs SBTA-compliant screening &amp; processing receipts.
                  </p>
                </div>
              </div>

              <div className="p-5 sm:p-6 space-y-5">
                {tradeError && (
                  <div className="p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#2A1215] border border-[#FECACA] dark:border-[#5C1D24] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                    {tradeError}
                  </div>
                )}

                {tradeSuccessToast && (
                  <div className="p-3 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{tradeSuccessToast}</span>
                  </div>
                )}

                {/* Top Mode Selector: Issued To / Counter Mode */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    Issued To / Counter Mode
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setCounterpartyType('walk_in');
                        setSelectedPartnerBankId('');
                        setTradeError('');
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        counterpartyType === 'walk_in'
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      Patient / Walk-In
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setCounterpartyType('blood_bank');
                        setTradeError('');
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        counterpartyType === 'blood_bank'
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      Partner Blood Bank
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setCounterpartyType('walk_in_donor');
                        setSelectedPartnerBankId('');
                        setTradeError('');
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        counterpartyType === 'walk_in_donor'
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      Walk-In Donor
                    </button>
                  </div>
                </div>

                {!isDonorMode ? (
                  <>
                    {/* Clearance Type */}
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        Clearance Type
                      </label>
                      <div className="grid grid-cols-2 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                        <button
                          type="button"
                          onClick={() => {
                            setSettlementType('cash');
                            setUnitPrice((prev) =>
                              prev === 0 ? DEFAULT_BLOOD_UNIT_PRICE_PKR : prev
                            );
                          }}
                          className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                            settlementType === 'cash'
                              ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                              : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                          }`}
                        >
                          Screening Fee (PKR)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSettlementType('exchange');
                            setUnitPrice(0);
                          }}
                          className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                            settlementType === 'exchange'
                              ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                              : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                          }`}
                        >
                          Unit Exchange
                        </button>
                      </div>
                    </div>

                    {/* Partner Bank Picker if Partner Blood Bank counterparty selected */}
                    {counterpartyType === 'blood_bank' && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-partner-select"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Select Verified Partner Blood Bank
                        </label>
                        <select
                          id="direct-partner-select"
                          value={selectedPartnerBankId}
                          onChange={(e) => handleSelectPartnerForCounter(e.target.value)}
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        >
                          <option value="">Choose a verified blood bank...</option>
                          {partnerBanks.map((partner) => (
                            <option key={partner.bankId} value={partner.bankId}>
                              {partner.bankName}
                              {partner.city ? ` (${partner.city})` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {/* Blood Group Issued, Units & Screening Fee Fields */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-blood-type"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Blood Group Issued
                        </label>
                        <select
                          id="direct-blood-type"
                          value={bloodType}
                          onChange={(e) => setBloodType(e.target.value as BloodType)}
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        >
                          {BLOOD_TYPES.map((bt) => {
                            const avail = bankDoc?.inventory?.[bt]?.units ?? 0;
                            return (
                              <option key={bt} value={bt}>
                                {bt} ({avail}u in stock)
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-units"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          {counterpartyType === 'blood_bank' ? 'Units (1–50)' : 'Units (1–10)'}
                        </label>
                        <input
                          id="direct-units"
                          type="number"
                          min={VALIDATION_LIMITS.directTradeUnitsMin}
                          max={effectiveUnitsCap}
                          value={units}
                          onChange={(e) =>
                            setUnits(
                              Math.max(
                                VALIDATION_LIMITS.directTradeUnitsMin,
                                Math.min(
                                  effectiveUnitsCap,
                                  Math.trunc(Number(e.target.value) || 1)
                                )
                              )
                            )
                          }
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular font-bold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        />
                        <p className="text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8] font-mono-tabular">
                          Available: {availableSelectedUnits}u (max {effectiveUnitsCap}u)
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-unit-price"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Screening &amp; Processing Fee (PKR)
                        </label>
                        <input
                          id="direct-unit-price"
                          type="number"
                          min={0}
                          max={VALIDATION_LIMITS.pricePerUnitMax}
                          value={settlementType === 'exchange' ? 0 : unitPrice}
                          disabled={settlementType === 'exchange'}
                          readOnly={settlementType === 'exchange'}
                          onChange={(e) => {
                            if (settlementType === 'exchange') return;
                            setUnitPrice(
                              Math.max(
                                0,
                                Math.min(
                                  VALIDATION_LIMITS.pricePerUnitMax,
                                  Math.trunc(Number(e.target.value) || 0)
                                )
                              )
                            );
                          }}
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular font-bold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626] disabled:opacity-65 disabled:cursor-not-allowed disabled:bg-[#F1F5F9] dark:disabled:bg-[#171C24]"
                        />
                        <p className="text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8]">
                          Covers blood bag, cross-matching, and mandatory lab screening (HBV, HCV, HIV, Syphilis, Malaria). Blood itself is free.
                        </p>
                      </div>
                    </div>

                    {settlementType === 'exchange' && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-exchange-type"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Incoming Replacement Blood Group (1:1 Swap)
                        </label>
                        <select
                          id="direct-exchange-type"
                          value={exchangeBloodType}
                          onChange={(e) => setExchangeBloodType(e.target.value as BloodType)}
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        >
                          {BLOOD_TYPES.map((bt) => {
                            const avail = bankDoc?.inventory?.[bt]?.units ?? 0;
                            return (
                              <option key={bt} value={bt}>
                                {bt} ({avail}u in stock)
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    )}

                    {/* Recipient Name & Phone */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-counterparty-name"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          {counterpartyType === 'blood_bank'
                            ? 'Partner Blood Bank Name'
                            : 'Patient / Recipient Name'}
                        </label>
                        <input
                          id="direct-counterparty-name"
                          type="text"
                          required
                          maxLength={VALIDATION_LIMITS.hospitalNameMax}
                          value={counterpartyName}
                          onChange={(e) => setCounterpartyName(e.target.value)}
                          placeholder={
                            counterpartyType === 'blood_bank'
                              ? 'Partner Blood Bank name'
                              : 'Full name'
                          }
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-counterparty-phone"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Contact Phone Number
                        </label>
                        <input
                          id="direct-counterparty-phone"
                          type="tel"
                          required
                          maxLength={VALIDATION_LIMITS.phoneMax}
                          value={counterpartyPhone}
                          onChange={(e) => setCounterpartyPhone(e.target.value)}
                          placeholder="+92 300 1234567"
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        />
                      </div>
                    </div>

                    {/* Note & Screening */}
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="direct-trade-note"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Reference / Bag ID / Desk Note (Optional)
                        </label>
                        <input
                          id="direct-trade-note"
                          type="text"
                          maxLength={VALIDATION_LIMITS.doctorSlipNoteMax}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="e.g., Bag ID, cross-match verified, SBTA screening log..."
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        />
                      </div>

                      <label className="flex items-start gap-2.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={crossMatchConfirmed}
                          onChange={(e) => setCrossMatchConfirmed(e.target.checked)}
                          className="mt-0.5 rounded border-[#CBD5E1] text-[#0F766E] focus:ring-[#0F766E]"
                        />
                        <span>
                          Blood screening (HBV, HCV, HIV, Syphilis, Malaria) &amp; cross-match compatibility verified at counter desk.
                        </span>
                      </label>
                    </div>
                  </>
                ) : (
                  <>
                    {/* Walk-In Donor Intake Form */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                          Donation Category
                        </label>
                        <div className="grid grid-cols-2 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                          <button
                            type="button"
                            onClick={() => setDonorCategory('voluntary')}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                              donorCategory === 'voluntary'
                                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                            }`}
                          >
                            Voluntary Donor
                          </button>
                          <button
                            type="button"
                            onClick={() => setDonorCategory('replacement')}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                              donorCategory === 'replacement'
                                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                            }`}
                          >
                            Replacement Donor
                          </button>
                        </div>
                      </div>

                      {donorCategory === 'replacement' ? (
                        <div className="space-y-1.5">
                          <label
                            htmlFor="donor-replacement-patient"
                            className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                          >
                            Replacement For Patient / Ward Name
                          </label>
                          <input
                            id="donor-replacement-patient"
                            type="text"
                            maxLength={VALIDATION_LIMITS.hospitalNameMax}
                            value={replacementPatientName}
                            onChange={(e) => setReplacementPatientName(e.target.value)}
                            placeholder="Optional patient or ward name"
                            className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <label
                            htmlFor="donor-bag-batch"
                            className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                          >
                            Bag / Batch ID
                          </label>
                          <input
                            id="donor-bag-batch"
                            type="text"
                            required
                            maxLength={40}
                            value={bagBatchId}
                            onChange={(e) =>
                              setBagBatchId(e.target.value.toUpperCase().replace(/[^A-Z0-9\-_]/g, ''))
                            }
                            placeholder="BAG-2026-XXXX"
                            className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="donor-blood-type"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Blood Group Donated
                        </label>
                        <select
                          id="donor-blood-type"
                          value={bloodType}
                          onChange={(e) => setBloodType(e.target.value as BloodType)}
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                        >
                          {BLOOD_TYPES.map((bt) => {
                            const avail = bankDoc?.inventory?.[bt]?.units ?? 0;
                            return (
                              <option key={bt} value={bt}>
                                {bt} ({avail}u in stock)
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="donor-units-locked"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Units Collected
                        </label>
                        <input
                          id="donor-units-locked"
                          type="number"
                          value={1}
                          disabled
                          readOnly
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular font-bold bg-[#F1F5F9] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg opacity-75 cursor-not-allowed"
                        />
                        <p className="text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8]">
                          SBTA Rule: Strictly 1 unit (350–450 ml) per donor per visit
                        </p>
                      </div>

                      {donorCategory === 'replacement' ? (
                        <div className="space-y-1.5">
                          <label
                            htmlFor="donor-bag-batch-repl"
                            className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                          >
                            Bag / Batch ID
                          </label>
                          <input
                            id="donor-bag-batch-repl"
                            type="text"
                            required
                            maxLength={40}
                            value={bagBatchId}
                            onChange={(e) =>
                              setBagBatchId(e.target.value.toUpperCase().replace(/[^A-Z0-9\-_]/g, ''))
                            }
                            placeholder="BAG-2026-XXXX"
                            className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <label
                            htmlFor="donor-cnic"
                            className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                          >
                            CNIC Number
                          </label>
                          <input
                            id="donor-cnic"
                            type="text"
                            required
                            maxLength={15}
                            value={donorCnic}
                            onChange={(e) => setDonorCnic(formatCnicInput(e.target.value))}
                            placeholder="42101-1234567-1"
                            className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>
                      )}
                    </div>

                    {/* Donor Name, Phone, and (when replacement selected) CNIC */}
                    <div
                      className={`grid grid-cols-1 gap-4 ${
                        donorCategory === 'replacement' ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                      }`}
                    >
                      <div className="space-y-1.5">
                        <label
                          htmlFor="donor-full-name"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Donor Full Name
                        </label>
                        <input
                          id="donor-full-name"
                          type="text"
                          required
                          maxLength={VALIDATION_LIMITS.hospitalNameMax}
                          value={counterpartyName}
                          onChange={(e) => setCounterpartyName(e.target.value)}
                          placeholder="Full name as on CNIC"
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="donor-phone"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                        >
                          Contact Phone Number
                        </label>
                        <input
                          id="donor-phone"
                          type="tel"
                          required
                          maxLength={VALIDATION_LIMITS.phoneMax}
                          value={counterpartyPhone}
                          onChange={(e) => setCounterpartyPhone(e.target.value)}
                          placeholder="+92 300 1234567"
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                        />
                      </div>

                      {donorCategory === 'replacement' && (
                        <div className="space-y-1.5">
                          <label
                            htmlFor="donor-cnic-repl"
                            className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                          >
                            CNIC Number
                          </label>
                          <input
                            id="donor-cnic-repl"
                            type="text"
                            required
                            maxLength={15}
                            value={donorCnic}
                            onChange={(e) => setDonorCnic(formatCnicInput(e.target.value))}
                            placeholder="42101-1234567-1"
                            className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>
                      )}
                    </div>

                    {/* Pre-Donation Vitals (3 compact side-by-side inputs) */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                          Pre-Donation Vitals (SBTA Eligibility)
                        </span>
                        <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                          18–59 yrs · ≥45 kg · ≥12.5 g/dL
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-3">
                        <div className="space-y-1">
                          <label
                            htmlFor="donor-age"
                            className="block text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]"
                          >
                            Age (Years)
                          </label>
                          <input
                            id="donor-age"
                            type="number"
                            required
                            min={1}
                            max={120}
                            step={1}
                            value={donorAge}
                            onChange={(e) => setDonorAge(e.target.value)}
                            placeholder="18–59"
                            className="bh-input w-full min-h-[38px] px-2.5 py-1.5 text-xs sm:text-sm font-mono-tabular font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor="donor-weight"
                            className="block text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]"
                          >
                            Weight (kg)
                          </label>
                          <input
                            id="donor-weight"
                            type="number"
                            required
                            min={1}
                            max={300}
                            step={0.5}
                            value={donorWeightKg}
                            onChange={(e) => setDonorWeightKg(e.target.value)}
                            placeholder="≥ 45"
                            className="bh-input w-full min-h-[38px] px-2.5 py-1.5 text-xs sm:text-sm font-mono-tabular font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor="donor-hb"
                            className="block text-[11px] font-medium text-[#475569] dark:text-[#94A3B8]"
                          >
                            Hemoglobin (g/dL)
                          </label>
                          <input
                            id="donor-hb"
                            type="number"
                            required
                            min={1}
                            max={25}
                            step={0.1}
                            value={donorHemoglobin}
                            onChange={(e) => setDonorHemoglobin(e.target.value)}
                            placeholder="≥ 12.5"
                            className="bh-input w-full min-h-[38px] px-2.5 py-1.5 text-xs sm:text-sm font-mono-tabular font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Last Donation Check */}
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        Last Donation Check
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                        {(
                          [
                            { id: 'first_time', label: 'First-Time Donor' },
                            { id: '90_plus_days', label: '90+ Days Ago' },
                            { id: 'under_90_days', label: 'Less than 90 days ago' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setLastDonationWindow(opt.id)}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                              lastDonationWindow === opt.id
                                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Inline SBTA Eligibility Warnings */}
                    {donorEligibility.warnings.length > 0 && (
                      <div className="p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#2A1215] border border-[#FECACA] dark:border-[#5C1D24] space-y-1">
                        {donorEligibility.warnings.map((warning) => (
                          <div
                            key={warning}
                            className="text-xs font-medium text-[#B91C1C] dark:text-[#FCA5A5] flex items-center gap-1.5"
                          >
                            <XCircle className="w-3.5 h-3.5 shrink-0" />
                            <span>{warning}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Optional Donor Note */}
                    <div className="space-y-1.5">
                      <label
                        htmlFor="donor-desk-note"
                        className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                      >
                        Phlebotomy / Desk Note (Optional)
                      </label>
                      <input
                        id="donor-desk-note"
                        type="text"
                        maxLength={VALIDATION_LIMITS.doctorSlipNoteMax}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="e.g., Sample vials sealed, post-donation refreshments provided..."
                        className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#15803D]/20 focus:border-[#15803D]"
                      />
                    </div>

                    {/* 3 Required SBTA Verification Checkboxes */}
                    <div className="space-y-2.5 pt-1">
                      <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        Mandatory SBTA Pre-Collection Verification (All 3 Required)
                      </div>

                      <label className="flex items-start gap-2.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={donorHealthCheck}
                          onChange={(e) => setDonorHealthCheck(e.target.checked)}
                          className="mt-0.5 rounded border-[#CBD5E1] text-[#15803D] focus:ring-[#15803D]"
                        />
                        <span>
                          Medical health questionnaire cleared (no fever, hepatitis, recent surgery/tattoo, or medications).
                        </span>
                      </label>

                      <label className="flex items-start gap-2.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={donorTtiConsentCheck}
                          onChange={(e) => setDonorTtiConsentCheck(e.target.checked)}
                          className="mt-0.5 rounded border-[#CBD5E1] text-[#15803D] focus:ring-[#15803D]"
                        />
                        <span>
                          TTI lab sample vials collected (HBV, HCV, HIV, Syphilis, Malaria) &amp; voluntary unpaid consent signed.
                        </span>
                      </label>

                      <label className="flex items-start gap-2.5 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={donorIdentityBagCheck}
                          onChange={(e) => setDonorIdentityBagCheck(e.target.checked)}
                          className="mt-0.5 rounded border-[#CBD5E1] text-[#15803D] focus:ring-[#15803D]"
                        />
                        <span>
                          Donor CNIC verified, pre-donation vitals recorded &amp; sterile 1-unit blood bag labeled with Bag ID.
                        </span>
                      </label>
                    </div>
                  </>
                )}
              </div>

              <div className="px-5 sm:px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                  {isDonorMode ? (
                    <span>
                      Donor Compensation:{' '}
                      <span className="font-bold text-[#15803D] dark:text-[#4ADE80]">
                        PKR 0 (Voluntary Unpaid Donation)
                      </span>
                    </span>
                  ) : settlementType === 'cash' ? (
                    <>
                      <span>Total Screening Fee: </span>
                      <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                        {formatCurrencyPkr(totalCashPkr)}
                      </span>
                    </>
                  ) : (
                    <span>
                      1:1 Swap ({safeUnits}u {bloodType} ↔ {safeUnits}u {exchangeBloodType}) · Total Screening Fee: PKR 0
                    </span>
                  )}
                </div>

                {isDonorMode ? (
                  <button
                    type="submit"
                    disabled={
                      submittingTrade ||
                      !stockPreview.valid ||
                      !donorEligibility.canSubmitDonor ||
                      !isBankVerifiedForTrade
                    }
                    className="bh-btn-primary bg-[#15803D] hover:bg-[#166534] text-white border border-[#166534] min-h-[42px] px-5 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-55"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {submittingTrade ? 'Adding +1u to Stock...' : 'Accept Donation & Add +1u to Stock'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={submittingTrade || !stockPreview.valid || !isBankVerifiedForTrade}
                    className="bh-btn-primary bh-btn-crimson min-h-[42px] px-5 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-2 whitespace-nowrap disabled:opacity-55"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {submittingTrade ? 'Updating Stock...' : 'Confirm Issue & Deduct Stock'}
                    </span>
                  </button>
                )}
              </div>
            </form>
          </div>

          {/* Right Column: Live Stock Delta Preview + Instant Receipt + Recent Feed */}
          <div className="space-y-5">
            {/* Live Stock Impact Preview */}
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden">
                <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    Live Stock Impact Preview
                  </h3>
                  <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    Atomic Sync
                  </span>
                </div>

                <div className="p-5 space-y-3">
                  {stockPreview.rows.map((row) => (
                    <div
                      key={`${row.bloodType}-${row.roleLabel}`}
                      className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-display font-extrabold text-base text-[#0F172A] dark:text-[#F8FAFC]">
                            {row.bloodType}
                          </span>
                          <span className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                            {row.roleLabel}
                          </span>
                        </div>
                      </div>

                      <div className="text-right font-mono-tabular">
                        <div className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                          {row.before}u → {Math.max(0, row.after)}u
                        </div>
                        <div
                          className={`text-[11px] font-semibold ${
                            row.delta > 0
                              ? 'text-[#047857] dark:text-[#34D399]'
                              : row.delta < 0
                                ? 'text-[#DC2626] dark:text-[#F87171]'
                                : 'text-[#64748B] dark:text-[#94A3B8]'
                          }`}
                        >
                          {row.delta > 0 ? `+${row.delta}u` : row.delta < 0 ? `${row.delta}u` : 'No net change'}
                        </div>
                      </div>
                    </div>
                  ))}

                  {stockPreview.issue && (
                    <div className="p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#2A1215] border border-[#FECACA] dark:border-[#5C1D24] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                      {stockPreview.issue}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Instant Receipt Preview (when just created) */}
            {latestTxReceipt && (() => {
              const latestReceiptId =
                latestTxReceipt.receiptId ||
                getFallbackReceiptId(
                  latestTxReceipt.id,
                  latestTxReceipt.counterpartyType === 'walk_in_donor'
                    ? 'donor'
                    : latestTxReceipt.settlementType === 'exchange'
                      ? 'swap'
                      : latestTxReceipt.direction,
                  latestTxReceipt.createdAt
                );
              const isLatestDonor = latestTxReceipt.counterpartyType === 'walk_in_donor';
              return (
                <div className="bh-bezel">
                  <div className="bh-card-shell rounded-[13px] overflow-hidden">
                    <div className="px-5 py-3.5 bg-[#ECFDF5] dark:bg-[#0F2A24] border-b border-[#A7F3D0] dark:border-[#1E4D40] flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-[#047857] dark:text-[#34D399]">
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                        <span>
                          {isLatestDonor
                            ? 'Donor Verified & +1u Added to Stock'
                            : 'Transaction Saved & Stock Updated'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setLatestTxReceipt(null)}
                        aria-label="Dismiss receipt"
                        className="text-[#047857] dark:text-[#34D399] hover:opacity-75"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="p-5 flex items-center justify-between gap-4">
                      <div className="space-y-1 min-w-0">
                        <div className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                          Unique Receipt ID
                        </div>
                        <div className="text-base sm:text-lg font-extrabold font-mono-tabular tracking-wider text-[#0F172A] dark:text-[#F8FAFC] break-all">
                          {latestReceiptId}
                        </div>
                        <div className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                          {isLatestDonor && latestTxReceipt.bagBatchId
                            ? `Bag ID: ${latestTxReceipt.bagBatchId} · Code: ${latestTxReceipt.txCode}`
                            : `Desk Code: ${latestTxReceipt.txCode}`}
                        </div>
                        <div className="text-xs text-[#475569] dark:text-[#94A3B8] truncate">
                          {isLatestDonor
                            ? `Donor Intake +1u ${latestTxReceipt.bloodType} · ${latestTxReceipt.counterpartyName}`
                            : `${latestTxReceipt.direction === 'sell' ? 'Issued' : 'Received'} ${latestTxReceipt.units}u ${latestTxReceipt.bloodType} · ${latestTxReceipt.counterpartyName}`}
                        </div>
                        <div className="text-xs font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                          {isLatestDonor
                            ? 'PKR 0 (Voluntary Unpaid Donation)'
                            : latestTxReceipt.settlementType === 'cash'
                              ? `${formatCurrencyPkr(latestTxReceipt.totalPrice)} screening fee`
                              : `Exchange (${latestTxReceipt.exchangeUnits}u ${latestTxReceipt.exchangeBloodType})`}
                        </div>
                      </div>

                      <div className="p-2 bg-white rounded-xl border border-[#CBD5E1] shrink-0">
                        <QRCodeSVG
                          value={`${latestReceiptId}|${latestTxReceipt.txCode}`}
                          size={72}
                          level="M"
                          bgColor="#FFFFFF"
                          fgColor="#0F172A"
                        />
                      </div>
                    </div>

                    <div className="px-5 py-3 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopyCode(latestReceiptId)}
                        className="bh-btn-primary bh-btn-neutral min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>{copiedTxCode ? 'Copied' : 'Copy Receipt ID'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setReceiptModalTx(latestTxReceipt)}
                        className="text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF] hover:underline"
                      >
                        {isLatestDonor
                          ? 'Open / Print Donor Receipt →'
                          : 'Open / Download Receipt →'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Compact Recent Counter Dispatches / Logs */}
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden">
                <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    Recent Counter Dispatches / Logs
                  </h3>
                  <button
                    type="button"
                    onClick={() => setMode('ledger')}
                    className="text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF] hover:underline"
                  >
                    See All
                  </button>
                </div>

                {recentCounterTrades.length === 0 ? (
                  <div className="p-5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                    No counter dispatches recorded yet. Issue a verified unit on the left.
                  </div>
                ) : (
                  <div className="divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
                    {recentCounterTrades.map((tx) => {
                      const isDonorRow = tx.counterpartyType === 'walk_in_donor';
                      const rowReceiptId =
                        tx.receiptId ||
                        getFallbackReceiptId(
                          tx.id,
                          isDonorRow
                            ? 'donor'
                            : tx.settlementType === 'exchange'
                              ? 'swap'
                              : tx.direction,
                          tx.createdAt
                        );
                      return (
                        <button
                          key={tx.id}
                          type="button"
                          onClick={() => setReceiptModalTx(tx)}
                          className="w-full text-left px-5 py-3 hover:bg-[#F8FAFC] dark:hover:bg-[#171C24] transition-colors flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                              {isDonorRow ? (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-[10px] font-bold text-[#15803D] dark:text-[#4ADE80] whitespace-nowrap">
                                  +1u Donor Intake
                                </span>
                              ) : (
                                <span
                                  className={
                                    tx.direction === 'sell'
                                      ? 'text-[#DC2626] dark:text-[#F87171]'
                                      : 'text-[#15803D] dark:text-[#4ADE80]'
                                  }
                                >
                                  {tx.direction === 'sell' ? 'ISSUED' : 'INTAKE'}
                                </span>
                              )}
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">{tx.bloodType} {tx.units}u</span>
                              <span aria-hidden="true">·</span>
                              <span className="truncate">{tx.counterpartyName}</span>
                            </div>
                            <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] font-mono-tabular mt-0.5 truncate">
                              {rowReceiptId} · {isDonorRow && tx.bagBatchId ? tx.bagBatchId : tx.txCode} · {formatTimeAgo(tx.createdAt)}
                            </div>
                          </div>

                          <div className="text-xs font-mono-tabular font-bold text-[#0F172A] dark:text-[#F8FAFC] shrink-0">
                            {isDonorRow
                              ? 'PKR 0 (Unpaid)'
                              : tx.settlementType === 'cash'
                                ? formatCurrencyPkr(tx.totalPrice)
                                : `↔ ${tx.exchangeBloodType}`}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODE 2: PARTNER BLOOD BANKS (INTER-BANK BUY / SWAP / DIRECT DISPATCH) */}
      {SHOW_PARTNER_BLOOD_BANK_FEATURE && mode === 'partners' && (
        <div className="space-y-5">
          {/* Filters */}
          <div className="bh-card-shell rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={partnerSearch}
                onChange={(e) => setPartnerSearch(e.target.value)}
                placeholder="Search verified Blood Banks by name, city, or street address..."
                className="bh-input w-full min-h-[40px] pl-9 pr-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="Filter partner banks by blood type"
                value={partnerBloodFilter}
                onChange={(e) => setPartnerBloodFilter(e.target.value as 'All' | BloodType)}
                className="bh-input min-h-[40px] px-3 py-2 text-xs font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
              >
                <option value="All">All Blood Types</option>
                {BLOOD_TYPES.map((bt) => (
                  <option key={bt} value={bt}>
                    Has {bt} Stock
                  </option>
                ))}
              </select>

              <div className="inline-flex items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                {(
                  [
                    { id: 'all', label: 'All Banks' },
                    { id: 'in_stock', label: 'In Stock' },
                    { id: 'exchange_only', label: 'Exchangeable' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPartnerStockFilter(opt.id)}
                    className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                      partnerStockFilter === opt.id
                        ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                        : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={detectingGps}
                onClick={() => void refreshGps()}
                className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
              >
                <Crosshair className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
                <span>{detectingGps ? 'Locating...' : 'Refresh Distance'}</span>
              </button>
            </div>
          </div>

          {partnersError && (
            <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-xs text-[#DC2626] dark:text-[#FCA5A5]">
              {partnersError}
            </div>
          )}

          {loadingPartners ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-10 text-center text-sm text-[#64748B] dark:text-[#94A3B8] flex items-center justify-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Loading verified partner Blood Banks...</span>
              </div>
            </div>
          ) : processedPartners.length === 0 ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-10 text-center space-y-2">
                <Building2 className="w-8 h-8 text-[#94A3B8] mx-auto" />
                <div className="text-base font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  No partner Blood Banks match your filters
                </div>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  Try clearing your search or switching back to All Blood Types.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {processedPartners.map((partner) => {
                const conciseArea =
                  partner.city &&
                  partner.locationAddress &&
                  !partner.locationAddress.toLowerCase().includes(partner.city.toLowerCase())
                    ? `${partner.locationAddress}, ${partner.city}`
                    : partner.locationAddress || partner.city || '';

                return (
                  <div key={partner.bankId} className="bh-bezel">
                    <article className="bh-card-shell rounded-[13px] overflow-hidden">
                      <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                            <span className="inline-flex items-center gap-1 font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                              <span>Verified Blood Bank</span>
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 font-mono-tabular">
                              <Clock className="w-3 h-3 shrink-0" />
                              <span>Updated {formatTimeAgo(partner.stockUpdatedAt)}</span>
                            </span>
                          </div>

                          <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] leading-snug">
                            {partner.bankName}
                          </h2>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#475569] dark:text-[#94A3B8]">
                            {conciseArea && <span className="truncate max-w-md">{conciseArea}</span>}
                            {partner.distanceKm !== null && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] whitespace-nowrap">
                                  {formatDistanceKm(partner.distanceKm)} away
                                </span>
                              </>
                            )}
                            {partner.phoneNumber && (
                              <>
                                <span aria-hidden="true">·</span>
                                <a
                                  href={`tel:${partner.phoneNumber}`}
                                  className="inline-flex items-center gap-1 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] whitespace-nowrap"
                                >
                                  <Phone className="w-3 h-3 shrink-0" />
                                  <span>{partner.phoneNumber}</span>
                                </a>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <a
                              href={buildDirectionsUrl(partner.latitude, partner.longitude)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-[#0F766E] dark:text-[#2DD4BF] hover:underline whitespace-nowrap"
                            >
                              <Navigation className="w-3 h-3 shrink-0" />
                              <span>Directions</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleStartDirectSellToPartner(partner)}
                            className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <Send className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                            <span>Sell / Dispatch to Bank</span>
                          </button>
                        </div>
                      </div>

                      <div className="p-4 sm:p-5 grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5">
                        {BLOOD_TYPES.map((bt) => {
                          const entry = partner.inventory?.[bt];
                          const unitsAvail = entry?.units ?? 0;
                          const status = getStockStatus(unitsAvail);
                          const hasStock = unitsAvail > 0;
                          const exchangeOk = hasStock && Boolean(entry?.exchangeAllowed);

                          return (
                            <div
                              key={bt}
                              className={`p-3 rounded-xl border transition-all ${
                                hasStock
                                  ? 'bg-white dark:bg-[#11151B] border-[#DCE2EC] dark:border-[#232A35]'
                                  : 'bg-[#F8FAFC]/60 dark:bg-[#0D1117]/70 border-[#E2E8F0] dark:border-[#1E2530] opacity-55'
                              }`}
                            >
                              <div className="flex items-baseline justify-between gap-1 mb-1.5">
                                <span className="font-display font-extrabold text-base text-[#0F172A] dark:text-[#F8FAFC]">
                                  {bt}
                                </span>
                                <span className="font-mono-tabular text-xs font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                  {unitsAvail}u
                                </span>
                              </div>

                              <div
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold mb-2 ${getStockBadgeStyle(
                                  status
                                )}`}
                              >
                                {status}
                              </div>

                              <div className="text-[11px] font-mono-tabular font-semibold text-[#475569] dark:text-[#94A3B8] truncate">
                                {formatCurrencyPkr(entry?.pricePerUnit)}
                              </div>

                              {hasStock && (
                                <div className="mt-2.5 flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => openPartnerOrderModal(partner, 'buy', bt)}
                                    className="flex-1 min-h-[26px] px-1.5 py-0.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[11px] font-semibold transition-colors"
                                  >
                                    Buy
                                  </button>
                                  {exchangeOk && (
                                    <button
                                      type="button"
                                      onClick={() => openPartnerOrderModal(partner, 'exchange', bt)}
                                      className="flex-1 min-h-[26px] px-1.5 py-0.5 rounded bg-[#334155] dark:bg-[#1E2530] hover:bg-[#1E293B] text-white text-[11px] font-semibold transition-colors"
                                    >
                                      Swap
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </article>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* MODE 3: TRADE LEDGER & OUTGOING INTER-BANK ORDERS */}
      {mode === 'ledger' && (
        <div className="space-y-6">
          {/* Section A: Outgoing Inter-Bank Purchase Orders */}
          {SHOW_PARTNER_BLOOD_BANK_FEATURE && (
          <section aria-label="Outgoing Inter-Bank Orders" className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  Inter-Bank Purchase Orders ({sortedOutgoingOrders.length})
                </h2>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  Orders placed by your bank to acquire or swap blood from partner Blood Banks. Once completed by the partner, receive units directly into your inventory.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMode('partners')}
                className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                Browse Partner Banks
              </button>
            </div>

            {orderSyncToast && (
              <div className="p-3 rounded-xl bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399] flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{orderSyncToast}</span>
              </div>
            )}

            {orderSyncError && (
              <div className="p-3 rounded-xl bg-[#FEF2F2] dark:bg-[#2A1215] border border-[#FECACA] dark:border-[#5C1D24] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                {orderSyncError}
              </div>
            )}

            {sortedOutgoingOrders.length === 0 ? (
              <div className="bh-bezel">
                <div className="bh-card-shell rounded-[13px] p-6 text-center space-y-2.5">
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
                    No outgoing inter-bank purchase orders yet.
                  </p>
                  <button
                    type="button"
                    onClick={() => setMode('partners')}
                    className="bh-btn-primary bh-btn-tactical min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                  >
                    Buy or Swap from Partner Banks
                  </button>
                </div>
              </div>
            ) : (
              <div className="bh-bezel">
                <div className="bh-card-shell rounded-[13px] overflow-hidden divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
                  {sortedOutgoingOrders.map((order) => {
                    const isActive = order.status === 'reserved' || order.status === 'pending_swap';
                    const isCompleted = order.status === 'completed';

                    return (
                      <div
                        key={order.id}
                        className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                            <span className="font-mono-tabular font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                              {order.orderCode}
                            </span>
                            <span aria-hidden="true" className="text-[#94A3B8]">·</span>
                            <span className="font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                              {order.orderType === 'buy' ? 'Cash Purchase' : 'Unit Exchange'}
                            </span>
                            <span aria-hidden="true" className="text-[#94A3B8]">·</span>
                            <span className="font-mono-tabular font-bold text-[#DC2626] dark:text-[#F87171]">
                              {order.bloodTypeRequested} · {order.units}u
                            </span>
                            {order.orderType === 'buy' ? (
                              <>
                                <span aria-hidden="true" className="text-[#94A3B8]">·</span>
                                <span className="font-mono-tabular text-[#0F172A] dark:text-[#F8FAFC]">
                                  {formatCurrencyPkr(order.totalPrice)}
                                </span>
                              </>
                            ) : (
                              <>
                                <span aria-hidden="true" className="text-[#94A3B8]">·</span>
                                <span className="font-mono-tabular text-[#0F766E] dark:text-[#2DD4BF]">
                                  Offering {order.units}u {order.replacementDonorBloodType}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                            {order.bloodBankName}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B] dark:text-[#94A3B8]">
                            <span>{order.bloodBankAddress}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">{order.bloodBankPhone}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">{formatTimeAgo(order.createdAt)}</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {order.orderType === 'buy' && order.status === 'reserved' && order.expiresAt && (
                            <ReservationCountdownBadge expiresAt={order.expiresAt} variant="dashboard" />
                          )}

                          <button
                            type="button"
                            onClick={() => setReceiptModalOrder(order)}
                            className="bh-btn-primary bh-btn-neutral min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg whitespace-nowrap"
                          >
                            Pass / Code
                          </button>

                          {isActive && (
                            <OutgoingOrderCountdownAction
                              order={order}
                              busy={busyOrderId === order.id}
                              onCancel={handleCancelOutgoingOrder}
                              onMarkExpired={handleMarkOutgoingOrderExpired}
                            />
                          )}

                          {isCompleted && !order.buyerStockSynced && (
                            <button
                              type="button"
                              disabled={busyOrderId === order.id}
                              onClick={() => void handleReceiveOrderToStock(order)}
                              className="bh-btn-primary bh-btn-tactical min-h-[34px] px-3.5 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                            >
                              <PackageCheck className="w-3.5 h-3.5" />
                              <span>
                                {busyOrderId === order.id
                                  ? 'Syncing Stock...'
                                  : `Receive +${order.units}u ${order.bloodTypeRequested} into Stock`}
                              </span>
                            </button>
                          )}

                          {isCompleted && order.buyerStockSynced && (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#047857] dark:text-[#34D399]">
                              <CheckCircle2 className="w-4 h-4" />
                              <span>Synced to Inventory</span>
                            </span>
                          )}

                          {!isActive && !isCompleted && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-[#64748B] dark:text-[#94A3B8] capitalize">
                              <XCircle className="w-3.5 h-3.5" />
                              <span>{order.status}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
          )}

          {/* Section B: Counter Dispatch Transactions Table */}
          <section aria-label="Counter Dispatch Ledger" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  Counter Dispatch Ledger ({filteredLedger.length})
                </h2>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  Complete immutable record of SBTA-compliant clinical issuances and unit exchanges.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'walk_in', label: 'Patient / Walk-In' },
                      { id: 'blood_bank', label: 'Partner Blood Bank' },
                      { id: 'walk_in_donor', label: 'Walk-In Donor' },
                      { id: 'sell', label: 'Issued' },
                      { id: 'cash', label: 'Screening Fee' },
                      { id: 'exchange', label: 'Swap' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLedgerFilter(opt.id)}
                      className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                        ledgerFilter === opt.id
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="relative w-full sm:w-56">
                  <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={ledgerSearch}
                    onChange={(e) => setLedgerSearch(e.target.value)}
                    placeholder="Search code, name, or type..."
                    className="bh-input w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                  />
                </div>
              </div>
            </div>

            {filteredLedger.length === 0 ? (
              <div className="bh-bezel">
                <div className="bh-card-shell rounded-[13px] p-8 text-center space-y-3">
                  <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
                    {directTransactions.length === 0
                      ? 'No counter dispatches recorded yet. Use the Clinical Issuance & Dispatch Desk to log your first issuance.'
                      : 'No counter dispatches match your active filter.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setMode('counter')}
                    className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg"
                  >
                    Open Issuance Desk
                  </button>
                </div>
              </div>
            ) : (
              <div className="bh-bezel">
                <div className="bh-card-shell rounded-[13px] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8]">
                          <th className="py-3 px-4 whitespace-nowrap">Receipt ID &amp; Code</th>
                          <th className="py-3 px-4 whitespace-nowrap">Dispatch</th>
                          <th className="py-3 px-4 whitespace-nowrap">Issued To</th>
                          <th className="py-3 px-4 whitespace-nowrap">Blood &amp; Units</th>
                          <th className="py-3 px-4 whitespace-nowrap text-right">Clearance</th>
                          <th className="py-3 px-4 whitespace-nowrap text-right">Recorded</th>
                          <th className="py-3 px-4 whitespace-nowrap text-right">Receipt</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] text-xs">
                        {filteredLedger.map((tx) => {
                          const isDonorRow = tx.counterpartyType === 'walk_in_donor';
                          const rowReceiptId =
                            tx.receiptId ||
                            getFallbackReceiptId(
                              tx.id,
                              isDonorRow
                                ? 'donor'
                                : tx.settlementType === 'exchange'
                                  ? 'swap'
                                  : tx.direction,
                              tx.createdAt
                            );
                          return (
                            <tr
                              key={tx.id}
                              className="hover:bg-[#F8FAFC]/80 dark:hover:bg-[#171C24]/70 transition-colors"
                            >
                              <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                                <div className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                  {rowReceiptId}
                                </div>
                                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                                  {isDonorRow && tx.bagBatchId
                                    ? `Bag: ${tx.bagBatchId}`
                                    : `Code: ${tx.txCode}`}
                                </div>
                              </td>
                              <td className="py-3 px-4 whitespace-nowrap">
                                {isDonorRow ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-[11px] font-bold text-[#15803D] dark:text-[#4ADE80]">
                                    <ArrowDownLeft className="w-3.5 h-3.5" />
                                    <span>+1u Donor Intake</span>
                                  </span>
                                ) : (
                                  <span
                                    className={`inline-flex items-center gap-1 font-semibold ${
                                      tx.direction === 'sell'
                                        ? 'text-[#DC2626] dark:text-[#F87171]'
                                        : 'text-[#15803D] dark:text-[#4ADE80]'
                                    }`}
                                  >
                                    {tx.direction === 'sell' ? (
                                      <ArrowUpRight className="w-3.5 h-3.5" />
                                    ) : (
                                      <ArrowDownLeft className="w-3.5 h-3.5" />
                                    )}
                                    <span>{tx.direction === 'sell' ? 'Issued' : 'Intake'}</span>
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 min-w-[180px]">
                                <div className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                  {tx.counterpartyName}
                                </div>
                                <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] font-mono-tabular">
                                  {isDonorRow
                                    ? `${tx.donorCategory === 'replacement' ? 'Replacement Donor' : 'Voluntary Donor'}${tx.donorCnic ? ` · ${tx.donorCnic}` : ''}`
                                    : `${tx.counterpartyType === 'blood_bank' ? 'Partner Blood Bank' : 'Patient / Walk-In'} · ${tx.counterpartyPhone}`}
                                </div>
                              </td>
                              <td className="py-3 px-4 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] whitespace-nowrap">
                                {tx.bloodType} · {tx.units}u
                              </td>
                              <td className="py-3 px-4 font-mono-tabular text-right whitespace-nowrap text-[#0F172A] dark:text-[#F8FAFC]">
                                {isDonorRow
                                  ? 'PKR 0 (Unpaid)'
                                  : tx.settlementType === 'cash'
                                    ? formatCurrencyPkr(tx.totalPrice)
                                    : `↔ ${tx.exchangeUnits}u ${tx.exchangeBloodType}`}
                              </td>
                              <td className="py-3 px-4 font-mono-tabular text-right whitespace-nowrap text-[#64748B] dark:text-[#94A3B8]">
                                {formatTimeAgo(tx.createdAt)}
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => setReceiptModalTx(tx)}
                                  className="text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF] hover:underline"
                                >
                                  View / Save
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Partner Blood Bank Buy / Exchange Order Modal */}
      <AnimatedModal
        item={orderModalBank}
        variant="dialog"
        closeDisabled={submittingPartnerOrder}
        onClose={() => {
          if (!submittingPartnerOrder) setOrderModalBank(null);
        }}
        ariaLabelledBy="partner-order-modal-title"
      >
        {(activePartner) => {
          const activeEntry = activePartner.inventory?.[orderBloodType];
          const activeAvailableUnits = Math.max(0, activeEntry?.units ?? 0);
          const maxUnits = Math.max(
            1,
            Math.min(VALIDATION_LIMITS.orderUnitsMax, activeAvailableUnits || 1)
          );
          const activeUnitPrice = activeEntry?.pricePerUnit ?? 0;
          const activeTotalPrice = activeUnitPrice * orderUnits;

          if (createdPartnerOrder) {
            return (
              <BloodOrderReceiptContent
                order={createdPartnerOrder}
                bankNameFallback={activePartner.bankName}
                bankAddressFallback={activePartner.locationAddress}
                isVerifiedBank={activePartner.verified}
                closeDisabled={submittingPartnerOrder}
                onClose={() => setOrderModalBank(null)}
                onGoToActivity={() => {
                  setOrderModalBank(null);
                  setMode('ledger');
                }}
              />
            );
          }

          return (
            <div className="bh-bezel w-full max-w-lg shadow-2xl">
              <div className="bh-card-shell rounded-[13px] overflow-hidden max-h-[90vh] overflow-y-auto">
                <div className="p-5 sm:p-6 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-semibold text-[#0F766E] dark:text-[#2DD4BF] mb-1">
                      Inter-Bank Order · Verified Partner
                    </div>
                    <h2
                      id="partner-order-modal-title"
                      className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]"
                    >
                      {activePartner.bankName}
                    </h2>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                      {activePartner.locationAddress}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={submittingPartnerOrder}
                    onClick={() => setOrderModalBank(null)}
                    aria-label="Close modal"
                    className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-5 sm:p-6 space-y-4">
                  {partnerOrderError && (
                    <div className="p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#2A1215] border border-[#FECACA] dark:border-[#5C1D24] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                      {partnerOrderError}
                    </div>
                  )}

                  {/* Mode Switcher */}
                  <div className="grid grid-cols-2 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setOrderModalKind('buy');
                        setPartnerOrderError('');
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                        orderModalKind === 'buy'
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      <ShoppingBag
                        className={`w-3.5 h-3.5 ${
                          orderModalKind === 'buy'
                            ? 'text-[#F87171] dark:text-[#DC2626]'
                            : 'text-[#DC2626] dark:text-[#F87171]'
                        }`}
                      />
                      <span>Buy (Cash PKR)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOrderModalKind('exchange');
                        setPartnerOrderError('');
                      }}
                      className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                        orderModalKind === 'exchange'
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      <ArrowLeftRight
                        className={`w-3.5 h-3.5 ${
                          orderModalKind === 'exchange'
                            ? 'text-[#2DD4BF] dark:text-[#0F766E]'
                            : 'text-[#0F766E] dark:text-[#2DD4BF]'
                        }`}
                      />
                      <span>Unit Exchange</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        Blood Type Needed
                      </label>
                      <select
                        value={orderBloodType}
                        onChange={(e) => {
                          setOrderBloodType(e.target.value as BloodType);
                          setOrderUnits(1);
                        }}
                        className="bh-input w-full min-h-[40px] px-3 py-2 text-xs font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg"
                      >
                        {BLOOD_TYPES.map((bt) => {
                          const entry = activePartner.inventory?.[bt];
                          const u = entry?.units ?? 0;
                          const disabled =
                            u <= 0 || (orderModalKind === 'exchange' && !entry?.exchangeAllowed);
                          return (
                            <option key={bt} value={bt} disabled={disabled}>
                              {bt} ({u}u avail)
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        Units (Max {maxUnits})
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={maxUnits}
                        value={orderUnits}
                        onChange={(e) =>
                          setOrderUnits(
                            Math.max(1, Math.min(maxUnits, Math.trunc(Number(e.target.value) || 1)))
                          )
                        }
                        className="bh-input w-full min-h-[40px] px-3 py-2 text-xs font-mono-tabular font-bold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg"
                      />
                    </div>
                  </div>

                  {orderModalKind === 'buy' ? (
                    <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-between text-xs font-mono-tabular">
                      <span className="text-[#475569] dark:text-[#94A3B8]">
                        {orderUnits}u × {formatCurrencyPkr(activeUnitPrice)}
                      </span>
                      <span className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                        Total: {formatCurrencyPkr(activeTotalPrice)}
                      </span>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                            Your Blood Type Offered
                          </label>
                          <select
                            value={swapOfferBloodType}
                            onChange={(e) => setSwapOfferBloodType(e.target.value as BloodType)}
                            className="bh-input w-full min-h-[40px] px-3 py-2 text-xs font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg"
                          >
                            {BLOOD_TYPES.map((bt) => (
                              <option key={bt} value={bt}>
                                {bt} ({bankDoc?.inventory?.[bt]?.units ?? 0}u in your stock)
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                            Courier / Representative
                          </label>
                          <input
                            type="text"
                            maxLength={VALIDATION_LIMITS.fullNameMax}
                            value={orderCourierName}
                            onChange={(e) => setOrderCourierName(e.target.value)}
                            className="bh-input w-full min-h-[40px] px-3 py-2 text-xs bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      Transfer Note (Optional)
                    </label>
                    <input
                      type="text"
                      maxLength={VALIDATION_LIMITS.doctorSlipNoteMax}
                      value={orderSlipNote}
                      onChange={(e) => setOrderSlipNote(e.target.value)}
                      placeholder="Cold-chain courier details or dispatch reference..."
                      className="bh-input w-full min-h-[40px] px-3 py-2 text-xs bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg"
                    />
                  </div>

                  <label className="flex items-start gap-2 text-xs text-[#475569] dark:text-[#94A3B8] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={orderCrossMatch}
                      onChange={(e) => setOrderCrossMatch(e.target.checked)}
                      className="mt-0.5 rounded border-[#CBD5E1] text-[#0F766E]"
                    />
                    <span>Inter-bank cold-chain &amp; serological verification confirmed.</span>
                  </label>
                </div>

                <div className="px-5 sm:px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={submittingPartnerOrder}
                    onClick={() => setOrderModalBank(null)}
                    className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={submittingPartnerOrder || activeAvailableUnits < orderUnits}
                    onClick={() => void handleSubmitPartnerOrder()}
                    className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-55"
                  >
                    {submittingPartnerOrder
                      ? 'Submitting...'
                      : orderModalKind === 'buy'
                        ? 'Reserve Units (2h Pickup)'
                        : 'Request Unit Exchange'}
                  </button>
                </div>
              </div>
            </div>
          );
        }}
      </AnimatedModal>

      {/* Direct Transaction Receipt Modal */}
      <AnimatedModal
        item={receiptModalTx}
        variant="dialog"
        onClose={() => setReceiptModalTx(null)}
        ariaLabelledBy="direct-tx-receipt-title"
      >
        {(tx) => (
          <TradeReceiptContent
            tx={tx}
            bankDoc={bankDoc}
            profile={profile}
            isVerifiedBank={isBankVerifiedForTrade}
            onClose={() => setReceiptModalTx(null)}
            onOpenLedger={
              mode !== 'ledger'
                ? () => {
                    setReceiptModalTx(null);
                    setMode('ledger');
                  }
                : undefined
            }
          />
        )}
      </AnimatedModal>

      {/* Outgoing Order Pass / Code Modal */}
      <AnimatedModal
        item={receiptModalOrder}
        variant="dialog"
        onClose={() => setReceiptModalOrder(null)}
        ariaLabelledBy="blood-order-modal-title"
      >
        {(activeOrder) => (
          <BloodOrderReceiptContent
            order={activeOrder}
            isVerifiedBank={true}
            onClose={() => setReceiptModalOrder(null)}
          />
        )}
      </AnimatedModal>
    </div>
  );
}
