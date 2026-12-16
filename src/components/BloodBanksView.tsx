import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore';
import { distanceBetween } from 'geofire-common';
import {
  ArrowLeftRight,
  Building2,
  Clock,
  Crosshair,
  ExternalLink,
  FileText,
  MapPin,
  Navigation,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Timer,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import {
  BLOOD_TYPES,
  type BloodBankRecord,
  type BloodOrder,
  type BloodType,
  type Coordinates,
  type StockStatus,
  type UserProfile,
} from '../types.ts';
import {
  buildDirectionsUrl,
  BUY_RESERVATION_WINDOW_MS,
  formatCurrencyPkr,
  formatDistanceKm,
  formatTimeAgo,
  generateShortCode,
  generateUniqueReceiptId,
  getStockStatus,
  VALIDATION_LIMITS,
} from '../utils/bloodCompatibility.ts';
import {
  detectBrowserLocation,
  isWithinPakistan,
  PAKISTAN_BOUNDS,
  PAKISTAN_CENTER,
  PAKISTAN_DEFAULT_ZOOM,
} from '../utils/geolocation.ts';
import { AnimatedModal } from './AnimatedModal.tsx';
import { BloodOrderReceiptContent } from './BloodOrderReceiptModal.tsx';

interface BloodBanksViewProps {
  profile: UserProfile;
  onGoToActivity: () => void;
}

type BankStockFilter = 'all' | 'in_stock' | 'exchange_only';
type OrderModalKind = 'buy' | 'exchange';

interface BankWithDistance extends BloodBankRecord {
  distanceKm: number | null;
}

const PAKISTAN_LEAFLET_BOUNDS = L.latLngBounds(
  [PAKISTAN_BOUNDS.south, PAKISTAN_BOUNDS.west],
  [PAKISTAN_BOUNDS.north, PAKISTAN_BOUNDS.east]
);

function getStockBadgeStyle(status: StockStatus): string {
  if (status === 'In Stock') {
    return 'bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]';
  }
  if (status === 'Low Stock') {
    return 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]';
  }
  return 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#E2E8F0] dark:border-[#2B3340] text-[#64748B] dark:text-[#94A3B8]';
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

interface BloodBankDirectoryMapProps {
  banks: BankWithDistance[];
  userLocation: Coordinates | null;
  selectedBankId: string | null;
  recenterKey: number;
  onSelectBank: (bankId: string) => void;
}

function BloodBankDirectoryMap({
  banks,
  userLocation,
  selectedBankId,
  recenterKey,
  onSelectBank,
}: BloodBankDirectoryMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const onSelectBankRef = useRef(onSelectBank);
  onSelectBankRef.current = onSelectBank;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const initialCenter =
      userLocation && isWithinPakistan(userLocation) ? userLocation : PAKISTAN_CENTER;
    const initialZoom = userLocation ? 12 : PAKISTAN_DEFAULT_ZOOM;

    const map = L.map(containerRef.current, {
      center: [initialCenter.lat, initialCenter.lng],
      zoom: initialZoom,
      minZoom: PAKISTAN_DEFAULT_ZOOM,
      maxZoom: 18,
      maxBounds: PAKISTAN_LEAFLET_BOUNDS,
      maxBoundsViscosity: 1.0,
      zoomControl: false,
    });

    L.control.zoom({ position: 'topright' }).addTo(map);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && containerRef.current
        ? new ResizeObserver(() => {
            map.invalidateSize({ pan: false });
          })
        : null;
    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 150);

    return () => {
      window.clearTimeout(resizeTimer);
      resizeObserver?.disconnect();
      map.stop();
      group.clearLayers();
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const selected = selectedBankId ? banks.find((b) => b.bankId === selectedBankId) : null;
    if (selected && isWithinPakistan({ lat: selected.latitude, lng: selected.longitude })) {
      map.setView([selected.latitude, selected.longitude], 14, { animate: true });
      return;
    }
    if (userLocation && isWithinPakistan(userLocation)) {
      map.setView([userLocation.lat, userLocation.lng], 12, { animate: true });
    } else if (banks.length > 0 && isWithinPakistan({ lat: banks[0].latitude, lng: banks[0].longitude })) {
      map.setView([banks[0].latitude, banks[0].longitude], 11, { animate: true });
    }
  }, [selectedBankId, recenterKey, userLocation, banks]);

  useEffect(() => {
    const group = layerGroupRef.current;
    if (!group) return;
    group.clearLayers();

    if (userLocation && isWithinPakistan(userLocation)) {
      const userIcon = L.divIcon({
        className: 'lifeline-pin-wrapper',
        html: `
          <div style="position:relative;width:30px;height:30px;display:flex;align-items:center;justify-content:center;">
            <span style="width:14px;height:14px;border-radius:9999px;background:#2563EB;border:3px solid #FFFFFF;box-shadow:0 2px 6px rgba(15,23,42,0.35);"></span>
          </div>
        `,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
      L.marker([userLocation.lat, userLocation.lng], { icon: userIcon })
        .bindPopup('<div style="font-size:12px;font-weight:600;color:var(--bh-popup-title,#0F172A);">Your Current Location</div>')
        .addTo(group);
    }

    banks.forEach((bank) => {
      if (!isWithinPakistan({ lat: bank.latitude, lng: bank.longitude })) return;
      const isSelected = bank.bankId === selectedBankId;
      const totalUnits = BLOOD_TYPES.reduce((sum, bt) => sum + (bank.inventory?.[bt]?.units ?? 0), 0);
      const pinColor = totalUnits > 0 ? 'var(--bh-popup-verified,#0F766E)' : 'var(--bh-popup-muted,#64748B)';

      const bankIcon = L.divIcon({
        className: 'lifeline-pin-wrapper',
        html: `
          <div style="position:relative;width:32px;height:32px;border-radius:9px;background:${isSelected ? '#DC2626' : 'var(--bh-popup-bg,#FFFFFF)'};color:${isSelected ? '#FFFFFF' : pinColor};border:2px solid ${isSelected ? '#FFFFFF' : pinColor};box-shadow:${isSelected ? '0 0 0 3px rgba(220,38,38,0.28),0 4px 12px rgba(0,0,0,0.4)' : '0 2px 8px rgba(15,23,42,0.28)'};display:flex;align-items:center;justify-content:center;">
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z" />
              <path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" />
              <path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2" />
              <path d="M10 6h4" />
              <path d="M10 10h4" />
              <path d="M10 14h4" />
              <path d="M10 18h4" />
            </svg>
          </div>
        `,
        iconSize: [32, 32],
        iconAnchor: [16, 16],
      });

      const popupHtml = `
        <div style="min-width:190px;padding:2px;font-family:'DM Sans',sans-serif;">
          <div style="font-size:11px;color:var(--bh-popup-verified,#047857);font-weight:700;">✓ Verified Blood Bank</div>
          <div style="font-size:13px;font-weight:700;color:var(--bh-popup-title,#0F172A);margin-top:2px;">${escapeHtml(bank.bankName)}</div>
          <div style="font-size:11px;color:var(--bh-popup-body,#475569);margin-top:2px;">${escapeHtml(bank.locationAddress)}</div>
          <div style="font-size:11px;font-family:'JetBrains Mono',monospace;color:var(--bh-popup-title,#0F172A);margin-top:4px;">${totalUnits} total units in stock</div>
        </div>
      `;

      const marker = L.marker([bank.latitude, bank.longitude], {
        icon: bankIcon,
        zIndexOffset: isSelected ? 400 : 120,
      })
        .bindPopup(popupHtml)
        .addTo(group);

      marker.on('click', () => {
        onSelectBankRef.current(bank.bankId);
      });

      if (isSelected) {
        marker.openPopup();
      }
    });
  }, [banks, userLocation, selectedBankId]);

  return (
    <div className="bh-bezel w-full lg:h-full">
      <div className="w-full h-72 sm:h-80 lg:h-full rounded-[13px] overflow-hidden border border-[#DCE2EC] dark:border-[#232A35] bg-[#F1F5F9] dark:bg-[#0B0E13] relative z-0">
        <div ref={containerRef} className="w-full h-full" />

        <div className="pointer-events-auto absolute bottom-3 left-3 z-[450] px-2.5 py-1.5 rounded-lg bg-white/85 dark:bg-[#11151B]/85 backdrop-blur-md border border-[#CBD5E1]/90 dark:border-[#2B3340]/90 text-[11px] font-medium text-[#0F172A] dark:text-[#F8FAFC] shadow-sm inline-flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span
              className="w-2.5 h-2.5 rounded-full bg-[#2563EB] ring-2 ring-white dark:ring-[#11151B] shadow-2xs shrink-0"
              aria-hidden="true"
            />
            <span>Your Location</span>
          </span>
          <span aria-hidden="true" className="text-[#94A3B8] dark:text-[#475569]">
            ·
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Building2 className="w-3 h-3 text-[#0F766E] dark:text-[#2DD4BF] shrink-0" aria-hidden="true" />
            <span>Blood Bank</span>
          </span>
        </div>
      </div>
    </div>
  );
}

export function BloodBanksView({ profile, onGoToActivity }: BloodBanksViewProps) {
  const [banks, setBanks] = useState<BloodBankRecord[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(true);
  const [banksError, setBanksError] = useState<string | null>(null);

  const [userLocation, setUserLocation] = useState<Coordinates | null>(null);
  const [detectingGps, setDetectingGps] = useState(false);
  const [selectedBankId, setSelectedBankId] = useState<string | null>(null);
  const [recenterKey, setRecenterKey] = useState(0);
  const [showMap, setShowMap] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [bloodTypeFilter, setBloodTypeFilter] = useState<'All' | BloodType>('All');
  const [stockFilter, setStockFilter] = useState<BankStockFilter>('all');

  // Buy / Exchange Order Modal State
  const [modalBank, setModalBank] = useState<BankWithDistance | null>(null);
  const [modalKind, setModalKind] = useState<OrderModalKind>('buy');
  const [selectedBloodType, setSelectedBloodType] = useState<BloodType>(profile.bloodType);
  const [orderUnits, setOrderUnits] = useState(1);
  const [isSelfReplacementDonor, setIsSelfReplacementDonor] = useState(true);
  const [replacementDonorName, setReplacementDonorName] = useState(profile.fullName);
  const [replacementDonorBloodType, setReplacementDonorBloodType] = useState<BloodType>(
    profile.bloodType
  );
  const [crossMatchConfirmed, setCrossMatchConfirmed] = useState(false);
  const [doctorSlipNote, setDoctorSlipNote] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderError, setOrderError] = useState('');
  const [createdOrder, setCreatedOrder] = useState<BloodOrder | null>(null);

  const bankCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const mapSectionRef = useRef<HTMLDivElement | null>(null);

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
          .filter((b) => isWithinPakistan({ lat: b.latitude, lng: b.longitude }));
        setBanks(list);
        setBanksError(null);
        setLoadingBanks(false);
      },
      (err) => {
        setBanksError(err instanceof Error ? err.message : 'Unable to load Blood Banks directory.');
        setLoadingBanks(false);
        try {
          handleFirestoreError(err, OperationType.LIST, 'blood_banks');
        } catch {
          // Logged
        }
      }
    );
    return () => unsub();
  }, []);

  const refreshGps = useCallback(async () => {
    const controller = new AbortController();
    setDetectingGps(true);
    try {
      const result = await detectBrowserLocation(controller.signal);
      if (isWithinPakistan(result.coords)) {
        setUserLocation(result.coords);
        setRecenterKey((k) => k + 1);
      }
    } catch {
      // Ignore silent GPS failure; user can still browse & order across Pakistan
    } finally {
      setDetectingGps(false);
    }
  }, []);

  useEffect(() => {
    void refreshGps();
  }, [refreshGps]);

  const processedBanks = useMemo<BankWithDistance[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    return banks
      .map((bank) => {
        const distanceKm = userLocation
          ? distanceBetween([userLocation.lat, userLocation.lng], [bank.latitude, bank.longitude])
          : null;
        return { ...bank, distanceKm };
      })
      .filter((bank) => {
        if (q) {
          const matchesQuery =
            bank.bankName.toLowerCase().includes(q) ||
            bank.locationAddress.toLowerCase().includes(q) ||
            (bank.city || '').toLowerCase().includes(q);
          if (!matchesQuery) return false;
        }
        if (bloodTypeFilter !== 'All') {
          const entry = bank.inventory?.[bloodTypeFilter];
          if (!entry || entry.units <= 0) return false;
          if (stockFilter === 'exchange_only' && !entry.exchangeAllowed) return false;
        } else {
          const entries = BLOOD_TYPES.map((bt) => bank.inventory?.[bt]);
          if (stockFilter === 'in_stock' && !entries.some((e) => (e?.units ?? 0) > 0)) {
            return false;
          }
          if (
            stockFilter === 'exchange_only' &&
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
  }, [banks, userLocation, searchQuery, bloodTypeFilter, stockFilter]);

  const openOrderModal = (
    bank: BankWithDistance,
    kind: OrderModalKind,
    preferredType?: BloodType
  ) => {
    const stockedTypes = BLOOD_TYPES.filter((bt) => {
      const entry = bank.inventory?.[bt];
      if (!entry || entry.units <= 0) return false;
      if (kind === 'exchange' && !entry.exchangeAllowed) return false;
      return true;
    });

    const chosenType =
      preferredType && stockedTypes.includes(preferredType)
        ? preferredType
        : stockedTypes.includes(profile.bloodType)
          ? profile.bloodType
          : stockedTypes[0] || profile.bloodType;

    setModalBank(bank);
    setModalKind(kind);
    setSelectedBloodType(chosenType);
    setOrderUnits(1);
    setIsSelfReplacementDonor(true);
    setReplacementDonorName(profile.fullName);
    setReplacementDonorBloodType(profile.bloodType);
    setCrossMatchConfirmed(false);
    setDoctorSlipNote('');
    setOrderError('');
    setCreatedOrder(null);
  };

  const handleToggleSelfDonor = (checked: boolean) => {
    setIsSelfReplacementDonor(checked);
    if (checked) {
      setReplacementDonorName(profile.fullName);
      setReplacementDonorBloodType(profile.bloodType);
    }
  };

  const selectedEntry = modalBank?.inventory?.[selectedBloodType];
  const maxOrderableUnits = Math.max(
    1,
    Math.min(VALIDATION_LIMITS.orderUnitsMax, selectedEntry?.units ?? 1)
  );
  const unitPrice = selectedEntry?.pricePerUnit ?? 0;
  const totalPrice = unitPrice * orderUnits;

  const handleSubmitOrder = async () => {
    if (!modalBank) return;
    setOrderError('');

    const cleanNote = doctorSlipNote.trim().slice(0, VALIDATION_LIMITS.doctorSlipNoteMax);
    const cleanReplacementName = replacementDonorName.trim();

    if (modalKind === 'exchange') {
      if (
        cleanReplacementName.length < VALIDATION_LIMITS.fullNameMin ||
        cleanReplacementName.length > VALIDATION_LIMITS.fullNameMax
      ) {
        setOrderError("Enter the replacement donor's full name (at least 2 characters).");
        return;
      }
    }

    setSubmittingOrder(true);
    try {
      const freshSnap = await getDoc(doc(db, 'blood_banks', modalBank.bankId));
      if (!freshSnap.exists()) {
        setOrderError('This blood bank record is currently unavailable.');
        setSubmittingOrder(false);
        return;
      }
      const freshBank = freshSnap.data() as BloodBankRecord;
      if (!freshBank.verified) {
        setOrderError('This blood bank is not currently verified to fulfill orders.');
        setSubmittingOrder(false);
        return;
      }

      const freshEntry = freshBank.inventory?.[selectedBloodType];
      if (!freshEntry || freshEntry.units < orderUnits) {
        setOrderError(
          `Only ${freshEntry?.units ?? 0} unit(s) of ${selectedBloodType} remain in stock right now.`
        );
        setSubmittingOrder(false);
        return;
      }

      if (modalKind === 'exchange' && !freshEntry.exchangeAllowed) {
        setOrderError(`${freshBank.bankName} is not currently accepting exchanges for ${selectedBloodType}.`);
        setSubmittingOrder(false);
        return;
      }

      const syncedNowMs = await getServerSyncedNowMs();
      const newOrderRef = doc(collection(db, 'blood_orders'));
      const orderCode = generateShortCode(modalKind === 'buy' ? 'BLD' : 'SWP', 3);
      const receiptId = generateUniqueReceiptId(
        modalKind === 'buy' ? 'order' : 'swap',
        newOrderRef.id
      );
      const basePayload = {
        orderCode,
        receiptId,
        orderType: modalKind,
        status: modalKind === 'buy' ? ('reserved' as const) : ('pending_swap' as const),
        buyerId: profile.uid,
        buyerName: profile.fullName.trim().slice(0, VALIDATION_LIMITS.fullNameMax),
        buyerPhone: profile.phoneNumber,
        buyerBloodType: profile.bloodType,
        bloodBankId: modalBank.bankId,
        bloodBankName: freshBank.bankName,
        bloodBankPhone: freshBank.phoneNumber,
        bloodBankAddress: freshBank.locationAddress,
        bloodTypeRequested: selectedBloodType,
        units: Math.trunc(orderUnits),
        crossMatchConfirmed,
        ...(cleanNote ? { doctorSlipNote: cleanNote } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      let expiresAtTs: Timestamp | undefined;
      let finalPayload: Record<string, unknown>;

      if (modalKind === 'buy') {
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
          replacementDonorName: cleanReplacementName,
          replacementDonorBloodType,
          isSelfReplacementDonor,
        };
      }

      await setDoc(newOrderRef, finalPayload);
      const nowLocal = Timestamp.fromMillis(syncedNowMs);
      setCreatedOrder({
        id: newOrderRef.id,
        orderCode,
        receiptId,
        orderType: modalKind,
        status: modalKind === 'buy' ? 'reserved' : 'pending_swap',
        buyerId: profile.uid,
        buyerName: profile.fullName,
        buyerPhone: profile.phoneNumber,
        buyerBloodType: profile.bloodType,
        bloodBankId: modalBank.bankId,
        bloodBankName: freshBank.bankName,
        bloodBankPhone: freshBank.phoneNumber,
        bloodBankAddress: freshBank.locationAddress,
        bloodTypeRequested: selectedBloodType,
        units: Math.trunc(orderUnits),
        ...(modalKind === 'buy'
          ? {
              unitPrice: Math.trunc(freshEntry.pricePerUnit),
              totalPrice: Math.trunc(freshEntry.pricePerUnit) * Math.trunc(orderUnits),
              expiresAt: expiresAtTs,
            }
          : {
              replacementDonorName: cleanReplacementName,
              replacementDonorBloodType,
              isSelfReplacementDonor,
            }),
        crossMatchConfirmed,
        ...(cleanNote ? { doctorSlipNote: cleanNote } : {}),
        createdAt: nowLocal,
        updatedAt: nowLocal,
      });
    } catch (err) {
      setOrderError(err instanceof Error ? err.message : 'Unable to place your blood order.');
      try {
        handleFirestoreError(err, OperationType.CREATE, 'blood_orders');
      } catch {
        // Logged
      }
    } finally {
      setSubmittingOrder(false);
    }
  };

  return (
    <div
      className={
        showMap
          ? 'space-y-6 lg:space-y-0 lg:flex lg:flex-col lg:gap-5 lg:h-[calc(100vh-2rem)] lg:overflow-hidden'
          : 'space-y-6'
      }
    >
      {/* Header */}
      <div className="lg:shrink-0 flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] transition-colors duration-250">
        <div>
          <p className="text-sm font-medium text-[#15803D] dark:text-[#34D399] mb-1 inline-flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[#15803D] dark:bg-[#34D399] shrink-0" />
            <span>Verified Blood Banks Near You</span>
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
            Find Available Blood
          </h1>
          <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
            Check live blood stock nearby and reserve units for immediate pickup or donor exchange.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={detectingGps}
            onClick={() => void refreshGps()}
            className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
          >
            <Crosshair className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
            <span>{detectingGps ? 'Locating...' : userLocation ? 'Update GPS Distance' : 'Use My GPS'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowMap((v) => !v)}
            className={`bh-btn-primary min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap ${
              showMap ? 'bh-btn-tactical' : 'bh-btn-neutral'
            }`}
          >
            {showMap ? 'Hide Map' : 'Show Map'}
          </button>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="lg:shrink-0 bh-card-shell rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Blood Bank name, city, or street address..."
            className="bh-input w-full min-h-[40px] pl-9 pr-3 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Filter by blood type"
            value={bloodTypeFilter}
            onChange={(e) => setBloodTypeFilter(e.target.value as 'All' | BloodType)}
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
                onClick={() => setStockFilter(opt.id)}
                className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors duration-150 whitespace-nowrap ${
                  stockFilter === opt.id
                    ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                    : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {banksError && (
        <div className="lg:shrink-0 p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
          {banksError}
        </div>
      )}

      {/* Main Workspace: Two-column split on desktop when map is shown (independent scrolling cards left, fixed map right) */}
      <div
        className={
          showMap
            ? 'grid grid-cols-1 lg:grid-cols-[minmax(0,1.35fr)_minmax(340px,1fr)] gap-5 xl:gap-6 items-start lg:items-stretch lg:flex-1 lg:min-h-0'
            : 'block'
        }
      >
        <div className={showMap ? 'order-2 lg:order-1 min-w-0 lg:h-full lg:overflow-y-auto lg:pr-2 lg:pb-2' : 'min-w-0'}>
          {loadingBanks ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-10 text-center text-sm text-[#64748B] dark:text-[#94A3B8] flex items-center justify-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Loading verified Blood Banks...</span>
              </div>
            </div>
          ) : processedBanks.length === 0 ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-10 text-center space-y-2">
                <Building2 className="w-8 h-8 text-[#94A3B8] mx-auto" />
                <div className="text-base font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  No verified Blood Banks match your filters
                </div>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                  Try clearing your search or switching back to All Blood Types.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {processedBanks.map((bank) => {
                const isSelected = bank.bankId === selectedBankId;
                const conciseArea =
                  bank.city &&
                  bank.locationAddress &&
                  !bank.locationAddress.toLowerCase().includes(bank.city.toLowerCase())
                    ? `${bank.locationAddress}, ${bank.city}`
                    : bank.locationAddress || bank.city || '';

                return (
                  <div
                    key={bank.bankId}
                    ref={(el) => {
                      bankCardRefs.current[bank.bankId] = el;
                    }}
                    className={`rounded-2xl p-[3px] border transition-colors duration-150 ${
                      isSelected
                        ? 'bg-[#CBD5E1] dark:bg-[#1F2733] border-[#334155] dark:border-[#EF4444] ring-1 ring-[#0F172A]/15 dark:ring-[#EF4444]/35 shadow-[0_6px_16px_-4px_rgba(15,23,42,0.16),0_14px_30px_-8px_rgba(15,23,42,0.12)] dark:shadow-[0_6px_20px_-4px_rgba(220,38,38,0.28),0_14px_30px_-8px_rgba(0,0,0,0.6)]'
                        : 'bg-[#E6EAF0] dark:bg-[#191F27] border-[#CFD7E2] dark:border-[#2B3340] shadow-[0_2px_4px_rgba(15,23,42,0.05),0_10px_22px_-8px_rgba(15,23,42,0.09),inset_0_1px_0_rgba(255,255,255,0.8)] dark:shadow-[0_3px_8px_rgba(0,0,0,0.38),0_12px_26px_-8px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.05)] hover:border-[#94A3B8] dark:hover:border-[#404C5E]'
                    }`}
                  >
                    <article className="rounded-[13px] bg-[#FFFFFF] dark:bg-[#11151B] border border-[#DCE2EC] dark:border-[#232A35] overflow-hidden flex items-stretch transition-colors duration-200">
                      {/* Left Vertical Emerald Verified Spine */}
                      <div className="w-7 shrink-0 flex items-center justify-center relative select-none bg-gradient-to-b from-[#10B981] via-[#059669] to-[#047857] text-white">
                        <span className="-rotate-90 whitespace-nowrap inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.16em]">
                          <ShieldCheck className="w-3 h-3 shrink-0" />
                          <span>VERIFIED BANK</span>
                        </span>
                      </div>

                      {/* Card Content Pane */}
                      <div className="min-w-0 flex-1 flex flex-col">
                        {/* Bank Header */}
                        <div className="px-4 sm:px-5 py-3.5 sm:py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                              <span className="inline-flex items-center gap-1 font-mono-tabular font-medium">
                                <Clock className="w-3 h-3 shrink-0" />
                                <span>Updated {formatTimeAgo(bank.stockUpdatedAt)}</span>
                              </span>
                            </div>

                            <h2 className="text-[17px] sm:text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] leading-snug tracking-tight break-words">
                              {bank.bankName}
                            </h2>

                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                              {conciseArea && (
                                <span className="truncate max-w-[260px] sm:max-w-[340px]" title={conciseArea}>
                                  {conciseArea}
                                </span>
                              )}
                              {bank.distanceKm !== null && (
                                <>
                                  <span aria-hidden="true" className="text-[#CBD5E1] dark:text-[#475569]">·</span>
                                  <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] whitespace-nowrap">
                                    {formatDistanceKm(bank.distanceKm)} away
                                  </span>
                                </>
                              )}
                              {bank.phoneNumber && (
                                <>
                                  <span aria-hidden="true" className="text-[#CBD5E1] dark:text-[#475569]">·</span>
                                  <a
                                    href={`tel:${bank.phoneNumber}`}
                                    className="inline-flex items-center gap-1 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] whitespace-nowrap"
                                  >
                                    <Phone className="w-3 h-3 shrink-0" />
                                    <span>{bank.phoneNumber}</span>
                                  </a>
                                </>
                              )}
                              <span aria-hidden="true" className="text-[#CBD5E1] dark:text-[#475569]">·</span>
                              <a
                                href={buildDirectionsUrl(bank.latitude, bank.longitude)}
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

                          <div className="flex items-center shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedBankId(bank.bankId);
                                setRecenterKey((k) => k + 1);
                                setShowMap(true);
                                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                                  window.requestAnimationFrame(() => {
                                    mapSectionRef.current?.scrollIntoView({
                                      behavior: 'smooth',
                                      block: 'center',
                                    });
                                  });
                                }
                              }}
                              className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              <MapPin className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                              <span>Pin on Map</span>
                            </button>
                          </div>
                        </div>

                        {/* 8-Blood-Type Live Inventory Grid */}
                        <div
                          className={`p-4 sm:p-5 grid gap-2.5 ${
                            showMap
                              ? 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4'
                              : 'grid-cols-2 sm:grid-cols-4 xl:grid-cols-8'
                          }`}
                        >
                          {BLOOD_TYPES.map((bt) => {
                            const entry = bank.inventory?.[bt];
                            const units = entry?.units ?? 0;
                            const status = getStockStatus(units);
                            const hasStock = units > 0;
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
                                  <span className="font-display font-extrabold text-base sm:text-lg tracking-tight text-[#0F172A] dark:text-[#F8FAFC]">
                                    {bt}
                                  </span>
                                  <span className="font-mono-tabular text-xs font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                    {units}u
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
                                      onClick={() => openOrderModal(bank, 'buy', bt)}
                                      className="flex-1 min-h-[26px] px-1.5 py-0.5 rounded bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[11px] font-semibold transition-colors"
                                    >
                                      Buy
                                    </button>
                                    {exchangeOk && (
                                      <button
                                        type="button"
                                        onClick={() => openOrderModal(bank, 'exchange', bt)}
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
                      </div>
                    </article>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Fixed Map Column on Desktop */}
        {showMap && (
          <div ref={mapSectionRef} className="order-1 lg:order-2 lg:h-full lg:min-h-[380px]">
            <BloodBankDirectoryMap
              banks={processedBanks}
              userLocation={userLocation}
              selectedBankId={selectedBankId}
              recenterKey={recenterKey}
              onSelectBank={(bankId) => {
                setSelectedBankId(bankId);
                setRecenterKey((k) => k + 1);
                const node = bankCardRefs.current[bankId];
                if (node) {
                  node.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
              }}
            />
          </div>
        )}
      </div>

      {/* Buy / Exchange Modal */}
      <AnimatedModal
        item={modalBank}
        variant="dialog"
        closeDisabled={submittingOrder}
        onClose={() => {
          if (!submittingOrder) setModalBank(null);
        }}
        ariaLabelledBy="blood-order-modal-title"
      >
        {(activeBank) => {
          const activeEntry = activeBank.inventory?.[selectedBloodType];
          const activeAvailableUnits = Math.max(0, activeEntry?.units ?? 0);
          const activeMaxOrderableUnits = Math.max(
            1,
            Math.min(VALIDATION_LIMITS.orderUnitsMax, activeEntry?.units ?? 1)
          );
          const activeUnitPrice = activeEntry?.pricePerUnit ?? 0;
          const activeTotalPrice = activeUnitPrice * orderUnits;

          if (createdOrder) {
            return (
              <BloodOrderReceiptContent
                order={createdOrder}
                bankNameFallback={activeBank.bankName}
                bankAddressFallback={activeBank.locationAddress}
                isVerifiedBank={activeBank.verified}
                closeDisabled={submittingOrder}
                onClose={() => setModalBank(null)}
                onGoToActivity={() => {
                  setModalBank(null);
                  onGoToActivity();
                }}
              />
            );
          }

          return (
            <div className="bh-bezel w-full max-w-lg shadow-2xl">
              <div className="bh-card-shell rounded-[13px] overflow-hidden max-h-[90vh] overflow-y-auto">
                <div className="p-5 sm:p-6 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-3">
                  <div>
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-white dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5">
                      {modalKind === 'buy' ? (
                        <>
                          <ShoppingBag className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                          <span>Direct Buy Reservation (2-Hour Pickup)</span>
                        </>
                      ) : (
                        <>
                          <ArrowLeftRight className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
                          <span>Direct Blood Exchange Order</span>
                        </>
                      )}
                    </div>
                    <h2
                      id="blood-order-modal-title"
                      className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]"
                    >
                      {activeBank.bankName}
                    </h2>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                      {activeBank.locationAddress}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={submittingOrder}
                    onClick={() => setModalBank(null)}
                    aria-label="Close modal"
                    className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="p-5 sm:p-6 space-y-4">
                    {orderError && (
                      <div className="p-3 rounded-lg bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                        {orderError}
                      </div>
                    )}

                    {/* Mode Switcher */}
                    <div className="grid grid-cols-2 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setModalKind('buy');
                          setOrderError('');
                        }}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 ${
                          modalKind === 'buy'
                            ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                            : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                        }`}
                      >
                        <ShoppingBag
                          className={`w-3.5 h-3.5 ${
                            modalKind === 'buy'
                              ? 'text-[#F87171] dark:text-[#DC2626]'
                              : 'text-[#DC2626] dark:text-[#F87171]'
                          }`}
                        />
                        <span>Buy &amp; Reserve</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setModalKind('exchange');
                          setOrderError('');
                        }}
                        className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors duration-150 ${
                          modalKind === 'exchange'
                            ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                            : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                        }`}
                      >
                        <ArrowLeftRight
                          className={`w-3.5 h-3.5 ${
                            modalKind === 'exchange'
                              ? 'text-[#2DD4BF] dark:text-[#0F766E]'
                              : 'text-[#0F766E] dark:text-[#2DD4BF]'
                          }`}
                        />
                        <span>Exchange Blood</span>
                      </button>
                    </div>

                    <div className="grid sm:grid-cols-2 gap-3.5">
                      <div>
                        <label
                          htmlFor="order-blood-type"
                          className="block text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                        >
                          Blood Type Needed
                        </label>
                        <select
                          id="order-blood-type"
                          value={selectedBloodType}
                          onChange={(e) => {
                            const nextBt = e.target.value as BloodType;
                            setSelectedBloodType(nextBt);
                            const avail = activeBank.inventory?.[nextBt]?.units ?? 1;
                            setOrderUnits((u) => Math.max(1, Math.min(u, Math.min(10, avail || 1))));
                          }}
                          className="bh-input w-full min-h-[42px] px-3 py-2 text-sm font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        >
                          {BLOOD_TYPES.map((bt) => {
                            const entry = activeBank.inventory?.[bt];
                            const units = entry?.units ?? 0;
                            const blocked =
                              units <= 0 || (modalKind === 'exchange' && !entry?.exchangeAllowed);
                            return (
                              <option key={bt} value={bt} disabled={blocked}>
                                {bt} ({units} units
                                {modalKind === 'buy'
                                  ? ` · ${formatCurrencyPkr(entry?.pricePerUnit)}`
                                  : entry?.exchangeAllowed
                                    ? ' · Swap OK'
                                    : ' · No Swap'}
                                )
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="order-units"
                          className="block text-xs font-semibold text-[#334155] dark:text-[#CBD5E1] mb-1.5"
                        >
                          Units Available: {activeAvailableUnits}
                        </label>
                        <input
                          id="order-units"
                          type="number"
                          min={1}
                          max={activeMaxOrderableUnits}
                          value={orderUnits}
                          onChange={(e) => {
                            const val = Math.max(
                              1,
                              Math.min(activeMaxOrderableUnits, Math.trunc(Number(e.target.value) || 1))
                            );
                            setOrderUnits(val);
                          }}
                          className="bh-input w-full min-h-[42px] px-3 py-2 text-sm font-mono-tabular font-bold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        />
                      </div>
                    </div>

                    {modalKind === 'buy' ? (
                      <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] space-y-2">
                        <div className="flex items-center justify-between text-xs text-[#475569] dark:text-[#94A3B8]">
                          <span>Unit Price ({selectedBloodType})</span>
                          <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                            {formatCurrencyPkr(activeUnitPrice)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] pt-1 border-t border-[#E2E8F0] dark:border-[#232A35]">
                          <span>Total to Pay in Person</span>
                          <span className="font-mono-tabular text-base text-[#DC2626] dark:text-[#F87171]">
                            {formatCurrencyPkr(activeTotalPrice)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-[#B45309] dark:text-[#FBBF24] pt-1">
                          <Timer className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            Reservation holds for 2 hours. Payment is settled in person at the Blood Bank desk.
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] space-y-3">
                        <label className="flex items-center gap-2.5 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={isSelfReplacementDonor}
                            onChange={(e) => handleToggleSelfDonor(e.target.checked)}
                            className="h-4 w-4 rounded border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] focus:ring-[#DC2626]"
                          />
                          <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                            I am the replacement donor ({profile.fullName} · {profile.bloodType})
                          </span>
                        </label>

                        <div className="grid sm:grid-cols-3 gap-2.5">
                          <div className="sm:col-span-2">
                            <label
                              htmlFor="rep-donor-name"
                              className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] mb-1"
                            >
                              Replacement Donor Name *
                            </label>
                            <input
                              id="rep-donor-name"
                              type="text"
                              required
                              disabled={isSelfReplacementDonor}
                              maxLength={VALIDATION_LIMITS.fullNameMax}
                              value={replacementDonorName}
                              onChange={(e) => setReplacementDonorName(e.target.value)}
                              placeholder="Full name of donor coming to swap"
                              className="bh-input w-full min-h-[38px] px-3 py-1.5 text-xs bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg disabled:opacity-70 focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="rep-donor-bt"
                              className="block text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] mb-1"
                            >
                              Donor Type *
                            </label>
                            <select
                              id="rep-donor-bt"
                              disabled={isSelfReplacementDonor}
                              value={replacementDonorBloodType}
                              onChange={(e) =>
                                setReplacementDonorBloodType(e.target.value as BloodType)
                              }
                              className="bh-input w-full min-h-[38px] px-2.5 py-1.5 text-xs font-semibold bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg disabled:opacity-70 focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                            >
                              {BLOOD_TYPES.map((bt) => (
                                <option key={bt} value={bt}>
                                  {bt}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Cross-Match / Doctor Slip Note (Spark-safe text + checkbox) */}
                    <div className="p-3.5 rounded-xl bg-white dark:bg-[#11151B] border border-[#E2E8F0] dark:border-[#232A35] space-y-2.5">
                      <label className="flex items-start gap-2.5 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={crossMatchConfirmed}
                          onChange={(e) => setCrossMatchConfirmed(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1] dark:border-[#2B3340] text-[#0F766E] focus:ring-[#0F766E]"
                        />
                        <span className="text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
                          Optional: Doctor slip / blood cross-match requisition is ready to show on arrival
                        </span>
                      </label>

                      <div>
                        <label
                          htmlFor="doctor-slip-note"
                          className="flex items-center gap-1 text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8] mb-1"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>Optional Cross-Match / Doctor Slip Reference Note</span>
                        </label>
                        <input
                          id="doctor-slip-note"
                          type="text"
                          maxLength={VALIDATION_LIMITS.doctorSlipNoteMax}
                          value={doctorSlipNote}
                          onChange={(e) => setDoctorSlipNote(e.target.value)}
                          placeholder="e.g., Ward 4 · Dr. Tariq · Slip #CM-409"
                          className="bh-input w-full min-h-[36px] px-3 py-1.5 text-xs bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2.5 pt-2">
                      <button
                        type="button"
                        disabled={submittingOrder}
                        onClick={() => setModalBank(null)}
                        className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={
                          submittingOrder ||
                          !activeEntry ||
                          activeEntry.units < orderUnits ||
                          (modalKind === 'exchange' && !activeEntry.exchangeAllowed)
                        }
                        onClick={() => void handleSubmitOrder()}
                        className={`bh-btn-primary min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-50 ${
                          modalKind === 'buy' ? 'bh-btn-crimson' : 'bh-btn-tactical'
                        }`}
                      >
                        {submittingOrder
                          ? 'Submitting...'
                          : modalKind === 'buy'
                            ? 'Reserve Blood (2h Hold)'
                            : 'Generate Exchange Swap Code'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
          );
        }}
      </AnimatedModal>
    </div>
  );
}
