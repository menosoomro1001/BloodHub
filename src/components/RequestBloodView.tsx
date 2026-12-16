import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  addDoc,
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { geohashForLocation } from 'geofire-common';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Crosshair,
  Droplet,
  MapPin,
  Navigation,
  Pencil,
  Phone,
  Share2,
  ShieldCheck,
  Tag,
  X,
  XCircle,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import {
  BLOOD_TYPES,
  isBloodBankRole,
  type BloodPledge,
  type BloodRequest,
  type BloodType,
  type Coordinates,
  type NearbyClinic,
  type UrgencyLevel,
  type UserProfile,
} from '../types.ts';
import {
  formatDistanceKm,
  formatMatchCode,
  formatRequestCode,
  formatScheduledDateTime,
  formatTimeAgo,
  generateShortCode,
  getActualUnitsSupplied,
  getCompatibleDonorsFor,
  isValidPhoneNumber,
  shareBloodAlert,
  VALIDATION_LIMITS,
} from '../utils/bloodCompatibility.ts';
import {
  detectBrowserLocation,
  fetchNearbyClinics,
  getCoordsDistanceKm,
  isWithinPakistan,
  PAKISTAN_CENTER,
  PAKISTAN_DEFAULT_ZOOM,
  reverseGeocodeNominatim,
  searchAddressNominatim,
  type GeolocationErrorInfo,
} from '../utils/geolocation.ts';
import { RadarMap } from './RadarMap.tsx';
import { AnimatedModal } from './AnimatedModal.tsx';

interface RequestBloodViewProps {
  profile: UserProfile;
  isVerifiedHospital: boolean;
  myRequests: BloodRequest[];
  requestsError: string | null;
  onGoToActivity: () => void;
  prefillBloodType?: BloodType | null;
  prefillReason?: string | null;
  embeddedInConsole?: boolean;
}

const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

const REQUESTER_DECLINE_REASONS = [
  'Blood units already fulfilled',
  'Unable to reach donor',
  'Schedule / arrival time mismatch',
  'Pre-screening / medical deferment',
  'Duplicate or mistaken pledge',
  'Other',
] as const;

const REQUESTER_DECLINE_CUSTOM_MAX = 200;

async function getServerSyncedNowMs(): Promise<number> {
  if (typeof window === 'undefined') return Date.now();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 900);
  try {
    const resp = await fetch(`${window.location.origin}/?t=${Date.now()}`, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
    });
    const dateHeader = resp.headers.get('date');
    if (dateHeader) {
      const parsed = new Date(dateHeader).getTime();
      if (Number.isFinite(parsed) && parsed > 1_700_000_000_000) {
        return parsed;
      }
    }
  } catch {
    // Fall back to device clock if HEAD request fails
  } finally {
    window.clearTimeout(timer);
  }
  return Date.now();
}

