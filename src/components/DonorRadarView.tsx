import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { distanceBetween } from 'geofire-common';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  Crosshair,
  Droplet,
  ExternalLink,
  HeartHandshake,
  MapPin,
  Navigation,
  Phone,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Tag,
  X,
  XCircle,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type {
  BloodRequest,
  BloodType,
  Coordinates,
  DonorCooldown,
  DonorDeclinedRequest,
  DonorPledgeMirror,
  UrgencyLevel,
  UserProfile,
} from '../types.ts';
import {
  buildDirectionsUrl,
  buildStableClinicKeyLookup,
  formatDistanceKm,
  formatMatchCode,
  formatRequestCode,
  formatScheduledDateTime,
  formatTimeAgo,
  generateShortCode,
  getCompatibilityRank,
  getCompatibleRecipients,
  getCooldownDaysRemaining,
  groupRequestsByClinic,
  isDonorCompatible,
  shareBloodAlert,
  type ClinicRequestGroup,
} from '../utils/bloodCompatibility.ts';
import {
  detectBrowserLocation,
  GeocodingServiceError,
  isWithinPakistan,
  PAKISTAN_CENTER,
  PAKISTAN_DEFAULT_ZOOM,
  reverseGeocodeNominatim,
  searchPlacesNominatim,
  type GeolocationErrorInfo,
  type PlaceSearchResult,
} from '../utils/geolocation.ts';
import { RadarMap } from './RadarMap.tsx';
import { AnimatedModal } from './AnimatedModal.tsx';

interface DonorRadarViewProps {
  profile: UserProfile;
  cooldown: DonorCooldown | null;
  myPledges: Record<string, DonorPledgeMirror>;
  sharedAlertId?: string | null;
  onClearSharedAlert?: () => void;
}

const PRE_PLEDGE_CHECKLIST = [
  'I feel healthy and well today (no fever, cold, or active infection).',
  'I have eaten recently, am hydrated, and meet local age and weight guidelines.',
  'It has been at least 90 days since my last whole-blood donation.',
] as const;

const ETA_OPTIONS = [15, 30, 45] as const;

const DECLINE_REASON_OPTIONS = [
  'Too far from my location',
  'Not available at this time',
  'Not feeling well / temporarily unwell',
  'Recently donated blood',
  'Unable to arrange transportation',
  'Other',
] as const;

const DECLINE_CUSTOM_REASON_MAX = 200;

