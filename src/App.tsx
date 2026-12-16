import { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { geohashForLocation } from 'geofire-common';
import {
  Activity,
  AlertCircle,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  Droplet,
  LogOut,
  PlusCircle,
  Radar,
  RefreshCw,
  ShoppingBag,
  User as UserIcon,
  X,
} from 'lucide-react';
import { ADMIN_EMAIL, ADMIN_UID, auth, db, handleFirestoreError, OperationType } from './firebase.ts';
import {
  createInitialBloodInventory,
  formatRequestCode,
  getCooldownDaysRemaining,
  isValidPhoneNumber,
  VALIDATION_LIMITS,
} from './utils/bloodCompatibility.ts';
import { isWithinPakistan, PAKISTAN_CENTER } from './utils/geolocation.ts';
import {
  isBloodBankRole,
  isPersonalRole,
  type BloodBankRecord,
  type BloodBankTransaction,
  type BloodOrder,
  type BloodRequest,
  type BloodType,
  type DonorCooldown,
  type DonorPledgeMirror,
  type HospitalVerificationRequest,
  type UserProfile,
} from './types.ts';
import {
  clearPendingHospitalApplication,
  getPendingHospitalApplication,
  submitHospitalVerificationApplication,
} from './utils/pendingHospitalApplication.ts';
import { AccountSidebar } from './components/AccountSidebar.tsx';
import { AdminDashboardView } from './components/AdminDashboardView.tsx';
import { AuthView } from './components/AuthView.tsx';
import { BloodBankActivityView } from './components/BloodBankActivityView.tsx';
import { BloodBankDashboardView } from './components/BloodBankDashboardView.tsx';
import { BloodBankDirectTradeView } from './components/BloodBankDirectTradeView.tsx';
import { BloodBanksView } from './components/BloodBanksView.tsx';
import { BrandLogo } from './components/BrandLogo.tsx';
import { CursorTooltip } from './components/CursorTooltip.tsx';
import { DonorRadarView } from './components/DonorRadarView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { HospitalLocationSetupModal } from './components/HospitalLocationSetupModal.tsx';
import { HospitalPendingApprovalView } from './components/HospitalPendingApprovalView.tsx';
import { MyActivityView } from './components/MyActivityView.tsx';
import { ProfileForm } from './components/ProfileForm.tsx';
import { ProfileView } from './components/ProfileView.tsx';
import { RequestBloodView } from './components/RequestBloodView.tsx';
import { ThemeProvider, ThemeToggle } from './utils/theme.tsx';

const HOSPITAL_LOC_PROMPT_PREFIX = 'bloodhub_hospital_loc_prompt_seen_';

type NavTab =
  | 'radar'
  | 'blood_banks'
  | 'request'
  | 'bank_orders'
  | 'bank_inventory'
  | 'bank_trade'
  | 'bank_alerts'
  | 'activity'
  | 'profile';

function LifelineApp() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [emailVerifiedTick, setEmailVerifiedTick] = useState(0);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [profileSyncError, setProfileSyncError] = useState<string | null>(null);
  const [hasAdminDoc, setHasAdminDoc] = useState(false);
  const [adminCheckReady, setAdminCheckReady] = useState(false);
  const [hospitalRequest, setHospitalRequest] = useState<HospitalVerificationRequest | null>(null);
  const [hospitalRequestLoaded, setHospitalRequestLoaded] = useState(false);
  const [cooldown, setCooldown] = useState<DonorCooldown | null>(null);
  const [isVerifiedHospital, setIsVerifiedHospital] = useState(false);
  const [myPledges, setMyPledges] = useState<Record<string, DonorPledgeMirror>>({});
  const [stalePledgeRequestIds, setStalePledgeRequestIds] = useState<Set<string>>(() => new Set());
  const [myRequests, setMyRequests] = useState<BloodRequest[]>([]);
  const [requestsError, setRequestsError] = useState<string | null>(null);
  const [myOrders, setMyOrders] = useState<BloodOrder[]>([]);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const [directTransactions, setDirectTransactions] = useState<BloodBankTransaction[]>([]);
  const [transactionsError, setTransactionsError] = useState<string | null>(null);
  const [outgoingBankOrders, setOutgoingBankOrders] = useState<BloodOrder[]>([]);
  const [outgoingOrdersError, setOutgoingOrdersError] = useState<string | null>(null);
  const [bankDoc, setBankDoc] = useState<BloodBankRecord | null>(null);
  const [bankLoading, setBankLoading] = useState(true);
  const [bankError, setBankError] = useState<string | null>(null);
  const [prefillAlertBloodType, setPrefillAlertBloodType] = useState<BloodType | null>(null);
  const [prefillAlertReason, setPrefillAlertReason] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('radar');
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sharedAlertId, setSharedAlertId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('alert');
    return raw && /^[a-zA-Z0-9_-]{1,128}$/.test(raw) ? raw : null;
  });
  const [nonDonorSharedBanner, setNonDonorSharedBanner] = useState<string | null>(null);
  const [hospitalLocPromptDismissed, setHospitalLocPromptDismissed] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);
  const handledNonDonorAlertRef = useRef<string | null>(null);
  const attemptedBankInitUidRef = useRef<string | null>(null);

  const isBloodBankAccount = Boolean(profile && isBloodBankRole(profile.role));
  const canAccessDonorFeatures = Boolean(profile && isPersonalRole(profile.role));

  // Keep Blood Banks on Blood Bank tabs (default Incoming Orders) and Personal users on Personal tabs
  useEffect(() => {
    if (!profile) return;
    if (
      isBloodBankAccount &&
      (activeTab === 'radar' || activeTab === 'blood_banks' || activeTab === 'request')
    ) {
      setActiveTab('bank_orders');
    } else if (
      !isBloodBankAccount &&
      (activeTab === 'bank_orders' ||
        activeTab === 'bank_inventory' ||
        activeTab === 'bank_trade' ||
        activeTab === 'bank_alerts')
    ) {
      setActiveTab('radar');
    }
  }, [profile, isBloodBankAccount, activeTab]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setProfile(null);
        setProfileLoaded(false);
        setProfileSyncError(null);
        setHasAdminDoc(false);
        setAdminCheckReady(false);
        setHospitalRequest(null);
        setHospitalRequestLoaded(false);
        setCooldown(null);
        setIsVerifiedHospital(false);
        setMyPledges({});
        setStalePledgeRequestIds(new Set());
        setMyRequests([]);
        setRequestsError(null);
        setMyOrders([]);
        setOrdersError(null);
        setDirectTransactions([]);
        setTransactionsError(null);
        setOutgoingBankOrders([]);
        setOutgoingOrdersError(null);
        setBankDoc(null);
        setBankLoading(true);
        setBankError(null);
        setPrefillAlertBloodType(null);
        setPrefillAlertReason(null);
        setActiveTab('radar');
        setAccountMenuOpen(false);
        setMobileSidebarOpen(false);
        setHospitalLocPromptDismissed(false);
        setNonDonorSharedBanner(null);
        handledNonDonorAlertRef.current = null;
        attemptedBankInitUidRef.current = null;
      }
    });
    return () => unsubscribe();
  }, []);

  const isPrimaryAdmin = Boolean(
    user &&
      (user.uid === ADMIN_UID ||
        (user.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()))
  );
  const isVerifiedAuth = Boolean(user && (user.emailVerified || user.uid === ADMIN_UID));

  // Resolve secondary admins stored in /admins/{uid}
  useEffect(() => {
    if (!authReady || !user) {
      setHasAdminDoc(false);
      setAdminCheckReady(false);
      return;
    }
    if (isPrimaryAdmin || !user.emailVerified) {
      setHasAdminDoc(false);
      setAdminCheckReady(true);
      return;
    }

    let cancelled = false;
    setAdminCheckReady(false);
    void getDoc(doc(db, 'admins', user.uid))
      .then((snap) => {
        if (cancelled) return;
        setHasAdminDoc(snap.exists());
        setAdminCheckReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setHasAdminDoc(false);
        setAdminCheckReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [authReady, user, isPrimaryAdmin, emailVerifiedTick]);

  const isEffectiveAdmin = isPrimaryAdmin || (Boolean(user?.emailVerified) && hasAdminDoc);

  // Subscribe to user profile, cooldown, verified hospital status, and donor pledge mirrors (non-admin personal dashboard)
  useEffect(() => {
    if (!authReady || !user || !isVerifiedAuth || !adminCheckReady || isEffectiveAdmin) return;

    setProfileSyncError(null);

    const unsubProfile = onSnapshot(
      doc(db, 'users', user.uid),
      (snap) => {
        setProfileSyncError(null);
        if (snap.exists()) {
          const data = snap.data() as UserProfile;
          setProfile(data);
          if (user.email && data.email !== user.email) {
            void updateDoc(doc(db, 'users', user.uid), {
              email: user.email.slice(0, 254),
              updatedAt: serverTimestamp(),
            }).catch(() => {
              // Ignore silent backfill failure
            });
          }
        } else {
          setProfile(null);
        }
        setProfileLoaded(true);
      },
      (error) => {
        setProfileSyncError(
          error instanceof Error ? error.message : 'Unable to sync your profile right now.'
        );
        setProfileLoaded(true);
        try {
          handleFirestoreError(error, OperationType.GET, `users/${user.uid}`);
        } catch {
          // Surfaced via profileSyncError UI
        }
      }
    );

    const unsubCooldown = onSnapshot(
      doc(db, 'donor_cooldowns', user.uid),
      (snap) => {
        setCooldown(snap.exists() ? (snap.data() as DonorCooldown) : null);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, `donor_cooldowns/${user.uid}`);
        } catch {
          // Logged via handleFirestoreError
        }
      }
    );

    const unsubHospitalReq = onSnapshot(
      doc(db, 'hospital_verification_requests', user.uid),
      (snap) => {
        setHospitalRequest(
          snap.exists() ? (snap.data() as HospitalVerificationRequest) : null
        );
        setHospitalRequestLoaded(true);
      },
      (error) => {
        setHospitalRequestLoaded(true);
        try {
          handleFirestoreError(
            error,
            OperationType.GET,
            `hospital_verification_requests/${user.uid}`
          );
        } catch {
          // Logged via handleFirestoreError
        }
      }
    );

    const unsubVerified = onSnapshot(
      doc(db, 'verified_hospitals', user.uid),
      (snap) => {
        setIsVerifiedHospital(snap.exists());
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.GET, `verified_hospitals/${user.uid}`);
        } catch {
          // Logged via handleFirestoreError
        }
      }
    );

    const pledgesQuery = query(
      collection(db, 'users', user.uid, 'pledges'),
      where('donorId', '==', user.uid),
      limit(100)
    );
    const unsubPledges = onSnapshot(
      pledgesQuery,
      (snap) => {
        const map: Record<string, DonorPledgeMirror> = {};
        snap.docs.forEach((d) => {
          map[d.id] = { id: d.id, ...(d.data() as Omit<DonorPledgeMirror, 'id'>) };
        });
        setMyPledges(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, `users/${user.uid}/pledges`);
        } catch {
          // Logged via handleFirestoreError
        }
      }
    );

    const myRequestsQuery = query(
      collection(db, 'blood_requests'),
      where('requesterId', '==', user.uid),
      limit(100)
    );
    const unsubMyRequests = onSnapshot(
      myRequestsQuery,
      (snap) => {
        const rows = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BloodRequest, 'id'>),
          }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setMyRequests(rows);
        setRequestsError(null);
      },
      (error) => {
        setRequestsError(error instanceof Error ? error.message : 'Unable to sync your alerts.');
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_requests');
        } catch {
          // Surfaced via requestsError state
        }
      }
    );

    return () => {
      unsubProfile();
      unsubCooldown();
      unsubHospitalReq();
      unsubVerified();
      unsubPledges();
      unsubMyRequests();
    };
  }, [authReady, user, isVerifiedAuth, adminCheckReady, isEffectiveAdmin, emailVerifiedTick]);

  // Subscribe to /blood_orders (Personal users see their outgoing Buy/Exchange orders; Blood Banks see incoming orders)
  useEffect(() => {
    if (!authReady || !user || !isVerifiedAuth || !adminCheckReady || isEffectiveAdmin || !profile) {
      setMyOrders([]);
      setOrdersError(null);
      return;
    }

    const orderField = isBloodBankRole(profile.role) ? 'bloodBankId' : 'buyerId';
    const ordersQuery = query(
      collection(db, 'blood_orders'),
      where(orderField, '==', user.uid),
      limit(100)
    );
    const unsubOrders = onSnapshot(
      ordersQuery,
      (snap) => {
        const rows = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BloodOrder, 'id'>),
          }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setMyOrders(rows);
        setOrdersError(null);
      },
      (error) => {
        setOrdersError(error instanceof Error ? error.message : 'Unable to sync blood orders.');
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_orders');
        } catch {
          // Surfaced via ordersError
        }
      }
    );

    return () => unsubOrders();
  }, [authReady, user, isVerifiedAuth, adminCheckReady, isEffectiveAdmin, profile?.uid, profile?.role]);

  // Subscribe to /blood_bank_transactions and outgoing inter-bank /blood_orders for Blood Bank accounts
  useEffect(() => {
    if (
      !authReady ||
      !user ||
      !isVerifiedAuth ||
      !adminCheckReady ||
      isEffectiveAdmin ||
      !profile ||
      !isBloodBankRole(profile.role)
    ) {
      setDirectTransactions([]);
      setTransactionsError(null);
      setOutgoingBankOrders([]);
      setOutgoingOrdersError(null);
      return;
    }

    const txQuery = query(
      collection(db, 'blood_bank_transactions'),
      where('bankId', '==', user.uid),
      limit(100)
    );
    const unsubTx = onSnapshot(
      txQuery,
      (snap) => {
        const rows = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BloodBankTransaction, 'id'>),
          }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setDirectTransactions(rows);
        setTransactionsError(null);
      },
      (error) => {
        setTransactionsError(
          error instanceof Error ? error.message : 'Unable to sync direct trade ledger.'
        );
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_bank_transactions');
        } catch {
          // Surfaced via transactionsError
        }
      }
    );

    const outgoingQuery = query(
      collection(db, 'blood_orders'),
      where('buyerId', '==', user.uid),
      limit(100)
    );
    const unsubOutgoing = onSnapshot(
      outgoingQuery,
      (snap) => {
        const rows = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BloodOrder, 'id'>),
          }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setOutgoingBankOrders(rows);
        setOutgoingOrdersError(null);
      },
      (error) => {
        setOutgoingOrdersError(
          error instanceof Error ? error.message : 'Unable to sync inter-bank purchase orders.'
        );
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_orders');
        } catch {
          // Surfaced via outgoingOrdersError
        }
      }
    );

    return () => {
      unsubTx();
      unsubOutgoing();
    };
  }, [authReady, user, isVerifiedAuth, adminCheckReady, isEffectiveAdmin, profile?.uid, profile?.role]);

  // Subscribe to /blood_banks/{uid} for Blood Bank accounts (shared across Orders, Inventory & Activity charts)
  useEffect(() => {
    if (
      !authReady ||
      !user ||
      !isVerifiedAuth ||
      !adminCheckReady ||
      isEffectiveAdmin ||
      !profile ||
      !isBloodBankRole(profile.role)
    ) {
      setBankDoc(null);
      setBankLoading(false);
      setBankError(null);
      return;
    }

    setBankLoading(true);
    const ref = doc(db, 'blood_banks', user.uid);
    const unsubBank = onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          setBankDoc({ ...(snap.data() as BloodBankRecord), bankId: snap.id });
          setBankError(null);
        } else {
          setBankDoc(null);
        }
        setBankLoading(false);
      },
      (err) => {
        setBankError(err instanceof Error ? err.message : 'Unable to sync blood bank inventory.');
        setBankLoading(false);
        try {
          handleFirestoreError(err, OperationType.GET, `blood_banks/${user.uid}`);
        } catch {
          // Surfaced via UI
        }
      }
    );

    return () => unsubBank();
  }, [authReady, user, isVerifiedAuth, adminCheckReady, isEffectiveAdmin, profile?.uid, profile?.role]);

  // Self-initialize missing /blood_banks/{uid} doc for approved Blood Bank accounts
  useEffect(() => {
    const canSelfInitializeBank =
      isVerifiedHospital ||
      (hospitalRequestLoaded &&
        hospitalRequest?.status !== 'rejected' &&
        hospitalRequest?.status !== 'pending');

    if (
      !profile ||
      !isBloodBankRole(profile.role) ||
      bankLoading ||
      bankDoc ||
      !canSelfInitializeBank
    ) {
      return;
    }

    if (attemptedBankInitUidRef.current === profile.uid) {
      return;
    }
    attemptedBankInitUidRef.current = profile.uid;

    let cancelled = false;
    const bankRef = doc(db, 'blood_banks', profile.uid);

    void (async () => {
      try {
        const existingSnap = await getDoc(bankRef);
        if (cancelled || existingSnap.exists()) {
          return;
        }

        const hasCoords =
          typeof profile.hospitalLatitude === 'number' &&
          typeof profile.hospitalLongitude === 'number' &&
          isWithinPakistan({ lat: profile.hospitalLatitude, lng: profile.hospitalLongitude });
        const lat = hasCoords ? (profile.hospitalLatitude as number) : PAKISTAN_CENTER.lat;
        const lng = hasCoords ? (profile.hospitalLongitude as number) : PAKISTAN_CENTER.lng;
        const nowTs = Timestamp.now();
        const initialInventory = createInitialBloodInventory(nowTs);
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
          inventory: initialInventory,
          stockUpdatedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        if (cancelled) return;
        setBankError(
          err instanceof Error
            ? `Could not initialize blood bank record: ${err.message}`
            : 'Could not initialize blood bank record.'
        );
        try {
          handleFirestoreError(err, OperationType.CREATE, `blood_banks/${profile.uid}`);
        } catch {
          // Surfaced via bankError
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    bankLoading,
    bankDoc,
    isVerifiedHospital,
    hospitalRequestLoaded,
    hospitalRequest?.status,
    profile,
  ]);

  // Verify whether any local active-status pledge mirror points to an already-closed request and self-heal stale lock
  const activePledgeCandidateKey = Object.values(myPledges)
    .filter((p) => p.status === 'pledged' || p.status === 'on_the_way')
    .map((p) => p.requestId)
    .sort()
    .join('|');

  useEffect(() => {
    if (!authReady || !user || !isVerifiedAuth || !adminCheckReady || isEffectiveAdmin) {
      setStalePledgeRequestIds(new Set());
      return;
    }
    const candidateIds = activePledgeCandidateKey ? activePledgeCandidateKey.split('|') : [];
    if (candidateIds.length === 0) {
      setStalePledgeRequestIds(new Set());
      return;
    }

    let cancelled = false;
    void Promise.all(
      candidateIds.map(async (reqId) => {
        try {
          const snap = await getDoc(doc(db, 'blood_requests', reqId));
          if (!snap.exists()) return reqId;
          const data = snap.data() as BloodRequest;
          if (data.status !== 'active' || data.unitsRemaining <= 0) {
            return reqId;
          }
          return null;
        } catch {
          return null;
        }
      })
    ).then(async (results) => {
      if (cancelled) return;
      const stale = new Set<string>(results.filter((id): id is string => Boolean(id)));
      setStalePledgeRequestIds(stale);
      if (stale.size > 0) {
        try {
          const lockRef = doc(db, 'donor_active_pledges', user.uid);
          const lockSnap = await getDoc(lockRef);
          if (!cancelled && lockSnap.exists() && stale.has(lockSnap.data()?.requestId)) {
            await deleteDoc(lockRef).catch(() => {});
          }
        } catch {
          // Ignore lock self-heal failure
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [authReady, user, isVerifiedAuth, adminCheckReady, isEffectiveAdmin, activePledgeCandidateKey]);

  // Flush email/password hospital application saved prior to email verification
  useEffect(() => {
    if (!authReady || !user || !isVerifiedAuth || !adminCheckReady || isEffectiveAdmin) return;
    if (!profileLoaded || !hospitalRequestLoaded) return;

    const pending = getPendingHospitalApplication(user.uid);
    if (!pending) return;

    if (profile || hospitalRequest) {
      clearPendingHospitalApplication(user.uid);
      return;
    }

    void submitHospitalVerificationApplication(user.uid, {
      ...pending,
      applicantEmail: user.email || pending.applicantEmail,
    })
      .then(() => {
        clearPendingHospitalApplication(user.uid);
      })
      .catch((error) => {
        try {
          handleFirestoreError(
            error,
            OperationType.CREATE,
            `hospital_verification_requests/${user.uid}`
          );
        } catch {
          // Logged
        }
      });
  }, [authReady, user, isVerifiedAuth, adminCheckReady, isEffectiveAdmin, profileLoaded, hospitalRequestLoaded, profile, hospitalRequest]);

  // Surface shared ?alert= deep link visibly for non-donor / hospital accounts instead of silently ignoring
  useEffect(() => {
    if (
      !authReady ||
      !user ||
      !isVerifiedAuth ||
      !adminCheckReady ||
      isEffectiveAdmin ||
      !profileLoaded ||
      !profile ||
      canAccessDonorFeatures ||
      !sharedAlertId
    ) {
      return;
    }
    if (handledNonDonorAlertRef.current === sharedAlertId) return;
    handledNonDonorAlertRef.current = sharedAlertId;

    let cancelled = false;
    const clearSharedParam = () => {
      setSharedAlertId(null);
      if (typeof window !== 'undefined' && window.location.search.includes('alert=')) {
        const url = new URL(window.location.href);
        url.searchParams.delete('alert');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
    };

    void getDoc(doc(db, 'blood_requests', sharedAlertId))
      .then((snap) => {
        if (cancelled) return;
        if (snap.exists()) {
          const data = snap.data() as BloodRequest;
          const code = formatRequestCode({ id: snap.id, alertCode: data.alertCode });
          if (data.status === 'active' && data.unitsRemaining > 0) {
            setNonDonorSharedBanner(
              `Shared alert ${code} (${data.bloodTypeNeeded}, ${data.unitsRemaining} unit${data.unitsRemaining === 1 ? '' : 's'} remaining) at ${data.hospitalName}. Donor Radar and pledging are only available for personal accounts.`
            );
          } else {
            setNonDonorSharedBanner(
              `Shared alert ${code} at ${data.hospitalName} has already been ${data.status === 'fulfilled' ? 'fulfilled' : 'closed'}.`
            );
          }
        } else {
          setNonDonorSharedBanner(
            'The shared blood alert link you opened is unavailable or has already been closed.'
          );
        }
      })
      .catch(() => {
        if (cancelled) return;
        setNonDonorSharedBanner(
          'Unable to load the shared blood alert right now. Donor Radar is only available for personal accounts.'
        );
      })
      .finally(() => {
        if (!cancelled) {
          clearSharedParam();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    user,
    isVerifiedAuth,
    adminCheckReady,
    isEffectiveAdmin,
    profileLoaded,
    profile,
    canAccessDonorFeatures,
    sharedAlertId,
  ]);

  const handleVerifiedRefresh = async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    setUser(auth.currentUser);
    setEmailVerifiedTick((n) => n + 1);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex items-center justify-center p-6 transition-colors duration-250">
        <div className="text-sm font-medium text-[#64748B] dark:text-[#94A3B8]">Connecting to Blood Hub...</div>
      </div>
    );
  }

  if (!user || (!user.emailVerified && user.uid !== ADMIN_UID)) {
    return (
      <AuthView
        unverifiedUser={user && !user.emailVerified ? user : null}
        onVerifiedRefresh={handleVerifiedRefresh}
      />
    );
  }

  if (!adminCheckReady) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex items-center justify-center p-6 transition-colors duration-250">
        <div className="text-sm font-medium text-[#64748B] dark:text-[#94A3B8]">Verifying account access...</div>
      </div>
    );
  }

  // Dedicated Admin Dashboard for primary admin UID, verified admin email, or /admins/{uid}
  if (isEffectiveAdmin) {
    return (
      <AdminDashboardView
        adminUid={user.uid}
        adminName={user.displayName?.trim() || user.email || 'Administrator'}
        onSignOut={() => void signOut(auth)}
      />
    );
  }

  if (!profileLoaded || !hospitalRequestLoaded) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex items-center justify-center p-6 transition-colors duration-250">
        <div className="text-sm font-medium text-[#64748B] dark:text-[#94A3B8]">Loading your Blood Hub profile...</div>
      </div>
    );
  }

  if (profileSyncError && !profile) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex items-center justify-center p-6 transition-colors duration-250">
        <div className="bh-bezel max-w-md w-full">
          <div className="bh-card-shell rounded-[13px] overflow-hidden">
            <div className="p-6 sm:p-7 space-y-4">
              <div className="w-11 h-11 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] flex items-center justify-center">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-lg font-bold font-display text-[#0F172A] dark:text-[#F8FAFC]">
                  Could not load your profile
                </h1>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed">
                  {profileSyncError}
                </p>
              </div>
            </div>
            <div className="px-6 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => void signOut(auth)}
                className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg"
              >
                Sign Out
              </button>
              <button
                type="button"
                onClick={() => {
                  setProfileSyncError(null);
                  setProfileLoaded(false);
                  setHospitalRequestLoaded(false);
                  setEmailVerifiedTick((n) => n + 1);
                }}
                className="bh-btn-primary bh-btn-crimson min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry Sync</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // If user submitted a Hospital account application on sign-up, block normal profile creation and wait for admin approval
  if (!profile && hospitalRequest && hospitalRequest.status !== 'approved') {
    return (
      <HospitalPendingApprovalView
        uid={user.uid}
        email={user.email || ''}
        request={hospitalRequest}
        onSignOut={() => void signOut(auth)}
      />
    );
  }

  // First-time onboarding step (Personal accounts)
  if (!profile) {
    return (
      <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex flex-col transition-colors duration-150">
        <header className="bg-white dark:bg-[#0F131A] border-b border-[#E2E8F0] dark:border-[#232A35] px-6 h-16 flex items-center justify-between gap-8 transition-colors duration-150">
          <BrandLogo />
          <div className="flex items-center gap-3 shrink-0">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="bh-btn-primary bh-btn-neutral min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0"
            >
              Sign Out
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-2xl w-full mx-auto px-6 py-10">
          <div className="bh-bezel">
            <div className="bh-card-shell rounded-[13px] p-6 sm:p-8">
              <h1 className="text-2xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] mb-2">
                Complete your Personal Account
              </h1>
              <p className="text-sm text-[#64748B] dark:text-[#94A3B8] leading-relaxed mb-6">
                Confirm your name, contact number, and blood type to unlock Donor Radar, direct Blood Bank ordering &amp; exchanges, and emergency alerts.
              </p>
              <ProfileForm uid={user.uid} defaultName={user.displayName || ''} />
            </div>
          </div>
        </main>
      </div>
    );
  }

  const pledgeList = Object.values(myPledges);
  const hasActivePledge = pledgeList.some(
    (p) =>
      (p.status === 'pledged' || p.status === 'on_the_way') &&
      !stalePledgeRequestIds.has(p.requestId)
  );

  // Shared navigation items for desktop navigation rail & mobile navigation bar
  const railNavItems = isBloodBankAccount
    ? ([
        { id: 'bank_orders', label: 'Incoming Orders', mobileLabel: 'Orders', icon: ShoppingBag },
        { id: 'bank_inventory', label: 'Inventory & Stock', mobileLabel: 'Stock', icon: Droplet },
        { id: 'bank_trade', label: 'Counter Dispatch', mobileLabel: 'Dispatch', icon: ArrowLeftRight },
        // Hidden for future work: { id: 'bank_alerts', label: 'Urgent Alerts', mobileLabel: 'Alerts', icon: BellRing },
        { id: 'activity', label: 'Activity', mobileLabel: 'Activity', icon: Activity },
        { id: 'profile', label: 'Profile', mobileLabel: 'Profile', icon: UserIcon },
      ] as const)
    : ([
        { id: 'radar', label: 'Donor Radar', mobileLabel: 'Radar', icon: Radar },
        { id: 'blood_banks', label: 'Blood Banks', mobileLabel: 'Banks', icon: Building2 },
        { id: 'request', label: 'Request Blood', mobileLabel: 'Request', icon: PlusCircle },
        { id: 'activity', label: 'My Activity', mobileLabel: 'Activity', icon: Activity },
        { id: 'profile', label: 'Profile', mobileLabel: 'Profile', icon: UserIcon },
      ] as const);

  const effectiveTab = (
    isBloodBankAccount
      ? activeTab === 'radar' ||
        activeTab === 'blood_banks' ||
        activeTab === 'request' ||
        activeTab === 'bank_alerts'
        ? 'bank_orders'
        : activeTab
      : activeTab === 'bank_orders' ||
          activeTab === 'bank_inventory' ||
          activeTab === 'bank_trade' ||
          activeTab === 'bank_alerts'
        ? 'radar'
        : activeTab
  ) as NavTab;

  const shouldShowHospitalLocationPrompt = (() => {
    if (!isBloodBankAccount) return false;
    if (profile.hospitalLocationAddress?.trim() || profile.hospitalLocationPromptSeen) {
      return false;
    }
    if (hospitalLocPromptDismissed) return false;
    try {
      if (
        typeof window !== 'undefined' &&
        window.localStorage.getItem(`${HOSPITAL_LOC_PROMPT_PREFIX}${profile.uid}`) === '1'
      ) {
        return false;
      }
    } catch {
      // Ignore storage read errors
    }
    return true;
  })();

  return (
    <div className="min-h-screen md:h-screen md:overflow-hidden overflow-x-clip bg-[#F1F5F9] dark:bg-[#0B0E13] flex pb-16 md:pb-0 transition-colors duration-250">
      {/* Desktop Left Vertical Navigation Rail */}
      <aside className="hidden md:flex flex-col w-60 min-w-[240px] max-w-[240px] shrink-0 h-full sticky top-0 bg-[#F8FAFC] dark:bg-[#0F131A] border-r border-[#E2E8F0] dark:border-[#232A35] transition-colors duration-250 z-30">
        <div className="h-16 px-5 flex items-center justify-between border-b border-[#E2E8F0] dark:border-[#232A35]">
          <button
            type="button"
            onClick={() => setActiveTab(isBloodBankAccount ? 'bank_orders' : 'radar')}
            className="flex items-center whitespace-nowrap shrink-0"
          >
            <BrandLogo />
          </button>
        </div>

        <nav aria-label="Primary Workspace Navigation" className="flex-1 p-3 space-y-1.5 overflow-y-auto">
          {railNavItems.map((item) => {
            const Icon = item.icon;
            const active = effectiveTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative w-full min-h-[42px] px-3.5 py-2.5 rounded-lg text-sm flex items-center gap-3 transition-colors duration-150 whitespace-nowrap ${
                  active
                    ? 'bg-white dark:bg-[#1B212A] text-[#0F172A] dark:text-[#F8FAFC] font-semibold border border-[#CBD5E1] dark:border-[#343E4E] shadow-[0_1px_3px_rgba(15,23,42,0.08),inset_0_1px_0_rgba(255,255,255,0.9)] dark:shadow-[0_2px_6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)]'
                    : 'font-medium text-[#475569] dark:text-[#94A3B8] border border-transparent hover:bg-[#F1F5F9] dark:hover:bg-[#171C24] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-[#DC2626] dark:text-[#F87171]' : ''
                  }`}
                />
                <span className="flex-1 text-left">{item.label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-4 rounded-full bg-[#DC2626]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#E2E8F0] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0F131A] flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            className="bh-card-shell bh-card-hover flex-1 min-w-0 p-2.5 rounded-xl text-left flex items-center gap-2.5"
          >
            <span className="w-8 h-8 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] shadow-[0_1px_3px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.2)] text-white font-display font-bold text-xs flex items-center justify-center shrink-0">
              {isBloodBankAccount ? 'BB' : profile.bloodType}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                {isBloodBankAccount
                  ? profile.hospitalName?.trim() || profile.fullName
                  : profile.fullName}
              </span>
              <span className="block text-[11px] text-[#64748B] dark:text-[#94A3B8] truncate">
                Account &amp; Readiness
              </span>
            </span>
          </button>
          <ThemeToggle className="hidden lg:inline-flex" />
        </div>
      </aside>

      {/* Main Content Column (Right Scrollable Section on Desktop) */}
      <div className="flex-1 min-w-0 flex flex-col md:h-full md:overflow-y-auto overflow-x-clip">
        {/* Top Utility Header (shown on mobile & tablet < lg; desktop uses sidebar footer ThemeToggle) */}
        <header className="lg:hidden sticky top-0 z-30 bg-[#F1F5F9] dark:bg-[#0B0E13] border-b border-[#E2E8F0] dark:border-[#232A35] px-4 sm:px-6 h-16 flex items-center justify-between gap-4 shrink-0 transition-colors duration-150">
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open profile and activity sidebar"
              className="bh-btn-primary bh-btn-neutral min-h-[38px] min-w-[38px] flex md:hidden items-center justify-center rounded-lg"
            >
              <UserIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setActiveTab(isBloodBankAccount ? 'bank_orders' : 'radar')}
              className="flex md:hidden items-center whitespace-nowrap shrink-0"
            >
              <BrandLogo />
            </button>
          </div>

          <div ref={accountMenuRef} className="relative flex items-center gap-2.5 shrink-0 ml-auto">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => setAccountMenuOpen((open) => !open)}
              aria-expanded={accountMenuOpen}
              className="bh-btn-primary bh-btn-neutral min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-[#0F766E] dark:text-[#2DD4BF]" />
              <span>Logged In</span>
            </button>

            {accountMenuOpen && (
              <div className="bh-card-shell absolute right-0 top-full mt-2 w-56 rounded-xl shadow-lg dark:shadow-[0_14px_32px_rgba(0,0,0,0.6)] overflow-hidden z-50">
                <div className="px-3.5 py-2.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35]">
                  <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">Signed in as</div>
                  <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                    {isBloodBankAccount
                      ? profile.hospitalName?.trim() || profile.fullName
                      : profile.fullName}
                  </div>
                </div>
                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('profile');
                      setAccountMenuOpen(false);
                    }}
                    className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#0F172A] dark:text-[#F8FAFC] hover:bg-[#F1F5F9] dark:hover:bg-[#1B212A] transition-colors flex items-center gap-2"
                  >
                    <UserIcon className="w-3.5 h-3.5 text-[#64748B] dark:text-[#94A3B8]" />
                    <span>Profile Settings</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      void signOut(auth);
                    }}
                    className="w-full text-left px-3.5 py-2 text-xs font-semibold text-[#DC2626] dark:text-[#F87171] hover:bg-[#F1F5F9] dark:hover:bg-[#1B212A] transition-colors flex items-center gap-2"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </header>

        {/* Workspace Body: Slide-Over Profile & Activity Drawer + Main Viewport */}
        <div className="flex-1 w-full max-w-[1440px] mx-auto">
          <AccountSidebar
            profile={profile}
            email={user.email || ''}
            isVerifiedHospital={isVerifiedHospital}
            canAccessDonorFeatures={canAccessDonorFeatures}
            cooldown={cooldown}
            pledges={pledgeList}
            closedPledgeRequestIds={stalePledgeRequestIds}
            myRequests={myRequests}
            myOrders={myOrders}
            activeTab={effectiveTab}
            mobileOpen={mobileSidebarOpen}
            onCloseMobile={() => setMobileSidebarOpen(false)}
            onSelectTab={(tab) => setActiveTab(tab)}
            onSignOut={() => void signOut(auth)}
          />

          <main className="min-w-0 px-4 sm:px-6 lg:px-8 py-5 lg:py-4">
            {nonDonorSharedBanner && (
              <div className="mb-5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">{nonDonorSharedBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setNonDonorSharedBanner(null)}
                  aria-label="Dismiss shared alert message"
                  className="text-amber-700 dark:text-amber-300 hover:opacity-80 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            <div key={effectiveTab}>
              {effectiveTab === 'radar' && canAccessDonorFeatures && (
                <DonorRadarView
                  profile={profile}
                  cooldown={cooldown}
                  myPledges={myPledges}
                  sharedAlertId={sharedAlertId}
                  onClearSharedAlert={() => {
                    setSharedAlertId(null);
                    if (typeof window !== 'undefined' && window.location.search.includes('alert=')) {
                      const url = new URL(window.location.href);
                      url.searchParams.delete('alert');
                      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
                    }
                  }}
                />
              )}
              {effectiveTab === 'blood_banks' && canAccessDonorFeatures && (
                <BloodBanksView
                  profile={profile}
                  onGoToActivity={() => setActiveTab('activity')}
                />
              )}
              {effectiveTab === 'request' && !isBloodBankAccount && (
                <RequestBloodView
                  profile={profile}
                  isVerifiedHospital={isVerifiedHospital}
                  myRequests={myRequests}
                  requestsError={requestsError}
                  onGoToActivity={() => setActiveTab('activity')}
                />
              )}
              {(effectiveTab === 'bank_orders' ||
                effectiveTab === 'bank_inventory' ||
                effectiveTab === 'bank_alerts') &&
                isBloodBankAccount && (
                  <BloodBankDashboardView
                    section={
                      effectiveTab === 'bank_inventory'
                        ? 'inventory'
                        : effectiveTab === 'bank_alerts'
                          ? 'alerts'
                          : 'orders'
                    }
                    profile={profile}
                    isVerifiedHospital={isVerifiedHospital}
                    bankDoc={bankDoc}
                    bankLoading={bankLoading}
                    bankError={bankError}
                    myRequests={myRequests}
                    requestsError={requestsError}
                    incomingOrders={myOrders}
                    ordersError={ordersError}
                    prefillAlertBloodType={prefillAlertBloodType}
                    prefillAlertReason={prefillAlertReason}
                    onTriggerLowStockAlert={(bt, reason) => {
                      setPrefillAlertBloodType(bt);
                      setPrefillAlertReason(reason);
                      setActiveTab('bank_alerts');
                    }}
                    onGoToSection={(sec) =>
                      setActiveTab(
                        sec === 'inventory'
                          ? 'bank_inventory'
                          : sec === 'alerts'
                            ? 'bank_alerts'
                            : 'bank_orders'
                      )
                    }
                    onGoToActivity={() => setActiveTab('activity')}
                    onGoToProfile={() => setActiveTab('profile')}
                  />
                )}
              {effectiveTab === 'bank_trade' && isBloodBankAccount && (
                <BloodBankDirectTradeView
                  profile={profile}
                  isVerifiedHospital={isVerifiedHospital}
                  bankDoc={bankDoc}
                  bankLoading={bankLoading}
                  bankError={bankError}
                  directTransactions={directTransactions}
                  transactionsError={transactionsError}
                  outgoingBankOrders={outgoingBankOrders}
                  outgoingOrdersError={outgoingOrdersError}
                  onGoToInventory={() => setActiveTab('bank_inventory')}
                  onGoToOrders={() => setActiveTab('bank_orders')}
                  onGoToActivity={() => setActiveTab('activity')}
                />
              )}
              {effectiveTab === 'activity' &&
                (isBloodBankAccount ? (
                  <BloodBankActivityView
                    profile={profile}
                    bankDoc={bankDoc}
                    bankLoading={bankLoading}
                    bankError={bankError}
                    incomingOrders={myOrders}
                    directTransactions={directTransactions}
                    myRequests={myRequests}
                    onGoToOrders={() => setActiveTab('bank_orders')}
                    onGoToInventory={() => setActiveTab('bank_inventory')}
                    onGoToDirectTrade={() => setActiveTab('bank_trade')}
                    onGoToAlerts={() => setActiveTab('bank_alerts')}
                  />
                ) : (
                  <MyActivityView
                    canAccessDonorFeatures={canAccessDonorFeatures}
                    pledges={pledgeList}
                    closedPledgeRequestIds={stalePledgeRequestIds}
                    cooldown={cooldown}
                    myRequests={myRequests}
                    myOrders={myOrders}
                    onGoToRadar={() => setActiveTab('radar')}
                    onGoToRequest={() => setActiveTab('request')}
                    onGoToBloodBanks={() => setActiveTab('blood_banks')}
                  />
                ))}
              {effectiveTab === 'profile' && (
                <ProfileView
                  profile={profile}
                  email={user.email || ''}
                  isVerifiedHospital={isVerifiedHospital}
                  hasActivePledge={hasActivePledge}
                  cooldownDaysRemaining={getCooldownDaysRemaining(cooldown?.cooldownUntil)}
                  onSignOut={() => void signOut(auth)}
                />
              )}
            </div>
          </main>
        </div>
      </div>

      {/* Sticky Bottom Mobile Navigation Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#F8FAFC] dark:bg-[#0F131A] border-t border-[#E2E8F0] dark:border-[#232A35] px-2 py-2 flex items-center gap-1 transition-colors duration-150"
      >
        {railNavItems
          .filter((item) => item.id !== 'profile')
          .map((item) => {
            const Icon = item.icon;
            const active = effectiveTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setMobileSidebarOpen(false);
                  setActiveTab(item.id);
                }}
                className={`relative flex-1 min-h-[40px] px-2 py-2 rounded-lg text-xs flex items-center justify-center gap-1.5 transition-colors duration-150 whitespace-nowrap ${
                  active
                    ? 'bg-white dark:bg-[#1B212A] text-[#0F172A] dark:text-[#F8FAFC] font-semibold border border-[#CBD5E1] dark:border-[#343E4E] shadow-[0_1px_2px_rgba(15,23,42,0.08),inset_0_1px_0_rgba(255,255,255,0.9)] dark:shadow-[0_2px_6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)]'
                    : 'font-medium text-[#475569] dark:text-[#94A3B8] border border-transparent hover:bg-[#F1F5F9] dark:hover:bg-[#171C24] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? 'text-[#DC2626] dark:text-[#F87171]' : ''
                  }`}
                />
                <span>{item.mobileLabel}</span>
              </button>
            );
          })}
      </nav>

      {/* One-time Clinic Location Setup Pop-Up for Existing Hospital Accounts */}
      <HospitalLocationSetupModal
        open={shouldShowHospitalLocationPrompt}
        profile={profile}
        onDismiss={() => {
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.setItem(`${HOSPITAL_LOC_PROMPT_PREFIX}${profile.uid}`, '1');
            }
          } catch {
            // Ignore storage write errors
          }
          setHospitalLocPromptDismissed(true);
        }}
      />
      <CursorTooltip />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <LifelineApp />
      </ThemeProvider>
    </ErrorBoundary>
  );
}