function RequestPledgesList({
  request,
  onMarkCompleted,
  onDeclineDonation,
  busyPledgeId,
}: {
  request: BloodRequest;
  onMarkCompleted: (request: BloodRequest, pledge: BloodPledge) => Promise<void>;
  onDeclineDonation: (request: BloodRequest, pledge: BloodPledge) => void;
  busyPledgeId: string | null;
}) {
  const [pledges, setPledges] = useState<BloodPledge[]>([]);
  const [pledgeError, setPledgeError] = useState<string | null>(null);

  useEffect(() => {
    const q = query(
      collection(db, 'blood_requests', request.id, 'pledges'),
      where('requesterId', '==', request.requesterId),
      limit(100)
    );
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const rows = snapshot.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<BloodPledge, 'id'>),
        }));
        setPledges(rows);
        setPledgeError(null);
      },
      (error) => {
        setPledgeError(
          error instanceof Error ? error.message : 'Unable to load donor pledges.'
        );
        try {
          handleFirestoreError(error, OperationType.LIST, `blood_requests/${request.id}/pledges`);
        } catch {
          // Logged
        }
      }
    );
    return () => unsubscribe();
  }, [request.id, request.requesterId]);

  const activePledges = pledges.filter((p) => p.status !== 'cancelled');

  if (pledgeError) {
    return (
      <p className="text-xs text-[#DC2626] dark:text-[#F87171] px-3.5 sm:px-5 py-3 border-t border-[#E2E8F0] dark:border-[#232A35]">
        Unable to sync pledges: {pledgeError}
      </p>
    );
  }

  if (activePledges.length === 0) {
    return (
      <p className="text-xs text-[#64748B] dark:text-[#94A3B8] px-3.5 sm:px-5 py-3 border-t border-[#E2E8F0] dark:border-[#232A35]">
        No donor pledges yet. Nearby compatible donors see your alert in real time.
      </p>
    );
  }

  return (
    <div className="px-3.5 sm:px-5 py-3.5 border-t border-[#E2E8F0] dark:border-[#232A35] space-y-2.5 bg-white dark:bg-[#11151B] transition-colors duration-200">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8]">
          Responding Donors
        </span>
        <span className="px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
          {activePledges.length}
        </span>
      </div>
      {activePledges.map((pledge) => {
        const matchCode = formatMatchCode(pledge.matchCode, pledge.donorId);
        const isActionable = pledge.status === 'pledged' || pledge.status === 'on_the_way';

        return (
          <div
            key={pledge.id}
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] transition-colors duration-200"
          >
            <div>
              <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                <span>{pledge.donorName}</span>
                <span className="px-1.5 py-0.5 rounded-md text-xs font-display font-extrabold bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] text-white shadow-[0_1px_2px_rgba(220,38,38,0.22)]">
                  {pledge.donorBloodType}
                </span>
                <span className="font-mono-tabular text-[11px] font-bold text-[#0F172A] dark:text-[#F8FAFC] bg-white dark:bg-[#1B212A] border border-[#DCE2EC] dark:border-[#2B3340] px-2 py-0.5 rounded-md">
                  Match ID: {matchCode}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#475569] dark:text-[#94A3B8] mt-1.5">
                <a
                  href={`tel:${pledge.donorPhone}`}
                  className="inline-flex items-center gap-1 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] hover:underline"
                >
                  <Phone className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                  {pledge.donorPhone}
                </a>
                <span aria-hidden="true">·</span>
                {pledge.status === 'on_the_way' ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-[#047857] dark:text-[#34D399] font-mono-tabular">
                    <Navigation className="w-3.5 h-3.5" />
                    On the way{pledge.etaMinutes ? ` (~${pledge.etaMinutes} min ETA)` : ''}
                  </span>
                ) : pledge.status === 'completed' ? (
                  <span>Donation Completed (90-day recovery active)</span>
                ) : pledge.status === 'declined' ? (
                  <span className="text-[#DC2626] dark:text-[#F87171]">
                    Declined{pledge.declineReason ? ` · Reason: ${pledge.declineReason}` : ''}
                  </span>
                ) : (
                  <span>Pledged · Share Match ID {matchCode} at check-in</span>
                )}
              </div>
            </div>

            {isActionable && request.status === 'active' ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyPledgeId === `${request.id}_${pledge.donorId}`}
                  onClick={() => onDeclineDonation(request, pledge)}
                  className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg hover:bg-[#F1F5F9] dark:hover:bg-[#232B36] hover:text-[#DC2626] dark:hover:text-[#F87171] hover:border-[#94A3B8] dark:hover:border-[#404C5E] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  Decline
                </button>
                <button
                  type="button"
                  disabled={busyPledgeId === `${request.id}_${pledge.donorId}`}
                  onClick={() => onMarkCompleted(request, pledge)}
                  className="bh-btn-primary bh-btn-tactical min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap disabled:opacity-60"
                >
                  {busyPledgeId === `${request.id}_${pledge.donorId}`
                    ? 'Completing...'
                    : 'Mark Donation Completed'}
                </button>
              </div>
            ) : pledge.status === 'declined' ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-xs font-semibold text-[#DC2626] dark:text-[#F87171] shrink-0">
                <XCircle className="w-3.5 h-3.5" />
                Declined
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399] shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Completed
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function RequestBloodView({
  profile,
  isVerifiedHospital,
  myRequests,
  requestsError,
  onGoToActivity,
  prefillBloodType = null,
  prefillReason = null,
  embeddedInConsole = false,
}: RequestBloodViewProps) {
  const isBloodBank = isBloodBankRole(profile.role);
  const [bloodTypeNeeded, setBloodTypeNeeded] = useState<BloodType>(prefillBloodType || 'O-');
  const [unitsRequired, setUnitsRequired] = useState<number | null>(2);
  const [urgencyLevel, setUrgencyLevel] = useState<UrgencyLevel>('Critical');
  const [scheduledDate, setScheduledDate] = useState(() => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const yyyy = tomorrow.getFullYear();
    const mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
    const dd = String(tomorrow.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  });
  const [scheduledTime, setScheduledTime] = useState('09:00');
  const [schedHour = '09', schedMinute = '00'] = scheduledTime.split(':');
  const savedHospitalCoordsCandidate =
    isBloodBank &&
    typeof profile.hospitalLatitude === 'number' &&
    typeof profile.hospitalLongitude === 'number'
      ? {
          lat: profile.hospitalLatitude,
          lng: profile.hospitalLongitude,
        }
      : null;
  const savedHospitalCoords: Coordinates | null = isWithinPakistan(savedHospitalCoordsCandidate)
    ? savedHospitalCoordsCandidate
    : null;

  const [hospitalName, setHospitalName] = useState(
    isBloodBank && profile.hospitalName ? profile.hospitalName : ''
  );
  const [locationAddress, setLocationAddress] = useState(
    isBloodBank && profile.hospitalLocationAddress
      ? profile.hospitalLocationAddress
      : ''
  );
  const [arrivalNote, setArrivalNote] = useState('');
  const [patientName, setPatientName] = useState('');
  const [medicalReason, setMedicalReason] = useState(prefillReason || '');
  const [contactNumber, setContactNumber] = useState(profile.phoneNumber);
  const [coords, setCoords] = useState<Coordinates>(savedHospitalCoords || PAKISTAN_CENTER);
  const [hasPickedPin, setHasPickedPin] = useState(Boolean(savedHospitalCoords));
  const [gpsLocationSet, setGpsLocationSet] = useState(false);
  const [recenterKey, setRecenterKey] = useState(0);
  const [mapZoom, setMapZoom] = useState(savedHospitalCoords ? 15 : PAKISTAN_DEFAULT_ZOOM);
  const [detectingGps, setDetectingGps] = useState(false);
  const [gpsNotice, setGpsNotice] = useState<string | null>(
    savedHospitalCoords
      ? 'Auto-filled from your blood bank profile location. Tap or drag the pin to adjust.'
      : null
  );
  const [showClinics, setShowClinics] = useState(true);
  const [clinicSearchCenter, setClinicSearchCenter] = useState<Coordinates | null>(savedHospitalCoords);
  const [nearbyClinics, setNearbyClinics] = useState<NearbyClinic[]>([]);
  const [loadingClinics, setLoadingClinics] = useState(false);
  const [selectedClinic, setSelectedClinic] = useState<NearbyClinic | null>(null);

  const isMountedRef = useRef(true);
  const userTouchedLocationRef = useRef(false);
  const gpsAbortRef = useRef<AbortController | null>(null);
  const geocodeAbortRef = useRef<AbortController | null>(null);
  const lastClinicCenterRef = useRef<Coordinates | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [busyPledgeId, setBusyPledgeId] = useState<string | null>(null);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const [declinePledgeTarget, setDeclinePledgeTarget] = useState<{
    request: BloodRequest;
    pledge: BloodPledge;
  } | null>(null);
  const [declineReasonChoice, setDeclineReasonChoice] = useState('');
  const [customDeclineReason, setCustomDeclineReason] = useState('');
  const [submittingDecline, setSubmittingDecline] = useState(false);

  const [editTargetReq, setEditTargetReq] = useState<BloodRequest | null>(null);
  const [editUnitsRequired, setEditUnitsRequired] = useState<number | null>(1);
  const [editUrgencyLevel, setEditUrgencyLevel] = useState<UrgencyLevel>('Critical');
  const [editScheduledDate, setEditScheduledDate] = useState('');
  const [editScheduledTime, setEditScheduledTime] = useState('09:00');
  const [editHospitalName, setEditHospitalName] = useState('');
  const [editContactNumber, setEditContactNumber] = useState('');
  const [editLocationAddress, setEditLocationAddress] = useState('');
  const [editArrivalNote, setEditArrivalNote] = useState('');
  const [editPatientName, setEditPatientName] = useState('');
  const [editMedicalReason, setEditMedicalReason] = useState('');
  const [editError, setEditError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const activeRequests = myRequests.filter(
    (req) => req.status === 'active' && req.unitsRemaining > 0
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      gpsAbortRef.current?.abort();
      geocodeAbortRef.current?.abort();
    };
  }, []);

  const handleUseCurrentLocation = async () => {
    gpsAbortRef.current?.abort();
    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    gpsAbortRef.current = controller;

    setSelectedClinic(null);
    setDetectingGps(true);
    setGpsNotice(null);

    try {
      const result = await detectBrowserLocation(controller.signal);
      if (!isMountedRef.current || controller.signal.aborted) return;

      if (!isWithinPakistan(result.coords)) {
        setGpsLocationSet(false);
        setGpsNotice(
          'Your device GPS appears outside Pakistan. Blood Hub operates in Pakistan only — tap inside Pakistan on the map to pin the hospital.'
        );
        return;
      }

      setCoords(result.coords);
      setHasPickedPin(true);
      setGpsLocationSet(true);
      setClinicSearchCenter(result.coords);
      setMapZoom(15);
      setRecenterKey((k) => k + 1);
      setGpsNotice(
        result.accuracyMeters !== null
          ? `GPS location set (±${result.accuracyMeters} m). Tap a nearby clinic pin or drag the pin to adjust.`
          : 'GPS location set. Tap a nearby clinic pin or drag the pin to adjust.'
      );

      if (!locationAddress.trim()) {
        const geoController = new AbortController();
        geocodeAbortRef.current = geoController;
        const place = await reverseGeocodeNominatim(result.coords, geoController.signal);
        if (place && isMountedRef.current && !geoController.signal.aborted) {
          setLocationAddress((prev) =>
            prev.trim() || place.slice(0, VALIDATION_LIMITS.locationAddressMax)
          );
        }
      }
    } catch (err) {
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      const geoErr = err as GeolocationErrorInfo;
      setGpsNotice(
        geoErr?.message || 'Unable to read GPS location. Tap directly on the map to place the hospital pin.'
      );
    } finally {
      if (isMountedRef.current && !controller.signal.aborted) {
        setDetectingGps(false);
      }
    }
  };

  useEffect(() => {
    if (prefillBloodType) {
      setBloodTypeNeeded(prefillBloodType);
      setUrgencyLevel('Critical');
    }
    if (prefillReason) {
      setMedicalReason(prefillReason);
    }
  }, [prefillBloodType, prefillReason]);

  const applySavedHospitalLocation = () => {
    if (!isBloodBank) return;
    if (profile.hospitalName && !hospitalName.trim()) {
      setHospitalName(profile.hospitalName);
    }
    if (profile.hospitalLocationAddress) {
      setLocationAddress(profile.hospitalLocationAddress);
    }
    if (
      typeof profile.hospitalLatitude === 'number' &&
      typeof profile.hospitalLongitude === 'number'
    ) {
      const nextCoords = {
        lat: profile.hospitalLatitude,
        lng: profile.hospitalLongitude,
      };
      if (!isWithinPakistan(nextCoords)) {
        setGpsNotice('Saved blood bank coordinates are outside Pakistan. Please pin your location inside Pakistan.');
        return;
      }
      gpsAbortRef.current?.abort();
      setSelectedClinic(null);
      setGpsLocationSet(false);
      setCoords(nextCoords);
      setHasPickedPin(true);
      setClinicSearchCenter(nextCoords);
      setMapZoom(15);
      setRecenterKey((k) => k + 1);
      setGpsNotice('Auto-filled from your saved blood bank location.');
    }
  };

  // Sync saved blood bank location automatically when profile updates (e.g., right after one-time setup popup)
  useEffect(() => {
    if (!isBloodBank || userTouchedLocationRef.current) return;
    if (profile.hospitalLocationAddress) {
      setLocationAddress(profile.hospitalLocationAddress);
    }
    if (
      typeof profile.hospitalLatitude === 'number' &&
      typeof profile.hospitalLongitude === 'number'
    ) {
      const nextCoords = {
        lat: profile.hospitalLatitude,
        lng: profile.hospitalLongitude,
      };
      if (!isWithinPakistan(nextCoords)) return;
      gpsAbortRef.current?.abort();
      geocodeAbortRef.current?.abort();
      setCoords(nextCoords);
      setHasPickedPin(true);
      setGpsLocationSet(false);
      setClinicSearchCenter(nextCoords);
      setMapZoom(15);
      setRecenterKey((k) => k + 1);
      setGpsNotice('Auto-filled from your blood bank profile location. Tap or drag the pin to adjust.');
    }
  }, [
    isBloodBank,
    profile.hospitalLocationAddress,
    profile.hospitalLatitude,
    profile.hospitalLongitude,
  ]);

  // Initialize pin from saved blood bank location when available; otherwise detect browser GPS
  useEffect(() => {
    if (savedHospitalCoords) {
      return;
    }

    if (isBloodBank && profile.hospitalLocationAddress?.trim()) {
      let cancelled = false;
      void searchAddressNominatim(profile.hospitalLocationAddress)
        .then((matched) => {
          if (cancelled || !isMountedRef.current || userTouchedLocationRef.current) return;
          if (matched && isWithinPakistan(matched.coords)) {
            setCoords(matched.coords);
            setHasPickedPin(true);
            setClinicSearchCenter(matched.coords);
            setMapZoom(15);
            setRecenterKey((k) => k + 1);
            setGpsNotice('Auto-filled from your saved blood bank address. Tap or drag the pin to adjust.');
          } else {
            void handleUseCurrentLocation();
          }
        })
        .catch(() => {
          if (!cancelled && isMountedRef.current && !userTouchedLocationRef.current) {
            void handleUseCurrentLocation();
          }
        });
      return () => {
        cancelled = true;
      };
    }

    void handleUseCurrentLocation();
    return () => {
      gpsAbortRef.current?.abort();
      geocodeAbortRef.current?.abort();
    };
  }, []);

  // Load nearby clinics & hospitals around the active search/GPS center
  useEffect(() => {
    if (!showClinics || !clinicSearchCenter) return;

    const controller = new AbortController();
    lastClinicCenterRef.current = clinicSearchCenter;
    setLoadingClinics(true);

    void fetchNearbyClinics(clinicSearchCenter, 5000, controller.signal)
      .then((list) => {
        if (isMountedRef.current && !controller.signal.aborted) {
          setNearbyClinics(list);
        }
      })
      .catch(() => {
        if (isMountedRef.current && !controller.signal.aborted) {
          setNearbyClinics([]);
        }
      })
      .finally(() => {
        if (isMountedRef.current && !controller.signal.aborted) {
          setLoadingClinics(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [showClinics, clinicSearchCenter]);

  const handleSelectClinic = (clinic: NearbyClinic) => {
    userTouchedLocationRef.current = true;
    gpsAbortRef.current?.abort();
    geocodeAbortRef.current?.abort();
    setGpsLocationSet(false);
    setSelectedClinic(clinic);
    setCoords(clinic.coords);
    setHasPickedPin(true);
    setHospitalName(clinic.name.slice(0, VALIDATION_LIMITS.hospitalNameMax));
    setGpsNotice(
      `Selected ${clinic.name}. Hospital name and pin coordinates have been auto-filled.`
    );

    if (clinic.address) {
      setLocationAddress(clinic.address.slice(0, VALIDATION_LIMITS.locationAddressMax));
    } else {
      const geoController = new AbortController();
      geocodeAbortRef.current = geoController;
      void reverseGeocodeNominatim(clinic.coords, geoController.signal).then((place) => {
        if (place && isMountedRef.current && !geoController.signal.aborted) {
          setLocationAddress(place.slice(0, VALIDATION_LIMITS.locationAddressMax));
        }
      });
    }
  };

  const handleCreateRequest = async (e: FormEvent) => {
    e.preventDefault();
    setFormError('');
    setFormSuccess('');

    const cleanHospital = hospitalName.trim();
    const cleanAddress = locationAddress.trim();
    const cleanPatientName = patientName.trim();
    const cleanReason = medicalReason.trim();
    const cleanContact = contactNumber.trim();

    if (unitsRequired === null || !Number.isFinite(unitsRequired) || unitsRequired < 1) {
      setFormError('Blood units cannot be less than one.');
      return;
    }
    if (unitsRequired > 20) {
      setFormError('Blood units cannot exceed 20 per request.');
      return;
    }
    if (cleanHospital.length < 2 || cleanHospital.length > VALIDATION_LIMITS.hospitalNameMax) {
      setFormError('Please provide the hospital or clinic name (2–140 characters).');
      return;
    }
    if (cleanAddress.length < 2 || cleanAddress.length > VALIDATION_LIMITS.locationAddressMax) {
      setFormError('Please enter a street address or wing/entrance instructions.');
      return;
    }
    if (
      cleanPatientName.length > 0 &&
      (cleanPatientName.length < VALIDATION_LIMITS.patientNameMin ||
        cleanPatientName.length > VALIDATION_LIMITS.patientNameMax)
    ) {
      setFormError('Patient name must be 2–100 characters, or leave it blank.');
      return;
    }
    if (cleanReason.length < 3 || cleanReason.length > VALIDATION_LIMITS.medicalReasonMax) {
      setFormError('Please share a brief medical reason (3–500 characters).');
      return;
    }
    if (!isValidPhoneNumber(cleanContact)) {
      setFormError('Please provide a valid contact phone number (at least 6 digits).');
      return;
    }
    if (!hasPickedPin || !isWithinPakistan(coords)) {
      setFormError('Please place the hospital pin inside Pakistan using "Update My Location", selecting a clinic, or clicking inside Pakistan on the map.');
      return;
    }

    let scheduledTimestamp: Timestamp | null = null;
    if (urgencyLevel === 'Scheduled') {
      if (!scheduledDate || !scheduledTime) {
        setFormError('Please choose both a scheduled date and time.');
        return;
      }
      const parsed = new Date(`${scheduledDate}T${scheduledTime}`);
      if (Number.isNaN(parsed.getTime())) {
        setFormError('Please enter a valid scheduled date and time.');
        return;
      }
      if (parsed.getTime() < Date.now() - 60_000) {
        setFormError('Scheduled donation date and time must be in the future.');
        return;
      }
      scheduledTimestamp = Timestamp.fromDate(parsed);
    }

    setSubmitting(true);
    try {
      const geohash = geohashForLocation([coords.lat, coords.lng]);
      const alertCode = generateShortCode('LR');
      const cleanArrival = arrivalNote.trim().slice(0, VALIDATION_LIMITS.arrivalNoteMax);
      await addDoc(collection(db, 'blood_requests'), {
        requesterId: profile.uid,
        requesterName: profile.fullName,
        requesterRole: profile.role,
        isVerifiedHospital,
        bloodTypeNeeded,
        unitsRequired,
        unitsRemaining: unitsRequired,
        unitsFulfilled: 0,
        urgencyLevel,
        ...(scheduledTimestamp ? { scheduledFor: scheduledTimestamp } : {}),
        ...(cleanPatientName
          ? { patientName: cleanPatientName.slice(0, VALIDATION_LIMITS.patientNameMax) }
          : {}),
        medicalReason: cleanReason.slice(0, VALIDATION_LIMITS.medicalReasonMax),
        contactNumber: cleanContact.slice(0, 30),
        hospitalName: cleanHospital.slice(0, VALIDATION_LIMITS.hospitalNameMax),
        locationAddress: cleanAddress.slice(0, VALIDATION_LIMITS.locationAddressMax),
        ...(cleanArrival ? { arrivalNote: cleanArrival } : {}),
        alertCode,
        pledgedCount: 0,
        latitude: coords.lat,
        longitude: coords.lng,
        geohash,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      setPatientName('');
      setMedicalReason('');
      setArrivalNote('');
      setFormSuccess(
        `Alert ${alertCode} broadcast! Compatible ${getCompatibleDonorsFor(bloodTypeNeeded).join(', ')} donors nearby can see your request now.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error
          ? `Could not publish alert: ${err.message}`
          : 'Could not publish alert. Please check your profile role and connection.'
      );
      try {
        handleFirestoreError(err, OperationType.CREATE, 'blood_requests');
      } catch {
        // Logged
      }
    } finally {
      setSubmitting(false);
    }
  };

  const queueDeclineForOtherActivePledges = async (
    batch: ReturnType<typeof writeBatch>,
    requestId: string,
    declineReason: string,
    excludeDonorId?: string
  ) => {
    const pledgesSnap = await getDocs(
      query(
        collection(db, 'blood_requests', requestId, 'pledges'),
        where('requesterId', '==', profile.uid),
        limit(100)
      )
    );
    const activeOthers = pledgesSnap.docs.filter((d) => {
      if (excludeDonorId && d.id === excludeDonorId) return false;
      const st = d.data()?.status;
      return st === 'pledged' || st === 'on_the_way';
    });
    if (activeOthers.length === 0) return;

    const lockSnaps = await Promise.all(
      activeOthers.map((d) => getDoc(doc(db, 'donor_active_pledges', d.id)))
    );

    activeOthers.forEach((d, idx) => {
      batch.update(d.ref, {
        status: 'declined',
        declineReason,
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', d.id, 'pledges', requestId), {
        status: 'declined',
        declineReason,
        updatedAt: serverTimestamp(),
      });
      const lockSnap = lockSnaps[idx];
      if (lockSnap.exists() && lockSnap.data()?.requestId === requestId) {
        batch.delete(lockSnap.ref);
      }
    });
  };

  const handleMarkDonationCompleted = async (request: BloodRequest, pledge: BloodPledge) => {
    const key = `${request.id}_${pledge.donorId}`;
    setBusyPledgeId(key);
    setActionError('');
    setActionSuccess('');
    try {
      const reqRef = doc(db, 'blood_requests', request.id);
      const activeLockRef = doc(db, 'donor_active_pledges', pledge.donorId);
      const [reqSnap, activeLockSnap, syncedNowMs] = await Promise.all([
        getDoc(reqRef),
        getDoc(activeLockRef),
        getServerSyncedNowMs(),
      ]);

      const freshReq = reqSnap.exists() ? (reqSnap.data() as BloodRequest) : request;
      if (!reqSnap.exists() || freshReq.status !== 'active' || freshReq.unitsRemaining <= 0) {
        setActionError('This blood request has already been fulfilled or closed.');
        return;
      }

      const batch = writeBatch(db);
      const nextRemaining = Math.max(0, freshReq.unitsRemaining - 1);
      const nextStatus = nextRemaining === 0 ? 'fulfilled' : 'active';
      const currentFulfilled =
        typeof freshReq.unitsFulfilled === 'number'
          ? freshReq.unitsFulfilled
          : Math.max(0, freshReq.unitsRequired - freshReq.unitsRemaining);
      const nextFulfilled = Math.min(freshReq.unitsRequired, currentFulfilled + 1);
      const nextPledgedCount =
        nextRemaining === 0
          ? 0
          : (freshReq.pledgedCount ?? 0) > 0
            ? increment(-1)
            : 0;
      const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
      const cooldownUntil = Timestamp.fromDate(new Date(syncedNowMs + ninetyDaysMs));

      batch.update(reqRef, {
        unitsRemaining: nextRemaining,
        unitsFulfilled: nextFulfilled,
        status: nextStatus,
        pledgedCount: nextPledgedCount,
        updatedAt: serverTimestamp(),
      });

      batch.update(doc(db, 'blood_requests', request.id, 'pledges', pledge.donorId), {
        status: 'completed',
        updatedAt: serverTimestamp(),
      });

      batch.update(doc(db, 'users', pledge.donorId, 'pledges', request.id), {
        status: 'completed',
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'donor_cooldowns', pledge.donorId), {
        donorId: pledge.donorId,
        lastRequestId: request.id,
        requesterId: profile.uid,
        completedAt: serverTimestamp(),
        cooldownUntil,
        updatedAt: serverTimestamp(),
      });

      if (activeLockSnap.exists() && activeLockSnap.data()?.requestId === request.id) {
        batch.delete(activeLockRef);
      }

      if (nextRemaining === 0) {
        await queueDeclineForOtherActivePledges(
          batch,
          request.id,
          'Blood units already fulfilled',
          pledge.donorId
        );
      }

      await batch.commit();
      if (nextRemaining === 0) {
        setActionSuccess(
          'All units fulfilled! The request was terminated from Donor Radar and Request Blood, and moved to Activity.'
        );
      }
    } catch (err) {
      setActionError(
        err instanceof Error
          ? `Could not mark donation completed: ${err.message}`
          : 'Could not mark donation completed. Please try again.'
      );
      try {
        handleFirestoreError(err, OperationType.WRITE, `blood_requests/${request.id}/pledges/${pledge.donorId}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyPledgeId(null);
    }
  };

  const openDeclineDonationModal = (request: BloodRequest, pledge: BloodPledge) => {
    setDeclinePledgeTarget({ request, pledge });
    setDeclineReasonChoice('');
    setCustomDeclineReason('');
  };

  const handleConfirmDeclineDonation = async () => {
    if (!declinePledgeTarget) return;
    const { request, pledge } = declinePledgeTarget;
    const isOther = declineReasonChoice === 'Other';
    const finalReason = (isOther ? customDeclineReason : declineReasonChoice)
      .trim()
      .slice(0, REQUESTER_DECLINE_CUSTOM_MAX);
    if (!finalReason) return;

    const key = `${request.id}_${pledge.donorId}`;
    setSubmittingDecline(true);
    setBusyPledgeId(key);
    setActionError('');
    setActionSuccess('');

    try {
      const reqRef = doc(db, 'blood_requests', request.id);
      const activeLockRef = doc(db, 'donor_active_pledges', pledge.donorId);
      const [reqSnap, activeLockSnap] = await Promise.all([
        getDoc(reqRef),
        getDoc(activeLockRef),
      ]);

      const freshReq = reqSnap.exists() ? (reqSnap.data() as BloodRequest) : request;
      if (!reqSnap.exists() || freshReq.status !== 'active') {
        if (isMountedRef.current) {
          setDeclinePledgeTarget(null);
          setActionError('This blood request has already been closed.');
        }
        return;
      }

      const batch = writeBatch(db);
      const nextPledgedCount = (freshReq.pledgedCount ?? 0) > 0 ? increment(-1) : 0;

      batch.update(reqRef, {
        pledgedCount: nextPledgedCount,
        updatedAt: serverTimestamp(),
      });

      batch.update(doc(db, 'blood_requests', request.id, 'pledges', pledge.donorId), {
        status: 'declined',
        declineReason: finalReason,
        updatedAt: serverTimestamp(),
      });

      batch.update(doc(db, 'users', pledge.donorId, 'pledges', request.id), {
        status: 'declined',
        declineReason: finalReason,
        updatedAt: serverTimestamp(),
      });

      if (activeLockSnap.exists() && activeLockSnap.data()?.requestId === request.id) {
        batch.delete(activeLockRef);
      }

      await batch.commit();
      if (!isMountedRef.current) return;
      setDeclinePledgeTarget(null);
      setActionSuccess(
        `Declined ${pledge.donorName}'s blood donation pledge (Reason: ${finalReason}).`
      );
    } catch (err) {
      if (!isMountedRef.current) return;
      setDeclinePledgeTarget(null);
      setActionError(
        err instanceof Error
          ? `Could not decline donation pledge: ${err.message}`
          : 'Could not decline donation pledge. Please try again.'
      );
      try {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `blood_requests/${request.id}/pledges/${pledge.donorId}`
        );
      } catch {
        // Logged
      }
    } finally {
      if (isMountedRef.current) {
        setSubmittingDecline(false);
        setBusyPledgeId(null);
      }
    }
  };

  const handleCompleteRequest = async (requestId: string) => {
    setBusyRequestId(requestId);
    setActionError('');
    setActionSuccess('');
    try {
      const reqRef = doc(db, 'blood_requests', requestId);
      const reqSnap = await getDoc(reqRef);
      if (!reqSnap.exists()) {
        setCancelTargetId(null);
        return;
      }
      const freshReq = reqSnap.data() as BloodRequest;
      if (freshReq.status !== 'active') {
        setCancelTargetId(null);
        return;
      }
      const actualFulfilled =
        typeof freshReq.unitsFulfilled === 'number'
          ? freshReq.unitsFulfilled
          : Math.max(0, freshReq.unitsRequired - freshReq.unitsRemaining);

      const batch = writeBatch(db);
      batch.update(reqRef, {
        unitsRemaining: 0,
        unitsFulfilled: actualFulfilled,
        status: 'fulfilled',
        pledgedCount: 0,
        updatedAt: serverTimestamp(),
      });
      await queueDeclineForOtherActivePledges(
        batch,
        requestId,
        'Blood units already fulfilled'
      );
      await batch.commit();
      setCancelTargetId(null);
      setActionSuccess(
        'Request marked completed — terminated from Donor Radar and Request Blood, and moved to Activity.'
      );
    } catch (err) {
      setActionError(
        err instanceof Error
          ? `Could not complete alert: ${err.message}`
          : 'Could not mark request completed. Please try again.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_requests/${requestId}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyRequestId(null);
    }
  };

  const handleCancelRequest = async (requestId: string) => {
    setBusyRequestId(requestId);
    setActionError('');
    setActionSuccess('');
    try {
      const reqRef = doc(db, 'blood_requests', requestId);
      const reqSnap = await getDoc(reqRef);
      if (!reqSnap.exists()) {
        setCancelTargetId(null);
        return;
      }
      const freshReq = reqSnap.data() as BloodRequest;
      if (freshReq.status !== 'active') {
        setCancelTargetId(null);
        return;
      }

      const batch = writeBatch(db);
      batch.update(reqRef, {
        status: 'cancelled',
        pledgedCount: 0,
        updatedAt: serverTimestamp(),
      });
      await queueDeclineForOtherActivePledges(
        batch,
        requestId,
        'Alert cancelled by requester'
      );
      await batch.commit();
      setCancelTargetId(null);
      setActionSuccess('Alert cancelled and archived in Activity.');
    } catch (err) {
      setActionError(
        err instanceof Error
          ? `Could not cancel alert: ${err.message}`
          : 'Could not cancel alert. Please try again.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_requests/${requestId}`);
      } catch {
        // Logged
      }
    } finally {
      setBusyRequestId(null);
    }
  };

  const openEditRequestModal = (req: BloodRequest) => {
    setEditTargetReq(req);
    setEditUnitsRequired(req.unitsRequired);
    setEditUrgencyLevel(req.urgencyLevel);
    if (req.scheduledFor) {
      const dt = req.scheduledFor.toDate();
      setEditScheduledDate(
        `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
      );
      setEditScheduledTime(
        `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
      );
    } else {
      const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
      setEditScheduledDate(
        `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`
      );
      setEditScheduledTime('09:00');
    }
    setEditHospitalName(req.hospitalName);
    setEditContactNumber(req.contactNumber);
    setEditLocationAddress(req.locationAddress);
    setEditArrivalNote(req.arrivalNote || '');
    setEditPatientName(req.patientName || '');
    setEditMedicalReason(req.medicalReason);
    setEditError('');
  };

  const handleSaveEditRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!editTargetReq) return;
    setEditError('');
    setActionError('');
    setActionSuccess('');

    const fulfilledUnits = getActualUnitsSupplied(editTargetReq);
    const minAllowedUnits = Math.max(VALIDATION_LIMITS.unitsMin, fulfilledUnits + 1);
    const cleanHospital = editHospitalName.trim();
    const cleanContact = editContactNumber.trim();
    const cleanAddress = editLocationAddress.trim();
    const cleanArrival = editArrivalNote.trim().slice(0, VALIDATION_LIMITS.arrivalNoteMax);
    const cleanPatient = editPatientName.trim();
    const cleanReason = editMedicalReason.trim();

    if (
      editUnitsRequired === null ||
      !Number.isFinite(editUnitsRequired) ||
      editUnitsRequired < minAllowedUnits
    ) {
      setEditError(
        fulfilledUnits > 0
          ? `${fulfilledUnits} unit${fulfilledUnits === 1 ? ' has' : 's have'} already been completed, so total units must be at least ${minAllowedUnits}.`
          : 'Total blood units must be at least 1.'
      );
      return;
    }
    if (editUnitsRequired > VALIDATION_LIMITS.unitsMax) {
      setEditError('Blood units cannot exceed 20 per request.');
      return;
    }
    if (
      cleanHospital.length < VALIDATION_LIMITS.hospitalNameMin ||
      cleanHospital.length > VALIDATION_LIMITS.hospitalNameMax
    ) {
      setEditError('Please provide the hospital or clinic name (2–140 characters).');
      return;
    }
    if (!isValidPhoneNumber(cleanContact)) {
      setEditError('Please provide a valid contact phone number (at least 6 digits).');
      return;
    }
    if (
      cleanAddress.length < VALIDATION_LIMITS.locationAddressMin ||
      cleanAddress.length > VALIDATION_LIMITS.locationAddressMax
    ) {
      setEditError('Please enter a street address or wing/entrance instructions.');
      return;
    }
    if (
      cleanPatient.length > 0 &&
      (cleanPatient.length < VALIDATION_LIMITS.patientNameMin ||
        cleanPatient.length > VALIDATION_LIMITS.patientNameMax)
    ) {
      setEditError('Patient name must be 2–100 characters, or leave it blank.');
      return;
    }
    if (
      cleanReason.length < VALIDATION_LIMITS.medicalReasonMin ||
      cleanReason.length > VALIDATION_LIMITS.medicalReasonMax
    ) {
      setEditError('Please share a brief medical reason (3–500 characters).');
      return;
    }

    let scheduledTimestamp: Timestamp | null = null;
    if (editUrgencyLevel === 'Scheduled') {
      if (!editScheduledDate || !editScheduledTime) {
        setEditError('Please choose both a scheduled date and time.');
        return;
      }
      const parsed = new Date(`${editScheduledDate}T${editScheduledTime}`);
      if (Number.isNaN(parsed.getTime())) {
        setEditError('Please enter a valid scheduled date and time.');
        return;
      }
      const unchangedExistingSchedule = Boolean(
        editTargetReq.scheduledFor &&
          Math.abs(parsed.getTime() - editTargetReq.scheduledFor.toMillis()) < 60_000
      );
      if (!unchangedExistingSchedule && parsed.getTime() < Date.now() - 60_000) {
        setEditError('Scheduled donation date and time must be in the future.');
        return;
      }
      scheduledTimestamp = Timestamp.fromDate(parsed);
    }

    setSavingEdit(true);
    try {
      const reqRef = doc(db, 'blood_requests', editTargetReq.id);
      const reqSnap = await getDoc(reqRef);
      if (!reqSnap.exists()) {
        setEditError('This blood request no longer exists.');
        return;
      }
      const freshReq = reqSnap.data() as BloodRequest;
      if (freshReq.status !== 'active') {
        setEditError('This blood request is no longer active and cannot be edited.');
        return;
      }

      const freshFulfilled = getActualUnitsSupplied(freshReq);
      if (editUnitsRequired < freshFulfilled + 1) {
        setEditError(
          `${freshFulfilled} unit${freshFulfilled === 1 ? ' has' : 's have'} already been completed, so total units must be at least ${freshFulfilled + 1}.`
        );
        return;
      }

      const nextUnitsRemaining = editUnitsRequired - freshFulfilled;
      await updateDoc(reqRef, {
        unitsRequired: editUnitsRequired,
        unitsRemaining: nextUnitsRemaining,
        urgencyLevel: editUrgencyLevel,
        scheduledFor:
          editUrgencyLevel === 'Scheduled' && scheduledTimestamp
            ? scheduledTimestamp
            : deleteField(),
        hospitalName: cleanHospital.slice(0, VALIDATION_LIMITS.hospitalNameMax),
        contactNumber: cleanContact.slice(0, VALIDATION_LIMITS.phoneMax),
        locationAddress: cleanAddress.slice(0, VALIDATION_LIMITS.locationAddressMax),
        patientName: cleanPatient
          ? cleanPatient.slice(0, VALIDATION_LIMITS.patientNameMax)
          : deleteField(),
        arrivalNote: cleanArrival ? cleanArrival : deleteField(),
        medicalReason: cleanReason.slice(0, VALIDATION_LIMITS.medicalReasonMax),
        updatedAt: serverTimestamp(),
      });

      if (!isMountedRef.current) return;
      const code = formatRequestCode(editTargetReq);
      setEditTargetReq(null);
      setActionSuccess(`Updated alert ${code} details cleanly.`);
    } catch (err) {
      if (!isMountedRef.current) return;
      setEditError(
        err instanceof Error
          ? `Could not update alert: ${err.message}`
          : 'Could not update alert. Please verify your details and try again.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_requests/${editTargetReq.id}`);
      } catch {
        // Logged
      }
    } finally {
      if (isMountedRef.current) {
        setSavingEdit(false);
      }
    }
  };

  return (
    <div className="space-y-7">
      {!embeddedInConsole && (
        <div className="pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] transition-colors duration-200">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
                Request Blood
              </h1>
              <p className="text-sm text-[#475569] dark:text-[#94A3B8] mt-1">
                Share what you need so nearby donors and hospitals can help fast.
              </p>
            </div>
            {isVerifiedHospital && (
              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs font-semibold text-[#047857] dark:text-[#34D399]">
                <ShieldCheck className="w-4 h-4" />
                <span>Verified Blood Bank</span>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Form Column */}
        <div className="lg:col-span-7 bh-bezel">
          <form
            onSubmit={handleCreateRequest}
            className="bh-card-shell rounded-[13px] overflow-hidden"
          >
            <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
              <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                Request Details
              </h2>
              <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                Tell us the blood group and hospital so we can notify donors nearby.
              </p>
            </div>

            <div className="p-5 sm:p-6 space-y-5">
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-2">
                  Blood Type Needed
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {BLOOD_TYPES.map((bt) => (
                    <button
                      key={bt}
                      type="button"
                      onClick={() => setBloodTypeNeeded(bt)}
                      className={`min-h-[44px] rounded-lg border text-sm font-bold transition-colors duration-150 font-display ${
                        bloodTypeNeeded === bt
                          ? 'bg-gradient-to-br from-[#EF4444] to-[#DC2626] border-[#B91C1C] text-white shadow-[0_1px_2px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.18)]'
                          : 'border-[#CBD5E1] dark:border-[#2B3340] bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] hover:bg-white dark:hover:bg-[#1B212A] hover:border-[#94A3B8] dark:hover:border-[#343E4E]'
                      }`}
                    >
                      {bt}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1.5 font-mono-tabular">
                  Notifying donors compatible with {bloodTypeNeeded}
                </p>
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="req-units"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Units Required
                  </label>
                  <input
                    id="req-units"
                    type="number"
                    min={0}
                    max={20}
                    value={unitsRequired ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') {
                        setUnitsRequired(null);
                        return;
                      }
                      const parsed = Number(raw);
                      if (!Number.isNaN(parsed)) {
                        setUnitsRequired(Math.max(0, Math.min(20, Math.trunc(parsed))));
                      }
                    }}
                    placeholder="0"
                    className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5">
                    Urgency Level
                  </label>
                  <div className="grid grid-cols-3 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl transition-colors duration-200">
                    {(['Critical', 'Urgent', 'Scheduled'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setUrgencyLevel(lvl)}
                        className={`min-h-[36px] text-xs font-semibold rounded-lg transition-colors duration-150 ${
                          urgencyLevel === lvl
                            ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                            : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {urgencyLevel === 'Scheduled' && (
                <div className="grid sm:grid-cols-2 gap-4 p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] transition-colors duration-150">
                  <div>
                    <label
                      htmlFor="req-sched-date"
                      className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                    >
                      Scheduled Date
                    </label>
                    <input
                      id="req-sched-date"
                      type="date"
                      required
                      min={(() => {
                        const now = new Date();
                        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                      })()}
                      value={scheduledDate}
                      onChange={(e) => setScheduledDate(e.target.value)}
                      className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="req-sched-hour"
                      className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                    >
                      Scheduled Time
                    </label>
                    <div className="flex items-center gap-2">
                      <select
                        id="req-sched-hour"
                        aria-label="Scheduled hour in 24-hour military time"
                        value={schedHour}
                        onChange={(e) => setScheduledTime(`${e.target.value}:${schedMinute}`)}
                        className="bh-input flex-1 min-h-[42px] px-3 py-2 text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                      >
                        {HOURS_24.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                      <span
                        className="text-sm font-bold text-[#64748B] dark:text-[#94A3B8] font-mono-tabular"
                        aria-hidden="true"
                      >
                        :
                      </span>
                      <select
                        id="req-sched-minute"
                        aria-label="Scheduled minute"
                        value={schedMinute}
                        onChange={(e) => setScheduledTime(`${schedHour}:${e.target.value}`)}
                        className="bh-input flex-1 min-h-[42px] px-3 py-2 text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                      >
                        {MINUTES_60.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="req-hospital"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Hospital / Clinic Name
                  </label>
                  <input
                    id="req-hospital"
                    type="text"
                    required
                    minLength={2}
                    maxLength={140}
                    value={hospitalName}
                    onChange={(e) => setHospitalName(e.target.value)}
                    placeholder="PIMS Emergency Blood Bank"
                    className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="req-contact"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Emergency Desk Contact Number
                  </label>
                  <input
                    id="req-contact"
                    type="tel"
                    required
                    value={contactNumber}
                    onChange={(e) => setContactNumber(e.target.value)}
                    placeholder="+92 300-1234567"
                    className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="req-address"
                  className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                >
                  Hospital Street Address
                </label>
                <input
                  id="req-address"
                  type="text"
                  required
                  minLength={2}
                  maxLength={220}
                  value={locationAddress}
                  onChange={(e) => {
                    userTouchedLocationRef.current = true;
                    setLocationAddress(e.target.value);
                  }}
                  placeholder="G-8/3 Sector, Islamabad"
                  className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                />
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="req-arrival"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Check-In Wing / Gate{' '}
                    <span className="font-normal text-[#64748B] dark:text-[#94A3B8]">(optional)</span>
                  </label>
                  <input
                    id="req-arrival"
                    type="text"
                    maxLength={VALIDATION_LIMITS.arrivalNoteMax}
                    value={arrivalNote}
                    onChange={(e) => setArrivalNote(e.target.value)}
                    placeholder="Entrance B, 2nd Floor"
                    className="bh-input w-full min-h-[44px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="req-patient-name"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Patient Name{' '}
                    <span className="font-normal text-[#64748B] dark:text-[#94A3B8]">(optional)</span>
                  </label>
                  <input
                    id="req-patient-name"
                    type="text"
                    maxLength={VALIDATION_LIMITS.patientNameMax}
                    value={patientName}
                    onChange={(e) => setPatientName(e.target.value)}
                    placeholder="Usman Tariq"
                    className="bh-input w-full min-h-[44px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="req-reason"
                  className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                >
                  Medical Reason
                </label>
                <textarea
                  id="req-reason"
                  required
                  rows={3}
                  minLength={3}
                  maxLength={500}
                  value={medicalReason}
                  onChange={(e) => setMedicalReason(e.target.value)}
                  placeholder="Emergency trauma surgery requiring immediate compatible red blood cell units."
                  className="bh-input w-full px-3.5 py-2.5 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                />
              </div>

              {formError && (
                <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                  {formError}
                </div>
              )}
              {formSuccess && (
                <div className="p-3.5 rounded-xl bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#065F46] dark:text-[#6EE7B7]">
                  {formSuccess}
                </div>
              )}
            </div>

            <div className="px-5 sm:px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35]">
              <button
                type="submit"
                disabled={submitting}
                className="bh-btn-primary bh-btn-crimson w-full min-h-[48px] px-5 py-3 text-sm font-semibold rounded-lg disabled:opacity-60"
              >
                {submitting ? 'Posting Blood Request...' : 'Post Blood Request'}
              </button>
            </div>
          </form>
        </div>

        {/* Map Location Picker Column */}
        <div className="lg:col-span-5 lg:sticky lg:top-6 self-start">
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="px-4 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <h3 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    Hospital Location
                  </h3>
                  <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                    Tap a hospital pin on the map or drag the red marker to set the spot.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !showClinics;
                      setShowClinics(next);
                      if (!next) {
                        setSelectedClinic(null);
                      } else if (hasPickedPin) {
                        setClinicSearchCenter({ ...coords });
                      }
                    }}
                    className={`bh-btn-primary min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg border inline-flex items-center gap-1.5 whitespace-nowrap ${
                      showClinics
                        ? 'bg-[#F0FDFA] dark:bg-[#0F2A2A] text-[#0F766E] dark:text-[#2DD4BF] border-[#99F6E4] dark:border-[#1E4D4D]'
                        : 'bh-btn-neutral'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    {showClinics
                      ? `Clinics (${nearbyClinics.length})`
                      : 'Show Clinics'}
                  </button>
                  {isBloodBank &&
                    (profile.hospitalLocationAddress || savedHospitalCoords) && (
                      <button
                        type="button"
                        onClick={() => {
                          userTouchedLocationRef.current = false;
                          applySavedHospitalLocation();
                        }}
                        className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <MapPin className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171]" />
                        <span>Use Saved Location</span>
                      </button>
                    )}
                  <button
                    type="button"
                    disabled={detectingGps}
                    onClick={() => {
                      userTouchedLocationRef.current = true;
                      void handleUseCurrentLocation();
                    }}
                    className={`bh-btn-primary min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg border inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap ${
                      gpsLocationSet && hasPickedPin
                        ? 'bg-[#ECFDF5] dark:bg-[#0F2A24] text-[#047857] dark:text-[#34D399] border-[#A7F3D0] dark:border-[#1E4D40]'
                        : 'bh-btn-neutral'
                    }`}
                  >
                    <Crosshair
                      className={`w-3.5 h-3.5 ${
                        gpsLocationSet && hasPickedPin
                          ? 'text-[#047857] dark:text-[#34D399]'
                          : 'text-[#DC2626] dark:text-[#F87171]'
                      }`}
                    />
                    {detectingGps ? 'Updating Location...' : 'Update My Location'}
                  </button>
                </div>
              </div>

              <div className="p-4 space-y-3">
                {gpsNotice && (
                  <p className="text-xs text-[#334155] dark:text-[#CBD5E1] bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] rounded-lg px-3 py-2">
                    {gpsNotice}
                  </p>
                )}

                <RadarMap
                  mode="picker"
                  center={coords}
                  recenterKey={recenterKey}
                  targetZoom={mapZoom}
                  pickerCoordinates={hasPickedPin ? coords : undefined}
                  nearbyClinics={showClinics ? nearbyClinics : []}
                  selectedClinicId={selectedClinic?.id ?? null}
                  onSelectClinic={handleSelectClinic}
                  onPickLocation={(c) => {
                    if (!isWithinPakistan(c)) {
                      setGpsNotice('Please place the hospital pin inside Pakistan.');
                      return;
                    }
                    userTouchedLocationRef.current = true;
                    gpsAbortRef.current?.abort();
                    setGpsLocationSet(false);
                    setSelectedClinic(null);
                    setCoords(c);
                    setHasPickedPin(true);
                    if (
                      showClinics &&
                      (!lastClinicCenterRef.current ||
                        getCoordsDistanceKm(lastClinicCenterRef.current, c) > 1.5)
                    ) {
                      setClinicSearchCenter(c);
                    }
                    setGpsNotice('Manual hospital pin placed. Tap a + clinic pin or click "Update My Location" anytime.');
                  }}
                  heightClass="h-64 lg:h-[300px]"
                />

                <div className="text-xs text-[#64748B] dark:text-[#94A3B8] px-0.5">
                  <span>Location automatically updates your hospital address</span>
                </div>

                {showClinics && hasPickedPin && (
                  <div className="pt-2.5 border-t border-[#E2E8F0] dark:border-[#232A35] space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                        {loadingClinics
                          ? 'Finding nearby clinics & hospitals...'
                          : nearbyClinics.length > 0
                            ? `Nearby Clinics & Hospitals (${nearbyClinics.length})`
                            : 'No named clinics found within 5 km'}
                      </span>
                      <button
                        type="button"
                        disabled={loadingClinics}
                        onClick={() => setClinicSearchCenter({ ...coords })}
                        className="text-xs font-semibold text-[#0F766E] dark:text-[#2DD4BF] hover:underline disabled:opacity-50 whitespace-nowrap"
                      >
                        Refresh near pin
                      </button>
                    </div>

                    {nearbyClinics.length > 0 && (
                      <div className="max-h-40 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#232A35] border border-[#DCE2EC] dark:border-[#232A35] rounded-xl">
                        {nearbyClinics.map((clinic) => {
                          const isSelected = selectedClinic?.id === clinic.id;
                          return (
                            <button
                              key={clinic.id}
                              type="button"
                              onClick={() => handleSelectClinic(clinic)}
                              className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-3 transition-colors duration-200 ${
                                isSelected
                                  ? 'bg-[#334155] dark:bg-[#1E2530] text-white border-l-2 border-l-[#DC2626]'
                                  : 'bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] hover:bg-white dark:hover:bg-[#1B212A]'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="font-semibold truncate">{clinic.name}</div>
                                <div
                                  className={`text-[11px] truncate ${
                                    isSelected
                                      ? 'text-slate-300 dark:text-[#94A3B8]'
                                      : 'text-[#64748B] dark:text-[#94A3B8]'
                                  }`}
                                >
                                  {clinic.kind}
                                  {clinic.address ? ` · ${clinic.address}` : ''}
                                </div>
                              </div>
                              {clinic.distanceKm !== undefined && (
                                <span
                                  className={`font-mono-tabular shrink-0 text-[11px] font-semibold ${
                                    isSelected
                                      ? 'text-emerald-300 dark:text-[#34D399]'
                                      : 'text-[#475569] dark:text-[#94A3B8]'
                                  }`}
                                >
                                  {formatDistanceKm(clinic.distanceKm)}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Requester's Active Requests */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-[#0F172A] dark:text-[#F8FAFC]">
            Your Active Alerts ({activeRequests.length})
          </h2>
          <button
            type="button"
            onClick={onGoToActivity}
            className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] hover:underline whitespace-nowrap"
          >
            View Completed Requests in Activity
          </button>
        </div>

        {requestsError && (
          <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
            Unable to load your alerts: {requestsError}
          </div>
        )}
        {actionError && (
          <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
            {actionError}
          </div>
        )}
        {actionSuccess && (
          <div className="p-3.5 rounded-xl bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#065F46] dark:text-[#6EE7B7] flex flex-wrap items-center justify-between gap-3">
            <span>{actionSuccess}</span>
            <button
              type="button"
              onClick={onGoToActivity}
              className="font-semibold text-[#047857] dark:text-[#34D399] underline whitespace-nowrap"
            >
              Open Activity
            </button>
          </div>
        )}

        {activeRequests.length === 0 ? (
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] p-8 text-center">
              <p className="text-sm text-[#475569] dark:text-[#94A3B8]">
                No active blood alerts right now. Posted alerts stay live here until marked completed or cancelled, then automatically move to your Activity section.
              </p>
            </div>
          </div>
        ) : (
          <div className="grid gap-4">
            {activeRequests.map((req) => {
              const UrgencyIcon =
                req.urgencyLevel === 'Critical'
                  ? AlertTriangle
                  : req.urgencyLevel === 'Urgent'
                    ? Clock
                    : Calendar;
              const alertCode = formatRequestCode(req);

              return (
                <article
                  key={req.id}
                  className="bh-bezel bh-card-hover lifeline-request-card"
                >
                  <div className="bh-card-shell lifeline-request-card rounded-[13px] overflow-hidden flex items-stretch">
                    {/* Left Vertical Urgency Ribbon */}
                    <div
                      className={`w-7 shrink-0 flex items-center justify-center relative select-none ${
                        req.urgencyLevel === 'Critical'
                          ? 'bg-gradient-to-b from-[#E11D48] via-[#DC2626] to-[#B91C1C] text-white'
                          : req.urgencyLevel === 'Urgent'
                            ? 'bg-gradient-to-b from-[#F59E0B] via-[#D97706] to-[#B45309] text-white'
                            : 'bg-gradient-to-b from-[#475569] via-[#334155] to-[#1E293B] text-white'
                      }`}
                    >
                      <span className="-rotate-90 whitespace-nowrap inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.16em]">
                        <UrgencyIcon className="w-3 h-3 shrink-0" />
                        <span>{req.urgencyLevel}</span>
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 flex flex-col">
                      {/* Top Section: Blood Drop Emblem + Title + HUD Chips */}
                      <div className="px-3.5 sm:px-5 py-4 flex items-center gap-3.5 sm:gap-5">
                        <div className="w-[64px] sm:w-[74px] shrink-0 flex flex-col items-center justify-center">
                          <div className="relative w-12 h-15 sm:w-14 sm:h-[66px] flex items-center justify-center">
                            <svg
                              viewBox="0 0 64 80"
                              className="w-full h-full drop-shadow-[0_3px_6px_rgba(185,28,28,0.28)]"
                              aria-hidden="true"
                            >
                              <defs>
                                <linearGradient
                                  id={`req-blood-drop-${req.id}`}
                                  x1="25%"
                                  y1="10%"
                                  x2="80%"
                                  y2="95%"
                                >
                                  <stop offset="0%" stopColor="#EF4444" />
                                  <stop offset="52%" stopColor="#DC2626" />
                                  <stop offset="100%" stopColor="#991B1B" />
                                </linearGradient>
                              </defs>
                              <path
                                d="M32 4C32 4 8 34.5 8 51.5C8 65.03 18.75 76 32 76C45.25 76 56 65.03 56 51.5C56 34.5 32 4 32 4Z"
                                fill={`url(#req-blood-drop-${req.id})`}
                              />
                              <path
                                d="M20.5 41.5C18.5 45.2 17.5 49.5 18.2 54"
                                stroke="rgba(255,255,255,0.34)"
                                strokeWidth="2.6"
                                strokeLinecap="round"
                                fill="none"
                              />
                            </svg>
                            <span
                              className={`relative z-10 mt-3.5 font-display font-extrabold tracking-tight text-black dark:text-white drop-shadow-none dark:drop-shadow-[0_1px_1px_rgba(0,0,0,0.28)] ${
                                req.bloodTypeNeeded.length >= 3
                                  ? 'text-[14px] sm:text-[15px]'
                                  : 'text-[17px] sm:text-[18px]'
                              }`}
                            >
                              {req.bloodTypeNeeded}
                            </span>
                          </div>
                          <span className="mt-1.5 text-[9px] font-bold uppercase tracking-[0.09em] text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                            Blood Type
                          </span>
                        </div>

                        <div className="min-w-0 flex-1">
                          <h3 className="text-[17px] sm:text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] leading-snug tracking-tight break-words">
                            {req.hospitalName}
                          </h3>
                          <div className="mt-1.5">
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-medium bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1] break-words">
                              {req.medicalReason}
                            </span>
                          </div>

                          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]">
                              <AlertCircle className="w-3 h-3 shrink-0" />
                              <span>Active Alert</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                              <Droplet className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                              <span>
                                {req.unitsRemaining} of {req.unitsRequired} unit{req.unitsRequired === 1 ? '' : 's'} remaining
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                              <Tag className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                              <span>Ref {alertCode}</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                              <Clock className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                              <span>{formatTimeAgo(req.createdAt)}</span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Middle Location & Logistics Section */}
                      <div className="px-3.5 sm:px-5 py-2.5 border-t border-[#E2E8F0] dark:border-[#232A35] space-y-1 text-xs text-[#334155] dark:text-[#CBD5E1]">
                        <p className="inline-flex items-start gap-2">
                          <MapPin className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0 mt-0.5" />
                          <span>{req.locationAddress}</span>
                        </p>
                        {req.urgencyLevel === 'Scheduled' && req.scheduledFor && (
                          <p className="text-xs font-medium text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular">
                            Scheduled for: {formatScheduledDateTime(req.scheduledFor)}
                          </p>
                        )}
                        {req.patientName && (
                          <p className="text-xs font-medium text-[#334155] dark:text-[#CBD5E1]">
                            Patient: <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">{req.patientName}</span>
                          </p>
                        )}
                        {req.arrivalNote && (
                          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
                            Check-in: {req.arrivalNote}
                          </p>
                        )}
                      </div>

                      {/* Recessed Action Footer */}
                      <div className="px-3.5 sm:px-5 py-3 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2.5">
                        <span className="text-[11px] font-medium text-[#64748B] dark:text-[#94A3B8]">
                          Live on Donor Radar · {req.pledgedCount ?? 0} responding
                        </span>
                        <div className="flex flex-wrap items-center gap-2 ml-auto">
                          {cancelTargetId === req.id ? (
                            <>
                              <button
                                type="button"
                                disabled={busyRequestId === req.id}
                                onClick={() => handleCancelRequest(req.id)}
                                className="bh-btn-primary bh-btn-crimson min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                              >
                                {busyRequestId === req.id ? 'Cancelling...' : 'Confirm Cancel'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setCancelTargetId(null)}
                                className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
                              >
                                Keep Active
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={busyRequestId === req.id}
                                onClick={() => openEditRequestModal(req)}
                                className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const outcome = await shareBloodAlert(req);
                                    if (outcome === 'copied') {
                                      setActionSuccess(
                                        `Emergency alert ${formatRequestCode(req)} link copied — share it with compatible donors.`
                                      );
                                    } else if (outcome === 'shared') {
                                      setActionSuccess(`Shared alert ${formatRequestCode(req)}.`);
                                    }
                                  } catch {
                                    setActionError('Unable to copy share link on this browser.');
                                  }
                                }}
                                className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                                <span>Share Alert</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyRequestId === req.id}
                                onClick={() => handleCompleteRequest(req.id)}
                                className="bh-btn-primary min-h-[36px] px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white border border-emerald-800 shadow-[0_1px_2px_rgba(4,120,87,0.22),inset_0_1px_0_rgba(255,255,255,0.14)] text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                {busyRequestId === req.id ? 'Completing...' : 'Completed'}
                              </button>
                              <button
                                type="button"
                                disabled={busyRequestId === req.id}
                                onClick={() => setCancelTargetId(req.id)}
                                className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#64748B] dark:text-[#94A3B8] hover:text-[#DC2626] dark:hover:text-[#F87171] rounded-lg whitespace-nowrap"
                              >
                                Cancel Alert
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <RequestPledgesList
                        request={req}
                        onMarkCompleted={handleMarkDonationCompleted}
                        onDeclineDonation={openDeclineDonationModal}
                        busyPledgeId={busyPledgeId}
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Decline Donor Donation Modal */}
      <AnimatedModal
        item={declinePledgeTarget}
        onClose={() => setDeclinePledgeTarget(null)}
        closeDisabled={submittingDecline}
        ariaLabel="Decline blood donation"
      >
        {(activeTarget) => (
          <div className="bh-bezel max-w-md w-full">
            <div className="bh-card-shell rounded-[13px] max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
              <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
                <p className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] mb-1">
                  Alert {formatRequestCode(activeTarget.request)} · Match ID{' '}
                  {formatMatchCode(
                    activeTarget.pledge.matchCode,
                    activeTarget.pledge.donorId
                  )}
                </p>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  Decline blood donation
                </h2>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed mt-1">
                  Select a reason for declining{' '}
                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                    {activeTarget.pledge.donorName}
                  </strong>&rsquo;s ({activeTarget.pledge.donorBloodType}) donation pledge.
                </p>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-3">
                <div>
                  <label
                    htmlFor="requester-decline-reason-select"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Reason for declining
                  </label>
                  <select
                    id="requester-decline-reason-select"
                    value={declineReasonChoice}
                    onChange={(e) => setDeclineReasonChoice(e.target.value)}
                    className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                  >
                    <option value="" disabled>
                      Select a reason...
                    </option>
                    {REQUESTER_DECLINE_REASONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {reason}
                      </option>
                    ))}
                  </select>
                </div>

                {declineReasonChoice === 'Other' && (
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label
                        htmlFor="requester-decline-custom-reason"
                        className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                      >
                        Write your reason
                      </label>
                      <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                        {customDeclineReason.length} / {REQUESTER_DECLINE_CUSTOM_MAX}
                      </span>
                    </div>
                    <textarea
                      id="requester-decline-custom-reason"
                      rows={3}
                      maxLength={REQUESTER_DECLINE_CUSTOM_MAX}
                      value={customDeclineReason}
                      onChange={(e) =>
                        setCustomDeclineReason(
                          e.target.value.slice(0, REQUESTER_DECLINE_CUSTOM_MAX)
                        )
                      }
                      placeholder="Write your reason (up to 200 characters)..."
                      className="bh-input w-full px-3 py-2.5 text-xs sm:text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444] resize-none"
                    />
                  </div>
                )}
              </div>

              <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={submittingDecline}
                  onClick={() => setDeclinePledgeTarget(null)}
                  className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    submittingDecline ||
                    !declineReasonChoice ||
                    (declineReasonChoice === 'Other' && !customDeclineReason.trim())
                  }
                  onClick={() => void handleConfirmDeclineDonation()}
                  className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:shadow-none disabled:border-transparent disabled:bg-slate-200 dark:disabled:bg-[#232A35] disabled:text-slate-500 whitespace-nowrap"
                >
                  {submittingDecline ? 'Declining...' : 'Confirm Decline'}
                </button>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* Edit Active Blood Request Details Modal */}
      <AnimatedModal
        item={editTargetReq}
        onClose={() => setEditTargetReq(null)}
        closeDisabled={savingEdit}
        ariaLabel="Edit blood request details"
      >
        {(editingReq) => {
          const fulfilledCount = getActualUnitsSupplied(editingReq);
          const minUnits = Math.max(1, fulfilledCount + 1);
          const [editSchedHour = '09', editSchedMinute = '00'] = editScheduledTime.split(':');

          return (
            <div className="bh-bezel max-w-xl w-full">
              <form
                onSubmit={handleSaveEditRequest}
                className="bh-card-shell rounded-[13px] max-h-[92vh] flex flex-col overflow-hidden shadow-2xl"
              >
                <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-3 shrink-0">
                  <div>
                    <p className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] mb-1">
                      Alert {formatRequestCode(editingReq)} · {editingReq.bloodTypeNeeded} needed
                    </p>
                    <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                      Edit alert details
                    </h2>
                  </div>
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => setEditTargetReq(null)}
                    aria-label="Close edit alert modal"
                    className="bh-btn-primary bh-btn-neutral min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg disabled:opacity-50"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-4">
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="edit-req-units"
                        className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                      >
                        Total Units Required (min {minUnits})
                      </label>
                      <input
                        id="edit-req-units"
                        type="number"
                        min={minUnits}
                        max={VALIDATION_LIMITS.unitsMax}
                        required
                        value={editUnitsRequired ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === '') {
                            setEditUnitsRequired(null);
                            return;
                          }
                          const parsed = Number(raw);
                          if (!Number.isNaN(parsed)) {
                            setEditUnitsRequired(
                              Math.max(0, Math.min(VALIDATION_LIMITS.unitsMax, Math.trunc(parsed)))
                            );
                          }
                        }}
                        className="bh-input w-full min-h-[40px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                      />
                      {fulfilledCount > 0 && (
                        <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1 font-mono-tabular">
                          {fulfilledCount} completed ·{' '}
                          {Math.max(0, (editUnitsRequired ?? minUnits) - fulfilledCount)} remaining after save
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5">
                        Urgency Level
                      </label>
                      <div className="grid grid-cols-3 gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                        {(['Critical', 'Urgent', 'Scheduled'] as const).map((lvl) => (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => setEditUrgencyLevel(lvl)}
                            className={`min-h-[34px] text-xs font-semibold rounded-lg transition-colors duration-150 ${
                              editUrgencyLevel === lvl
                                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                            }`}
                          >
                            {lvl}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {editUrgencyLevel === 'Scheduled' && (
                    <div className="grid sm:grid-cols-2 gap-4 p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35]">
                      <div>
                        <label
                          htmlFor="edit-sched-date"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                        >
                          Scheduled Date
                        </label>
                        <input
                          id="edit-sched-date"
                          type="date"
                          required
                          value={editScheduledDate}
                          onChange={(e) => setEditScheduledDate(e.target.value)}
                          className="bh-input w-full min-h-[40px] px-3 py-2 text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="edit-sched-hour"
                          className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                        >
                          Scheduled Time
                        </label>
                        <div className="flex items-center gap-2">
                          <select
                            id="edit-sched-hour"
                            aria-label="Scheduled hour in 24-hour time"
                            value={editSchedHour}
                            onChange={(e) => setEditScheduledTime(`${e.target.value}:${editSchedMinute}`)}
                            className="bh-input flex-1 min-h-[40px] px-3 py-2 text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                          >
                            {HOURS_24.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                          <span className="text-sm font-bold text-[#64748B] dark:text-[#94A3B8]">:</span>
                          <select
                            id="edit-sched-minute"
                            aria-label="Scheduled minute"
                            value={editSchedMinute}
                            onChange={(e) => setEditScheduledTime(`${editSchedHour}:${e.target.value}`)}
                            className="bh-input flex-1 min-h-[40px] px-3 py-2 text-sm bg-white dark:bg-[#11151B] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg font-mono-tabular focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                          >
                            {MINUTES_60.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="edit-req-hospital"
                        className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                      >
                        Hospital / Clinic Name
                      </label>
                      <input
                        id="edit-req-hospital"
                        type="text"
                        required
                        minLength={VALIDATION_LIMITS.hospitalNameMin}
                        maxLength={VALIDATION_LIMITS.hospitalNameMax}
                        value={editHospitalName}
                        onChange={(e) => setEditHospitalName(e.target.value)}
                        className="bh-input w-full min-h-[40px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="edit-req-contact"
                        className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                      >
                        Contact Number
                      </label>
                      <input
                        id="edit-req-contact"
                        type="tel"
                        required
                        value={editContactNumber}
                        onChange={(e) => setEditContactNumber(e.target.value)}
                        className="bh-input w-full min-h-[40px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="edit-req-address"
                      className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                    >
                      Hospital Street Address
                    </label>
                    <input
                      id="edit-req-address"
                      type="text"
                      required
                      minLength={VALIDATION_LIMITS.locationAddressMin}
                      maxLength={VALIDATION_LIMITS.locationAddressMax}
                      value={editLocationAddress}
                      onChange={(e) => setEditLocationAddress(e.target.value)}
                      className="bh-input w-full min-h-[40px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                    />
                  </div>

                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="edit-req-patient"
                        className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                      >
                        Patient Name <span className="font-normal text-[#64748B] dark:text-[#94A3B8]">(optional)</span>
                      </label>
                      <input
                        id="edit-req-patient"
                        type="text"
                        maxLength={VALIDATION_LIMITS.patientNameMax}
                        value={editPatientName}
                        onChange={(e) => setEditPatientName(e.target.value)}
                        className="bh-input w-full min-h-[40px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="edit-req-arrival"
                        className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                      >
                        Check-In Instructions <span className="font-normal text-[#64748B] dark:text-[#94A3B8]">(optional)</span>
                      </label>
                      <input
                        id="edit-req-arrival"
                        type="text"
                        maxLength={VALIDATION_LIMITS.arrivalNoteMax}
                        value={editArrivalNote}
                        onChange={(e) => setEditArrivalNote(e.target.value)}
                        className="bh-input w-full min-h-[40px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="edit-req-reason"
                      className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                    >
                      Medical Reason
                    </label>
                    <textarea
                      id="edit-req-reason"
                      rows={3}
                      required
                      minLength={VALIDATION_LIMITS.medicalReasonMin}
                      maxLength={VALIDATION_LIMITS.medicalReasonMax}
                      value={editMedicalReason}
                      onChange={(e) => setEditMedicalReason(e.target.value)}
                      className="bh-input w-full px-3.5 py-2.5 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                    />
                  </div>

                  {editError && (
                    <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                      {editError}
                    </div>
                  )}
                </div>

                <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-end gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={savingEdit}
                    onClick={() => setEditTargetReq(null)}
                    className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                  >
                    {savingEdit ? 'Saving Changes...' : 'Save Alert Changes'}
                  </button>
                </div>
              </form>
            </div>
          );
        }}
      </AnimatedModal>
    </div>
  );
}
