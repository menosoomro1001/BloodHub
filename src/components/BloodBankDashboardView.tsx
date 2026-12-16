import { useEffect, useMemo, useState } from 'react';
import {
  doc,
  getDoc,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { geohashForLocation } from 'geofire-common';
import { isWithinPakistan, PAKISTAN_CENTER } from '../utils/geolocation.ts';
import { isValidPhoneNumber } from '../utils/bloodCompatibility.ts';
import {
  ArrowLeftRight,
  BellRing,
  Building2,
  CheckCircle2,
  Clock,
  Droplet,
  FileText,
  MapPin,
  Minus,
  PackageCheck,
  Phone,
  Plus,
  Receipt,
  Save,
  Search,
  ShieldCheck,
  ShoppingBag,
  XCircle,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import {
  BLOOD_TYPES,
  type BloodBankRecord,
  type BloodInventoryMap,
  type BloodOrder,
  type BloodRequest,
  type BloodType,
  type StockStatus,
  type UserProfile,
} from '../types.ts';
import {
  createInitialBloodInventory,
  DEFAULT_BLOOD_UNIT_PRICE_PKR,
  formatCurrencyPkr,
  formatTimeAgo,
  generateUniqueReceiptId,
  getFallbackReceiptId,
  getStockStatus,
  VALIDATION_LIMITS,
} from '../utils/bloodCompatibility.ts';
import { AnimatedModal } from './AnimatedModal.tsx';
import { BloodOrderReceiptContent } from './BloodOrderReceiptModal.tsx';
import { RequestBloodView } from './RequestBloodView.tsx';
import { ReservationCountdownBadge, useReservationExpired } from './ReservationCountdownBadge.tsx';

export type BloodBankSection = 'orders' | 'inventory' | 'alerts';

function OrderHoldPrimaryAction({
  order,
  busy,
  onComplete,
  onMarkExpired,
}: {
  order: BloodOrder;
  busy: boolean;
  onComplete: (order: BloodOrder) => void;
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
        className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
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
      onClick={() => onComplete(order)}
      className="bh-btn-primary bh-btn-tactical min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
    >
      <PackageCheck className="w-3.5 h-3.5" />
      <span>
        {busy
          ? 'Updating Stock...'
          : order.orderType === 'buy'
            ? 'Complete Pickup & Deduct'
            : 'Complete Swap & Update Stock'}
      </span>
    </button>
  );
}

interface BloodBankDashboardViewProps {
  section: BloodBankSection;
  profile: UserProfile;
  isVerifiedHospital: boolean;
  bankDoc: BloodBankRecord | null;
  bankLoading: boolean;
  bankError: string | null;
  myRequests: BloodRequest[];
  requestsError: string | null;
  incomingOrders: BloodOrder[];
  ordersError: string | null;
  prefillAlertBloodType: BloodType | null;
  prefillAlertReason: string | null;
  onTriggerLowStockAlert: (bt: BloodType, reason: string) => void;
  onGoToSection: (section: BloodBankSection) => void;
  onGoToActivity: () => void;
  onGoToProfile: () => void;
}

type OrderFilter = 'all' | 'active' | 'buy' | 'exchange' | 'completed';

const ORDER_DECLINE_REASONS = [
  'Pickup reservation window expired',
  'Replacement donor did not arrive or failed screening',
  'Cross-match / doctor slip verification issue',
  'Requested units reserved for trauma emergency',
  'Other',
] as const;

interface DraftStockRow {
  units: number | null;
  pricePerUnit: number | null;
  exchangeAllowed: boolean;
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

export function BloodBankDashboardView({
  section,
  profile,
  isVerifiedHospital,
  bankDoc,
  bankLoading,
  bankError,
  myRequests,
  requestsError,
  incomingOrders,
  ordersError,
  prefillAlertBloodType,
  prefillAlertReason,
  onTriggerLowStockAlert,
  onGoToSection,
  onGoToActivity,
  onGoToProfile,
}: BloodBankDashboardViewProps) {
  const [draftInventory, setDraftInventory] = useState<Record<BloodType, DraftStockRow>>(() => {
    const init = {} as Record<BloodType, DraftStockRow>;
    BLOOD_TYPES.forEach((bt) => {
      init[bt] = { units: 0, pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR, exchangeAllowed: true };
    });
    return init;
  });
  const [dirtyStock, setDirtyStock] = useState(false);
  const [savingStock, setSavingStock] = useState(false);
  const [stockMessage, setStockMessage] = useState('');
  const [stockSaveError, setStockSaveError] = useState('');

  // SBTA-Compliant Blood Collection & Stock Intake State
  const [collectionSource, setCollectionSource] = useState<'donor' | 'partner_bank'>('donor');
  const [collectionBloodType, setCollectionBloodType] = useState<BloodType>('O+');
  const [collectionUnits, setCollectionUnits] = useState<number>(1);
  const [collectionReference, setCollectionReference] = useState('');
  const [loggingCollection, setLoggingCollection] = useState(false);
  const [collectionMessage, setCollectionMessage] = useState('');
  const [collectionError, setCollectionError] = useState('');

  const [orderFilter, setOrderFilter] = useState<OrderFilter>('all');
  const [orderSearch, setOrderSearch] = useState('');
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [orderToast, setOrderToast] = useState('');
  const [orderActionError, setOrderActionError] = useState('');

  const [declineTarget, setDeclineTarget] = useState<BloodOrder | null>(null);
  const [declineChoice, setDeclineChoice] = useState('');
  const [customDeclineReason, setCustomDeclineReason] = useState('');
  const [submittingDecline, setSubmittingDecline] = useState(false);
  const [receiptOrder, setReceiptOrder] = useState<BloodOrder | null>(null);

  // Sync draft inventory from live bankDoc when user has no unsaved edits
  useEffect(() => {
    if (dirtyStock || !bankDoc?.inventory) return;
    const nextDraft = {} as Record<BloodType, DraftStockRow>;
    BLOOD_TYPES.forEach((bt) => {
      const entry = bankDoc.inventory[bt];
      nextDraft[bt] = {
        units: entry?.units ?? 0,
        pricePerUnit: entry?.pricePerUnit ?? DEFAULT_BLOOD_UNIT_PRICE_PKR,
        exchangeAllowed: entry?.exchangeAllowed ?? true,
      };
    });
    setDraftInventory(nextDraft);
  }, [bankDoc, dirtyStock]);

  const totalUnitsAvailable = useMemo(
    () =>
      BLOOD_TYPES.reduce((sum, bt) => sum + Math.max(0, draftInventory[bt]?.units ?? 0), 0),
    [draftInventory]
  );

  const activeOrdersCount = incomingOrders.filter(
    (o) => o.status === 'reserved' || o.status === 'pending_swap'
  ).length;
  const activeBuyHoldsCount = incomingOrders.filter(
    (o) => o.orderType === 'buy' && o.status === 'reserved'
  ).length;
  const pendingSwapsCount = incomingOrders.filter(
    (o) => o.orderType === 'exchange' && o.status === 'pending_swap'
  ).length;
  const completedOrdersCount = incomingOrders.filter((o) => o.status === 'completed').length;

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    return [...incomingOrders]
      .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0))
      .filter((order) => {
        if (orderFilter === 'active' && order.status !== 'reserved' && order.status !== 'pending_swap') {
          return false;
        }
        if (orderFilter === 'buy' && order.orderType !== 'buy') return false;
        if (orderFilter === 'exchange' && order.orderType !== 'exchange') return false;
        if (orderFilter === 'completed' && order.status !== 'completed') return false;
        if (!q) return true;
        return (
          order.orderCode.toLowerCase().includes(q) ||
          order.buyerName.toLowerCase().includes(q) ||
          order.bloodTypeRequested.toLowerCase().includes(q) ||
          (order.replacementDonorName || '').toLowerCase().includes(q)
        );
      });
  }, [incomingOrders, orderFilter, orderSearch]);

  const updateDraftField = (bt: BloodType, patch: Partial<DraftStockRow>) => {
    setDirtyStock(true);
    setStockMessage('');
    setStockSaveError('');
    setDraftInventory((prev) => ({
      ...prev,
      [bt]: {
        ...prev[bt],
        ...patch,
      },
    }));
  };

  const handleSaveInventory = async () => {
    setStockMessage('');
    setStockSaveError('');

    const sanitized = {} as BloodInventoryMap;
    const nowTs = Timestamp.now();

    for (const bt of BLOOD_TYPES) {
      const row = draftInventory[bt];
      const rawUnits = row.units === null || row.units === undefined ? 0 : Math.trunc(Number(row.units));
      const units = Number.isFinite(rawUnits) ? Math.max(0, Math.min(999, rawUnits)) : 0;
      const rawPrice = row.pricePerUnit === null || row.pricePerUnit === undefined ? 0 : Math.trunc(Number(row.pricePerUnit));
      const pricePerUnit = Number.isFinite(rawPrice) ? Math.max(0, Math.min(500000, rawPrice)) : 0;
      if (
        units < VALIDATION_LIMITS.inventoryUnitsMin ||
        units > VALIDATION_LIMITS.inventoryUnitsMax
      ) {
        setStockSaveError(`Invalid unit count for ${bt} (must be between 0 and 999).`);
        return;
      }
      if (
        pricePerUnit < VALIDATION_LIMITS.pricePerUnitMin ||
        pricePerUnit > VALIDATION_LIMITS.pricePerUnitMax
      ) {
        setStockSaveError(`Invalid price per unit for ${bt} (must be between 0 and 500,000 PKR).`);
        return;
      }
      const existingEntry = bankDoc?.inventory?.[bt];
      const existingUpdatedAt =
        existingEntry?.updatedAt instanceof Timestamp ? existingEntry.updatedAt : nowTs;
      const changed =
        existingEntry?.units !== units ||
        existingEntry?.pricePerUnit !== pricePerUnit ||
        existingEntry?.exchangeAllowed !== Boolean(row.exchangeAllowed);

      sanitized[bt] = {
        units,
        pricePerUnit,
        exchangeAllowed: Boolean(row.exchangeAllowed),
        updatedAt: changed ? nowTs : existingUpdatedAt,
      };
    }

    setSavingStock(true);
    try {
      const bankRef = doc(db, 'blood_banks', profile.uid);
      const bankSnap = await getDoc(bankRef).catch(() => null);

      if (!bankSnap || !bankSnap.exists()) {
        const hasCoords =
          typeof profile.hospitalLatitude === 'number' &&
          typeof profile.hospitalLongitude === 'number' &&
          isWithinPakistan({ lat: profile.hospitalLatitude, lng: profile.hospitalLongitude });
        const lat = hasCoords ? (profile.hospitalLatitude as number) : PAKISTAN_CENTER.lat;
        const lng = hasCoords ? (profile.hospitalLongitude as number) : PAKISTAN_CENTER.lng;
        const rawBankName = (profile.hospitalName?.trim() || profile.fullName?.trim() || '').slice(
          0,
          VALIDATION_LIMITS.hospitalNameMax
        );
        const bankName = rawBankName.length >= 2 ? rawBankName : 'Verified Blood Bank';
        const rawLocationAddress = (profile.hospitalLocationAddress?.trim() || '').slice(
          0,
          VALIDATION_LIMITS.locationAddressMax
        );
        const locationAddress =
          rawLocationAddress.length >= 2 ? rawLocationAddress : 'Location pending pin confirmation';
        const rawPhone = (profile.phoneNumber || '').trim().slice(0, VALIDATION_LIMITS.phoneMax);
        const safePhone = isValidPhoneNumber(rawPhone) ? rawPhone : '+92 300 0000000';

        await setDoc(bankRef, {
          bankId: profile.uid,
          bankName,
          phoneNumber: safePhone,
          locationAddress,
          latitude: lat,
          longitude: lng,
          geohash: geohashForLocation([lat, lng]),
          verified: true,
          inventory: sanitized,
          stockUpdatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        await updateDoc(bankRef, {
          inventory: sanitized,
          stockUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setDirtyStock(false);
      setStockMessage('Live blood bank inventory saved and synced across the directory.');
    } catch (err) {
      setStockSaveError(
        err instanceof Error ? `Could not save inventory: ${err.message}` : 'Could not save inventory.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_banks/${profile.uid}`);
      } catch {
        // Logged
      }
    } finally {
      setSavingStock(false);
    }
  };

  const safeCollectionUnits =
    collectionSource === 'donor'
      ? 1
      : Math.max(
          1,
          Math.min(
            VALIDATION_LIMITS.directTradeUnitsMax,
            Math.trunc(Number(collectionUnits) || 1)
          )
        );

  const handleLogBloodCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    setCollectionMessage('');
    setCollectionError('');

    const unitsToAdd = collectionSource === 'donor' ? 1 : safeCollectionUnits;
    const cleanRef = collectionReference.trim().slice(0, 120);

    setLoggingCollection(true);
    try {
      const bankRef = doc(db, 'blood_banks', profile.uid);

      await runTransaction(db, async (tx) => {
        const bankSnap = await tx.get(bankRef);
        const nowTs = Timestamp.now();

        if (!bankSnap.exists()) {
          const hasCoords =
            typeof profile.hospitalLatitude === 'number' &&
            typeof profile.hospitalLongitude === 'number' &&
            isWithinPakistan({ lat: profile.hospitalLatitude, lng: profile.hospitalLongitude });
          const lat = hasCoords ? (profile.hospitalLatitude as number) : PAKISTAN_CENTER.lat;
          const lng = hasCoords ? (profile.hospitalLongitude as number) : PAKISTAN_CENTER.lng;
          const rawBankName = (profile.hospitalName?.trim() || profile.fullName?.trim() || '').slice(
            0,
            VALIDATION_LIMITS.hospitalNameMax
          );
          const bankName = rawBankName.length >= 2 ? rawBankName : 'Verified Blood Bank';
          const rawLocationAddress = (profile.hospitalLocationAddress?.trim() || '').slice(
            0,
            VALIDATION_LIMITS.locationAddressMax
          );
          const locationAddress =
            rawLocationAddress.length >= 2 ? rawLocationAddress : 'Location pending pin confirmation';
          const rawPhone = (profile.phoneNumber || '').trim().slice(0, VALIDATION_LIMITS.phoneMax);
          const safePhone = isValidPhoneNumber(rawPhone) ? rawPhone : '+92 300 0000000';

          const initialInventory = createInitialBloodInventory(nowTs);
          initialInventory[collectionBloodType] = {
            ...initialInventory[collectionBloodType],
            units: unitsToAdd,
            updatedAt: nowTs,
          };

          tx.set(bankRef, {
            bankId: profile.uid,
            bankName,
            phoneNumber: safePhone,
            locationAddress,
            latitude: lat,
            longitude: lng,
            geohash: geohashForLocation([lat, lng]),
            verified: true,
            inventory: initialInventory,
            stockUpdatedAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          return;
        }

        const freshBank = bankSnap.data() as BloodBankRecord;
        const currentInv = { ...freshBank.inventory };
        const existingEntry = currentInv[collectionBloodType] || {
          units: 0,
          pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR,
          exchangeAllowed: true,
          updatedAt: nowTs,
        };

        if (existingEntry.units + unitsToAdd > VALIDATION_LIMITS.inventoryUnitsMax) {
          throw new Error(
            `Adding ${unitsToAdd} unit(s) exceeds the 999 unit storage cap for ${collectionBloodType}.`
          );
        }

        currentInv[collectionBloodType] = {
          ...existingEntry,
          units: existingEntry.units + unitsToAdd,
          updatedAt: nowTs,
        };

        tx.update(bankRef, {
          inventory: currentInv,
          stockUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      setDirtyStock(false);
      setCollectionReference('');
      if (collectionSource === 'donor') {
        setCollectionUnits(1);
        setCollectionMessage(
          `Logged +1 unit (${collectionBloodType}) from Walk-In / Voluntary Donor${
            cleanRef ? ` · ${cleanRef}` : ''
          } into live inventory.`
        );
      } else {
        setCollectionMessage(
          `Logged +${unitsToAdd} unit${unitsToAdd === 1 ? '' : 's'} (${collectionBloodType}) from Partner Blood Bank transfer${
            cleanRef ? ` (${cleanRef})` : ''
          } into live inventory.`
        );
      }
    } catch (err) {
      setCollectionError(
        err instanceof Error ? err.message : 'Could not log blood collection into inventory.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_banks/${profile.uid}`);
      } catch {
        // Logged
      }
    } finally {
      setLoggingCollection(false);
    }
  };

  const handleBroadcastLowStockAlert = (bt: BloodType) => {
    const bankName = bankDoc?.bankName || profile.hospitalName || 'Blood Bank';
    const currentUnits = draftInventory[bt]?.units ?? 0;
    const reason =
      currentUnits === 0
        ? `${bankName} ${bt} inventory is at 0 units (Out of Stock). Urgent donor replenishment needed.`
        : `${bankName} ${bt} inventory dropped critically low to 1 unit. Urgent donor replenishment needed.`;
    onTriggerLowStockAlert(bt, reason);
  };

  const handleCompleteOrder = async (order: BloodOrder) => {
    setBusyOrderId(order.id);
    setOrderActionError('');
    setOrderToast('');
    try {
      let resolvedReceiptId = order.receiptId || '';
      await runTransaction(db, async (tx) => {
        const orderRef = doc(db, 'blood_orders', order.id);
        const bankRef = doc(db, 'blood_banks', order.bloodBankId);
        const [orderSnap, bankSnap] = await Promise.all([tx.get(orderRef), tx.get(bankRef)]);

        if (!orderSnap.exists()) {
          throw new Error('This order no longer exists.');
        }
        if (!bankSnap.exists()) {
          throw new Error('Blood bank inventory record was not found.');
        }

        const freshOrder = orderSnap.data() as Omit<BloodOrder, 'id'>;
        const freshBank = bankSnap.data() as BloodBankRecord;
        const currentInv = { ...freshBank.inventory };
        const reqEntry = currentInv[freshOrder.bloodTypeRequested];

        if (!reqEntry || reqEntry.units < freshOrder.units) {
          throw new Error(
            `Not enough ${freshOrder.bloodTypeRequested} units left (${reqEntry?.units ?? 0} available, ${freshOrder.units} requested).`
          );
        }

        if (freshOrder.orderType === 'buy') {
          if (freshOrder.status !== 'reserved') {
            throw new Error('Only active reserved buy orders can be completed.');
          }
          if (freshOrder.expiresAt && freshOrder.expiresAt.toMillis() <= Date.now()) {
            throw new Error('This 2-hour pickup reservation has expired. Mark it expired instead.');
          }
          const nowTs = Timestamp.now();
          currentInv[freshOrder.bloodTypeRequested] = {
            ...reqEntry,
            units: reqEntry.units - freshOrder.units,
            updatedAt: nowTs,
          };
        } else {
          if (freshOrder.status !== 'pending_swap') {
            throw new Error('Only pending exchange swaps can be completed.');
          }
          const repType = freshOrder.replacementDonorBloodType;
          if (!repType) {
            throw new Error('Replacement donor blood type is missing.');
          }
          const nowTs = Timestamp.now();
          if (repType !== freshOrder.bloodTypeRequested) {
            const repEntry = currentInv[repType] || {
              units: 0,
              pricePerUnit: DEFAULT_BLOOD_UNIT_PRICE_PKR,
              exchangeAllowed: true,
              updatedAt: nowTs,
            };
            if (repEntry.units + freshOrder.units > VALIDATION_LIMITS.inventoryUnitsMax) {
              throw new Error(
                `Adding ${freshOrder.units} units to ${repType} exceeds the 999 unit cap.`
              );
            }
            currentInv[freshOrder.bloodTypeRequested] = {
              ...reqEntry,
              units: reqEntry.units - freshOrder.units,
              updatedAt: nowTs,
            };
            currentInv[repType] = {
              ...repEntry,
              units: repEntry.units + freshOrder.units,
              updatedAt: nowTs,
            };
          }
        }

        resolvedReceiptId =
          freshOrder.receiptId ||
          generateUniqueReceiptId(
            freshOrder.orderType === 'buy' ? 'sell' : 'swap',
            order.id
          );

        tx.update(bankRef, {
          inventory: currentInv,
          stockUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.update(orderRef, {
          status: 'completed',
          ...(freshOrder.receiptId ? {} : { receiptId: resolvedReceiptId }),
          completedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      const nowLocal = Timestamp.now();
      setReceiptOrder({
        ...order,
        status: 'completed',
        receiptId: resolvedReceiptId,
        completedAt: nowLocal,
        updatedAt: nowLocal,
      });
      setDirtyStock(false);
      setOrderToast(
        order.orderType === 'buy'
          ? `Completed ${order.orderCode} (${resolvedReceiptId}) and deducted ${order.units} ${order.bloodTypeRequested} unit(s) from stock.`
          : `Completed swap ${order.orderCode} (${resolvedReceiptId}): deducted ${order.units} ${order.bloodTypeRequested} and added ${order.units} ${order.replacementDonorBloodType}.`
      );
    } catch (err) {
      setOrderActionError(
        err instanceof Error ? err.message : 'Could not complete blood order.'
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

  const handleMarkExpired = async (order: BloodOrder) => {
    setBusyOrderId(order.id);
    setOrderActionError('');
    setOrderToast('');
    try {
      await updateDoc(doc(db, 'blood_orders', order.id), {
        status: 'expired',
        updatedAt: serverTimestamp(),
      });
      setOrderToast(`Reservation ${order.orderCode} marked expired. Stock remains unchanged.`);
    } catch (err) {
      setOrderActionError(
        err instanceof Error ? err.message : 'Could not mark reservation expired.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_orders/${order.id}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleConfirmDecline = async () => {
    if (!declineTarget) return;
    const rawReason = declineChoice === 'Other' ? customDeclineReason : declineChoice;
    const cleanReason = rawReason.trim().slice(0, VALIDATION_LIMITS.declineReasonMax);
    if (!cleanReason) return;

    setSubmittingDecline(true);
    setOrderActionError('');
    setOrderToast('');
    try {
      await updateDoc(doc(db, 'blood_orders', declineTarget.id), {
        status: 'declined',
        declineReason: cleanReason,
        updatedAt: serverTimestamp(),
      });
      setOrderToast(`Order ${declineTarget.orderCode} declined (${cleanReason}).`);
      setDeclineTarget(null);
    } catch (err) {
      setOrderActionError(err instanceof Error ? err.message : 'Could not decline order.');
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_orders/${declineTarget.id}`);
      } catch {
        // Logged
      }
    } finally {
      setSubmittingDecline(false);
    }
  };

  const bankTitle = bankDoc?.bankName || profile.hospitalName || 'Blood Bank Operations';

  return (
    <div className="space-y-6">
      {/* Section Header */}
      {section !== 'alerts' && (
        <div className="pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] flex flex-wrap items-start justify-between gap-4 transition-colors duration-200">
          <div>
            <div className="flex flex-wrap items-center gap-2.5 mb-1">
              <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
                {section === 'orders' ? 'Incoming Orders' : 'Inventory & Stock'}
              </h1>
              {isVerifiedHospital && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Verified Blood Bank
                </span>
              )}
            </div>
            <p className="text-sm text-[#475569] dark:text-[#94A3B8] flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC]">{bankTitle}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                {bankDoc?.locationAddress || profile.hospitalLocationAddress || 'Location not pinned yet'}
              </span>
              {bankDoc?.stockUpdatedAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                    <Clock className="w-3.5 h-3.5" />
                    Stock Updated {formatTimeAgo(bankDoc.stockUpdatedAt)}
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {section !== 'orders' && (
              <button
                type="button"
                onClick={onGoToProfile}
                className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Building2 className="w-3.5 h-3.5" />
                <span>Edit Bank Profile &amp; Pin</span>
              </button>
            )}
          </div>
        </div>
      )}

      {bankError && (
        <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-xs text-[#DC2626] dark:text-[#FCA5A5]">
          {bankError}
        </div>
      )}

      {/* SECTION 1: INCOMING ORDERS (DEFAULT VIEW) */}
      {section === 'orders' && (
        <div className="space-y-6">
          {/* Orders Summary KPI Cards */}
          <section aria-label="Incoming Orders Summary" className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                Active Queue
              </div>
              <div className="text-2xl font-extrabold text-[#B45309] dark:text-[#FBBF24] font-mono-tabular mt-1.5">
                {activeOrdersCount}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Awaiting desk settlement
              </div>
            </div>

            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                Buy Holds (2h)
              </div>
              <div className="text-2xl font-extrabold text-[#DC2626] dark:text-[#F87171] font-mono-tabular mt-1.5">
                {activeBuyHoldsCount}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Pay-in-person reservations
              </div>
            </div>

            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                Pending Swaps
              </div>
              <div className="text-2xl font-extrabold text-[#0F766E] dark:text-[#2DD4BF] font-mono-tabular mt-1.5">
                {pendingSwapsCount}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Replacement donor exchanges
              </div>
            </div>

            <div className="bh-card-shell bh-card-hover rounded-xl p-4">
              <div className="text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                Completed Orders
              </div>
              <div className="text-2xl font-extrabold text-[#047857] dark:text-[#34D399] font-mono-tabular mt-1.5">
                {completedOrdersCount}
              </div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
                Settled &amp; synced to stock
              </div>
            </div>
          </section>

          {/* Filter & Search Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'active', label: `Active (${activeOrdersCount})` },
                  { id: 'buy', label: 'Buy Holds' },
                  { id: 'exchange', label: 'Exchanges' },
                  { id: 'completed', label: 'Completed' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setOrderFilter(f.id)}
                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                    orderFilter === f.id
                      ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                      : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="Search code or buyer..."
                className="bh-input w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
              />
            </div>
          </div>

          {ordersError && (
            <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-xs text-[#DC2626] dark:text-[#FCA5A5]">
              {ordersError}
            </div>
          )}
          {orderActionError && (
            <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-xs text-[#DC2626] dark:text-[#FCA5A5]">
              {orderActionError}
            </div>
          )}
          {orderToast && (
            <div className="p-3.5 rounded-xl bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399]">
              {orderToast}
            </div>
          )}

          {filteredOrders.length === 0 ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-10 text-center space-y-3">
                <ShoppingBag className="w-8 h-8 text-[#94A3B8] mx-auto" />
                <div className="text-base font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  {incomingOrders.length === 0
                    ? 'No incoming blood orders yet'
                    : 'No Buy or Exchange orders match your current filter'}
                </div>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] max-w-md mx-auto leading-relaxed">
                  {incomingOrders.length === 0
                    ? 'Keep your live 8-type stock up to date so nearby users can reserve blood pickups or initiate replacement donor exchanges.'
                    : 'Switch filter tabs or clear your search query to inspect other orders.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onGoToSection('inventory')}
                    className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                  >
                    Open Inventory &amp; Stock
                  </button>
                  <button
                    type="button"
                    onClick={onGoToActivity}
                    className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                  >
                    View Analytics
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
                {filteredOrders.map((order) => {
                  const isBuyReservation =
                    order.orderType === 'buy' && order.status === 'reserved';
                  const isActiveOrder =
                    order.status === 'reserved' || order.status === 'pending_swap';

                  return (
                    <div
                      key={order.id}
                      className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-[#F8FAFC]/70 dark:hover:bg-[#171C24]/60 transition-colors duration-150"
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        <div className="w-10 h-10 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] text-white font-display font-extrabold text-sm flex items-center justify-center shrink-0">
                          {order.bloodTypeRequested}
                        </div>
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono-tabular text-xs font-extrabold px-2 py-0.5 rounded-md bg-white dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC]">
                              {order.orderCode}
                            </span>
                            <span className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                              {order.buyerName}
                            </span>
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-[#475569] dark:text-[#94A3B8]">
                              {order.orderType === 'buy' ? (
                                <>
                                  <ShoppingBag className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                                  <span>Buy Reservation</span>
                                </>
                              ) : (
                                <>
                                  <ArrowLeftRight className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
                                  <span>Blood Exchange</span>
                                </>
                              )}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#475569] dark:text-[#94A3B8]">
                            <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                              {order.units} unit{order.units === 1 ? '' : 's'} of {order.bloodTypeRequested}
                            </span>
                            {order.orderType === 'buy' && typeof order.totalPrice === 'number' && (
                              <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                Collect in person: {formatCurrencyPkr(order.totalPrice)}
                              </span>
                            )}
                            {order.orderType === 'exchange' && order.replacementDonorName && (
                              <span className="text-[#0F766E] dark:text-[#2DD4BF] font-semibold">
                                Replacement: {order.replacementDonorName} ({order.replacementDonorBloodType})
                                {order.isSelfReplacementDonor ? ' · Self-donor' : ''}
                              </span>
                            )}
                            <a
                              href={`tel:${order.buyerPhone}`}
                              className="inline-flex items-center gap-1 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171]"
                            >
                              <Phone className="w-3.5 h-3.5" />
                              {order.buyerPhone}
                            </a>
                          </div>

                          {(order.crossMatchConfirmed || order.doctorSlipNote) && (
                            <div className="inline-flex items-center gap-1.5 text-[11px] text-[#475569] dark:text-[#94A3B8]">
                              <FileText className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF] shrink-0" />
                              <span>
                                {order.crossMatchConfirmed
                                  ? 'Cross-match / doctor slip verified'
                                  : 'Order note'}
                                {order.doctorSlipNote ? ` · ${order.doctorSlipNote}` : ''}
                              </span>
                            </div>
                          )}

                          {isBuyReservation && (
                            <div className="flex flex-wrap items-center gap-2">
                              <ReservationCountdownBadge
                                expiresAt={order.expiresAt}
                                variant="dashboard"
                              />
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isActiveOrder ? (
                          <>
                            <button
                              type="button"
                              disabled={busyOrderId === order.id}
                              onClick={() => {
                                setDeclineTarget(order);
                                setDeclineChoice('');
                                setCustomDeclineReason('');
                              }}
                              className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Decline</span>
                            </button>
                            <OrderHoldPrimaryAction
                              order={order}
                              busy={busyOrderId === order.id}
                              onComplete={(target) => void handleCompleteOrder(target)}
                              onMarkExpired={(target) => void handleMarkExpired(target)}
                            />
                          </>
                        ) : order.status === 'completed' ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              title={`Receipt ID: ${
                                order.receiptId ||
                                getFallbackReceiptId(
                                  order.id,
                                  order.orderType === 'buy' ? 'sell' : 'swap',
                                  order.completedAt || order.createdAt
                                )
                              }`}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399]"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Completed</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setReceiptOrder(order)}
                              className="bh-btn-primary bh-btn-neutral min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <Receipt className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
                              <span>Receipt</span>
                            </button>
                          </div>
                        ) : (
                          <span
                            title={order.declineReason}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-xs font-semibold text-[#64748B] dark:text-[#94A3B8]"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span className="capitalize">
                              {order.status}
                              {order.declineReason ? ` · ${order.declineReason}` : ''}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: INVENTORY & STOCK (DEDICATED NAV TAB) */}
      {section === 'inventory' && (
        <div className="space-y-5">
          {/* SBTA-Compliant Blood Collection & Stock Intake Card */}
          <div className="bh-bezel">
            <form
              onSubmit={(e) => void handleLogBloodCollection(e)}
              className="bh-card-shell rounded-[13px] overflow-hidden"
            >
              <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    Log Blood Collection &amp; Stock Intake
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                    Add units from a walk-in/voluntary donor (capped at 1 unit per visit) or an inter-bank transfer from a Partner Blood Bank.
                  </p>
                </div>
              </div>

              <div className="p-5 space-y-4">
                {collectionError && (
                  <div className="p-3 rounded-lg bg-[#FEF2F2] dark:bg-[#2A1215] border border-[#FECACA] dark:border-[#5C1D24] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                    {collectionError}
                  </div>
                )}
                {collectionMessage && (
                  <div className="p-3 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{collectionMessage}</span>
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    Collection / Intake Source
                  </label>
                  <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                    <button
                      type="button"
                      onClick={() => {
                        setCollectionSource('donor');
                        setCollectionUnits(1);
                        setCollectionError('');
                      }}
                      className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        collectionSource === 'donor'
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      Walk-In Donor / Voluntary Donation
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCollectionSource('partner_bank');
                        setCollectionError('');
                      }}
                      className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        collectionSource === 'partner_bank'
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      Partner Blood Bank
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="collection-blood-type"
                      className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                    >
                      Blood Group
                    </label>
                    <select
                      id="collection-blood-type"
                      value={collectionBloodType}
                      onChange={(e) => setCollectionBloodType(e.target.value as BloodType)}
                      className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                    >
                      {BLOOD_TYPES.map((bt) => {
                        const cur = bankDoc?.inventory?.[bt]?.units ?? 0;
                        return (
                          <option key={bt} value={bt}>
                            {bt} ({cur}u currently in stock)
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="collection-units"
                      className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                    >
                      {collectionSource === 'donor' ? 'Units Collected (1 Unit Max)' : 'Units Received (1–50)'}
                    </label>
                    <input
                      id="collection-units"
                      type="number"
                      min={1}
                      max={collectionSource === 'donor' ? 1 : VALIDATION_LIMITS.directTradeUnitsMax}
                      value={collectionSource === 'donor' ? 1 : collectionUnits}
                      disabled={collectionSource === 'donor'}
                      readOnly={collectionSource === 'donor'}
                      onChange={(e) => {
                        if (collectionSource === 'donor') return;
                        setCollectionUnits(
                          Math.max(
                            1,
                            Math.min(
                              VALIDATION_LIMITS.directTradeUnitsMax,
                              Math.trunc(Number(e.target.value) || 1)
                            )
                          )
                        );
                      }}
                      className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm font-mono-tabular font-bold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626] disabled:opacity-65 disabled:cursor-not-allowed disabled:bg-[#F1F5F9] dark:disabled:bg-[#171C24]"
                    />
                    <p className="text-[11px] leading-snug text-[#64748B] dark:text-[#94A3B8]">
                      {collectionSource === 'donor'
                        ? 'SBTA Regulation: Maximum 1 unit (350–450 ml) per donor per visit; 90-day waiting period before next donation.'
                        : 'Inter-bank transfer intake from a Partner Blood Bank (1–50 units per batch).'}
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="collection-reference"
                      className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                    >
                      {collectionSource === 'donor'
                        ? 'Donor Name / Bag ID (Optional)'
                        : 'Partner Blood Bank / Transfer Ref (Optional)'}
                    </label>
                    <input
                      id="collection-reference"
                      type="text"
                      maxLength={120}
                      value={collectionReference}
                      onChange={(e) => setCollectionReference(e.target.value)}
                      placeholder={
                        collectionSource === 'donor'
                          ? 'e.g., Bag #4821 · Walk-in donor'
                          : 'e.g., Indus Blood Bank · Batch #12'
                      }
                      className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                    />
                  </div>
                </div>
              </div>

              <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs font-mono-tabular text-[#475569] dark:text-[#94A3B8]">
                  Adding +{safeCollectionUnits}u {collectionBloodType} directly to live inventory
                </span>
                <button
                  type="submit"
                  disabled={loggingCollection}
                  className="bh-btn-primary bh-btn-tactical min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>
                    {loggingCollection
                      ? 'Logging to Stock...'
                      : collectionSource === 'donor'
                        ? 'Log +1 Unit Donation'
                        : `Log +${safeCollectionUnits} Unit Transfer`}
                  </span>
                </button>
              </div>
            </form>
          </div>

          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    Live 8-Type Blood Stock Board
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 font-mono-tabular">
                    Total {totalUnitsAvailable} units · 3+ In Stock · 1–2 Low Stock · 0 Out of Stock
                    {dirtyStock ? ' · Unsaved edits' : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {bankDoc?.stockUpdatedAt && (
                    <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                      Saved {formatTimeAgo(bankDoc.stockUpdatedAt)}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={savingStock}
                    onClick={() => void handleSaveInventory()}
                    className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap"
                  >
                    <Save className="w-4 h-4" />
                    <span>{savingStock ? 'Saving Stock...' : 'Save Inventory Changes'}</span>
                  </button>
                </div>
              </div>

              {bankDoc && !bankDoc.verified && (
                <div className="mx-5 mt-4 p-3.5 rounded-lg bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-xs text-[#92400E] dark:text-[#FBBF24]">
                  Admin verification is required before live directory inventory changes can be published.
                </div>
              )}
              {stockSaveError && (
                <div className="mx-5 mt-4 p-3.5 rounded-lg bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] text-xs text-[#DC2626] dark:text-[#FCA5A5]">
                  {stockSaveError}
                </div>
              )}
              {stockMessage && (
                <div className="mx-5 mt-4 p-3.5 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399]">
                  {stockMessage}
                </div>
              )}

              {bankLoading ? (
                <div className="p-8 text-center text-sm text-[#64748B] dark:text-[#94A3B8]">
                  Loading Blood Bank inventory...
                </div>
              ) : (
                <div className="p-5 grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
                  {BLOOD_TYPES.map((bt) => {
                    const row = draftInventory[bt];
                    const status = getStockStatus(row.units ?? 0);
                    const badgeClasses = getStockBadgeStyle(status);

                    return (
                      <div
                        key={bt}
                        className="p-4 rounded-xl border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] space-y-3.5 transition-colors duration-200"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="w-10 h-10 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] shadow-[0_2px_6px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.2)] text-white flex items-center justify-center font-display font-extrabold text-sm shrink-0">
                            {bt}
                          </div>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${badgeClasses}`}
                          >
                            {status}
                          </span>
                        </div>

                        <div>
                          <label
                            htmlFor={`stock-units-${bt}`}
                            className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] mb-1"
                          >
                            Units Available
                          </label>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              aria-label={`Decrease ${bt} units`}
                              onClick={() =>
                                updateDraftField(bt, { units: Math.max(0, (row.units ?? 0) - 1) })
                              }
                              className="bh-btn-primary bh-btn-neutral min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <input
                              id={`stock-units-${bt}`}
                              type="number"
                              min={0}
                              max={999}
                              value={row.units ?? ''}
                              onChange={(e) => {
                                const raw = e.target.value;
                                const val =
                                  raw === ''
                                    ? null
                                    : Math.max(
                                        0,
                                        Math.min(999, Math.trunc(Number(raw) || 0))
                                      );
                                updateDraftField(bt, { units: val });
                              }}
                              className="bh-input flex-1 min-w-0 min-h-[40px] px-2.5 py-1.5 text-center text-sm font-mono-tabular font-bold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                            />
                            <button
                              type="button"
                              aria-label={`Increase ${bt} units`}
                              onClick={() =>
                                updateDraftField(bt, { units: Math.min(999, (row.units ?? 0) + 1) })
                              }
                              className="bh-btn-primary bh-btn-neutral min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor={`stock-price-${bt}`}
                            className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] mb-1"
                          >
                            Price / Unit (PKR)
                          </label>
                          <input
                            id={`stock-price-${bt}`}
                            type="number"
                            min={0}
                            max={500000}
                            step={50}
                            value={row.pricePerUnit ?? ''}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const val =
                                raw === ''
                                  ? null
                                  : Math.max(
                                      0,
                                      Math.min(500000, Math.trunc(Number(raw) || 0))
                                    );
                              updateDraftField(bt, { pricePerUnit: val });
                            }}
                            className="bh-input w-full min-h-[40px] px-3 py-1.5 text-sm font-mono-tabular bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                          />
                        </div>

                        <label className="flex items-center justify-between gap-2 pt-1 cursor-pointer select-none">
                          <span className="text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
                            Allow Direct Exchange
                          </span>
                          <input
                            type="checkbox"
                            checked={row.exchangeAllowed}
                            onChange={(e) =>
                              updateDraftField(bt, { exchangeAllowed: e.target.checked })
                            }
                            className="h-4 w-4 rounded border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] focus:ring-[#DC2626]"
                          />
                        </label>

                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: URGENT COMMUNITY ALERTS */}
      {section === 'alerts' && (
        <div>
          <RequestBloodView
            profile={profile}
            isVerifiedHospital={isVerifiedHospital}
            myRequests={myRequests}
            requestsError={requestsError}
            onGoToActivity={onGoToActivity}
            prefillBloodType={prefillAlertBloodType}
            prefillReason={prefillAlertReason}
            embeddedInConsole
          />
        </div>
      )}

      {/* Decline Order Modal */}
      <AnimatedModal
        item={declineTarget}
        onClose={() => setDeclineTarget(null)}
        closeDisabled={submittingDecline}
        ariaLabelledBy="decline-order-title"
      >
        {(target) => (
          <div className="bh-bezel max-w-md w-full shadow-2xl">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
                <h2 id="decline-order-title" className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  Decline Order {target.orderCode}
                </h2>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                  Select a reason to notify {target.buyerName}. Stock levels remain unchanged.
                </p>
              </div>
              <div className="p-5 space-y-3">
                <div className="space-y-2">
                  {ORDER_DECLINE_REASONS.map((reason) => (
                    <label
                      key={reason}
                      className={`flex items-center gap-2.5 p-2.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                        declineChoice === reason
                          ? 'border-[#DC2626] dark:border-[#EF4444] bg-white dark:bg-[#1B212A] text-[#0F172A] dark:text-[#F8FAFC] font-semibold'
                          : 'border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] text-[#334155] dark:text-[#CBD5E1]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="decline-order-reason"
                        checked={declineChoice === reason}
                        onChange={() => setDeclineChoice(reason)}
                        className="text-[#DC2626] focus:ring-[#DC2626]"
                      />
                      <span>{reason}</span>
                    </label>
                  ))}
                </div>
                {declineChoice === 'Other' && (
                  <textarea
                    rows={2}
                    maxLength={VALIDATION_LIMITS.declineReasonMax}
                    value={customDeclineReason}
                    onChange={(e) => setCustomDeclineReason(e.target.value)}
                    placeholder="Enter specific reason..."
                    className="bh-input w-full px-3 py-2 text-xs bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20"
                  />
                )}
              </div>
              <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex justify-end gap-2">
                <button
                  type="button"
                  disabled={submittingDecline}
                  onClick={() => setDeclineTarget(null)}
                  className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    submittingDecline ||
                    !declineChoice ||
                    (declineChoice === 'Other' && !customDeclineReason.trim())
                  }
                  onClick={() => void handleConfirmDecline()}
                  className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-50"
                >
                  {submittingDecline ? 'Declining...' : 'Confirm Decline'}
                </button>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* Completed Order Receipt Modal */}
      <AnimatedModal
        item={receiptOrder}
        variant="dialog"
        onClose={() => setReceiptOrder(null)}
        ariaLabelledBy="blood-order-modal-title"
      >
        {(activeOrder) => (
          <BloodOrderReceiptContent
            order={activeOrder}
            bankNameFallback={bankDoc?.bankName || profile.hospitalName}
            bankAddressFallback={bankDoc?.locationAddress || profile.hospitalLocationAddress}
            isVerifiedBank={bankDoc?.verified ?? isVerifiedHospital}
            onClose={() => setReceiptOrder(null)}
          />
        )}
      </AnimatedModal>
    </div>
  );
}