export function DonorRadarView({
  profile,
  cooldown,
  myPledges,
  sharedAlertId = null,
  onClearSharedAlert,
}: DonorRadarViewProps) {
  const [donorLocation, setDonorLocation] = useState<Coordinates | null>(null);
  const [accuracyMeters, setAccuracyMeters] = useState<number | null>(null);
  const [locationLabel, setLocationLabel] = useState<string | null>(null);
  const [gpsStatus, setGpsStatus] = useState<'detecting' | 'active' | 'manual' | 'unavailable'>('detecting');
  const [gpsErrorMsg, setGpsErrorMsg] = useState<string | null>(null);
  const [recenterKey, setRecenterKey] = useState(0);

  const isMountedRef = useRef(true);
  const gpsAbortRef = useRef<AbortController | null>(null);
  const geocodeAbortRef = useRef<AbortController | null>(null);
  const citySearchAbortRef = useRef<AbortController | null>(null);
  const requestFetchSeqRef = useRef(0);
  const lastGeocodedCoordsRef = useRef<Coordinates | null>(null);
  const handledSharedAlertRef = useRef<string | null>(null);

  const [showLocationEditor, setShowLocationEditor] = useState(false);
  const [pinModeActive, setPinModeActive] = useState(false);
  const [locationQuery, setLocationQuery] = useState('');
  const [searchingLocation, setSearchingLocation] = useState(false);
  const [locationResults, setLocationResults] = useState<PlaceSearchResult[]>([]);
  const [locationDropdownOpen, setLocationDropdownOpen] = useState(false);
  const locationBoxRef = useRef<HTMLDivElement | null>(null);

  const [requests, setRequests] = useState<BloodRequest[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(true);
  const [refreshingRequests, setRefreshingRequests] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState<string | null>(null);
  const [selectedClinicKey, setSelectedClinicKey] = useState<string | null>(null);
  const [openClinicKey, setOpenClinicKey] = useState<string | null>(null);
  const [clinicStatusFilter, setClinicStatusFilter] = useState<'All' | UrgencyLevel>('All');
  const [clinicBloodTypeFilter, setClinicBloodTypeFilter] = useState<'All' | BloodType>('All');
  const mapSectionRef = useRef<HTMLDivElement | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [urgencyFilter, setUrgencyFilter] = useState<'All' | UrgencyLevel>('All');
  const [maxDistanceKm, setMaxDistanceKm] = useState<number>(50);
  const [showAllBloodTypes, setShowAllBloodTypes] = useState(false);

  const [confirmPledgeReq, setConfirmPledgeReq] = useState<BloodRequest | null>(null);
  const [eligibilityChecks, setEligibilityChecks] = useState<boolean[]>(() =>
    PRE_PLEDGE_CHECKLIST.map(() => false)
  );
  const [selectedEtaMinutes, setSelectedEtaMinutes] = useState<number | null>(15);
  const [busyRequestId, setBusyRequestId] = useState<string | null>(null);
  const [declinedMap, setDeclinedMap] = useState<Record<string, DonorDeclinedRequest>>({});
  const [showDeclinedRequests, setShowDeclinedRequests] = useState(false);
  const [declineTargetReq, setDeclineTargetReq] = useState<BloodRequest | null>(null);
  const [declineReasonChoice, setDeclineReasonChoice] = useState('');
  const [customDeclineReason, setCustomDeclineReason] = useState('');
  const [submittingDecline, setSubmittingDecline] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [sharedBannerText, setSharedBannerText] = useState<string | null>(null);

  const cooldownDays = getCooldownDaysRemaining(cooldown?.cooldownUntil);
  const isOnCooldown = cooldownDays > 0;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      gpsAbortRef.current?.abort();
      geocodeAbortRef.current?.abort();
      citySearchAbortRef.current?.abort();
    };
  }, []);

  const maybeReverseGeocode = useCallback(async (coords: Coordinates, force = false) => {
    const prev = lastGeocodedCoordsRef.current;
    const movedKm = prev
      ? distanceBetween([prev.lat, prev.lng], [coords.lat, coords.lng])
      : Infinity;
    if (!force && movedKm < 0.25) return;

    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    lastGeocodedCoordsRef.current = coords;

    const place = await reverseGeocodeNominatim(coords, controller.signal);
    if (place && isMountedRef.current && !controller.signal.aborted) {
      setLocationLabel(place);
    }
  }, []);

  const applyManualPosition = async (coords: Coordinates) => {
    if (!isWithinPakistan(coords)) {
      setGpsErrorMsg('Blood Hub operates in Pakistan only. Please choose a location inside Pakistan.');
      setShowLocationEditor(true);
      return;
    }
    gpsAbortRef.current?.abort();
    setDonorLocation(coords);
    setAccuracyMeters(null);
    setGpsStatus('manual');
    setGpsErrorMsg(null);
    setSelectedRequestId(null);
    setSelectedClinicKey(null);
    setRecenterKey((k) => k + 1);
    await maybeReverseGeocode(coords, true);
  };

  // One-shot local GPS fetch via navigator.geolocation.getCurrentPosition() (never written to Firestore)
  const updateMyLocationFromGps = useCallback(async () => {
    gpsAbortRef.current?.abort();
    const controller = new AbortController();
    gpsAbortRef.current = controller;

    setPinModeActive(false);
    setSelectedRequestId(null);
    setSelectedClinicKey(null);
    setGpsErrorMsg(null);
    setGpsStatus('detecting');

    try {
      const result = await detectBrowserLocation(controller.signal);
      if (!isMountedRef.current || controller.signal.aborted) return;

      if (!isWithinPakistan(result.coords)) {
        setGpsStatus((prev) => (prev === 'manual' ? 'manual' : 'unavailable'));
        setGpsErrorMsg(
          'Your device GPS appears outside Pakistan. Blood Hub operates in Pakistan only — search a Pakistani city or tap inside Pakistan on the map.'
        );
        setShowLocationEditor(true);
        return;
      }

      setDonorLocation(result.coords);
      setAccuracyMeters(result.accuracyMeters);
      setGpsStatus('active');
      setShowLocationEditor(false);
      setRecenterKey((k) => k + 1);
      await maybeReverseGeocode(result.coords, true);
    } catch (err) {
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      const geoErr = err as GeolocationErrorInfo;
      setGpsStatus((prev) => (prev === 'manual' ? 'manual' : 'unavailable'));
      setGpsErrorMsg(
        geoErr?.message ||
          'Unable to detect your GPS location automatically. Search your city or tap the map to set it.'
      );
      setShowLocationEditor(true);
    }
  }, [maybeReverseGeocode]);

  // Detect location once on initial load using getCurrentPosition()
  useEffect(() => {
    void updateMyLocationFromGps();
    return () => {
      gpsAbortRef.current?.abort();
    };
  }, [updateMyLocationFromGps]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (locationBoxRef.current && !locationBoxRef.current.contains(event.target as Node)) {
        setLocationDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => {
    const clean = locationQuery.trim();
    if (!locationDropdownOpen || clean.length < 2) {
      if (clean.length < 2) setLocationResults([]);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearchingLocation(true);
      void searchPlacesNominatim(clean, {
        biasCoords: donorLocation,
        limit: 7,
        signal: controller.signal,
      })
        .then((rows) => {
          if (isMountedRef.current && !controller.signal.aborted) {
            setLocationResults(rows);
          }
        })
        .catch((err) => {
          if (!isMountedRef.current || (err instanceof Error && err.name === 'AbortError')) return;
          setLocationResults([]);
          if (err instanceof GeocodingServiceError && err.isRateLimited) {
            setGpsErrorMsg(err.message);
          }
        })
        .finally(() => {
          if (isMountedRef.current && !controller.signal.aborted) {
            setSearchingLocation(false);
          }
        });
    }, 320);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [locationQuery, locationDropdownOpen, donorLocation]);

  const handleSelectManualLocation = (place: PlaceSearchResult) => {
    gpsAbortRef.current?.abort();
    geocodeAbortRef.current?.abort();
    lastGeocodedCoordsRef.current = place.coords;
    setDonorLocation(place.coords);
    setAccuracyMeters(null);
    setLocationLabel(place.title);
    setLocationQuery(place.title);
    setLocationDropdownOpen(false);
    setGpsStatus('manual');
    setGpsErrorMsg(null);
    setSelectedRequestId(null);
    setRecenterKey((k) => k + 1);
    setShowLocationEditor(false);
    setPinModeActive(false);
  };

  const handleManualCitySearch = async () => {
    if (!locationQuery.trim()) return;
    citySearchAbortRef.current?.abort();
    const controller = new AbortController();
    citySearchAbortRef.current = controller;

    setSearchingLocation(true);
    setGpsErrorMsg(null);
    setLocationDropdownOpen(true);
    try {
      const results = await searchPlacesNominatim(locationQuery, {
        biasCoords: donorLocation,
        limit: 7,
        signal: controller.signal,
      });
      if (!isMountedRef.current || controller.signal.aborted) return;
      setLocationResults(results);
      if (results.length === 0) {
        setGpsErrorMsg('No matching Pakistani city or address found. Try another search or click inside Pakistan on the map.');
      }
    } catch (err) {
      if (!isMountedRef.current || controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      setGpsErrorMsg(
        err instanceof GeocodingServiceError
          ? err.message
          : 'Could not reach address lookup right now. You can click directly on the map to set your position.'
      );
    } finally {
      if (isMountedRef.current && !controller.signal.aborted) {
        setSearchingLocation(false);
      }
    }
  };

  // On-demand single getDocs() query for active blood request markers (no onSnapshot real-time listener)
  const fetchActiveRequests = useCallback(
    async (isManualRefresh = false) => {
      const seq = ++requestFetchSeqRef.current;
      if (isManualRefresh) {
        setRefreshingRequests(true);
      }

      try {
        const reqQuery = query(
          collection(db, 'blood_requests'),
          where('status', '==', 'active'),
          limit(150)
        );
        const declinesQuery = query(
          collection(db, 'users', profile.uid, 'declines'),
          where('donorId', '==', profile.uid),
          limit(200)
        );
        const [reqSnap, declinesSnap] = await Promise.all([
          getDocs(reqQuery),
          getDocs(declinesQuery),
        ]);
        if (!isMountedRef.current || seq !== requestFetchSeqRef.current) return;

        const items: BloodRequest[] = reqSnap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<BloodRequest, 'id'>),
        }));
        const nextDeclines: Record<string, DonorDeclinedRequest> = {};
        declinesSnap.docs.forEach((d) => {
          nextDeclines[d.id] = {
            id: d.id,
            ...(d.data() as Omit<DonorDeclinedRequest, 'id'>),
          };
        });
        setRequests(items);
        setDeclinedMap(nextDeclines);
        setSnapshotError(null);
      } catch (error) {
        if (!isMountedRef.current || seq !== requestFetchSeqRef.current) return;
        setSnapshotError(
          error instanceof Error ? error.message : 'Unable to load blood requests.'
        );
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_requests');
        } catch {
          // Structured error logged by handleFirestoreError; surfaced via snapshotError banner
        }
      } finally {
        if (isMountedRef.current && seq === requestFetchSeqRef.current) {
          setLoadingRequests(false);
          setRefreshingRequests(false);
        }
      }
    },
    [profile.uid]
  );

  useEffect(() => {
    void fetchActiveRequests(false);
  }, [fetchActiveRequests]);

  const activeOpenRequests = useMemo(
    () =>
      requests.filter(
        (req) =>
          req.unitsRemaining > 0 &&
          isWithinPakistan({ lat: req.latitude, lng: req.longitude })
      ),
    [requests]
  );

  const activePledge = useMemo(() => {
    const candidates = Object.values(myPledges)
      .filter((p) => p.status === 'pledged' || p.status === 'on_the_way')
      .sort((a, b) => (b.updatedAt?.toMillis() || 0) - (a.updatedAt?.toMillis() || 0));
    if (loadingRequests) return candidates[0] ?? null;
    return candidates.find((p) => activeOpenRequests.some((r) => r.id === p.requestId)) ?? null;
  }, [myPledges, loadingRequests, activeOpenRequests]);

  const activePledgedRequest = useMemo(
    () => (activePledge ? activeOpenRequests.find((r) => r.id === activePledge.requestId) ?? null : null),
    [activePledge, activeOpenRequests]
  );

  const declinedOpenCount = useMemo(
    () => activeOpenRequests.filter((req) => Boolean(declinedMap[req.id])).length,
    [activeOpenRequests, declinedMap]
  );

  const compatibleCount = useMemo(
    () =>
      activeOpenRequests.filter(
        (req) => !declinedMap[req.id] && isDonorCompatible(profile.bloodType, req.bloodTypeNeeded)
      ).length,
    [activeOpenRequests, declinedMap, profile.bloodType]
  );

  const otherBloodTypes = useMemo(() => {
    const set = new Set<string>();
    activeOpenRequests.forEach((req) => {
      if (!declinedMap[req.id] && !isDonorCompatible(profile.bloodType, req.bloodTypeNeeded)) {
        set.add(req.bloodTypeNeeded);
      }
    });
    return Array.from(set);
  }, [activeOpenRequests, declinedMap, profile.bloodType]);

  const getResponseRank = useCallback(
    (req: BloodRequest) => {
      const pledge = myPledges[req.id];
      if (pledge?.status === 'on_the_way' || pledge?.status === 'pledged') return 1;
      if (pledge?.status === 'declined' || declinedMap[req.id]) return 2;
      return 0;
    },
    [myPledges, declinedMap]
  );

  const baseFilteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeOpenRequests
      .filter((req) => (showDeclinedRequests ? true : !declinedMap[req.id]))
      .filter((req) => (urgencyFilter === 'All' ? true : req.urgencyLevel === urgencyFilter))
      .filter((req) => {
        if (!q) return true;
        const pledge = myPledges[req.id];
        const alertCode = formatRequestCode(req).toLowerCase();
        const matchCode = pledge ? formatMatchCode(pledge.matchCode, profile.uid).toLowerCase() : '';
        return (
          req.hospitalName.toLowerCase().includes(q) ||
          req.locationAddress.toLowerCase().includes(q) ||
          req.bloodTypeNeeded.toLowerCase().includes(q) ||
          req.urgencyLevel.toLowerCase().includes(q) ||
          (req.patientName?.toLowerCase().includes(q) ?? false) ||
          req.medicalReason.toLowerCase().includes(q) ||
          (req.arrivalNote?.toLowerCase().includes(q) ?? false) ||
          alertCode.includes(q) ||
          matchCode.includes(q)
        );
      })
      .map((req) => {
        const km = donorLocation
          ? distanceBetween([donorLocation.lat, donorLocation.lng], [req.latitude, req.longitude])
          : null;
        return { ...req, distanceKm: km };
      })
      .filter((req) => (maxDistanceKm > 0 && req.distanceKm !== null ? req.distanceKm <= maxDistanceKm : true))
      .sort((a, b) => {
        if (a.distanceKm !== null && b.distanceKm !== null) {
          return a.distanceKm - b.distanceKm;
        }
        return (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0);
      });
  }, [
    activeOpenRequests,
    showDeclinedRequests,
    declinedMap,
    profile.uid,
    urgencyFilter,
    searchQuery,
    myPledges,
    donorLocation,
    maxDistanceKm,
  ]);

  const processedRequests = useMemo(() => {
    return baseFilteredRequests.filter((req) =>
      showAllBloodTypes ? true : isDonorCompatible(profile.bloodType, req.bloodTypeNeeded)
    );
  }, [baseFilteredRequests, showAllBloodTypes, profile.bloodType]);

  const stableClinicKeyMap = useMemo(
    () => buildStableClinicKeyLookup(activeOpenRequests),
    [activeOpenRequests]
  );

  const clinicGroups = useMemo(
    () =>
      groupRequestsByClinic(
        processedRequests,
        profile.bloodType,
        getResponseRank,
        stableClinicKeyMap
      ),
    [processedRequests, profile.bloodType, getResponseRank, stableClinicKeyMap]
  );

  const allClinicGroupsIgnoringCompat = useMemo(
    () =>
      groupRequestsByClinic(
        baseFilteredRequests,
        profile.bloodType,
        getResponseRank,
        stableClinicKeyMap
      ),
    [baseFilteredRequests, profile.bloodType, getResponseRank, stableClinicKeyMap]
  );

  const openClinicModalData = useMemo(() => {
    if (!openClinicKey) return null;
    const visibleGroup = clinicGroups.find((g) => g.clinicKey === openClinicKey) || null;
    const allTypesGroup =
      allClinicGroupsIgnoringCompat.find((g) => g.clinicKey === openClinicKey) || null;
    if (!visibleGroup && !allTypesGroup) return null;
    return {
      clinicKey: openClinicKey,
      visibleGroup,
      allTypesGroup: allTypesGroup || (visibleGroup as ClinicRequestGroup<BloodRequest & { distanceKm: number | null }>),
    };
  }, [openClinicKey, clinicGroups, allClinicGroupsIgnoringCompat]);

  const focusClinicOnMap = useCallback(
    (clinicKey: string, requestId: string | null = null, scrollMapIntoView = true) => {
      setOpenClinicKey(null);
      setSelectedRequestId(requestId);
      setSelectedClinicKey(clinicKey);
      setRecenterKey((k) => k + 1);
      if (scrollMapIntoView && typeof window !== 'undefined' && mapSectionRef.current) {
        const rect = mapSectionRef.current.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          window.requestAnimationFrame(() => {
            mapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
        }
      }
    },
    []
  );

  const openClinicRequestsModal = useCallback((clinicKey: string, scrollMapIntoView = false) => {
    setSelectedRequestId(null);
    setSelectedClinicKey(clinicKey);
    setClinicStatusFilter('All');
    setClinicBloodTypeFilter('All');
    setOpenClinicKey(clinicKey);
    setRecenterKey((k) => k + 1);
    if (scrollMapIntoView && typeof window !== 'undefined' && mapSectionRef.current) {
      const rect = mapSectionRef.current.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        window.requestAnimationFrame(() => {
          mapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      }
    }
  }, []);

  useEffect(() => {
    if (!openClinicKey) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmPledgeReq) {
        if (busyRequestId !== confirmPledgeReq.id) {
          setConfirmPledgeReq(null);
        }
        return;
      }
      if (declineTargetReq) {
        if (!submittingDecline) {
          setDeclineTargetReq(null);
        }
        return;
      }
      setOpenClinicKey(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [openClinicKey, confirmPledgeReq, busyRequestId, declineTargetReq, submittingDecline]);

  const mapCenter: Coordinates = useMemo(() => {
    if (selectedClinicKey) {
      const clinicMatch = clinicGroups.find((g) => g.clinicKey === selectedClinicKey);
      if (clinicMatch) return { lat: clinicMatch.latitude, lng: clinicMatch.longitude };
    }
    if (selectedRequestId) {
      const match = processedRequests.find((r) => r.id === selectedRequestId);
      if (match) return { lat: match.latitude, lng: match.longitude };
    }
    if (donorLocation) return donorLocation;
    if (processedRequests.length > 0) {
      return { lat: processedRequests[0].latitude, lng: processedRequests[0].longitude };
    }
    return PAKISTAN_CENTER;
  }, [selectedClinicKey, clinicGroups, selectedRequestId, processedRequests, donorLocation]);

  const mapZoom =
    selectedRequestId || selectedClinicKey
      ? 15
      : donorLocation
        ? 13
        : processedRequests.length > 0
          ? 11
          : PAKISTAN_DEFAULT_ZOOM;

  // Auto-focus shared alert from deep link (?alert=...)
  useEffect(() => {
    if (!sharedAlertId || loadingRequests || handledSharedAlertRef.current === sharedAlertId) {
      return;
    }
    handledSharedAlertRef.current = sharedAlertId;

    const target = activeOpenRequests.find((req) => req.id === sharedAlertId);
    if (target) {
      if (declinedMap[target.id]) {
        setShowDeclinedRequests(true);
      }
      if (!isDonorCompatible(profile.bloodType, target.bloodTypeNeeded)) {
        setShowAllBloodTypes(true);
      }
      setUrgencyFilter('All');
      setMaxDistanceKm(0);
      setSelectedRequestId(target.id);

      const allGroupsNow = groupRequestsByClinic(
        activeOpenRequests.map((r) => ({ ...r, distanceKm: null })),
        profile.bloodType,
        undefined,
        stableClinicKeyMap
      );
      const targetGroup = allGroupsNow.find((g) => g.requests.some((r) => r.id === target.id));
      if (targetGroup) {
        setSelectedRequestId(null);
        setSelectedClinicKey(targetGroup.clinicKey);
        setClinicStatusFilter('All');
        setClinicBloodTypeFilter('All');
        setOpenClinicKey(targetGroup.clinicKey);
      }

      setRecenterKey((k) => k + 1);
      setSharedBannerText(
        `Opened shared alert ${formatRequestCode(target)} (${target.bloodTypeNeeded}) at ${target.hospitalName}.`
      );
    } else {
      setSharedBannerText('The shared blood alert link you opened has already been fulfilled or closed.');
    }
    onClearSharedAlert?.();
  }, [
    sharedAlertId,
    loadingRequests,
    activeOpenRequests,
    declinedMap,
    profile.bloodType,
    stableClinicKeyMap,
    onClearSharedAlert,
  ]);

  const openPledgeModal = (req: BloodRequest) => {
    if (activePledge && activePledge.requestId !== req.id) {
      setFeedbackBanner({
        type: 'error',
        text: `You already have an active pledge at ${activePledge.hospitalName}. Complete or withdraw it first before pledging to another alert.`,
      });
      return;
    }
    setEligibilityChecks(PRE_PLEDGE_CHECKLIST.map(() => false));
    setSelectedEtaMinutes(15);
    setConfirmPledgeReq(req);
  };

  const openDeclineModal = (req: BloodRequest) => {
    setDeclineTargetReq(req);
    setDeclineReasonChoice('');
    setCustomDeclineReason('');
  };

  const handleConfirmDecline = async () => {
    if (!declineTargetReq) return;
    const isOther = declineReasonChoice === 'Other';
    const finalReason = (isOther ? customDeclineReason : declineReasonChoice)
      .trim()
      .slice(0, DECLINE_CUSTOM_REASON_MAX);
    if (!finalReason) return;

    const req = declineTargetReq;
    const declineRef = doc(db, 'users', profile.uid, 'declines', req.id);
    const alreadyExists = Boolean(declinedMap[req.id]);
    setSubmittingDecline(true);
    setFeedbackBanner(null);

    try {
      if (alreadyExists) {
        await updateDoc(declineRef, {
          reason: finalReason,
          isCustomReason: isOther,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(declineRef, {
          requestId: req.id,
          donorId: profile.uid,
          hospitalName: req.hospitalName.slice(0, 140),
          bloodTypeNeeded: req.bloodTypeNeeded,
          reason: finalReason,
          isCustomReason: isOther,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      if (!isMountedRef.current) return;
      const nowTs = Timestamp.now();
      setDeclinedMap((prev) => ({
        ...prev,
        [req.id]: {
          id: req.id,
          requestId: req.id,
          donorId: profile.uid,
          hospitalName: req.hospitalName.slice(0, 140),
          bloodTypeNeeded: req.bloodTypeNeeded,
          reason: finalReason,
          isCustomReason: isOther,
          createdAt: prev[req.id]?.createdAt ?? nowTs,
          updatedAt: nowTs,
        },
      }));
      if (selectedRequestId === req.id) {
        setSelectedRequestId(null);
      }
      setDeclineTargetReq(null);
      setFeedbackBanner({
        type: 'success',
        text: `Declined alert ${formatRequestCode(req)} (${req.hospitalName}).`,
      });
    } catch (err) {
      if (!isMountedRef.current) return;
      setDeclineTargetReq(null);
      setFeedbackBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not save your decline reason. Please try again.',
      });
      try {
        handleFirestoreError(
          err,
          alreadyExists ? OperationType.UPDATE : OperationType.CREATE,
          `users/${profile.uid}/declines/${req.id}`
        );
      } catch {
        // Logged
      }
    } finally {
      if (isMountedRef.current) {
        setSubmittingDecline(false);
      }
    }
  };

  const handleRestoreDeclined = async (req: BloodRequest) => {
    setBusyRequestId(req.id);
    setFeedbackBanner(null);
    try {
      await deleteDoc(doc(db, 'users', profile.uid, 'declines', req.id));
      if (!isMountedRef.current) return;
      setDeclinedMap((prev) => {
        const next = { ...prev };
        delete next[req.id];
        return next;
      });
      setFeedbackBanner({
        type: 'success',
        text: `Restored alert ${formatRequestCode(req)} (${req.hospitalName}) to Donor Radar.`,
      });
    } catch (err) {
      if (!isMountedRef.current) return;
      setFeedbackBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not restore alert.',
      });
      try {
        handleFirestoreError(err, OperationType.DELETE, `users/${profile.uid}/declines/${req.id}`);
      } catch {
        // Logged
      }
    } finally {
      if (isMountedRef.current) {
        setBusyRequestId(null);
      }
    }
  };

  const handleConfirmPledge = async () => {
    if (!confirmPledgeReq || !eligibilityChecks.every(Boolean)) return;
    const req = confirmPledgeReq;
    if (activePledge && activePledge.requestId !== req.id) {
      setConfirmPledgeReq(null);
      setFeedbackBanner({
        type: 'error',
        text: `You already have an active pledge at ${activePledge.hospitalName}. Complete or withdraw it first before pledging to another alert.`,
      });
      return;
    }
    setBusyRequestId(req.id);
    setFeedbackBanner(null);

    try {
      const reqRef = doc(db, 'blood_requests', req.id);
      const reqSnap = await getDoc(reqRef);
      const freshReq = reqSnap.exists() ? (reqSnap.data() as BloodRequest) : null;
      if (!freshReq || freshReq.status !== 'active' || freshReq.unitsRemaining <= 0) {
        if (!isMountedRef.current) return;
        setConfirmPledgeReq(null);
        setFeedbackBanner({
          type: 'error',
          text: `The alert at ${req.hospitalName} was just fulfilled or closed.`,
        });
        void fetchActiveRequests(false);
        return;
      }

      const batch = writeBatch(db);
      const pledgeRef = doc(db, 'blood_requests', req.id, 'pledges', profile.uid);
      const mirrorRef = doc(db, 'users', profile.uid, 'pledges', req.id);
      const activeLockRef = doc(db, 'donor_active_pledges', profile.uid);

      const existingMirror = myPledges[req.id];
      const matchCode = existingMirror?.matchCode || generateShortCode('M');
      const alertCode = formatRequestCode(req);
      const initialStatus = selectedEtaMinutes ? 'on_the_way' : 'pledged';

      if (existingMirror && existingMirror.status === 'cancelled') {
        batch.update(pledgeRef, {
          donorName: profile.fullName,
          donorPhone: profile.phoneNumber,
          donorBloodType: profile.bloodType,
          matchCode,
          preScreenConfirmed: true,
          status: initialStatus,
          ...(selectedEtaMinutes
            ? { etaMinutes: selectedEtaMinutes, arrivingAt: serverTimestamp() }
            : { etaMinutes: deleteField(), arrivingAt: deleteField() }),
          updatedAt: serverTimestamp(),
        });
        batch.update(mirrorRef, {
          status: initialStatus,
          matchCode,
          alertCode,
          ...(selectedEtaMinutes
            ? { etaMinutes: selectedEtaMinutes }
            : { etaMinutes: deleteField() }),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(pledgeRef, {
          requestId: req.id,
          requesterId: req.requesterId,
          donorId: profile.uid,
          donorName: profile.fullName,
          donorPhone: profile.phoneNumber,
          donorBloodType: profile.bloodType,
          matchCode,
          preScreenConfirmed: true,
          status: initialStatus,
          ...(selectedEtaMinutes
            ? { etaMinutes: selectedEtaMinutes, arrivingAt: serverTimestamp() }
            : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(mirrorRef, {
          requestId: req.id,
          donorId: profile.uid,
          hospitalName: req.hospitalName,
          bloodTypeNeeded: req.bloodTypeNeeded,
          matchCode,
          alertCode,
          status: initialStatus,
          ...(selectedEtaMinutes ? { etaMinutes: selectedEtaMinutes } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      batch.update(reqRef, {
        pledgedCount: increment(1),
        updatedAt: serverTimestamp(),
      });

      batch.set(activeLockRef, {
        donorId: profile.uid,
        requestId: req.id,
        updatedAt: serverTimestamp(),
      });

      await batch.commit();
      if (!isMountedRef.current) return;
      setConfirmPledgeReq(null);
      setFeedbackBanner({
        type: 'success',
        text: `Pledge confirmed! Share Match ID ${matchCode} when you arrive at ${req.hospitalName}.`,
      });
      void fetchActiveRequests(false);
    } catch (err) {
      if (!isMountedRef.current) return;
      setConfirmPledgeReq(null);
      setFeedbackBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not submit your pledge. Please try again.',
      });
      try {
        handleFirestoreError(err, OperationType.WRITE, `blood_requests/${req.id}/pledges/${profile.uid}`);
      } catch {
        // Logged
      }
    } finally {
      if (isMountedRef.current) {
        setBusyRequestId(null);
      }
    }
  };

  const handleUpdateEta = async (req: BloodRequest, etaMinutes: number) => {
    setBusyRequestId(req.id);
    setFeedbackBanner(null);
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'blood_requests', req.id, 'pledges', profile.uid), {
        status: 'on_the_way',
        etaMinutes,
        arrivingAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', profile.uid, 'pledges', req.id), {
        status: 'on_the_way',
        etaMinutes,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      if (!isMountedRef.current) return;
      setFeedbackBanner({
        type: 'success',
        text: `Updated ${req.hospitalName} — marked on the way with ~${etaMinutes} min ETA.`,
      });
      void fetchActiveRequests(false);
    } catch (err) {
      if (!isMountedRef.current) return;
      setFeedbackBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not update your ETA.',
      });
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_requests/${req.id}/pledges/${profile.uid}`);
      } catch {
        // Logged
      }
    } finally {
      if (isMountedRef.current) {
        setBusyRequestId(null);
      }
    }
  };

  const handleWithdrawPledge = async (req: BloodRequest) => {
    setBusyRequestId(req.id);
    setFeedbackBanner(null);
    try {
      const reqRef = doc(db, 'blood_requests', req.id);
      const pledgeRef = doc(db, 'blood_requests', req.id, 'pledges', profile.uid);
      const activeLockRef = doc(db, 'donor_active_pledges', profile.uid);
      const [reqSnap, pledgeSnap, activeLockSnap] = await Promise.all([
        getDoc(reqRef),
        getDoc(pledgeRef),
        getDoc(activeLockRef),
      ]);

      const freshReq = reqSnap.exists() ? (reqSnap.data() as BloodRequest) : null;
      const freshPledgeStatus = pledgeSnap.exists() ? pledgeSnap.data()?.status : null;

      if (
        !freshReq ||
        freshReq.status !== 'active' ||
        (freshPledgeStatus !== 'pledged' && freshPledgeStatus !== 'on_the_way')
      ) {
        if (activeLockSnap.exists() && activeLockSnap.data()?.requestId === req.id) {
          await deleteDoc(activeLockRef).catch(() => {});
        }
        if (!isMountedRef.current) return;
        setFeedbackBanner({
          type: 'success',
          text: `The alert at ${req.hospitalName} was already updated or closed.`,
        });
        void fetchActiveRequests(false);
        return;
      }

      const batch = writeBatch(db);
      batch.update(pledgeRef, {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', profile.uid, 'pledges', req.id), {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
      const serverPledgedCount = freshReq.pledgedCount ?? 0;
      batch.update(reqRef, {
        pledgedCount: serverPledgedCount > 0 ? increment(-1) : 0,
        updatedAt: serverTimestamp(),
      });
      if (activeLockSnap.exists() && activeLockSnap.data()?.requestId === req.id) {
        batch.delete(activeLockRef);
      }
      await batch.commit();
      if (!isMountedRef.current) return;
      setFeedbackBanner({
        type: 'success',
        text: `Your pledge to ${req.hospitalName} was withdrawn.`,
      });
      void fetchActiveRequests(false);
    } catch (err) {
      if (!isMountedRef.current) return;
      setFeedbackBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not withdraw pledge. Please try again.',
      });
      try {
        handleFirestoreError(err, OperationType.UPDATE, `blood_requests/${req.id}/pledges/${profile.uid}`);
      } catch {
        // Logged
      }
    } finally {
      if (isMountedRef.current) {
        setBusyRequestId(null);
      }
    }
  };

  const handleShareRequest = async (req: BloodRequest) => {
    try {
      const outcome = await shareBloodAlert(req);
      if (outcome === 'copied') {
        setFeedbackBanner({
          type: 'success',
          text: `Emergency alert ${formatRequestCode(req)} copied — share it with compatible friends or family.`,
        });
      } else if (outcome === 'shared') {
        setFeedbackBanner({
          type: 'success',
          text: `Shared alert ${formatRequestCode(req)}.`,
        });
      }
    } catch {
      setFeedbackBanner({
        type: 'error',
        text: 'Could not copy alert link on this browser.',
      });
    }
  };

  const compatibleTypes = getCompatibleRecipients(profile.bloodType);
  const eligibleDateLabel =
    isOnCooldown && cooldown
      ? cooldown.cooldownUntil.toDate().toLocaleDateString(undefined, {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })
      : null;

  return (
    <div className="space-y-4 overflow-x-hidden xl:space-y-0 xl:flex xl:flex-col xl:gap-4 xl:h-[calc(100vh-2rem)] xl:overflow-hidden">
      {/* Clear, Human-Friendly Header & Location Bar */}
      <div className="xl:shrink-0 flex flex-col lg:flex-row lg:items-end justify-between gap-3.5 pb-4 border-b border-slate-200 dark:border-[#232A35] transition-colors duration-250">
        <div className="min-w-0">
          <p
            className={`text-xs sm:text-sm font-medium mb-1 inline-flex items-center gap-2 ${
              isOnCooldown
                ? 'text-amber-700 dark:text-amber-300'
                : activePledge
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full shrink-0 ${
                isOnCooldown
                  ? 'bg-amber-600 dark:bg-amber-400'
                  : activePledge
                    ? 'bg-red-600 dark:bg-red-400'
                    : 'bg-emerald-600 dark:bg-emerald-400'
              }`}
            />
            <span>
              {isOnCooldown
                ? `90-day recovery active · ${cooldownDays} day${cooldownDays === 1 ? '' : 's'} remaining`
                : activePledge
                  ? `1 active pledge at ${activePledge.hospitalName} · Withdraw first to switch alerts`
                  : "You're eligible to save a life today"}
            </span>
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-[#F8FAFC] tracking-tight">
            Donor Radar
          </h1>
          <p className="text-xs sm:text-[13px] text-slate-600 dark:text-[#94A3B8] mt-1">
            Blood Type:{' '}
            <strong className="font-semibold text-slate-900 dark:text-[#F8FAFC]">
              {profile.bloodType}
            </strong>
            <span aria-hidden="true" className="mx-2 text-slate-400 dark:text-[#475569]">
              ·
            </span>
            <span>Can donate to: {compatibleTypes.join(', ')}</span>
          </p>
        </div>

        <div className="flex flex-col items-start lg:items-end gap-2 shrink-0">
          <div className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-[#94A3B8] max-w-full">
            <MapPin className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF] shrink-0" aria-hidden="true" />
            {gpsStatus === 'detecting' && <span>Detecting your GPS location...</span>}
            {(gpsStatus === 'active' || gpsStatus === 'manual') && donorLocation && (
              <span className="truncate">
                Near{' '}
                <strong className="font-semibold text-slate-900 dark:text-[#F8FAFC]">
                  {locationLabel || `${donorLocation.lat.toFixed(4)}, ${donorLocation.lng.toFixed(4)}`}
                </strong>
                {gpsStatus === 'active' && accuracyMeters !== null ? (
                  <span className="text-[11px] text-slate-500 dark:text-[#64748B] ml-1 font-mono-tabular">
                    (±{accuracyMeters}m)
                  </span>
                ) : null}
              </span>
            )}
            {gpsStatus === 'unavailable' && <span>Location not set</span>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={gpsStatus === 'detecting'}
              onClick={() => void updateMyLocationFromGps()}
              className="bh-btn-primary min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors duration-200 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60 bg-[#ECFDF5] dark:bg-[#0F2A24] text-[#047857] dark:text-[#34D399] border-[#A7F3D0] dark:border-[#1E4D40] hover:bg-[#D1FAE5] dark:hover:bg-[#14352E]"
            >
              <Crosshair className="w-3.5 h-3.5 shrink-0" />
              {gpsStatus === 'detecting' ? 'Detecting GPS...' : 'Use Live GPS'}
            </button>

            <button
              type="button"
              onClick={() => {
                setShowLocationEditor((prev) => !prev);
                if (showLocationEditor) setPinModeActive(false);
              }}
              className={`bh-btn-primary min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap ${
                showLocationEditor ? 'bh-btn-tactical' : 'bh-btn-neutral'
              }`}
            >
              {showLocationEditor ? 'Done Adjusting' : 'Change Area'}
            </button>
          </div>
        </div>
      </div>

      {/* Location Correction Bar (shown if GPS fails, is skewed by ISP/VPN, or user clicks Set My Location) */}
      {(showLocationEditor || gpsErrorMsg) && (
        <div className="xl:shrink-0 bh-card-shell rounded-2xl p-4 space-y-3">
          {gpsErrorMsg && (
            <p className="text-xs text-[#DC2626] dark:text-[#F87171] leading-relaxed">{gpsErrorMsg}</p>
          )}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div ref={locationBoxRef} className="relative flex-1">
              <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={locationQuery}
                autoComplete="off"
                onFocus={() => {
                  if (locationQuery.trim().length >= 2) {
                    setLocationDropdownOpen(true);
                  }
                }}
                onChange={(e) => {
                  setLocationQuery(e.target.value);
                  setLocationDropdownOpen(e.target.value.trim().length >= 2);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleManualCitySearch();
                  } else if (e.key === 'Escape') {
                    setLocationDropdownOpen(false);
                  }
                }}
                placeholder="Enter your Pakistani city, hospital, or street address..."
                className="bh-input w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
              />
              {locationDropdownOpen && (searchingLocation || locationResults.length > 0) && (
                <div
                  role="listbox"
                  aria-label="Matching area locations"
                  className="bh-card-shell absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl shadow-lg dark:shadow-black/50 max-h-60 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#232A35]"
                >
                  {searchingLocation && locationResults.length === 0 ? (
                    <div className="px-3.5 py-2.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                      Searching locations...
                    </div>
                  ) : (
                    locationResults.map((place) => (
                      <button
                        key={place.id}
                        type="button"
                        onClick={() => handleSelectManualLocation(place)}
                        className="w-full text-left px-3.5 py-2.5 hover:bg-[#F8FAFC] dark:hover:bg-[#1B212A] transition-colors flex items-start justify-between gap-2.5"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                            {place.title}
                          </div>
                          <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] truncate mt-0.5">
                            {place.subtitle}
                          </div>
                        </div>
                        {place.distanceKm !== undefined && (
                          <span className="text-[11px] font-mono-tabular font-semibold text-[#475569] dark:text-[#94A3B8] shrink-0">
                            {formatDistanceKm(place.distanceKm)}
                          </span>
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={searchingLocation}
                onClick={() => void handleManualCitySearch()}
                className="bh-btn-primary bh-btn-tactical min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
              >
                {searchingLocation ? 'Searching...' : 'Set Area'}
              </button>
              <button
                type="button"
                onClick={() => setPinModeActive((p) => !p)}
                className={`bh-btn-primary min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap ${
                  pinModeActive ? 'bh-btn-crimson' : 'bh-btn-neutral'
                }`}
              >
                {pinModeActive ? 'Tap Anywhere on Map...' : 'Click Map to Pin'}
              </button>
            </div>
          </div>
          <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
            Desktop Wi-Fi or VPN connections sometimes place browser GPS in the wrong city. Search your area or click directly on the map to adjust your private reference pin.
          </p>
        </div>
      )}

      {/* Unified, Responsive Filter Toolbar */}
      <div className="xl:shrink-0 flex flex-wrap xl:flex-nowrap items-center gap-2">
        <div className="relative w-full xl:w-auto xl:flex-1 xl:min-w-[200px]">
          <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search hospital, blood type, or area..."
            aria-label="Search active blood alerts"
            className="bh-input w-full min-h-[42px] pl-10 pr-9 py-2 text-xs sm:text-sm bg-white dark:bg-[#11151B] border border-[#CFD7E2] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] shadow-xs focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-[#64748B] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] rounded-md"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Compatibility Segmented Toggle */}
        <div className="flex items-center gap-1 p-1 bg-[#E6EAF0]/75 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-lg overflow-x-auto max-w-full transition-colors duration-150 shrink-0">
          <button
            type="button"
            onClick={() => setShowAllBloodTypes(false)}
            className={`min-h-[40px] lg:min-h-[32px] px-2 xl:px-2.5 py-1 text-[11px] xl:text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap font-mono-tabular ${
              !showAllBloodTypes
                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
            }`}
          >
            Can Donate ({compatibleCount})
          </button>
          <button
            type="button"
            onClick={() => setShowAllBloodTypes(true)}
            className={`min-h-[40px] lg:min-h-[32px] px-2 xl:px-2.5 py-1 text-[11px] xl:text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap font-mono-tabular ${
              showAllBloodTypes
                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
            }`}
          >
            All Active ({activeOpenRequests.length})
          </button>
        </div>

        {/* Urgency Segmented Filter */}
        <div className="flex items-center gap-1 p-1 bg-[#E6EAF0]/75 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-lg overflow-x-auto max-w-full transition-colors duration-150 shrink-0">
          {(['All', 'Critical', 'Urgent', 'Scheduled'] as const).map((lvl) => (
            <button
              key={lvl}
              type="button"
              onClick={() => setUrgencyFilter(lvl)}
              className={`min-h-[40px] lg:min-h-[32px] px-2 xl:px-2.5 py-1 text-[11px] xl:text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap ${
                urgencyFilter === lvl
                  ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                  : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
              }`}
            >
              {lvl}
            </button>
          ))}
        </div>

        {/* Distance Segmented Filter */}
        <div className="flex items-center gap-1 p-1 bg-[#E6EAF0]/75 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-lg overflow-x-auto max-w-full transition-colors duration-150 shrink-0">
          {[
            { label: '50 km', val: 50 },
            { label: '25 km', val: 25 },
            { label: '10 km', val: 10 },
            { label: 'Any km', val: 0 },
          ].map((opt) => (
            <button
              key={opt.val}
              type="button"
              onClick={() => setMaxDistanceKm(opt.val)}
              className={`min-h-[40px] lg:min-h-[32px] px-2 xl:px-2.5 py-1 text-[11px] xl:text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap font-mono-tabular ${
                maxDistanceKm === opt.val
                  ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                  : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {declinedOpenCount > 0 && (
          <button
            type="button"
            onClick={() => setShowDeclinedRequests((prev) => !prev)}
            className={`bh-btn-primary min-h-[40px] lg:min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap font-mono-tabular shrink-0 ${
              showDeclinedRequests
                ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                : 'bh-btn-neutral'
            }`}
          >
            {showDeclinedRequests
              ? `Hide Declined (${declinedOpenCount})`
              : `Declined (${declinedOpenCount})`}
          </button>
        )}
      </div>

      {/* Non-blocking 90-day Recovery Banner (Radar & Share remain active!) */}
      {isOnCooldown && cooldown && (
        <div className="xl:shrink-0 bh-card-shell border-amber-300/80 dark:border-amber-800/70 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <HeartHandshake className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                Thank you for donating — Recovery Mode ({cooldownDays} day{cooldownDays === 1 ? '' : 's'} left)
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8] mt-0.5 leading-relaxed">
                Your own pledges are safely paused until{' '}
                <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{eligibleDateLabel}</strong> so your body can recover, while the live radar stays open so you can monitor hospital needs and share urgent alerts with compatible friends.
              </p>
            </div>
          </div>
          <div className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] shrink-0">
            Last donated {cooldown.completedAt.toDate().toLocaleDateString()}
          </div>
        </div>
      )}

      {/* Single Active Pledge Notice Banner */}
      {!isOnCooldown && activePledge && (
        <div className="xl:shrink-0 bh-card-shell border-[#CBD5E1] dark:border-[#343E4E] border-l-4 border-l-[#DC2626] rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] flex items-center justify-center shrink-0">
              <HeartHandshake className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                Active Pledge in Progress — {activePledge.hospitalName}
              </h2>
              <p className="text-xs text-[#475569] dark:text-[#94A3B8] mt-0.5 leading-relaxed">
                Donors can hold <strong className="text-[#0F172A] dark:text-[#F8FAFC]">one active pledge at a time</strong> ({activePledge.bloodTypeNeeded}
                {activePledge.alertCode ? ` · Alert ${activePledge.alertCode}` : ''}
                {activePledgedRequest?.urgencyLevel === 'Scheduled' && activePledgedRequest.scheduledFor
                  ? ` · Scheduled: ${formatScheduledDateTime(activePledgedRequest.scheduledFor)}`
                  : ''}{' '}
                · Match ID{' '}
                <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                  {formatMatchCode(activePledge.matchCode, profile.uid)}
                </span>
                ). Complete or withdraw this pledge before pledging to another request.
              </p>
            </div>
          </div>
          {activePledgedRequest && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const group = clinicGroups.find((g) =>
                    g.requests.some((r) => r.id === activePledgedRequest.id)
                  );
                  if (group) {
                    openClinicRequestsModal(group.clinicKey, true);
                  } else {
                    setOpenClinicKey(null);
                    setSelectedClinicKey(null);
                    setSelectedRequestId(activePledgedRequest.id);
                    setRecenterKey((k) => k + 1);
                  }
                }}
                className="bh-btn-primary bh-btn-tactical min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
              >
                View Active Pledge
              </button>
              <button
                type="button"
                disabled={busyRequestId === activePledgedRequest.id}
                onClick={() => void handleWithdrawPledge(activePledgedRequest)}
                className="bh-btn-primary bh-btn-crimson min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap disabled:opacity-60"
              >
                {busyRequestId === activePledgedRequest.id ? 'Withdrawing...' : 'Withdraw'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Shared Alert Link Banner */}
      {sharedBannerText && (
        <div className="xl:shrink-0 p-4 rounded-xl border bg-slate-900 dark:bg-[#11151B] dark:border-[#232A35] text-white dark:text-[#F8FAFC] text-xs sm:text-sm flex items-center justify-between gap-3 transition-colors duration-150">
          <span>{sharedBannerText}</span>
          <button
            type="button"
            onClick={() => {
              setSharedBannerText(null);
              onClearSharedAlert?.();
            }}
            className="text-xs font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {feedbackBanner && (
        <div
          className={`xl:shrink-0 p-4 rounded-xl border text-sm flex items-center justify-between gap-3 transition-colors duration-150 ${
            feedbackBanner.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
              : 'bg-[#F8FAFC] dark:bg-[#171C24] border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-[#B91C1C] dark:text-[#FCA5A5]'
          }`}
        >
          <span>{feedbackBanner.text}</span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="text-xs font-semibold underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {snapshotError && (
        <div className="xl:shrink-0 p-4 rounded-xl border bg-[#F8FAFC] dark:bg-[#171C24] border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-sm text-[#B91C1C] dark:text-[#FCA5A5]">
          Unable to load live alerts: {snapshotError}
        </div>
      )}

      {/* Main Workspace: 1-column stack below xl; locked fixed map + independent scrolling requests at xl+ */}
      <div className="grid grid-cols-1 xl:grid-cols-[540px_minmax(0,1fr)] gap-6 items-start xl:items-stretch xl:flex-1 xl:min-h-0">
        <div className="order-2 xl:order-1 space-y-4 xl:h-full xl:overflow-y-auto xl:pr-2 xl:pb-2">
          {loadingRequests ? (
            <div className="space-y-4">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-44 rounded-2xl border border-slate-200 dark:border-[#232A35] bg-slate-50 dark:bg-[#11151B] animate-pulse p-5"
                />
              ))}
            </div>
          ) : processedRequests.length === 0 ? (
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-8 text-center">
                <div className="w-12 h-12 rounded-xl bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#475569] dark:text-[#94A3B8] flex items-center justify-center mx-auto mb-4">
                  <MapPin className="w-6 h-6" />
                </div>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5">
                  {!showAllBloodTypes && activeOpenRequests.length > 0 && urgencyFilter === 'All' && maxDistanceKm === 0 && !searchQuery.trim()
                    ? `No pings compatible with ${profile.bloodType}`
                    : 'No matching blood pings found'}
                </h2>
                <p className="text-sm text-[#475569] dark:text-[#94A3B8] max-w-md mx-auto leading-relaxed">
                  {!showAllBloodTypes && activeOpenRequests.length > 0 && urgencyFilter === 'All' && maxDistanceKm === 0 && !searchQuery.trim()
                    ? `There ${activeOpenRequests.length === 1 ? 'is' : 'are'} currently ${activeOpenRequests.length} active blood alert${activeOpenRequests.length === 1 ? '' : 's'} (${otherBloodTypes.join(', ')}), which ${activeOpenRequests.length === 1 ? 'is' : 'are'} not medically compatible with your ${profile.bloodType} blood type.`
                    : showAllBloodTypes || urgencyFilter !== 'All' || maxDistanceKm > 0 || searchQuery.trim()
                      ? 'No active alerts match your current search or filters. Try clearing your search, widening the distance, or resetting filters.'
                      : `There are currently no active blood requests compatible with ${profile.bloodType} nearby. Click Refresh Map to check for new alerts.`}
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                  {!showAllBloodTypes && activeOpenRequests.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAllBloodTypes(true)}
                      className="bh-btn-primary bh-btn-tactical min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                    >
                      View All Active Alerts ({activeOpenRequests.length})
                    </button>
                  )}
                  {(urgencyFilter !== 'All' || maxDistanceKm > 0 || showAllBloodTypes || searchQuery.trim()) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setUrgencyFilter('All');
                        setMaxDistanceKm(0);
                        setShowAllBloodTypes(false);
                      }}
                      className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                    >
                      Reset Radar Filters
                    </button>
                  )}
                  {declinedOpenCount > 0 && !showDeclinedRequests && (
                    <button
                      type="button"
                      onClick={() => setShowDeclinedRequests(true)}
                      className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                    >
                      View Declined ({declinedOpenCount})
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            clinicGroups.map((group, idx) => {
              if (group.requests.length === 1) {
                const req = group.requests[0];
                const pledge = myPledges[req.id];
                const declinedInfo = declinedMap[req.id];
                const isPledged = pledge?.status === 'pledged' || pledge?.status === 'on_the_way';
                const hasOtherActivePledge = Boolean(activePledge && activePledge.requestId !== req.id);
                const isDeclinedByRequester = pledge?.status === 'declined';
                const isOnTheWay = pledge?.status === 'on_the_way';
                const isOwnRequest = req.requesterId === profile.uid;
                const isSelected =
                  selectedRequestId === req.id || selectedClinicKey === group.clinicKey;
                const compatibleWithMe = isDonorCompatible(profile.bloodType, req.bloodTypeNeeded);
                const alertCode = formatRequestCode(req);
                const matchCode = pledge ? formatMatchCode(pledge.matchCode, profile.uid) : null;
                const respondingCount = req.pledgedCount ?? 0;

                const UrgencyBadgeIcon =
                  req.urgencyLevel === 'Critical'
                    ? AlertTriangle
                    : req.urgencyLevel === 'Urgent'
                      ? Clock
                      : Calendar;

                return (
                  <article
                    key={req.id}
                    onClick={() => focusClinicOnMap(group.clinicKey, req.id, true)}
                    className={`lifeline-request-card rounded-2xl p-[3px] border cursor-pointer transition-colors duration-150 ${
                      isSelected
                        ? 'bg-[#CBD5E1] dark:bg-[#1F2733] border-[#334155] dark:border-[#EF4444] ring-1 ring-[#0F172A]/15 dark:ring-[#EF4444]/35 shadow-[0_6px_16px_-4px_rgba(15,23,42,0.16),0_14px_30px_-8px_rgba(15,23,42,0.12)] dark:shadow-[0_6px_20px_-4px_rgba(220,38,38,0.28),0_14px_30px_-8px_rgba(0,0,0,0.6)]'
                        : 'bg-[#E6EAF0] dark:bg-[#191F27] border-[#CFD7E2] dark:border-[#2B3340] shadow-[0_2px_4px_rgba(15,23,42,0.05),0_10px_22px_-8px_rgba(15,23,42,0.09),inset_0_1px_0_rgba(255,255,255,0.8)] dark:shadow-[0_3px_8px_rgba(0,0,0,0.38),0_12px_26px_-8px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.05)] hover:border-[#94A3B8] dark:hover:border-[#404C5E] hover:shadow-[0_4px_8px_rgba(15,23,42,0.07),0_14px_28px_-8px_rgba(15,23,42,0.13),inset_0_1px_0_rgba(255,255,255,0.9)] dark:hover:shadow-[0_6px_12px_rgba(0,0,0,0.45),0_16px_32px_-8px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.07)]'
                    }`}
                  >
                    <div className="lifeline-request-card rounded-[13px] bg-[#FFFFFF] dark:bg-[#11151B] border border-[#DCE2EC] dark:border-[#232A35] overflow-hidden flex items-stretch transition-colors duration-200">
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
                          <UrgencyBadgeIcon className="w-3 h-3 shrink-0" />
                          <span>{req.urgencyLevel}</span>
                        </span>
                      </div>

                      {/* Card Content Pane */}
                      <div className="min-w-0 flex-1 flex flex-col">
                        {/* Top Section: Blood Drop Identity + Hospital & HUD Metadata */}
                        <div className="px-3.5 sm:px-5 py-4 flex items-center gap-3.5 sm:gap-5">
                          <div className="w-[68px] sm:w-[78px] shrink-0 flex flex-col items-center justify-center">
                            <div className="relative w-13 h-16 sm:w-14 sm:h-[68px] flex items-center justify-center">
                              <svg
                                viewBox="0 0 64 80"
                                className="w-full h-full drop-shadow-[0_3px_6px_rgba(185,28,28,0.28)]"
                                aria-hidden="true"
                              >
                                <defs>
                                  <linearGradient
                                    id={`blood-drop-${req.id}`}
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
                                  fill={`url(#blood-drop-${req.id})`}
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
                                    : 'text-[18px] sm:text-[19px]'
                                }`}
                              >
                                {req.bloodTypeNeeded}
                              </span>
                            </div>
                            <span className="mt-1.5 text-[9px] sm:text-[9.5px] font-bold uppercase tracking-[0.09em] text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                              Blood Type
                            </span>
                          </div>

                          <div className="min-w-0 flex-1">
                            {req.isVerifiedHospital && (
                              <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] dark:text-[#2DD4BF] mb-0.5">
                                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                <span>Verified Clinic/Hospital</span>
                              </div>
                            )}
                            <h3 className="text-[17px] sm:text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] leading-snug tracking-tight break-words">
                              {req.hospitalName}
                            </h3>
                            <div className="mt-1.5">
                              <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-medium bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1] break-words">
                                {req.medicalReason}
                              </span>
                            </div>

                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                                <MapPin className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                                <span>
                                  {req.distanceKm !== null
                                    ? `${formatDistanceKm(req.distanceKm)} away`
                                    : 'Set location for distance'}
                                </span>
                              </span>
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                                <Droplet className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                                <span>
                                  {req.unitsRemaining} of {req.unitsRequired} unit
                                  {req.unitsRequired === 1 ? '' : 's'} left
                                </span>
                              </span>
                              {respondingCount > 0 && (
                                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold font-mono-tabular bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]">
                                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                                  <span>{respondingCount} responding</span>
                                </span>
                              )}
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

                        {/* Middle Contact & Location Section */}
                        <div className="px-3.5 sm:px-5 py-3 border-t border-[#E2E8F0] dark:border-[#232A35] space-y-1.5 text-xs text-[#334155] dark:text-[#CBD5E1] transition-colors duration-200">
                          <div className="flex items-start gap-2 min-w-0">
                            <MapPin className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0 mt-0.5" />
                            <span className="break-words">{req.locationAddress}</span>
                          </div>
                          <div>
                            <a
                              href={`tel:${req.contactNumber}`}
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-2 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] hover:underline whitespace-nowrap"
                            >
                              <Phone className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
                              {req.contactNumber}
                            </a>
                          </div>
                          {req.urgencyLevel === 'Scheduled' && req.scheduledFor && (
                            <div className="text-[#334155] dark:text-[#CBD5E1] font-mono-tabular">
                              Scheduled for:{' '}
                              <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                {formatScheduledDateTime(req.scheduledFor)}
                              </span>
                            </div>
                          )}
                          {req.patientName && (
                            <div className="text-[#334155] dark:text-[#CBD5E1]">
                              Patient:{' '}
                              <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                {req.patientName}
                              </span>
                            </div>
                          )}
                          {req.arrivalNote && (
                            <div className="text-[#475569] dark:text-[#94A3B8]">
                              Check-in: <span className="font-medium">{req.arrivalNote}</span>
                            </div>
                          )}
                        </div>

                        {/* Bottom Footer Strip */}
                        <div
                          className="px-3.5 sm:px-5 py-3 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] space-y-3"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isOwnRequest ? (
                            <div className="flex flex-wrap items-center justify-between gap-2.5">
                              <span className="text-[11px] sm:text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                                Posted by your account · Manage in Request Blood
                              </span>
                              <div className="flex flex-wrap items-center gap-2">
                                <a
                                  href={buildDirectionsUrl(req.latitude, req.longitude)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-[#334155] hover:bg-[#1E293B] dark:bg-[#1E2530] dark:hover:bg-[#27303E] border border-[#1E293B] dark:border-[#343E4E] shadow-[0_1px_2px_rgba(15,23,42,0.12),inset_0_1px_0_rgba(255,255,255,0.08)] rounded-lg active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                                >
                                  <Navigation className="w-3.5 h-3.5" />
                                  Directions
                                </a>
                                <button
                                  type="button"
                                  onClick={() => void handleShareRequest(req)}
                                  className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] border border-[#B91C1C] shadow-[0_1px_2px_rgba(220,38,38,0.25),inset_0_1px_0_rgba(255,255,255,0.16)] rounded-lg active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                                >
                                  <Share2 className="w-3.5 h-3.5" />
                                  Share Alert
                                </button>
                              </div>
                            </div>
                          ) : isPledged ? (
                            <div className="p-3 rounded-xl bg-white dark:bg-[#11151B] border border-[#DCE2EC] dark:border-[#232A35] space-y-3 transition-colors duration-150">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2 text-xs">
                                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                                    {isOnTheWay
                                      ? `On the way (~${pledge.etaMinutes || 15} min ETA)`
                                      : 'Pledged — Contact Shared'}
                                  </span>
                                  <span aria-hidden="true" className="text-[#CBD5E1] dark:text-[#334155]">
                                    ·
                                  </span>
                                  <span className="font-mono-tabular font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                    Match ID: {matchCode}
                                  </span>
                                </div>
                                <span className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                                  Show Match ID {matchCode} at check-in
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] mr-1">
                                    Update ETA:
                                  </span>
                                  {ETA_OPTIONS.map((mins) => {
                                    const activeEta = isOnTheWay && pledge.etaMinutes === mins;
                                    return (
                                      <button
                                        key={mins}
                                        type="button"
                                        disabled={busyRequestId === req.id}
                                        onClick={() => void handleUpdateEta(req, mins)}
                                        className={`min-h-[34px] px-2.5 py-1 text-xs font-semibold rounded-lg border transition-colors duration-150 font-mono-tabular whitespace-nowrap ${
                                          activeEta
                                            ? 'bg-emerald-700 text-white border-emerald-700'
                                            : 'bg-[#F8FAFC] dark:bg-[#1B212A] text-[#0F172A] dark:text-[#F8FAFC] border-[#CBD5E1] dark:border-[#2B3340] hover:bg-[#F1F5F9] dark:hover:bg-[#232B36]'
                                        }`}
                                      >
                                        {mins} min
                                      </button>
                                    );
                                  })}
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <a
                                    href={buildDirectionsUrl(req.latitude, req.longitude)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-[#334155] hover:bg-[#1E293B] dark:bg-[#1E2530] dark:hover:bg-[#27303E] border border-[#1E293B] dark:border-[#343E4E] rounded-lg active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                                  >
                                    <Navigation className="w-3.5 h-3.5" />
                                    Directions
                                  </a>
                                  <button
                                    type="button"
                                    onClick={() => void handleShareRequest(req)}
                                    className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] bg-[#F8FAFC] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg hover:bg-[#F1F5F9] dark:hover:bg-[#232B36] active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                                  >
                                    <Share2 className="w-3.5 h-3.5 text-[#475569] dark:text-[#94A3B8]" />
                                    Share
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyRequestId === req.id}
                                    onClick={() => void handleWithdrawPledge(req)}
                                    className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#475569] dark:text-[#94A3B8] bg-[#F8FAFC] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg hover:bg-[#F1F5F9] dark:hover:bg-[#232B36] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] active:translate-y-px transition-colors duration-150 whitespace-nowrap"
                                  >
                                    {busyRequestId === req.id ? 'Updating...' : 'Withdraw'}
                                  </button>
                                </div>
                              </div>
                            </div>
                          ) : isDeclinedByRequester ? (
                            <div className="p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] flex flex-wrap items-center justify-between gap-2.5 transition-colors duration-150">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-[#991B1B] dark:text-[#FCA5A5] inline-flex items-center gap-1.5">
                                  <XCircle className="w-3.5 h-3.5 shrink-0" />
                                  <span>Donation declined by requester</span>
                                </div>
                                {pledge?.declineReason && (
                                  <p className="text-xs text-[#B91C1C] dark:text-[#F87171] mt-0.5 break-words">
                                    Reason: {pledge.declineReason}
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleShareRequest(req)}
                                className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] border border-[#B91C1C] rounded-lg active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                                Share Alert
                              </button>
                            </div>
                          ) : declinedInfo ? (
                            <div className="p-3 rounded-xl bg-white dark:bg-[#11151B] border border-[#DCE2EC] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2.5 transition-colors duration-150">
                              <div className="min-w-0">
                                <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] inline-flex items-center gap-1.5">
                                  <XCircle className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
                                  <span>Declined</span>
                                </div>
                                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5 break-words">
                                  Reason: {declinedInfo.reason}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={busyRequestId === req.id}
                                onClick={() => void handleRestoreDeclined(req)}
                                className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] bg-[#F8FAFC] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg hover:bg-[#F1F5F9] dark:hover:bg-[#232B36] active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60 transition-colors duration-150"
                              >
                                <RotateCcw className="w-3.5 h-3.5 text-[#475569] dark:text-[#94A3B8]" />
                                {busyRequestId === req.id ? 'Restoring...' : 'Restore'}
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center justify-between gap-2.5">
                              <span className="text-[11px] sm:text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                                {isOnCooldown
                                  ? `In 90-day recovery (${cooldownDays}d left) · Share to help`
                                  : hasOtherActivePledge && activePledge
                                    ? `Active pledge at ${activePledge.hospitalName} · Withdraw first to switch`
                                    : compatibleWithMe
                                      ? `Compatible with your ${profile.bloodType} blood type`
                                      : `Requires ${req.bloodTypeNeeded} · Share with a match`}
                              </span>

                              <div className="flex flex-wrap items-center gap-2">
                                <a
                                  href={buildDirectionsUrl(req.latitude, req.longitude)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-[#334155] hover:bg-[#1E293B] dark:bg-[#1E2530] dark:hover:bg-[#27303E] border border-[#1E293B] dark:border-[#343E4E] shadow-[0_1px_2px_rgba(15,23,42,0.12),inset_0_1px_0_rgba(255,255,255,0.08)] rounded-lg active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                                >
                                  <Navigation className="w-3.5 h-3.5" />
                                  Directions
                                </a>
                                <button
                                  type="button"
                                  onClick={() => void handleShareRequest(req)}
                                  className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] bg-white dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg hover:bg-[#F1F5F9] dark:hover:bg-[#232B36] active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                                >
                                  <Share2 className="w-3.5 h-3.5 text-[#475569] dark:text-[#94A3B8]" />
                                  Share Alert
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeclineModal(req)}
                                  className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-[#475569] dark:text-[#94A3B8] bg-white dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg hover:bg-[#F1F5F9] dark:hover:bg-[#232B36] hover:text-[#DC2626] dark:hover:text-[#F87171] hover:border-[#94A3B8] dark:hover:border-[#404C5E] active:translate-y-px transition-colors duration-150 inline-flex items-center gap-1.5 whitespace-nowrap"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
                                  Decline
                                </button>
                                <button
                                  type="button"
                                  disabled={isOnCooldown || hasOtherActivePledge || !compatibleWithMe}
                                  title={
                                    hasOtherActivePledge && activePledge
                                      ? `You already have an active pledge at ${activePledge.hospitalName}. Withdraw it first to pledge here.`
                                      : undefined
                                  }
                                  onClick={() => openPledgeModal(req)}
                                  className="bh-btn-primary min-h-[36px] px-3.5 py-1.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold border border-[#B91C1C] rounded-lg shadow-[0_1px_2px_rgba(220,38,38,0.25),inset_0_1px_0_rgba(255,255,255,0.16)] disabled:shadow-none disabled:border-transparent disabled:bg-slate-200 dark:disabled:bg-[#232A35] disabled:text-slate-500 whitespace-nowrap"
                                >
                                  {isOnCooldown
                                    ? `Recovery (${cooldownDays}d)`
                                    : hasOtherActivePledge
                                      ? '1 Active Pledge'
                                      : 'I Can Donate'}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              }

              // Multi-request clinic summary card — clicking opens all requests arranged by status & blood type
              const isClinicSelected = selectedClinicKey === group.clinicKey;
              const pledgedAtClinicCount = group.requests.filter((r) => {
                const st = myPledges[r.id]?.status;
                return st === 'pledged' || st === 'on_the_way';
              }).length;
              const statusOrder: UrgencyLevel[] = ['Critical', 'Urgent', 'Scheduled'];
              const ClinicUrgencyIcon =
                group.highestUrgency === 'Critical'
                  ? AlertTriangle
                  : group.highestUrgency === 'Urgent'
                    ? Clock
                    : Calendar;

              return (
                <article
                  key={group.clinicKey}
                  onClick={() => focusClinicOnMap(group.clinicKey, null, true)}
                  className={`lifeline-request-card rounded-2xl p-[3px] border cursor-pointer transition-colors duration-150 ${
                    isClinicSelected
                      ? 'bg-[#CBD5E1] dark:bg-[#1F2733] border-[#334155] dark:border-[#EF4444] ring-1 ring-[#0F172A]/15 dark:ring-[#EF4444]/35 shadow-[0_6px_16px_-4px_rgba(15,23,42,0.16),0_14px_30px_-8px_rgba(15,23,42,0.12)] dark:shadow-[0_6px_20px_-4px_rgba(220,38,38,0.28),0_14px_30px_-8px_rgba(0,0,0,0.6)]'
                      : 'bg-[#E6EAF0] dark:bg-[#191F27] border-[#CFD7E2] dark:border-[#2B3340] shadow-[0_2px_4px_rgba(15,23,42,0.05),0_10px_22px_-8px_rgba(15,23,42,0.09),inset_0_1px_0_rgba(255,255,255,0.8)] dark:shadow-[0_3px_8px_rgba(0,0,0,0.38),0_12px_26px_-8px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.05)] hover:border-[#94A3B8] dark:hover:border-[#404C5E] hover:shadow-[0_4px_8px_rgba(15,23,42,0.07),0_14px_28px_-8px_rgba(15,23,42,0.13),inset_0_1px_0_rgba(255,255,255,0.9)] dark:hover:shadow-[0_6px_12px_rgba(0,0,0,0.45),0_16px_32px_-8px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.07)]'
                  }`}
                >
                  <div className="lifeline-request-card rounded-[13px] bg-[#FFFFFF] dark:bg-[#11151B] border border-[#DCE2EC] dark:border-[#232A35] overflow-hidden flex items-stretch transition-colors duration-200">
                    {/* Left Vertical Urgency Ribbon */}
                    <div
                      className={`w-7 shrink-0 flex items-center justify-center relative select-none ${
                        group.highestUrgency === 'Critical'
                          ? 'bg-gradient-to-b from-[#E11D48] via-[#DC2626] to-[#B91C1C] text-white'
                          : group.highestUrgency === 'Urgent'
                            ? 'bg-gradient-to-b from-[#F59E0B] via-[#D97706] to-[#B45309] text-white'
                            : 'bg-gradient-to-b from-[#475569] via-[#334155] to-[#1E293B] text-white'
                      }`}
                    >
                      <span className="-rotate-90 whitespace-nowrap inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.16em]">
                        <ClinicUrgencyIcon className="w-3 h-3 shrink-0" />
                        <span>{group.highestUrgency}</span>
                      </span>
                    </div>

                    <div className="min-w-0 flex-1 flex flex-col">
                      <div className="px-3.5 sm:px-5 py-4 flex items-center gap-3.5 sm:gap-5">
                        <div className="w-[68px] sm:w-[78px] shrink-0 flex flex-col items-center justify-center">
                          <div className="relative w-13 h-16 sm:w-14 sm:h-[68px] flex items-center justify-center">
                            <svg
                              viewBox="0 0 64 80"
                              className="w-full h-full drop-shadow-[0_3px_6px_rgba(185,28,28,0.28)]"
                              aria-hidden="true"
                            >
                              <defs>
                                <linearGradient
                                  id={`clinic-drop-${group.clinicKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`}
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
                                fill={`url(#clinic-drop-${group.clinicKey.replace(/[^a-zA-Z0-9_-]/g, '_')})`}
                              />
                              <path
                                d="M20.5 41.5C18.5 45.2 17.5 49.5 18.2 54"
                                stroke="rgba(255,255,255,0.34)"
                                strokeWidth="2.6"
                                strokeLinecap="round"
                                fill="none"
                              />
                            </svg>
                            <span className="relative z-10 mt-3.5 font-display font-extrabold text-[19px] tracking-tight text-black dark:text-white drop-shadow-none dark:drop-shadow-[0_1px_1px_rgba(0,0,0,0.28)]">
                              {group.requests.length}
                            </span>
                          </div>
                          <span className="mt-1.5 text-[9px] sm:text-[9.5px] font-bold uppercase tracking-[0.09em] text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                            Alerts
                          </span>
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 mb-0.5">
                            {group.isVerifiedHospital && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                                <span>Verified Clinic/Hospital</span>
                              </span>
                            )}
                            {pledgedAtClinicCount > 0 && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 px-2 py-0.5 rounded-md">
                                <CheckCircle2 className="w-3 h-3" />
                                {pledgedAtClinicCount} pledged
                              </span>
                            )}
                          </div>

                          <h3 className="text-[17px] sm:text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] leading-snug tracking-tight flex items-start gap-2">
                            <Building2 className="w-4 h-4 text-[#DC2626] dark:text-[#F87171] shrink-0 mt-1" />
                            <span className="break-words min-w-0">{group.hospitalName}</span>
                          </h3>

                          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                              <Tag className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                              <span>{group.requests.length} active requests</span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                              <MapPin className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                              <span>
                                {group.distanceKm !== null
                                  ? `${formatDistanceKm(group.distanceKm)} away`
                                  : 'Set location for distance'}
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium font-mono-tabular bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                              <Droplet className="w-3 h-3 shrink-0 text-[#64748B] dark:text-[#94A3B8]" />
                              <span>
                                {group.totalUnitsRemaining} unit
                                {group.totalUnitsRemaining === 1 ? '' : 's'} left
                              </span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Grouped by Status & Blood Type Preview */}
                      <div className="mx-3.5 sm:mx-5 mb-3.5 p-3 rounded-xl bg-[#F8FAFC] dark:bg-[#171C24] border border-[#E2E8F0] dark:border-[#232A35] space-y-2 transition-colors duration-200">
                        {statusOrder.map((status) => {
                          const statusReqs = group.requests.filter((r) => r.urgencyLevel === status);
                          if (statusReqs.length === 0) return null;

                          const StatusIcon =
                            status === 'Critical'
                              ? AlertCircle
                              : status === 'Urgent'
                                ? Clock
                                : Calendar;
                          const statusClass =
                            status === 'Critical'
                              ? 'text-red-600 dark:text-red-400'
                              : status === 'Urgent'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-[#475569] dark:text-[#94A3B8]';

                          const bloodTypeCounts = new Map<BloodType, number>();
                          statusReqs.forEach((r) => {
                            bloodTypeCounts.set(
                              r.bloodTypeNeeded,
                              (bloodTypeCounts.get(r.bloodTypeNeeded) || 0) + 1
                            );
                          });

                          const scheduledTimestamps =
                            status === 'Scheduled'
                              ? statusReqs
                                  .map((r) => formatScheduledDateTime(r.scheduledFor))
                                  .filter((label): label is string => Boolean(label))
                              : [];

                          return (
                            <div key={status} className="space-y-1 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className={`inline-flex items-center gap-1.5 font-semibold shrink-0 ${statusClass}`}>
                                  <StatusIcon className="w-3.5 h-3.5" />
                                  <span>
                                    {status} ({statusReqs.length})
                                  </span>
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {Array.from(bloodTypeCounts.entries()).map(([bt, count]) => {
                                    const isCompat = isDonorCompatible(profile.bloodType, bt);
                                    return (
                                      <span
                                        key={bt}
                                        className={`px-2 py-0.5 rounded-md font-display font-bold text-[11px] border ${
                                          isCompat
                                            ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                                            : 'bg-white dark:bg-[#1B212A] text-[#475569] dark:text-[#94A3B8] border-[#E2E8F0] dark:border-[#2B3340]'
                                        }`}
                                      >
                                        {bt}
                                        {count > 1 ? ` ×${count}` : ''}
                                      </span>
                                    );
                                  })}
                                </div>
                              </div>
                              {scheduledTimestamps.length > 0 && (
                                <div className="pl-5 text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                                  Scheduled for:{' '}
                                  <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                    {scheduledTimestamps.slice(0, 2).join(' · ')}
                                    {scheduledTimestamps.length > 2
                                      ? ` (+${scheduledTimestamps.length - 2} more)`
                                      : ''}
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Middle Contact & Location Section */}
                      <div className="px-3.5 sm:px-5 py-3 border-t border-[#E2E8F0] dark:border-[#232A35] space-y-1.5 text-xs text-[#334155] dark:text-[#CBD5E1] transition-colors duration-200">
                        <div className="flex items-start gap-2 min-w-0">
                          <MapPin className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0 mt-0.5" />
                          <span className="break-words">{group.locationAddress}</span>
                        </div>
                        <div>
                          <a
                            href={`tel:${group.contactNumber}`}
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-2 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] hover:underline whitespace-nowrap"
                          >
                            <Phone className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
                            {group.contactNumber}
                          </a>
                        </div>
                      </div>

                      {/* Bottom Footer Strip */}
                      <div
                        className="px-3.5 sm:px-5 py-3 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-[11px] sm:text-xs font-medium text-[#64748B] dark:text-[#94A3B8]">
                          {showAllBloodTypes
                            ? `${group.compatibleCount} of ${group.requests.length} compatible with your ${profile.bloodType}`
                            : `All ${group.requests.length} compatible with your ${profile.bloodType}`}
                        </span>

                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={buildDirectionsUrl(group.latitude, group.longitude)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[36px] px-3 py-1.5 text-xs font-semibold text-white bg-[#334155] hover:bg-[#1E293B] dark:bg-[#1E2530] dark:hover:bg-[#27303E] border border-[#1E293B] dark:border-[#343E4E] shadow-[0_1px_2px_rgba(15,23,42,0.12),inset_0_1px_0_rgba(255,255,255,0.08)] rounded-lg active:translate-y-px inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150"
                          >
                            <Navigation className="w-3.5 h-3.5" />
                            Directions
                          </a>
                          <button
                            type="button"
                            onClick={() => openClinicRequestsModal(group.clinicKey, true)}
                            className="bh-btn-primary min-h-[36px] px-3.5 py-1.5 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-xs font-semibold border border-[#B91C1C] rounded-lg shadow-[0_1px_2px_rgba(220,38,38,0.25),inset_0_1px_0_rgba(255,255,255,0.16)] inline-flex items-center gap-1.5 whitespace-nowrap"
                          >
                            <span>View All {group.requests.length} Requests</span>
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>

        {/* Live Radar Map (fixed in place on two-column desktop view) */}
        <div ref={mapSectionRef} className="order-1 xl:order-2 xl:h-full xl:min-h-[380px]">
          <RadarMap
            mode="radar"
            center={mapCenter}
            recenterKey={recenterKey}
            targetZoom={mapZoom}
            donorLocation={donorLocation}
            requests={processedRequests}
            clinicGroups={clinicGroups}
            selectedRequestId={selectedRequestId}
            selectedClinicKey={selectedClinicKey}
            donorBloodType={profile.bloodType}
            onSelectRequest={(id) => {
              if (!pinModeActive) {
                const matchingGroup = clinicGroups.find((g) =>
                  g.requests.some((r) => r.id === id)
                );
                if (matchingGroup) {
                  openClinicRequestsModal(matchingGroup.clinicKey, false);
                } else {
                  setOpenClinicKey(null);
                  setSelectedClinicKey(null);
                  setSelectedRequestId(id);
                  setRecenterKey((k) => k + 1);
                }
              }
            }}
            onSelectClinicGroup={(clinicKey) => {
              if (!pinModeActive) {
                openClinicRequestsModal(clinicKey, false);
              }
            }}
            allowRadarPinClick={pinModeActive || showLocationEditor}
            suppressClusterPopup={true}
            onPickLocation={(coords) => {
              setPinModeActive(false);
              void applyManualPosition(coords);
            }}
            zoomPosition="topright"
            fillDesktopHeight={true}
            heightClass="h-72 sm:h-80 xl:h-full"
            mapOverlay={
              <>
                <button
                  type="button"
                  disabled={refreshingRequests || loadingRequests}
                  onClick={(e) => {
                    e.stopPropagation();
                    void fetchActiveRequests(true);
                  }}
                  title={refreshingRequests ? 'Refreshing map...' : 'Refresh map alerts'}
                  aria-label={refreshingRequests ? 'Refreshing map alerts' : 'Refresh map alerts'}
                  className="absolute top-[10px] right-[50px] z-[450] w-[34px] h-[34px] rounded-[10px] bg-white/95 dark:bg-[#11151B]/95 border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] hover:bg-[#F1F5F9] dark:hover:bg-[#1B212A] shadow-[0_2px_8px_rgba(15,23,42,0.1)] dark:shadow-[0_4px_12px_rgba(0,0,0,0.48)] flex items-center justify-center transition-colors disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${refreshingRequests ? 'animate-spin' : ''}`} />
                </button>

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
                    <Droplet className="w-3 h-3 text-[#DC2626] fill-[#DC2626] shrink-0" aria-hidden="true" />
                    <span>Active Request</span>
                  </span>
                </div>

                {openClinicModalData
                ? (() => {
                    const modalData = openClinicModalData;
                    const baseClinic = modalData.allTypesGroup;
                    const activeRequestsAtClinic = modalData.visibleGroup?.requests ?? [];
                    const compatibleAtClinicCount = baseClinic.requests.filter((r) =>
                      isDonorCompatible(profile.bloodType, r.bloodTypeNeeded)
                    ).length;

                    const presentStatuses: UrgencyLevel[] = (
                      ['Critical', 'Urgent', 'Scheduled'] as const
                    ).filter((st) => activeRequestsAtClinic.some((r) => r.urgencyLevel === st));
                    const presentBloodTypes = Array.from(
                      new Set(activeRequestsAtClinic.map((r) => r.bloodTypeNeeded))
                    ).sort(
                      (a, b) =>
                        getCompatibilityRank(profile.bloodType, a) -
                        getCompatibilityRank(profile.bloodType, b)
                    );

                    const filteredClinicRequests = activeRequestsAtClinic.filter((req) => {
                      if (clinicStatusFilter !== 'All' && req.urgencyLevel !== clinicStatusFilter)
                        return false;
                      if (
                        clinicBloodTypeFilter !== 'All' &&
                        req.bloodTypeNeeded !== clinicBloodTypeFilter
                      )
                        return false;
                      return true;
                    });

                    const statusSectionsToRender: UrgencyLevel[] = (
                      ['Critical', 'Urgent', 'Scheduled'] as const
                    ).filter((st) => filteredClinicRequests.some((r) => r.urgencyLevel === st));

                    const pledgeBusy = Boolean(
                      confirmPledgeReq && busyRequestId === confirmPledgeReq.id
                    );

                    return (
                      <>
                        <div
                          role="dialog"
                          aria-modal="true"
                          aria-label="Clinic blood requests arranged by status and blood type"
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onTouchStart={(e) => e.stopPropagation()}
                          onWheel={(e) => e.stopPropagation()}
                          className="absolute inset-0 z-[1100] flex items-center justify-center p-2 sm:p-3"
                        >
                          <div
                            onClick={() => setOpenClinicKey(null)}
                            className="absolute inset-0 bg-slate-900/50 dark:bg-black/70"
                            aria-hidden="true"
                          />
                          <div className="relative z-10 w-full h-full bg-white dark:bg-[#11151B] border border-[#CFD7E2] dark:border-[#2B3340] rounded-xl flex flex-col overflow-hidden shadow-2xl transition-colors duration-150">
                            {/* Compact In-Map Header */}
                            <div className="px-3.5 py-2.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-2.5 shrink-0">
                              <div className="min-w-0">
                                {baseClinic.isVerifiedHospital && (
                                  <div className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                                    <ShieldCheck className="w-3 h-3 shrink-0" />
                                    <span>Verified Clinic/Hospital</span>
                                  </div>
                                )}
                                <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] flex items-center gap-1.5">
                                  <Building2 className="w-4 h-4 text-[#DC2626] dark:text-[#F87171] shrink-0" />
                                  <span className="truncate">{baseClinic.hospitalName}</span>
                                </h2>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#475569] dark:text-[#94A3B8] mt-0.5">
                                  {baseClinic.distanceKm !== null && (
                                    <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                      {formatDistanceKm(baseClinic.distanceKm)} away
                                    </span>
                                  )}
                                  <a
                                    href={`tel:${baseClinic.contactNumber}`}
                                    className="inline-flex items-center gap-1 font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] hover:underline"
                                  >
                                    <Phone className="w-3 h-3 shrink-0" />
                                    {baseClinic.contactNumber}
                                  </a>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <a
                                  href={buildDirectionsUrl(baseClinic.latitude, baseClinic.longitude)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="bh-btn-primary bh-btn-tactical min-h-[32px] px-2.5 py-1 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  Directions
                                </a>
                                <button
                                  type="button"
                                  onClick={() => setOpenClinicKey(null)}
                                  aria-label="Close clinic requests popup"
                                  className="bh-btn-primary bh-btn-neutral min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* In-Map Scrollable Body: Controls + Status Sections */}
                            <div className="flex-1 overflow-y-auto p-3 space-y-3.5">
                              <div className="p-2.5 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2">
                                <div className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
                                  Arranged by status &amp; blood type · Ref:{' '}
                                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                                    {profile.bloodType}
                                  </strong>
                                </div>
                                <div className="flex items-center gap-1 p-0.5 bg-[#E6EAF0]/80 dark:bg-[#11151B] border border-[#CFD7E2] dark:border-[#232A35] rounded-lg">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setShowAllBloodTypes(false);
                                      setClinicBloodTypeFilter('All');
                                    }}
                                    className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors duration-200 font-mono-tabular whitespace-nowrap ${
                                      !showAllBloodTypes
                                        ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                        : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                                    }`}
                                  >
                                    Compatible ({compatibleAtClinicCount})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setShowAllBloodTypes(true);
                                      setClinicBloodTypeFilter('All');
                                    }}
                                    className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors duration-200 font-mono-tabular whitespace-nowrap ${
                                      showAllBloodTypes
                                        ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                        : 'border border-transparent text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                                    }`}
                                  >
                                    All ({baseClinic.requests.length})
                                  </button>
                                </div>
                              </div>

                              {activeRequestsAtClinic.length > 0 &&
                                (presentStatuses.length > 1 || presentBloodTypes.length > 1) && (
                                  <div className="space-y-1.5">
                                    {presentStatuses.length > 1 && (
                                      <div className="flex flex-wrap items-center gap-1">
                                        <span className="text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8] mr-0.5">
                                          Status:
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setClinicStatusFilter('All')}
                                          className={`px-2 py-0.5 text-[11px] font-semibold rounded-md border transition-colors ${
                                            clinicStatusFilter === 'All'
                                              ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                              : 'bg-white dark:bg-[#0D1117] text-[#475569] dark:text-[#94A3B8] border-[#CBD5E1] dark:border-[#232A35] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                                          }`}
                                        >
                                          All ({activeRequestsAtClinic.length})
                                        </button>
                                        {presentStatuses.map((st) => {
                                          const cnt = activeRequestsAtClinic.filter(
                                            (r) => r.urgencyLevel === st
                                          ).length;
                                          const active = clinicStatusFilter === st;
                                          return (
                                            <button
                                              key={st}
                                              type="button"
                                              onClick={() => setClinicStatusFilter(st)}
                                              className={`px-2 py-0.5 text-[11px] font-semibold rounded-md border transition-colors ${
                                                active
                                                  ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                                  : 'bg-white dark:bg-[#0D1117] text-[#475569] dark:text-[#94A3B8] border-[#CBD5E1] dark:border-[#232A35] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                                              }`}
                                            >
                                              {st} ({cnt})
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}

                                    {presentBloodTypes.length > 1 && (
                                      <div className="flex flex-wrap items-center gap-1">
                                        <span className="text-[11px] font-semibold text-[#64748B] dark:text-[#94A3B8] mr-0.5">
                                          Type:
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => setClinicBloodTypeFilter('All')}
                                          className={`px-2 py-0.5 text-[11px] font-semibold rounded-md border transition-colors ${
                                            clinicBloodTypeFilter === 'All'
                                              ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                              : 'bg-white dark:bg-[#0D1117] text-[#475569] dark:text-[#94A3B8] border-[#CBD5E1] dark:border-[#232A35] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                                          }`}
                                        >
                                          All
                                        </button>
                                        {presentBloodTypes.map((bt) => {
                                          const cnt = activeRequestsAtClinic.filter(
                                            (r) => r.bloodTypeNeeded === bt
                                          ).length;
                                          const isCompat = isDonorCompatible(profile.bloodType, bt);
                                          const active = clinicBloodTypeFilter === bt;
                                          return (
                                            <button
                                              key={bt}
                                              type="button"
                                              onClick={() => setClinicBloodTypeFilter(bt)}
                                              className={`px-2 py-0.5 text-[11px] font-bold rounded-md border font-display inline-flex items-center gap-1 transition-colors ${
                                                active
                                                  ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                                                  : isCompat
                                                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
                                                    : 'bg-white dark:bg-[#0D1117] text-slate-700 dark:text-[#94A3B8] border-slate-200 dark:border-[#232A35] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                                              }`}
                                            >
                                              <span>{bt}</span>
                                              <span className="font-mono-tabular font-normal opacity-80">
                                                ({cnt})
                                              </span>
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                )}

                              {filteredClinicRequests.length === 0 ? (
                                <div className="p-4 rounded-xl border border-slate-200 dark:border-[#232A35] bg-slate-50 dark:bg-[#0D1117] text-center space-y-2">
                                  <p className="text-xs font-semibold text-slate-900 dark:text-[#F8FAFC]">
                                    {!showAllBloodTypes && baseClinic.requests.length > 0
                                      ? `No requests match your ${profile.bloodType} blood type`
                                      : 'No requests match the selected filters'}
                                  </p>
                                  <div className="flex flex-wrap items-center justify-center gap-2">
                                    {!showAllBloodTypes && baseClinic.requests.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => setShowAllBloodTypes(true)}
                                        className="bh-btn-primary bh-btn-tactical px-3 py-1.5 text-[11px] font-semibold rounded-lg"
                                      >
                                        Show All Active ({baseClinic.requests.length})
                                      </button>
                                    )}
                                    {(clinicStatusFilter !== 'All' ||
                                      clinicBloodTypeFilter !== 'All') && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setClinicStatusFilter('All');
                                          setClinicBloodTypeFilter('All');
                                        }}
                                        className="bh-btn-primary bh-btn-neutral px-3 py-1.5 text-[11px] font-semibold rounded-lg"
                                      >
                                        Reset Filters
                                      </button>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                statusSectionsToRender.map((status) => {
                                  const sectionReqs = filteredClinicRequests.filter(
                                    (r) => r.urgencyLevel === status
                                  );
                                  const StatusIcon =
                                    status === 'Critical'
                                      ? AlertCircle
                                      : status === 'Urgent'
                                        ? Clock
                                        : Calendar;
                                  const statusHeaderTone =
                                    status === 'Critical'
                                      ? 'text-red-700 dark:text-red-400'
                                      : status === 'Urgent'
                                        ? 'text-amber-700 dark:text-amber-300'
                                        : 'text-slate-700 dark:text-[#94A3B8]';

                                  return (
                                    <section key={status} className="space-y-2">
                                      <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-100 dark:border-[#232A35]">
                                        <h3
                                          className={`font-sans text-[11px] font-bold uppercase tracking-wider inline-flex items-center gap-1 ${statusHeaderTone}`}
                                        >
                                          <StatusIcon className="w-3 h-3" />
                                          <span>{status} Status</span>
                                        </h3>
                                        <span className="text-[11px] font-mono-tabular text-slate-500 dark:text-[#94A3B8]">
                                          {sectionReqs.length} request
                                          {sectionReqs.length === 1 ? '' : 's'}
                                        </span>
                                      </div>

                                      <div className="space-y-2.5">
                                        {sectionReqs.map((req) => {
                                          const pledge = myPledges[req.id];
                                          const declinedInfo = declinedMap[req.id];
                                          const isPledged =
                                            pledge?.status === 'pledged' ||
                                            pledge?.status === 'on_the_way';
                                          const hasOtherActivePledge = Boolean(
                                            activePledge && activePledge.requestId !== req.id
                                          );
                                          const isDeclinedByRequester = pledge?.status === 'declined';
                                          const isOnTheWay = pledge?.status === 'on_the_way';
                                          const isOwnRequest = req.requesterId === profile.uid;
                                          const compatibleWithMe = isDonorCompatible(
                                            profile.bloodType,
                                            req.bloodTypeNeeded
                                          );
                                          const isExactMatch =
                                            req.bloodTypeNeeded === profile.bloodType;
                                          const alertCode = formatRequestCode(req);
                                          const matchCode = pledge
                                            ? formatMatchCode(pledge.matchCode, profile.uid)
                                            : null;

                                          return (
                                            <div
                                              key={req.id}
                                              className={`bh-card-shell lifeline-request-card rounded-xl overflow-hidden ${
                                                compatibleWithMe
                                                  ? ''
                                                  : 'opacity-90'
                                              }`}
                                            >
                                              <div className="p-3 space-y-2">
                                                <div className="flex items-start justify-between gap-2.5">
                                                  <div className="min-w-0 space-y-1">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                      <span
                                                        className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold border ${
                                                          isExactMatch
                                                            ? 'bg-[#ECFDF5] dark:bg-[#0F2A24] text-[#047857] dark:text-[#34D399] border-[#A7F3D0] dark:border-[#1E4D40]'
                                                            : compatibleWithMe
                                                              ? 'bg-[#ECFDF5]/70 dark:bg-[#0F2A24]/70 text-[#0F766E] dark:text-[#2DD4BF] border-[#A7F3D0]/80 dark:border-[#1E4D40]'
                                                              : 'bg-[#F8FAFC] dark:bg-[#1B212A] text-[#475569] dark:text-[#94A3B8] border-[#E2E8F0] dark:border-[#2B3340]'
                                                        }`}
                                                      >
                                                        {isExactMatch
                                                          ? `Exact (${profile.bloodType})`
                                                          : compatibleWithMe
                                                            ? `Compatible (${profile.bloodType})`
                                                            : `Incompatible`}
                                                      </span>
                                                      <span className="px-1.5 py-0.5 rounded-md bg-[#F8FAFC] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[10px] font-mono-tabular text-[#475569] dark:text-[#CBD5E1]">
                                                        Ref {alertCode}
                                                      </span>
                                                    </div>
                                                    <div className="text-[11px] font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                                      {req.unitsRemaining} of {req.unitsRequired} unit
                                                      {req.unitsRequired === 1 ? '' : 's'} left
                                                      {(req.pledgedCount ?? 0) > 0 && (
                                                        <>
                                                          {' · '}
                                                          <span className="text-[#047857] dark:text-[#34D399]">
                                                            {req.pledgedCount} responding
                                                          </span>
                                                        </>
                                                      )}
                                                      {' · '}
                                                      <span className="font-sans font-normal text-[#64748B] dark:text-[#94A3B8]">
                                                        {formatTimeAgo(req.createdAt)}
                                                      </span>
                                                    </div>
                                                  </div>

                                                  <div
                                                    className={`w-9 h-9 rounded-lg flex items-center justify-center font-display font-extrabold text-xs shrink-0 border shadow-xs ${
                                                      req.urgencyLevel === 'Critical'
                                                        ? 'bg-gradient-to-br from-[#EF4444] to-[#DC2626] border-[#B91C1C] text-white'
                                                        : 'bg-[#F8FAFC] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC]'
                                                    }`}
                                                  >
                                                    {req.bloodTypeNeeded}
                                                  </div>
                                                </div>

                                                {req.urgencyLevel === 'Scheduled' && req.scheduledFor && (
                                                  <div className="inline-flex items-center gap-1.5 text-[11px] font-mono-tabular text-[#0F172A] dark:text-[#CBD5E1] bg-[#F8FAFC] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] px-2 py-1 rounded-md">
                                                    <Calendar className="w-3 h-3 text-[#64748B] dark:text-[#94A3B8] shrink-0" />
                                                    <span>
                                                      Scheduled for:{' '}
                                                      <strong className="font-semibold">
                                                        {formatScheduledDateTime(req.scheduledFor)}
                                                      </strong>
                                                    </span>
                                                  </div>
                                                )}
                                                {req.patientName && (
                                                  <p className="text-[11px] font-medium text-[#334155] dark:text-[#CBD5E1]">
                                                    Patient: <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">{req.patientName}</span>
                                                  </p>
                                                )}
                                                <p className="text-xs text-[#334155] dark:text-[#CBD5E1] leading-snug">
                                                  {req.medicalReason}
                                                </p>
                                                {req.arrivalNote && (
                                                  <p className="text-[11px] text-[#475569] dark:text-[#94A3B8]">
                                                    Check-in:{' '}
                                                    <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                                                      {req.arrivalNote}
                                                    </span>
                                                  </p>
                                                )}
                                              </div>

                                              <div className="px-3 py-2 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35]">
                                                {isOwnRequest ? (
                                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                                    <span className="text-[#64748B] dark:text-[#94A3B8]">
                                                      Your alert
                                                    </span>
                                                    <button
                                                      type="button"
                                                      onClick={() => void handleShareRequest(req)}
                                                      className="bh-btn-primary bh-btn-neutral px-2.5 py-1 font-semibold rounded-lg inline-flex items-center gap-1"
                                                    >
                                                      <Share2 className="w-3 h-3" />
                                                      Share
                                                    </button>
                                                  </div>
                                                ) : isPledged ? (
                                                  <div className="space-y-2 text-[11px]">
                                                    <div className="flex flex-wrap items-center justify-between gap-1">
                                                      <span className="font-semibold text-[#047857] dark:text-[#34D399] inline-flex items-center gap-1">
                                                        <CheckCircle2 className="w-3.5 h-3.5" />
                                                        {isOnTheWay
                                                          ? `On the way (~${pledge.etaMinutes || 15}m)`
                                                          : 'Pledged'}
                                                      </span>
                                                      <span className="font-mono-tabular font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                                        ID: {matchCode}
                                                      </span>
                                                    </div>
                                                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                                                      <div className="flex items-center gap-1">
                                                        {ETA_OPTIONS.map((mins) => (
                                                          <button
                                                            key={mins}
                                                            type="button"
                                                            disabled={busyRequestId === req.id}
                                                            onClick={() => void handleUpdateEta(req, mins)}
                                                            className={`bh-btn-primary px-2 py-1 font-semibold rounded-lg border font-mono-tabular ${
                                                              isOnTheWay && pledge.etaMinutes === mins
                                                                ? 'bg-emerald-700 text-white border-emerald-700'
                                                                : 'bh-btn-neutral'
                                                            }`}
                                                          >
                                                            {mins}m
                                                          </button>
                                                        ))}
                                                      </div>
                                                      <button
                                                        type="button"
                                                        disabled={busyRequestId === req.id}
                                                        onClick={() => void handleWithdrawPledge(req)}
                                                        className="bh-btn-primary bh-btn-neutral px-2.5 py-1 font-semibold rounded-lg"
                                                      >
                                                        Withdraw
                                                      </button>
                                                    </div>
                                                  </div>
                                                ) : isDeclinedByRequester ? (
                                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                                    <span className="font-semibold text-[#DC2626] dark:text-[#F87171]">
                                                      Declined by requester
                                                    </span>
                                                    <button
                                                      type="button"
                                                      onClick={() => void handleShareRequest(req)}
                                                      className="bh-btn-primary bh-btn-neutral px-2.5 py-1 font-semibold rounded-lg inline-flex items-center gap-1"
                                                    >
                                                      <Share2 className="w-3 h-3" />
                                                      Share
                                                    </button>
                                                  </div>
                                                ) : declinedInfo ? (
                                                  <div className="flex items-center justify-between gap-2 text-[11px]">
                                                    <span className="text-[#64748B] dark:text-[#94A3B8] truncate">
                                                      Declined · {declinedInfo.reason}
                                                    </span>
                                                    <button
                                                      type="button"
                                                      disabled={busyRequestId === req.id}
                                                      onClick={() => void handleRestoreDeclined(req)}
                                                      className="bh-btn-primary bh-btn-neutral px-2.5 py-1 font-semibold rounded-lg shrink-0"
                                                    >
                                                      Restore
                                                    </button>
                                                  </div>
                                                ) : (
                                                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                                                    <button
                                                      type="button"
                                                      onClick={() => void handleShareRequest(req)}
                                                      className="bh-btn-primary bh-btn-neutral min-h-[32px] px-2.5 py-1 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1"
                                                    >
                                                      <Share2 className="w-3 h-3" />
                                                      Share
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => openDeclineModal(req)}
                                                      className="bh-btn-primary bh-btn-neutral min-h-[32px] px-2.5 py-1 text-[11px] font-semibold rounded-lg inline-flex items-center gap-1"
                                                    >
                                                      <XCircle className="w-3 h-3" />
                                                      Decline
                                                    </button>
                                                    <button
                                                      type="button"
                                                      disabled={isOnCooldown || hasOtherActivePledge || !compatibleWithMe}
                                                      title={
                                                        hasOtherActivePledge && activePledge
                                                          ? `You already have an active pledge at ${activePledge.hospitalName}. Withdraw it first to pledge here.`
                                                          : undefined
                                                      }
                                                      onClick={() => openPledgeModal(req)}
                                                      className="bh-btn-primary bh-btn-crimson min-h-[32px] px-3 py-1 text-[11px] font-semibold rounded-lg disabled:shadow-none disabled:border-transparent disabled:bg-slate-200 dark:disabled:bg-[#232A35] disabled:text-slate-500 whitespace-nowrap"
                                                    >
                                                      {isOnCooldown
                                                        ? `Recovery (${cooldownDays}d)`
                                                        : hasOtherActivePledge
                                                          ? '1 Active Pledge'
                                                          : 'I Can Donate'}
                                                    </button>
                                                  </div>
                                                )}
                                              </div>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </section>
                                  );
                                })
                              )}
                            </div>
                          </div>
                        </div>

                        {confirmPledgeReq && (
                          <div
                            role="dialog"
                            aria-modal="true"
                            aria-label="Pre-donation readiness and pledge"
                            onClick={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onTouchStart={(e) => e.stopPropagation()}
                            onWheel={(e) => e.stopPropagation()}
                            className="absolute inset-0 z-[1110] flex items-center justify-center p-2 sm:p-3"
                          >
                            <div
                              onClick={() => !pledgeBusy && setConfirmPledgeReq(null)}
                              className="absolute inset-0 bg-slate-900/50 dark:bg-black/70"
                              aria-hidden="true"
                            />
                            <div className="relative z-10 w-full h-full bg-white dark:bg-[#11151B] border border-[#CFD7E2] dark:border-[#2B3340] rounded-xl flex flex-col overflow-hidden shadow-2xl transition-colors duration-150">
                              <div className="px-3.5 py-2.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-2.5 shrink-0">
                                <div className="min-w-0">
                                  <p className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                                    Alert {formatRequestCode(confirmPledgeReq)} ·{' '}
                                    {confirmPledgeReq.bloodTypeNeeded} needed
                                    {confirmPledgeReq.urgencyLevel === 'Scheduled' &&
                                    confirmPledgeReq.scheduledFor
                                      ? ` · ${formatScheduledDateTime(confirmPledgeReq.scheduledFor)}`
                                      : ''}
                                  </p>
                                  <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                                    Pre-donation readiness &amp; pledge
                                  </h2>
                                  <p className="text-[11px] text-[#475569] dark:text-[#94A3B8] truncate">
                                    <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                                      {confirmPledgeReq.hospitalName}
                                    </strong>
                                    {confirmPledgeReq.patientName
                                      ? ` · Patient: ${confirmPledgeReq.patientName}`
                                      : ''}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  disabled={pledgeBusy}
                                  onClick={() => setConfirmPledgeReq(null)}
                                  aria-label="Close donation pledge dialog"
                                  className="bh-btn-primary bh-btn-neutral min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg disabled:opacity-50 shrink-0"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                      Quick Eligibility Check
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEligibilityChecks(
                                          PRE_PLEDGE_CHECKLIST.map(
                                            () => !eligibilityChecks.every(Boolean)
                                          )
                                        )
                                      }
                                      className={`px-2 py-0.5 text-[11px] font-semibold rounded-lg border transition-colors duration-200 whitespace-nowrap ${
                                        eligibilityChecks.every(Boolean)
                                          ? 'bg-[#ECFDF5] dark:bg-[#0F2A24] text-[#047857] dark:text-[#34D399] border-[#A7F3D0] dark:border-[#1E4D40]'
                                          : 'bg-[#F8FAFC] dark:bg-[#1B212A] text-[#0F172A] dark:text-[#F8FAFC] border-[#CBD5E1] dark:border-[#2B3340] hover:bg-[#F1F5F9] dark:hover:bg-[#232B36]'
                                      }`}
                                    >
                                      {eligibilityChecks.every(Boolean) ? 'Uncheck All' : 'Check All'}
                                    </button>
                                  </div>
                                  {PRE_PLEDGE_CHECKLIST.map((item, idx) => (
                                    <label
                                      key={item}
                                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors duration-200 ${
                                        eligibilityChecks[idx]
                                          ? 'bg-[#ECFDF5]/60 dark:bg-[#0F2A24]/70 border-[#A7F3D0] dark:border-[#1E4D40]'
                                          : 'bg-[#F8FAFC] dark:bg-[#0D1117] border-[#E2E8F0] dark:border-[#232A35] hover:border-[#CBD5E1] dark:hover:border-[#343E4E]'
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={eligibilityChecks[idx]}
                                        onChange={(e) => {
                                          const next = [...eligibilityChecks];
                                          next[idx] = e.target.checked;
                                          setEligibilityChecks(next);
                                        }}
                                        className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 dark:border-[#2B3340] text-red-600 focus:ring-red-600"
                                      />
                                      <span className="text-[11px] text-[#334155] dark:text-[#CBD5E1] leading-snug">
                                        {item}
                                      </span>
                                    </label>
                                  ))}
                                </div>

                                <div className="space-y-1.5">
                                  <div className="text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                    Estimated Arrival (shared with requester)
                                  </div>
                                  <div className="flex flex-wrap gap-1.5">
                                    {ETA_OPTIONS.map((mins) => (
                                      <button
                                        key={mins}
                                        type="button"
                                        onClick={() => setSelectedEtaMinutes(mins)}
                                        className={`bh-btn-primary min-h-[32px] px-2.5 py-1 text-[11px] font-semibold rounded-lg font-mono-tabular whitespace-nowrap ${
                                          selectedEtaMinutes === mins ? 'bh-btn-tactical' : 'bh-btn-neutral'
                                        }`}
                                      >
                                        ~{mins} min
                                      </button>
                                    ))}
                                    <button
                                      type="button"
                                      onClick={() => setSelectedEtaMinutes(null)}
                                      className={`bh-btn-primary min-h-[32px] px-2.5 py-1 text-[11px] font-semibold rounded-lg whitespace-nowrap ${
                                        selectedEtaMinutes === null ? 'bh-btn-tactical' : 'bh-btn-neutral'
                                      }`}
                                    >
                                      Coordinate by phone
                                    </button>
                                  </div>
                                </div>

                                <div className="p-2.5 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] text-[11px] text-[#475569] dark:text-[#94A3B8] leading-snug">
                                  Your name (
                                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                                    {profile.fullName}
                                  </strong>
                                  ), blood type (
                                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                                    {profile.bloodType}
                                  </strong>
                                  ), phone (
                                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                                    {profile.phoneNumber}
                                  </strong>
                                  ), and a Match ID will be shared strictly with{' '}
                                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                                    {confirmPledgeReq.hospitalName}
                                  </strong>
                                  .
                                </div>
                              </div>

                              <div className="px-3.5 py-2.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const target = confirmPledgeReq;
                                    setConfirmPledgeReq(null);
                                    void handleShareRequest(target);
                                  }}
                                  className="text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] hover:underline inline-flex items-center gap-1"
                                >
                                  <Share2 className="w-3 h-3" />
                                  Share Alert
                                </button>
                                <div className="flex items-center gap-1.5 ml-auto">
                                  <button
                                    type="button"
                                    disabled={pledgeBusy}
                                    onClick={() => setConfirmPledgeReq(null)}
                                    className="bh-btn-primary bh-btn-neutral min-h-[34px] px-3 py-1 text-[11px] font-semibold rounded-lg"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={pledgeBusy || !eligibilityChecks.every(Boolean)}
                                    onClick={handleConfirmPledge}
                                    className="bh-btn-primary bh-btn-crimson min-h-[34px] px-3.5 py-1 text-[11px] font-semibold rounded-lg disabled:shadow-none disabled:border-transparent disabled:bg-slate-200 dark:disabled:bg-[#232A35] disabled:text-slate-500 whitespace-nowrap"
                                  >
                                    {pledgeBusy ? 'Sending...' : 'Confirm & Share Match ID'}
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}

                        {declineTargetReq && (
                          <div
                            role="dialog"
                            aria-modal="true"
                            aria-label="Decline blood request"
                            onClick={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onTouchStart={(e) => e.stopPropagation()}
                            onWheel={(e) => e.stopPropagation()}
                            className="absolute inset-0 z-[1115] flex items-center justify-center p-2 sm:p-3"
                          >
                            <div
                              onClick={() => !submittingDecline && setDeclineTargetReq(null)}
                              className="absolute inset-0 bg-slate-900/50 dark:bg-black/70"
                              aria-hidden="true"
                            />
                            <div className="relative z-10 w-full h-full bg-white dark:bg-[#11151B] border border-[#CFD7E2] dark:border-[#2B3340] rounded-xl flex flex-col overflow-hidden shadow-2xl transition-colors duration-150">
                              <div className="px-3.5 py-2.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-2.5 shrink-0">
                                <div className="min-w-0">
                                  <p className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                                    Alert {formatRequestCode(declineTargetReq)} ·{' '}
                                    {declineTargetReq.bloodTypeNeeded} needed
                                    {declineTargetReq.urgencyLevel === 'Scheduled' &&
                                    declineTargetReq.scheduledFor
                                      ? ` · Scheduled: ${formatScheduledDateTime(declineTargetReq.scheduledFor)}`
                                      : ''}
                                  </p>
                                  <h2 className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                                    Decline blood request
                                  </h2>
                                  <p className="text-[11px] text-[#475569] dark:text-[#94A3B8] truncate">
                                    Alert from{' '}
                                    <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                                      {declineTargetReq.hospitalName}
                                    </strong>
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  disabled={submittingDecline}
                                  onClick={() => setDeclineTargetReq(null)}
                                  aria-label="Close decline request dialog"
                                  className="bh-btn-primary bh-btn-neutral min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg disabled:opacity-50 shrink-0"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>

                              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                                <div>
                                  <label
                                    htmlFor="map-decline-reason-select"
                                    className="block text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                                  >
                                    Reason for declining
                                  </label>
                                  <select
                                    id="map-decline-reason-select"
                                    value={declineReasonChoice}
                                    onChange={(e) => setDeclineReasonChoice(e.target.value)}
                                    className="bh-input w-full min-h-[38px] px-2.5 py-1.5 text-xs bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                                  >
                                    <option value="" disabled>
                                      Select a reason...
                                    </option>
                                    {DECLINE_REASON_OPTIONS.map((reason) => (
                                      <option key={reason} value={reason}>
                                        {reason}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                {declineReasonChoice === 'Other' && (
                                  <div>
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                      <label
                                        htmlFor="map-decline-custom-reason"
                                        className="text-[11px] font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                                      >
                                        Write your reason
                                      </label>
                                      <span className="text-[10px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                                        {customDeclineReason.length} / {DECLINE_CUSTOM_REASON_MAX}
                                      </span>
                                    </div>
                                    <textarea
                                      id="map-decline-custom-reason"
                                      rows={3}
                                      maxLength={DECLINE_CUSTOM_REASON_MAX}
                                      value={customDeclineReason}
                                      onChange={(e) =>
                                        setCustomDeclineReason(
                                          e.target.value.slice(0, DECLINE_CUSTOM_REASON_MAX)
                                        )
                                      }
                                      placeholder="Write your reason (up to 200 characters)..."
                                      className="bh-input w-full px-2.5 py-2 text-xs bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#64748B] focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444] resize-none"
                                    />
                                  </div>
                                )}
                              </div>

                              <div className="px-3.5 py-2.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-end gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={submittingDecline}
                                  onClick={() => setDeclineTargetReq(null)}
                                  className="bh-btn-primary bh-btn-neutral min-h-[34px] px-3 py-1 text-[11px] font-semibold rounded-lg"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={
                                    submittingDecline ||
                                    !declineReasonChoice ||
                                    (declineReasonChoice === 'Other' &&
                                      !customDeclineReason.trim())
                                  }
                                  onClick={() => void handleConfirmDecline()}
                                  className="bh-btn-primary bh-btn-crimson min-h-[34px] px-3.5 py-1 text-[11px] font-semibold rounded-lg disabled:shadow-none disabled:border-transparent disabled:bg-slate-200 dark:disabled:bg-[#232A35] disabled:text-slate-500 whitespace-nowrap"
                                >
                                  {submittingDecline ? 'Declining...' : 'Confirm Decline'}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()
                : null}
              </>
            }
          />
        </div>
      </div>

      {/* Pre-Pledge Eligibility Check & Coordination Modal (renders inside map overlay when multi-alerts clinic overlay is open) */}
      <AnimatedModal
        item={!openClinicModalData ? confirmPledgeReq : null}
        onClose={() => setConfirmPledgeReq(null)}
        closeDisabled={Boolean(confirmPledgeReq && busyRequestId === confirmPledgeReq.id)}
        zIndexClass="z-[60]"
        ariaLabel="Pre-donation readiness and pledge"
      >
        {(activeReq) => (
          <div className="bh-bezel max-w-lg w-full">
            <div className="bh-card-shell rounded-[13px] max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
              <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
                <p className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] mb-1">
                  Alert {formatRequestCode(activeReq)} · {activeReq.bloodTypeNeeded} needed
                  {activeReq.urgencyLevel === 'Scheduled' && activeReq.scheduledFor
                    ? ` · ${formatScheduledDateTime(activeReq.scheduledFor)}`
                    : ''}
                </p>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  Pre-donation readiness &amp; pledge
                </h2>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed mt-1">
                  Confirm readiness below so{' '}
                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{activeReq.hospitalName}</strong>
                  {activeReq.patientName ? (
                    <>
                      {' '}
                      (for patient <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{activeReq.patientName}</strong>)
                    </>
                  ) : null}{' '}
                  receives an accurate donor match with your unique Match ID.
                </p>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {/* Pre-Pledge Eligibility Checklist */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      Quick Eligibility Check
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setEligibilityChecks(
                          PRE_PLEDGE_CHECKLIST.map(() => !eligibilityChecks.every(Boolean))
                        )
                      }
                      className={`px-2.5 py-1 text-xs font-semibold rounded-lg border transition-colors duration-200 whitespace-nowrap ${
                        eligibilityChecks.every(Boolean)
                          ? 'bg-[#ECFDF5] dark:bg-[#0F2A24] text-[#047857] dark:text-[#34D399] border-[#A7F3D0] dark:border-[#1E4D40]'
                          : 'bg-[#F8FAFC] dark:bg-[#1B212A] text-[#0F172A] dark:text-[#F8FAFC] border-[#CBD5E1] dark:border-[#2B3340] hover:bg-[#F1F5F9] dark:hover:bg-[#232B36]'
                      }`}
                    >
                      {eligibilityChecks.every(Boolean) ? 'Uncheck All' : 'Check All'}
                    </button>
                  </div>
                  {PRE_PLEDGE_CHECKLIST.map((item, idx) => (
                    <label
                      key={item}
                      className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors duration-200 ${
                        eligibilityChecks[idx]
                          ? 'bg-[#ECFDF5]/60 dark:bg-[#0F2A24]/70 border-[#A7F3D0] dark:border-[#1E4D40]'
                          : 'bg-[#F8FAFC] dark:bg-[#0D1117] border-[#E2E8F0] dark:border-[#232A35] hover:border-[#CBD5E1] dark:hover:border-[#343E4E]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={eligibilityChecks[idx]}
                        onChange={(e) => {
                          const next = [...eligibilityChecks];
                          next[idx] = e.target.checked;
                          setEligibilityChecks(next);
                        }}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-[#2B3340] text-red-600 focus:ring-red-600"
                      />
                      <span className="text-xs text-[#334155] dark:text-[#CBD5E1] leading-relaxed">
                        {item}
                      </span>
                    </label>
                  ))}
                </div>

                {/* Arrival Plan / Initial ETA */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    Estimated Arrival (shared with requester)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {ETA_OPTIONS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => setSelectedEtaMinutes(mins)}
                        className={`bh-btn-primary min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg font-mono-tabular whitespace-nowrap ${
                          selectedEtaMinutes === mins ? 'bh-btn-tactical' : 'bh-btn-neutral'
                        }`}
                      >
                        On my way (~{mins} min)
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setSelectedEtaMinutes(null)}
                      className={`bh-btn-primary min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap ${
                        selectedEtaMinutes === null ? 'bh-btn-tactical' : 'bh-btn-neutral'
                      }`}
                    >
                      Coordinate by phone
                    </button>
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#E2E8F0] dark:border-[#232A35] text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                  Your name (<strong className="text-[#0F172A] dark:text-[#F8FAFC]">{profile.fullName}</strong>), blood type (<strong className="text-[#0F172A] dark:text-[#F8FAFC]">{profile.bloodType}</strong>), phone (<strong className="text-[#0F172A] dark:text-[#F8FAFC]">{profile.phoneNumber}</strong>), and a unique Match ID will be shared strictly with <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{activeReq.hospitalName}</strong>.
                </div>
              </div>

              <div className="px-5 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    const target = activeReq;
                    setConfirmPledgeReq(null);
                    void handleShareRequest(target);
                  }}
                  className="text-xs font-semibold text-[#475569] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] hover:underline inline-flex items-center gap-1.5"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Not eligible today? Share Alert
                </button>

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    disabled={busyRequestId === activeReq.id}
                    onClick={() => setConfirmPledgeReq(null)}
                    className="bh-btn-primary bh-btn-neutral min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={
                      busyRequestId === activeReq.id || !eligibilityChecks.every(Boolean)
                    }
                    onClick={handleConfirmPledge}
                    className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:shadow-none disabled:border-transparent disabled:bg-slate-200 dark:disabled:bg-[#232A35] disabled:text-slate-500 whitespace-nowrap"
                  >
                    {busyRequestId === activeReq.id
                      ? 'Sending Pledge...'
                      : 'Confirm & Share Match ID'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>

      {/* Decline Blood Request Reason Modal (renders inside map overlay when multi-alerts clinic overlay is open) */}
      <AnimatedModal
        item={!openClinicModalData ? declineTargetReq : null}
        onClose={() => setDeclineTargetReq(null)}
        closeDisabled={submittingDecline}
        zIndexClass="z-[60]"
        ariaLabel="Decline blood request"
      >
        {(activeDeclineReq) => (
          <div className="bh-bezel max-w-md w-full">
            <div className="bh-card-shell rounded-[13px] max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
              <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
                <p className="text-xs font-mono-tabular text-[#64748B] dark:text-[#94A3B8] mb-1">
                  Alert {formatRequestCode(activeDeclineReq)} · {activeDeclineReq.bloodTypeNeeded} needed
                  {activeDeclineReq.urgencyLevel === 'Scheduled' && activeDeclineReq.scheduledFor
                    ? ` · Scheduled: ${formatScheduledDateTime(activeDeclineReq.scheduledFor)}`
                    : ''}
                </p>
                <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                  Decline blood request
                </h2>
                <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed mt-1">
                  Let us know why you&rsquo;re declining the alert from{' '}
                  <strong className="text-[#0F172A] dark:text-[#F8FAFC]">
                    {activeDeclineReq.hospitalName}
                  </strong>.
                </p>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-3">
                <div>
                  <label
                    htmlFor="decline-reason-select"
                    className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-1.5"
                  >
                    Reason for declining
                  </label>
                  <select
                    id="decline-reason-select"
                    value={declineReasonChoice}
                    onChange={(e) => setDeclineReasonChoice(e.target.value)}
                    className="bh-input w-full min-h-[40px] px-3 py-2 text-xs sm:text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-red-600/20 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                  >
                    <option value="" disabled>
                      Select a reason...
                    </option>
                    {DECLINE_REASON_OPTIONS.map((reason) => (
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
                        htmlFor="decline-custom-reason"
                        className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                      >
                        Write your reason
                      </label>
                      <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                        {customDeclineReason.length} / {DECLINE_CUSTOM_REASON_MAX}
                      </span>
                    </div>
                    <textarea
                      id="decline-custom-reason"
                      rows={3}
                      maxLength={DECLINE_CUSTOM_REASON_MAX}
                      value={customDeclineReason}
                      onChange={(e) =>
                        setCustomDeclineReason(e.target.value.slice(0, DECLINE_CUSTOM_REASON_MAX))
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
                  onClick={() => setDeclineTargetReq(null)}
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
                  onClick={() => void handleConfirmDecline()}
                  className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg disabled:shadow-none disabled:border-transparent disabled:bg-slate-200 dark:disabled:bg-[#232A35] disabled:text-slate-500 whitespace-nowrap"
                >
                  {submittingDecline ? 'Declining...' : 'Confirm Decline'}
                </button>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}
