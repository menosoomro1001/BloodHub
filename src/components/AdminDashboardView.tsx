import { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
  type DocumentReference,
} from 'firebase/firestore';
import {
  Activity,
  AlertCircle,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Droplets,
  Eye,
  HeartHandshake,
  LogOut,
  Mail,
  Phone,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import { BrandLogo } from './BrandLogo.tsx';
import { ThemeToggle } from '../utils/theme.tsx';
import { AnimatedModal } from './AnimatedModal.tsx';
import {
  ActivityTrendLineChart,
  AdminDonutChart,
  BloodSupplyDemandBarChart,
  type ActivityTrendDay,
} from './AdminCharts.tsx';
import {
  BLOOD_TYPES,
  getDisplayRoleLabel,
  isBloodBankRole,
  isPersonalRole,
  type BloodBankRecord,
  type BloodOrder,
  type BloodPledge,
  type BloodRequest,
  type BloodType,
  type DonorCooldown,
  type HospitalVerificationRequest,
  type StockStatus,
  type UserProfile,
  type VerifiedHospital,
} from '../types.ts';
import {
  formatCurrencyPkr,
  formatRequestCode,
  formatTimeAgo,
  getCooldownDaysRemaining,
  getStockStatus,
} from '../utils/bloodCompatibility.ts';
import {
  approveBloodBankAccount,
  createFirestoreApprovalAdapter,
  revokeOrDeclineBloodBankAccount,
  type ApprovalStageReport,
} from '../utils/adminApproval.ts';

interface AdminDashboardViewProps {
  adminUid: string;
  adminName: string;
  onSignOut: () => void;
}

type AdminTab = 'overview' | 'users' | 'hospitals' | 'activity';
type RoleGroupFilter = 'all' | 'personal' | 'blood_bank';
type UserStatusFilter = 'all' | 'verified_bank' | 'pending_bank' | 'cooldown';
type UserSortOrder = 'newest' | 'name' | 'activity';
type HospitalFilter = 'all' | 'pending' | 'verified' | 'rejected';
type ActivityMode = 'orders' | 'requests';
type ActivityFilter = 'all' | 'active' | 'fulfilled' | 'cancelled';
type OrderStatusFilter = 'all' | 'active' | 'buy' | 'exchange' | 'completed';

interface HospitalAccountEntry {
  uid: string;
  user: UserProfile | null;
  verified: VerifiedHospital | null;
  request: HospitalVerificationRequest | null;
  bank: BloodBankRecord | null;
  isRejected: boolean;
  displayName: string;
  contactName: string;
  contactEmail: string;
  phoneNumber: string;
  bloodType: BloodType;
}

const USERS_PAGE_SIZE = 15;

function formatDateLabel(ts?: Timestamp | null): string {
  if (!ts) return '—';
  return ts.toDate().toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDateTimeLabel(ts?: Timestamp | null): string {
  if (!ts) return '—';
  return ts.toDate().toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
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

function toDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function AdminDashboardView({
  adminUid,
  adminName,
  onSignOut,
}: AdminDashboardViewProps) {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');

  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [verifiedHospitals, setVerifiedHospitals] = useState<Record<string, VerifiedHospital>>({});
  const [verificationRequests, setVerificationRequests] = useState<
    Record<string, HospitalVerificationRequest>
  >({});
  const [bloodBanks, setBloodBanks] = useState<Record<string, BloodBankRecord>>({});
  const [bloodRequests, setBloodRequests] = useState<BloodRequest[]>([]);
  const [bloodOrders, setBloodOrders] = useState<BloodOrder[]>([]);
  const [cooldowns, setCooldowns] = useState<Record<string, DonorCooldown>>({});
  const [allPledges, setAllPledges] = useState<BloodPledge[]>([]);

  const [dataError, setDataError] = useState('');
  const [actionBanner, setActionBanner] = useState<{
    type: 'success' | 'warning' | 'error';
    text: string;
    stages?: ApprovalStageReport[];
  } | null>(null);

  // User Directory filters & pagination
  const [userSearch, setUserSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<RoleGroupFilter>('all');
  const [bloodTypeFilter, setBloodTypeFilter] = useState<'all' | BloodType>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<UserStatusFilter>('all');
  const [userSortOrder, setUserSortOrder] = useState<UserSortOrder>('newest');
  const [userPage, setUserPage] = useState(1);

  // Blood bank verification filter
  const [hospitalFilter, setHospitalFilter] = useState<HospitalFilter>('all');
  const [busyHospitalId, setBusyHospitalId] = useState<string | null>(null);
  const [approvalStageLabel, setApprovalStageLabel] = useState<string>('');

  // Activity & orders filters
  const [activityMode, setActivityMode] = useState<ActivityMode>('orders');
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('all');
  const [orderStatusFilter, setOrderStatusFilter] = useState<OrderStatusFilter>('all');
  const [activitySearch, setActivitySearch] = useState('');
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [resettingData, setResettingData] = useState(false);

  // Drawers & modals
  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);
  const [selectedHospitalEntry, setSelectedHospitalEntry] = useState<HospitalAccountEntry | null>(
    null
  );
  const [deleteTarget, setDeleteTarget] = useState<UserProfile | null>(null);
  const [deleteReady, setDeleteReady] = useState(false);
  const [deletingUser, setDeletingUser] = useState(false);

  const bloodRequestsRef = useRef<BloodRequest[]>([]);
  useEffect(() => {
    bloodRequestsRef.current = bloodRequests;
  }, [bloodRequests]);

  // Subscribe to all Firestore collections readable by admin
  useEffect(() => {
    const unsubUsers = onSnapshot(
      query(collection(db, 'users'), limit(250)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ uid: d.id, ...(d.data() as Omit<UserProfile, 'uid'>) }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setUsers(list);
        setLoadingUsers(false);
      },
      (error) => {
        setLoadingUsers(false);
        setDataError(
          error instanceof Error ? `Unable to load users: ${error.message}` : 'Unable to load users.'
        );
        try {
          handleFirestoreError(error, OperationType.LIST, 'users');
        } catch {
          // Logged
        }
      }
    );

    const unsubVerified = onSnapshot(
      query(collection(db, 'verified_hospitals'), limit(250)),
      (snap) => {
        const map: Record<string, VerifiedHospital> = {};
        snap.docs.forEach((d) => {
          map[d.id] = d.data() as VerifiedHospital;
        });
        setVerifiedHospitals(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'verified_hospitals');
        } catch {
          // Logged
        }
      }
    );

    const unsubVerificationReqs = onSnapshot(
      query(collection(db, 'hospital_verification_requests'), limit(250)),
      (snap) => {
        const map: Record<string, HospitalVerificationRequest> = {};
        snap.docs.forEach((d) => {
          map[d.id] = d.data() as HospitalVerificationRequest;
        });
        setVerificationRequests(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'hospital_verification_requests');
        } catch {
          // Logged
        }
      }
    );

    const unsubBloodBanks = onSnapshot(
      query(collection(db, 'blood_banks'), limit(250)),
      (snap) => {
        const map: Record<string, BloodBankRecord> = {};
        snap.docs.forEach((d) => {
          map[d.id] = { ...(d.data() as BloodBankRecord), bankId: d.id };
        });
        setBloodBanks(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_banks');
        } catch {
          // Logged
        }
      }
    );

    const unsubRequests = onSnapshot(
      query(collection(db, 'blood_requests'), limit(250)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<BloodRequest, 'id'>) }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setBloodRequests(list);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_requests');
        } catch {
          // Logged
        }
      }
    );

    const unsubOrders = onSnapshot(
      query(collection(db, 'blood_orders'), limit(300)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<BloodOrder, 'id'>) }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setBloodOrders(list);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'blood_orders');
        } catch {
          // Logged
        }
      }
    );

    const unsubCooldowns = onSnapshot(
      query(collection(db, 'donor_cooldowns'), limit(250)),
      (snap) => {
        const map: Record<string, DonorCooldown> = {};
        snap.docs.forEach((d) => {
          map[d.id] = d.data() as DonorCooldown;
        });
        setCooldowns(map);
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'donor_cooldowns');
        } catch {
          // Logged
        }
      }
    );

    return () => {
      unsubUsers();
      unsubVerified();
      unsubVerificationReqs();
      unsubBloodBanks();
      unsubRequests();
      unsubOrders();
      unsubCooldowns();
    };
  }, []);

  const pledgeSyncKey = useMemo(
    () =>
      bloodRequests
        .map((r) => `${r.id}:${r.status}:${r.pledgedCount ?? 0}:${r.unitsRemaining}`)
        .sort()
        .join('|'),
    [bloodRequests]
  );

  // Load pledges across blood requests
  useEffect(() => {
    let cancelled = false;
    const currentRequests = bloodRequestsRef.current;
    if (currentRequests.length === 0) {
      setAllPledges([]);
      return;
    }

    const loadPledges = async () => {
      try {
        const groupSnap = await getDocs(query(collectionGroup(db, 'pledges'), limit(600)));
        if (cancelled) return;
        const collected: BloodPledge[] = [];
        groupSnap.docs.forEach((d) => {
          if (!d.ref.path.startsWith('blood_requests/')) return;
          collected.push({
            id: d.id,
            ...(d.data() as Omit<BloodPledge, 'id'>),
          });
        });
        if (groupSnap.size < 600) {
          setAllPledges(collected);
          return;
        }
      } catch {
        // Fallback below
      }

      try {
        const collected: BloodPledge[] = [];
        for (let i = 0; i < currentRequests.length; i += 10) {
          const slice = currentRequests.slice(i, i + 10);
          const snaps = await Promise.all(
            slice.map((req) =>
              getDocs(query(collection(db, 'blood_requests', req.id, 'pledges'), limit(100)))
            )
          );
          if (cancelled) return;
          snaps.forEach((snap) => {
            snap.docs.forEach((d) => {
              collected.push({
                id: d.id,
                ...(d.data() as Omit<BloodPledge, 'id'>),
              });
            });
          });
        }
        if (!cancelled) {
          setAllPledges(collected);
        }
      } catch {
        // Ignore transient permission/network read errors during deletes
      }
    };

    void loadPledges();
    return () => {
      cancelled = true;
    };
  }, [pledgeSyncKey]);

  // Keep selectedUser synced with live Firestore updates
  useEffect(() => {
    if (!selectedUser) return;
    const latest = users.find((u) => u.uid === selectedUser.uid) || null;
    if (!latest) {
      setSelectedUser(null);
    } else if (latest !== selectedUser) {
      setSelectedUser(latest);
    }
  }, [users, selectedUser]);

  // Reset pagination when user filters change
  useEffect(() => {
    setUserPage(1);
  }, [userSearch, roleFilter, bloodTypeFilter, userStatusFilter, userSortOrder]);

  // 5-second safety delay before delete confirmation button becomes clickable
  useEffect(() => {
    if (!deleteTarget) {
      setDeleteReady(false);
      return;
    }
    setDeleteReady(false);
    const timer = window.setTimeout(() => {
      setDeleteReady(true);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [deleteTarget]);

  // Computed statistics & chart series
  const stats = useMemo(() => {
    let personalUsersCount = 0;
    let bloodBankUsersCount = 0;
    const bloodTypeCounts: Record<BloodType, number> = {
      'A+': 0,
      'A-': 0,
      'B+': 0,
      'B-': 0,
      'AB+': 0,
      'AB-': 0,
      'O+': 0,
      'O-': 0,
    };

    users.forEach((u) => {
      if (isBloodBankRole(u.role)) {
        bloodBankUsersCount += 1;
      } else {
        personalUsersCount += 1;
        if (bloodTypeCounts[u.bloodType] !== undefined) {
          bloodTypeCounts[u.bloodType] += 1;
        }
      }
    });

    const hospitalIds = new Set<string>();
    users.forEach((u) => {
      if (isBloodBankRole(u.role)) hospitalIds.add(u.uid);
    });
    Object.keys(verificationRequests).forEach((id) => hospitalIds.add(id));
    Object.keys(verifiedHospitals).forEach((id) => hospitalIds.add(id));
    Object.keys(bloodBanks).forEach((id) => hospitalIds.add(id));

    let verifiedHospitalUsersCount = 0;
    let rejectedHospitalUsersCount = 0;
    let unverifiedHospitalUsersCount = 0;
    hospitalIds.forEach((id) => {
      if (verifiedHospitals[id]) {
        verifiedHospitalUsersCount += 1;
      } else if (verificationRequests[id]?.status === 'rejected') {
        rejectedHospitalUsersCount += 1;
      } else {
        unverifiedHospitalUsersCount += 1;
      }
    });
    const totalHospitalEntriesCount = hospitalIds.size;

    const activeAlerts = bloodRequests.filter(
      (r) => r.status === 'active' && r.unitsRemaining > 0
    );
    const fulfilledRequests = bloodRequests.filter((r) => r.status === 'fulfilled');
    const cancelledRequests = bloodRequests.filter((r) => r.status === 'cancelled');

    const completedPledges = allPledges.filter((p) => p.status === 'completed');
    const activePledges = allPledges.filter(
      (p) => p.status === 'pledged' || p.status === 'on_the_way'
    );
    const completedCountByRequest: Record<string, number> = {};
    completedPledges.forEach((p) => {
      completedCountByRequest[p.requestId] = (completedCountByRequest[p.requestId] || 0) + 1;
    });

    const getVerifiedUnitsForRequest = (r: BloodRequest) => {
      if (typeof r.unitsFulfilled === 'number' && Number.isFinite(r.unitsFulfilled)) {
        return Math.max(0, Math.min(r.unitsRequired || 0, r.unitsFulfilled));
      }
      return completedCountByRequest[r.id] || 0;
    };

    const unitsSuppliedFromRequests = bloodRequests.reduce(
      (sum, r) => sum + getVerifiedUnitsForRequest(r),
      0
    );
    const totalBloodUnitsDonated = Math.max(completedPledges.length, unitsSuppliedFromRequests);
    const totalBloodMl = totalBloodUnitsDonated * 450;
    const estimatedPatientsHelped = totalBloodUnitsDonated * 3;

    // Blood Bank Inventory & Orders aggregates
    const stockByType: Record<BloodType, number> = {
      'A+': 0,
      'A-': 0,
      'B+': 0,
      'B-': 0,
      'AB+': 0,
      'AB-': 0,
      'O+': 0,
      'O-': 0,
    };
    let totalBankUnits = 0;
    let verifiedBankCount = 0;
    let lowOrOutTypeSlots = 0;

    Object.values(bloodBanks).forEach((bank) => {
      if (!bank.verified) return;
      verifiedBankCount += 1;
      BLOOD_TYPES.forEach((bt) => {
        const units = Math.max(0, bank.inventory?.[bt]?.units ?? 0);
        stockByType[bt] += units;
        totalBankUnits += units;
        if (units <= 1) lowOrOutTypeSlots += 1;
      });
    });

    const demandByType: Record<BloodType, number> = {
      'A+': 0,
      'A-': 0,
      'B+': 0,
      'B-': 0,
      'AB+': 0,
      'AB-': 0,
      'O+': 0,
      'O-': 0,
    };
    activeAlerts.forEach((r) => {
      if (demandByType[r.bloodTypeNeeded] !== undefined) {
        demandByType[r.bloodTypeNeeded] += Math.max(0, r.unitsRemaining);
      }
    });
    bloodOrders.forEach((o) => {
      if (
        (o.status === 'reserved' || o.status === 'pending_swap') &&
        demandByType[o.bloodTypeRequested] !== undefined
      ) {
        demandByType[o.bloodTypeRequested] += Math.max(0, o.units);
      }
    });

    const supplyDemandSeries = BLOOD_TYPES.map((bt) => ({
      bloodType: bt,
      stockUnits: stockByType[bt],
      demandUnits: demandByType[bt],
    }));

    const reservedOrdersCount = bloodOrders.filter((o) => o.status === 'reserved').length;
    const pendingSwapsCount = bloodOrders.filter((o) => o.status === 'pending_swap').length;
    const completedOrdersCount = bloodOrders.filter((o) => o.status === 'completed').length;
    const closedOtherOrdersCount = bloodOrders.filter(
      (o) => o.status === 'cancelled' || o.status === 'expired' || o.status === 'declined'
    ).length;

    const activeCooldownsCount = Object.values(cooldowns).filter(
      (c) => getCooldownDaysRemaining(c.cooldownUntil) > 0
    ).length;

    // 30-day activity trend buckets
    const today = new Date();
    const days30: ActivityTrendDay[] = [];
    const dayLookup = new Map<string, ActivityTrendDay>();
    for (let offset = 29; offset >= 0; offset -= 1) {
      const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
      const dateKey = toDayKey(dt);
      const entry: ActivityTrendDay = {
        dateKey,
        label: dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        requests: 0,
        donations: 0,
        orders: 0,
      };
      days30.push(entry);
      dayLookup.set(dateKey, entry);
    }

    bloodRequests.forEach((r) => {
      if (!r.createdAt) return;
      const bucket = dayLookup.get(toDayKey(r.createdAt.toDate()));
      if (bucket) bucket.requests += 1;
    });
    completedPledges.forEach((p) => {
      const ts = p.updatedAt || p.createdAt;
      if (!ts) return;
      const bucket = dayLookup.get(toDayKey(ts.toDate()));
      if (bucket) bucket.donations += 1;
    });
    bloodOrders.forEach((o) => {
      if (!o.createdAt) return;
      const bucket = dayLookup.get(toDayKey(o.createdAt.toDate()));
      if (bucket) bucket.orders += 1;
    });

    return {
      totalUsers: users.length,
      personalUsersCount,
      bloodBankUsersCount,
      bloodTypeCounts,
      hospitalUsersCount: totalHospitalEntriesCount,
      verifiedHospitalUsersCount,
      rejectedHospitalUsersCount,
      unverifiedHospitalUsersCount,
      totalRequests: bloodRequests.length,
      activeAlertsCount: activeAlerts.length,
      fulfilledRequestsCount: fulfilledRequests.length,
      cancelledRequestsCount: cancelledRequests.length,
      completedPledgesCount: completedPledges.length,
      activePledgesCount: activePledges.length,
      totalBloodUnitsDonated,
      totalBloodMl,
      estimatedPatientsHelped,
      activeCooldownsCount,
      totalBankUnits,
      verifiedBankCount,
      lowOrOutTypeSlots,
      totalOrders: bloodOrders.length,
      reservedOrdersCount,
      pendingSwapsCount,
      completedOrdersCount,
      closedOtherOrdersCount,
      supplyDemandSeries,
      days30,
    };
  }, [
    users,
    verifiedHospitals,
    verificationRequests,
    bloodBanks,
    bloodRequests,
    bloodOrders,
    allPledges,
    cooldowns,
  ]);

  // Activity map per user for sorting and inline stats
  const userActivityStats = useMemo(() => {
    const map: Record<string, { requests: number; donations: number; orders: number; total: number }> =
      {};
    const ensure = (uid: string) => {
      if (!map[uid]) map[uid] = { requests: 0, donations: 0, orders: 0, total: 0 };
      return map[uid];
    };
    bloodRequests.forEach((r) => {
      const row = ensure(r.requesterId);
      row.requests += 1;
      row.total += 1;
    });
    allPledges.forEach((p) => {
      if (p.status === 'completed') {
        const row = ensure(p.donorId);
        row.donations += 1;
        row.total += 1;
      }
    });
    bloodOrders.forEach((o) => {
      const bRow = ensure(o.buyerId);
      bRow.orders += 1;
      bRow.total += 1;
      const bankRow = ensure(o.bloodBankId);
      bankRow.orders += 1;
      bankRow.total += 1;
    });
    return map;
  }, [bloodRequests, allPledges, bloodOrders]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    const base = users.filter((u) => {
      const isBank = isBloodBankRole(u.role);
      if (roleFilter === 'personal' && isBank) return false;
      if (roleFilter === 'blood_bank' && !isBank) return false;
      if (bloodTypeFilter !== 'all' && (isBank || u.bloodType !== bloodTypeFilter)) {
        return false;
      }
      if (userStatusFilter === 'verified_bank' && !(isBank && verifiedHospitals[u.uid])) {
        return false;
      }
      if (
        userStatusFilter === 'pending_bank' &&
        !(isBank && !verifiedHospitals[u.uid] && verificationRequests[u.uid]?.status !== 'rejected')
      ) {
        return false;
      }
      if (userStatusFilter === 'cooldown') {
        const cd = cooldowns[u.uid];
        if (!cd || getCooldownDaysRemaining(cd.cooldownUntil) <= 0) return false;
      }
      if (!q) return true;
      const haystack = [
        u.fullName,
        u.email || '',
        u.phoneNumber,
        u.hospitalName || '',
        u.hospitalLocationAddress || '',
        isBank ? '' : u.bloodType,
        getDisplayRoleLabel(u.role),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    return [...base].sort((a, b) => {
      if (userSortOrder === 'name') {
        const aName = (isBloodBankRole(a.role) ? a.hospitalName || a.fullName : a.fullName).toLowerCase();
        const bName = (isBloodBankRole(b.role) ? b.hospitalName || b.fullName : b.fullName).toLowerCase();
        return aName.localeCompare(bName);
      }
      if (userSortOrder === 'activity') {
        const aTotal = userActivityStats[a.uid]?.total ?? 0;
        const bTotal = userActivityStats[b.uid]?.total ?? 0;
        if (bTotal !== aTotal) return bTotal - aTotal;
      }
      return (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0);
    });
  }, [
    users,
    userSearch,
    roleFilter,
    bloodTypeFilter,
    userStatusFilter,
    userSortOrder,
    verifiedHospitals,
    verificationRequests,
    cooldowns,
    userActivityStats,
  ]);

  const totalUserPages = Math.max(1, Math.ceil(filteredUsers.length / USERS_PAGE_SIZE));
  const safeUserPage = Math.min(userPage, totalUserPages);
  const pagedUsers = useMemo(() => {
    const start = (safeUserPage - 1) * USERS_PAGE_SIZE;
    return filteredUsers.slice(start, start + USERS_PAGE_SIZE);
  }, [filteredUsers, safeUserPage]);

  const allHospitalAccounts = useMemo<HospitalAccountEntry[]>(() => {
    const userMap = new Map<string, UserProfile>();
    users.forEach((u) => userMap.set(u.uid, u));

    const hospitalIds = new Set<string>();
    users.forEach((u) => {
      if (isBloodBankRole(u.role)) hospitalIds.add(u.uid);
    });
    Object.keys(verificationRequests).forEach((id) => hospitalIds.add(id));
    Object.keys(verifiedHospitals).forEach((id) => hospitalIds.add(id));
    Object.keys(bloodBanks).forEach((id) => hospitalIds.add(id));

    return Array.from(hospitalIds)
      .map((uid) => {
        const user = userMap.get(uid) || null;
        const verified = verifiedHospitals[uid] || null;
        const request = verificationRequests[uid] || null;
        const bank = bloodBanks[uid] || null;
        const isRejected = !verified && request?.status === 'rejected';
        const displayName =
          bank?.bankName?.trim() ||
          user?.hospitalName?.trim() ||
          request?.hospitalName?.trim() ||
          verified?.hospitalName?.trim() ||
          user?.fullName ||
          'Blood Bank Account';
        const contactName = user?.fullName || request?.applicantName || displayName;
        const contactEmail = user?.email || request?.applicantEmail || '';
        const phoneNumber = bank?.phoneNumber || user?.phoneNumber || request?.phoneNumber || '';
        const bloodType = user?.bloodType || request?.bloodType || 'O+';
        return {
          uid,
          user,
          verified,
          request,
          bank,
          isRejected,
          displayName,
          contactName,
          contactEmail,
          phoneNumber,
          bloodType,
        };
      })
      .sort((a, b) => {
        const aTime = a.request?.createdAt?.toMillis() || a.user?.createdAt?.toMillis() || 0;
        const bTime = b.request?.createdAt?.toMillis() || b.user?.createdAt?.toMillis() || 0;
        return bTime - aTime;
      });
  }, [users, verifiedHospitals, verificationRequests, bloodBanks]);

  const hospitalAccounts = useMemo(() => {
    return allHospitalAccounts.filter((row) => {
      if (hospitalFilter === 'verified') return Boolean(row.verified);
      if (hospitalFilter === 'rejected') return row.isRejected;
      if (hospitalFilter === 'pending') return !row.verified && !row.isRejected;
      return true;
    });
  }, [allHospitalAccounts, hospitalFilter]);

  useEffect(() => {
    if (!selectedHospitalEntry) return;
    const latest = allHospitalAccounts.find((e) => e.uid === selectedHospitalEntry.uid) || null;
    if (!latest) {
      setSelectedHospitalEntry(null);
    } else if (latest !== selectedHospitalEntry) {
      setSelectedHospitalEntry(latest);
    }
  }, [allHospitalAccounts, selectedHospitalEntry]);

  const filteredActivityRequests = useMemo(() => {
    const q = activitySearch.trim().toLowerCase();
    return bloodRequests.filter((r) => {
      if (activityFilter !== 'all' && r.status !== activityFilter) return false;
      if (!q) return true;
      return [
        r.hospitalName,
        r.requesterName,
        r.patientName || '',
        r.bloodTypeNeeded,
        r.locationAddress,
        formatRequestCode(r),
        r.urgencyLevel,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [bloodRequests, activityFilter, activitySearch]);

  const filteredOrders = useMemo(() => {
    const q = activitySearch.trim().toLowerCase();
    return bloodOrders.filter((o) => {
      if (
        orderStatusFilter === 'active' &&
        o.status !== 'reserved' &&
        o.status !== 'pending_swap'
      ) {
        return false;
      }
      if (orderStatusFilter === 'buy' && o.orderType !== 'buy') return false;
      if (orderStatusFilter === 'exchange' && o.orderType !== 'exchange') return false;
      if (orderStatusFilter === 'completed' && o.status !== 'completed') return false;
      if (!q) return true;
      return [
        o.orderCode,
        o.buyerName,
        o.bloodBankName,
        o.bloodTypeRequested,
        o.replacementDonorName || '',
        o.status,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [bloodOrders, orderStatusFilter, activitySearch]);

  const selectedUserActivity = useMemo(() => {
    if (!selectedUser) return null;
    const isBank = isBloodBankRole(selectedUser.role);
    const postedRequests = bloodRequests.filter((r) => r.requesterId === selectedUser.uid);
    const pledgesByUser = allPledges.filter((p) => p.donorId === selectedUser.uid);
    const userOrders = bloodOrders.filter((o) =>
      isBank ? o.bloodBankId === selectedUser.uid : o.buyerId === selectedUser.uid
    );
    const cooldown = cooldowns[selectedUser.uid] || null;
    const verified = verifiedHospitals[selectedUser.uid] || null;
    const verificationReq = verificationRequests[selectedUser.uid] || null;
    const bankRecord = bloodBanks[selectedUser.uid] || null;
    return {
      isBank,
      postedRequests,
      pledgesByUser,
      userOrders,
      cooldown,
      verified,
      verificationReq,
      bankRecord,
    };
  }, [
    selectedUser,
    bloodRequests,
    allPledges,
    bloodOrders,
    cooldowns,
    verifiedHospitals,
    verificationRequests,
    bloodBanks,
  ]);

  const buildEntryFromUser = (hospitalUser: UserProfile): HospitalAccountEntry => ({
    uid: hospitalUser.uid,
    user: hospitalUser,
    verified: verifiedHospitals[hospitalUser.uid] || null,
    request: verificationRequests[hospitalUser.uid] || null,
    bank: bloodBanks[hospitalUser.uid] || null,
    isRejected:
      !verifiedHospitals[hospitalUser.uid] &&
      verificationRequests[hospitalUser.uid]?.status === 'rejected',
    displayName:
      bloodBanks[hospitalUser.uid]?.bankName?.trim() ||
      hospitalUser.hospitalName?.trim() ||
      verificationRequests[hospitalUser.uid]?.hospitalName?.trim() ||
      hospitalUser.fullName,
    contactName: hospitalUser.fullName,
    contactEmail: hospitalUser.email || verificationRequests[hospitalUser.uid]?.applicantEmail || '',
    phoneNumber: hospitalUser.phoneNumber,
    bloodType: hospitalUser.bloodType,
  });

  // Approve & verify Blood Bank in isolated stages with exact read/write diagnostics
  const handleApproveVerifyHospital = async (entry: HospitalAccountEntry) => {
    setBusyHospitalId(entry.uid);
    setApprovalStageLabel('Starting approval...');
    setActionBanner(null);

    try {
      const adapter = createFirestoreApprovalAdapter(db);
      const result = await approveBloodBankAccount({
        entry,
        adminUid,
        adapter,
        onStageChange: setApprovalStageLabel,
      });

      setActionBanner({
        type: !result.ok
          ? 'error'
          : result.optionalSyncWarning
            ? 'warning'
            : 'success',
        text: result.headline,
        stages: result.stages,
      });
    } finally {
      setBusyHospitalId(null);
      setApprovalStageLabel('');
    }
  };

  const handleRevokeOrDeclineHospital = async (entry: HospitalAccountEntry) => {
    setBusyHospitalId(entry.uid);
    setApprovalStageLabel('Updating verification...');
    setActionBanner(null);

    try {
      const adapter = createFirestoreApprovalAdapter(db);
      const result = await revokeOrDeclineBloodBankAccount({
        entry,
        adapter,
        onStageChange: setApprovalStageLabel,
      });

      setActionBanner({
        type: !result.ok
          ? 'error'
          : result.optionalSyncWarning
            ? 'warning'
            : 'success',
        text: result.headline,
        stages: result.stages,
      });
    } finally {
      setBusyHospitalId(null);
      setApprovalStageLabel('');
    }
  };

  // Delete user and associated Firestore records
  const handleConfirmDeleteUser = async () => {
    if (!deleteTarget || !deleteReady) return;
    setDeletingUser(true);
    setActionBanner(null);
    const targetUid = deleteTarget.uid;
    const targetName = deleteTarget.fullName;

    try {
      type BatchOp =
        | { kind: 'delete'; ref: DocumentReference }
        | { kind: 'decrementPledge'; ref: DocumentReference };
      const ops: BatchOp[] = [];

      const mirrorSnap = await getDocs(query(collection(db, 'users', targetUid, 'pledges'), limit(250)));
      mirrorSnap.docs.forEach((d) => ops.push({ kind: 'delete', ref: d.ref }));
      const declinesSnap = await getDocs(
        query(collection(db, 'users', targetUid, 'declines'), limit(250))
      );
      declinesSnap.docs.forEach((d) => ops.push({ kind: 'delete', ref: d.ref }));

      const reqSnap = await getDocs(
        query(collection(db, 'blood_requests'), where('requesterId', '==', targetUid), limit(250))
      );
      for (const reqDoc of reqSnap.docs) {
        const pledgeSnap = await getDocs(
          query(collection(db, 'blood_requests', reqDoc.id, 'pledges'), limit(250))
        );
        pledgeSnap.docs.forEach((p) => ops.push({ kind: 'delete', ref: p.ref }));
        ops.push({ kind: 'delete', ref: reqDoc.ref });
      }

      const [buyerOrdersSnap, bankOrdersSnap] = await Promise.all([
        getDocs(query(collection(db, 'blood_orders'), where('buyerId', '==', targetUid), limit(250))),
        getDocs(
          query(collection(db, 'blood_orders'), where('bloodBankId', '==', targetUid), limit(250))
        ),
      ]);
      const seenOrderIds = new Set<string>();
      [...buyerOrdersSnap.docs, ...bankOrdersSnap.docs].forEach((oDoc) => {
        if (!seenOrderIds.has(oDoc.id)) {
          seenOrderIds.add(oDoc.id);
          ops.push({ kind: 'delete', ref: oDoc.ref });
        }
      });

      for (const req of bloodRequests) {
        if (req.requesterId === targetUid) continue;
        const userPledgeMatch = allPledges.find(
          (p) => p.requestId === req.id && p.donorId === targetUid
        );
        if (userPledgeMatch) {
          ops.push({
            kind: 'delete',
            ref: doc(db, 'blood_requests', req.id, 'pledges', targetUid),
          });
          if (userPledgeMatch.status === 'pledged' || userPledgeMatch.status === 'on_the_way') {
            const freshReqSnap = await getDoc(doc(db, 'blood_requests', req.id));
            if (freshReqSnap.exists()) {
              const freshReq = freshReqSnap.data() as BloodRequest;
              if (freshReq.status === 'active' && (freshReq.pledgedCount ?? 0) > 0) {
                ops.push({
                  kind: 'decrementPledge',
                  ref: doc(db, 'blood_requests', req.id),
                });
              }
            }
          }
        }
      }

      if (cooldowns[targetUid]) {
        ops.push({ kind: 'delete', ref: doc(db, 'donor_cooldowns', targetUid) });
      }
      ops.push({ kind: 'delete', ref: doc(db, 'donor_active_pledges', targetUid) });
      if (verifiedHospitals[targetUid]) {
        ops.push({ kind: 'delete', ref: doc(db, 'verified_hospitals', targetUid) });
      }
      if (verificationRequests[targetUid]) {
        ops.push({ kind: 'delete', ref: doc(db, 'hospital_verification_requests', targetUid) });
      }
      if (bloodBanks[targetUid]) {
        ops.push({ kind: 'delete', ref: doc(db, 'blood_banks', targetUid) });
      }
      ops.push({ kind: 'delete', ref: doc(db, 'users', targetUid) });

      for (let i = 0; i < ops.length; i += 400) {
        const chunk = ops.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((op) => {
          if (op.kind === 'delete') {
            batch.delete(op.ref);
          } else {
            batch.update(op.ref, {
              pledgedCount: increment(-1),
              updatedAt: serverTimestamp(),
            });
          }
        });
        await batch.commit();
      }

      setDeleteTarget(null);
      if (selectedUser?.uid === targetUid) {
        setSelectedUser(null);
      }
      setActionBanner({
        type: 'success',
        text: `Removed ${targetName} and all associated Firestore records.`,
      });
    } catch (err) {
      setActionBanner({
        type: 'error',
        text:
          err instanceof Error
            ? `Failed to delete user: ${err.message}`
            : 'Unable to delete user from database.',
      });
      try {
        handleFirestoreError(err, OperationType.DELETE, `users/${targetUid}`);
      } catch {
        // Logged
      }
    } finally {
      setDeletingUser(false);
    }
  };

  const handleResetAppActivityData = async () => {
    setResettingData(true);
    setActionBanner(null);
    try {
      const refsToDelete: DocumentReference[] = [];
      let requestCount = 0;
      let pledgeCount = 0;
      let cooldownCount = 0;
      let orderCount = 0;

      const reqSnap = await getDocs(query(collection(db, 'blood_requests'), limit(500)));
      for (const reqDoc of reqSnap.docs) {
        const reqPledgesSnap = await getDocs(
          query(collection(db, 'blood_requests', reqDoc.id, 'pledges'), limit(250))
        );
        reqPledgesSnap.docs.forEach((pDoc) => {
          refsToDelete.push(pDoc.ref);
          pledgeCount += 1;
        });
        refsToDelete.push(reqDoc.ref);
        requestCount += 1;
      }

      const ordersSnap = await getDocs(query(collection(db, 'blood_orders'), limit(500)));
      ordersSnap.docs.forEach((oDoc) => {
        refsToDelete.push(oDoc.ref);
        orderCount += 1;
      });

      const cooldownSnap = await getDocs(query(collection(db, 'donor_cooldowns'), limit(500)));
      cooldownSnap.docs.forEach((cDoc) => {
        refsToDelete.push(cDoc.ref);
        cooldownCount += 1;
      });

      const activePledgeSnap = await getDocs(query(collection(db, 'donor_active_pledges'), limit(500)));
      activePledgeSnap.docs.forEach((aDoc) => {
        refsToDelete.push(aDoc.ref);
      });

      for (const userDoc of users) {
        const [mirrorSnap, declinesSnap] = await Promise.all([
          getDocs(query(collection(db, 'users', userDoc.uid, 'pledges'), limit(250))),
          getDocs(query(collection(db, 'users', userDoc.uid, 'declines'), limit(250))),
        ]);
        mirrorSnap.docs.forEach((mDoc) => refsToDelete.push(mDoc.ref));
        declinesSnap.docs.forEach((dDoc) => refsToDelete.push(dDoc.ref));
      }

      for (let i = 0; i < refsToDelete.length; i += 400) {
        const chunk = refsToDelete.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach((ref) => batch.delete(ref));
        await batch.commit();
      }

      setConfirmResetOpen(false);
      setActionBanner({
        type: 'success',
        text: `Activity reset complete: cleared ${requestCount} alerts, ${orderCount} orders, ${pledgeCount} pledges, and ${cooldownCount} cooldowns.`,
      });
    } catch (err) {
      setActionBanner({
        type: 'error',
        text:
          err instanceof Error
            ? `Activity reset failed: ${err.message}`
            : 'Unable to reset app activity data.',
      });
      try {
        handleFirestoreError(err, OperationType.DELETE, 'blood_requests');
      } catch {
        // Logged
      }
    } finally {
      setResettingData(false);
    }
  };

  const navTabs: {
    id: AdminTab;
    label: string;
    mobileLabel: string;
    icon: typeof Activity;
  }[] = [
    { id: 'overview', label: 'Overview & Charts', mobileLabel: 'Overview', icon: Activity },
    { id: 'users', label: `User Directory (${stats.totalUsers})`, mobileLabel: 'Users', icon: Users },
    {
      id: 'hospitals',
      label: `Blood Banks (${stats.unverifiedHospitalUsersCount})`,
      mobileLabel: 'Banks',
      icon: Building2,
    },
    { id: 'activity', label: 'Orders & Alerts', mobileLabel: 'Orders', icon: ShoppingBag },
  ];

  const accountDonutSlices = [
    {
      id: 'personal',
      label: 'Personal Accounts',
      value: stats.personalUsersCount,
      color: '#DC2626',
    },
    {
      id: 'verified_bank',
      label: 'Verified Blood Banks',
      value: stats.verifiedHospitalUsersCount,
      color: '#0F766E',
    },
    {
      id: 'pending_bank',
      label: 'Pending Blood Banks',
      value: stats.unverifiedHospitalUsersCount,
      color: '#D97706',
    },
    {
      id: 'rejected_bank',
      label: 'Rejected Applications',
      value: stats.rejectedHospitalUsersCount,
      color: '#64748B',
    },
  ];

  const ordersDonutSlices = [
    {
      id: 'reserved',
      label: 'Buy Holds (Reserved)',
      value: stats.reservedOrdersCount,
      color: '#D97706',
    },
    {
      id: 'pending_swap',
      label: 'Pending Swaps',
      value: stats.pendingSwapsCount,
      color: '#334155',
    },
    {
      id: 'completed',
      label: 'Completed Orders',
      value: stats.completedOrdersCount,
      color: '#0F766E',
    },
    {
      id: 'closed',
      label: 'Expired / Cancelled / Declined',
      value: stats.closedOtherOrdersCount,
      color: '#DC2626',
    },
  ];

  return (
    <div className="min-h-screen md:h-screen md:overflow-hidden overflow-x-clip bg-[#F1F5F9] dark:bg-[#0B0E13] flex pb-16 md:pb-0 transition-colors duration-250">
      {/* Desktop Left Vertical Navigation Rail */}
      <aside className="hidden md:flex flex-col w-60 min-w-[240px] max-w-[240px] shrink-0 h-full sticky top-0 bg-[#F8FAFC] dark:bg-[#0F131A] border-r border-[#E2E8F0] dark:border-[#232A35] transition-colors duration-250 z-30">
        <div className="h-16 px-5 flex items-center justify-between border-b border-[#E2E8F0] dark:border-[#232A35]">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className="flex items-center whitespace-nowrap shrink-0"
          >
            <BrandLogo />
          </button>
        </div>

        <nav aria-label="Admin Workspace Navigation" className="flex-1 p-3 space-y-1.5 overflow-y-auto">
          {navTabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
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
                <span className="flex-1 text-left truncate">{tab.label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-4 rounded-full bg-[#DC2626] shrink-0"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#E2E8F0] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0F131A] space-y-2 shrink-0">
          <div className="bh-card-shell p-2.5 rounded-xl flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-lg bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] shadow-[0_1px_3px_rgba(220,38,38,0.28),inset_0_1px_0_rgba(255,255,255,0.2)] text-white font-display font-bold text-xs flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                {adminName || 'Administrator'}
              </span>
              <span className="block text-[11px] text-[#64748B] dark:text-[#94A3B8] truncate">
                System Admin
              </span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onSignOut}
              className="bh-btn-primary bh-btn-tactical flex-1 min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
            <ThemeToggle />
          </div>
        </div>
      </aside>

      {/* Main Content Column (Right Scrollable Section on Desktop) */}
      <div className="flex-1 min-w-0 flex flex-col md:h-full md:overflow-y-auto overflow-x-clip">
        {/* Top Utility Header (shown on mobile < md) */}
        <header className="md:hidden sticky top-0 z-30 bg-[#F1F5F9] dark:bg-[#0B0E13] border-b border-[#E2E8F0] dark:border-[#232A35] px-4 sm:px-6 h-16 flex items-center justify-between gap-4 shrink-0 transition-colors duration-150">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className="flex items-center whitespace-nowrap shrink-0"
          >
            <BrandLogo />
          </button>

          <div className="flex items-center gap-2.5 shrink-0 ml-auto">
            <ThemeToggle />
            <button
              type="button"
              onClick={onSignOut}
              className="bh-btn-primary bh-btn-tactical min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-5 lg:py-6 space-y-6">
          {/* Console Title Header */}
          <div className="pb-5 border-b border-[#DCE2EC] dark:border-[#232A35] flex flex-col sm:flex-row sm:items-end justify-between gap-4 transition-colors duration-200">
            <div className="space-y-2">
              <div className="inline-flex items-center gap-2 px-2.5 py-1 bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] text-[11px] font-semibold uppercase tracking-[0.06em] rounded-md shadow-xs">
                <ShieldCheck className="w-3.5 h-3.5 text-[#DC2626] dark:text-[#F87171] shrink-0" />
                <span>Admin Console · Live Governance &amp; Analytics</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] tracking-tight">
                System Analytics, Users &amp; Blood Banks
              </h1>
              <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8] font-mono-tabular">
                Signed in as {adminName || 'Administrator'}
              </p>
            </div>
          </div>

        {dataError && (
          <div className="p-4 rounded-lg bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
            {dataError}
          </div>
        )}

        {busyHospitalId && approvalStageLabel && (
          <div className="p-3.5 rounded-lg border bg-[#F8FAFC] dark:bg-[#171C24] border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#0F766E] text-xs text-[#0F172A] dark:text-[#E2E8F0] flex items-center gap-2.5">
            <Clock className="w-4 h-4 text-[#0F766E] dark:text-[#2DD4BF] animate-spin shrink-0" />
            <span>
              <strong className="font-semibold">Verification in progress:</strong> {approvalStageLabel}
            </span>
          </div>
        )}

        {actionBanner && (
          <div
            className={`p-3.5 rounded-lg border text-xs space-y-2.5 ${
              actionBanner.type === 'success'
                ? 'bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]'
                : actionBanner.type === 'warning'
                  ? 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#92400E] dark:text-[#FBBF24]'
                  : 'bg-[#F8FAFC] dark:bg-[#171C24] border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-[#B91C1C] dark:text-[#FCA5A5]'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <span className="font-medium leading-relaxed">{actionBanner.text}</span>
              <button
                type="button"
                onClick={() => setActionBanner(null)}
                aria-label="Dismiss notification"
                className="text-current opacity-70 hover:opacity-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {actionBanner.stages && actionBanner.stages.length > 0 && (
              <div className="pt-2 border-t border-current/15 grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                {actionBanner.stages.map((stage) => (
                  <div
                    key={`${stage.id}-${stage.path}`}
                    className="flex items-start gap-1.5 px-2 py-1 rounded bg-white/60 dark:bg-black/20"
                  >
                    <span className="font-semibold uppercase shrink-0">
                      [{stage.status}]
                    </span>
                    <span className="min-w-0">
                      <span className="font-semibold">{stage.label}</span>
                      <span className="opacity-80"> · {stage.operationType} {stage.path}</span>
                      {stage.detail ? <span className="block opacity-90">{stage.detail}</span> : null}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* OVERVIEW & CHARTS TAB */}
        {activeTab === 'overview' && (
          <div key="overview" className="space-y-6">
            {/* Primary 4-Column KPI Strip */}
            <section aria-label="Platform Statistics" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bh-bezel">
                <div className="bh-card-shell bh-card-hover rounded-[13px] overflow-hidden h-full flex items-stretch">
                  <div className="w-1.5 shrink-0 bg-gradient-to-b from-[#475569] via-[#334155] to-[#1E293B]" />
                  <div className="min-w-0 flex-1 flex flex-col justify-between">
                    <div className="p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                        <span>Registered Accounts</span>
                        <span className="w-7 h-7 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1] inline-flex items-center justify-center shrink-0">
                          <Users className="w-3.5 h-3.5" />
                        </span>
                      </div>
                      <div className="text-3xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-2">
                        {loadingUsers ? '—' : stats.totalUsers}
                      </div>
                    </div>
                    <div className="px-4 py-2 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] text-[11px] text-[#475569] dark:text-[#94A3B8] font-mono-tabular">
                      {stats.personalUsersCount} personal · {stats.bloodBankUsersCount} blood banks
                    </div>
                  </div>
                </div>
              </div>

              <div className="bh-bezel">
                <div className="bh-card-shell bh-card-hover rounded-[13px] overflow-hidden h-full flex items-stretch">
                  <div className="w-1.5 shrink-0 bg-gradient-to-b from-[#14B8A6] via-[#0F766E] to-[#115E59]" />
                  <div className="min-w-0 flex-1 flex flex-col justify-between">
                    <div className="p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                        <span>Live Bank Stock</span>
                        <span className="w-7 h-7 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-[#0F766E] dark:text-[#2DD4BF] inline-flex items-center justify-center shrink-0">
                          <Building2 className="w-3.5 h-3.5" />
                        </span>
                      </div>
                      <div className="text-3xl font-extrabold text-[#0F766E] dark:text-[#2DD4BF] font-mono-tabular mt-2">
                        {stats.totalBankUnits} unit{stats.totalBankUnits === 1 ? '' : 's'}
                      </div>
                    </div>
                    <div className="px-4 py-2 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] text-[11px] text-[#475569] dark:text-[#94A3B8] font-mono-tabular">
                      {stats.verifiedBankCount} verified banks · {stats.lowOrOutTypeSlots} low/out slots
                    </div>
                  </div>
                </div>
              </div>

              <div className="bh-bezel">
                <div className="bh-card-shell bh-card-hover rounded-[13px] overflow-hidden h-full flex items-stretch">
                  <div className="w-1.5 shrink-0 bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C]" />
                  <div className="min-w-0 flex-1 flex flex-col justify-between">
                    <div className="p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                        <span>Bank Orders &amp; Swaps</span>
                        <span className="w-7 h-7 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] inline-flex items-center justify-center shrink-0">
                          <ShoppingBag className="w-3.5 h-3.5" />
                        </span>
                      </div>
                      <div className="text-3xl font-extrabold text-[#DC2626] dark:text-[#F87171] font-mono-tabular mt-2">
                        {stats.totalOrders}
                      </div>
                    </div>
                    <div className="px-4 py-2 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] text-[11px] text-[#475569] dark:text-[#94A3B8] font-mono-tabular">
                      {stats.reservedOrdersCount + stats.pendingSwapsCount} active · {stats.completedOrdersCount} completed
                    </div>
                  </div>
                </div>
              </div>

              <div className="bh-bezel">
                <div className="bh-card-shell bh-card-hover rounded-[13px] overflow-hidden h-full flex items-stretch">
                  <div className="w-1.5 shrink-0 bg-gradient-to-b from-[#F59E0B] via-[#D97706] to-[#B45309]" />
                  <div className="min-w-0 flex-1 flex flex-col justify-between">
                    <div className="p-4 sm:p-5">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                        <span>Donations &amp; Alerts</span>
                        <span className="w-7 h-7 rounded-lg bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24] inline-flex items-center justify-center shrink-0">
                          <Droplets className="w-3.5 h-3.5" />
                        </span>
                      </div>
                      <div className="text-3xl font-extrabold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-2">
                        {stats.totalBloodUnitsDonated} unit{stats.totalBloodUnitsDonated === 1 ? '' : 's'}
                      </div>
                    </div>
                    <div className="px-4 py-2 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] text-[11px] text-[#475569] dark:text-[#94A3B8] font-mono-tabular">
                      {stats.activeAlertsCount} active alerts · {stats.activeCooldownsCount} in recovery
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Pie / Donut Charts Row */}
            <section className="grid lg:grid-cols-2 gap-6">
              <AdminDonutChart
                title="Account Mix (Pie / Donut)"
                subtitle="Unified Personal accounts vs. Blood Bank approval statuses"
                centerLabel="Total Entities"
                slices={accountDonutSlices}
              />
              <AdminDonutChart
                title="Blood Bank Order Lifecycle"
                subtitle="Live distribution across direct Buy holds and Exchange swaps"
                centerLabel="Total Orders"
                slices={ordersDonutSlices}
              />
            </section>

            {/* Grouped Bar Chart: Supply vs Demand by Blood Type */}
            <BloodSupplyDemandBarChart data={stats.supplyDemandSeries} />

            {/* Time-Series Line / Area Graph */}
            <ActivityTrendLineChart days30={stats.days30} />

            {/* Blood Banks Awaiting Verification Quick Queue */}
            <section className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden">
                <div className="px-5 sm:px-6 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm sm:text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                      Blood Banks Awaiting Verification ({stats.unverifiedHospitalUsersCount})
                    </h2>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-0.5">
                      Approving verifies the Blood Bank and initializes its 8-blood-type inventory board immediately.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('hospitals')}
                    className="bh-btn-primary bh-btn-tactical min-h-[34px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
                  >
                    Open All Blood Banks
                  </button>
                </div>

                <div className="p-5 sm:p-6">
                  {allHospitalAccounts.filter((h) => !h.verified && !h.isRejected).length === 0 ? (
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                      No Blood Bank applications currently awaiting approval.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] rounded-xl overflow-hidden">
                      {allHospitalAccounts
                        .filter((h) => !h.verified && !h.isRejected)
                        .slice(0, 5)
                        .map((entry) => {
                          const { uid, user: hUser, request, displayName, contactName, contactEmail } =
                            entry;
                          const inspectEntry = () => {
                            if (hUser) setSelectedUser(hUser);
                            else setSelectedHospitalEntry(entry);
                          };
                          return (
                            <div
                              key={uid}
                              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-white dark:hover:bg-[#171C24] border-l-4 border-l-[#D97706] transition-colors duration-200"
                            >
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  onClick={inspectEntry}
                                  className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] text-left truncate block"
                                >
                                  {displayName}
                                </button>
                                <div className="text-xs text-[#475569] dark:text-[#94A3B8] mt-1 flex flex-wrap items-center gap-1.5">
                                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] font-medium">
                                    {contactName}
                                  </span>
                                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#475569] dark:text-[#CBD5E1]">
                                    {contactEmail || 'Email not provided'}
                                  </span>
                                  {request && request.licenseNumber !== 'N/A' && (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] font-mono-tabular text-[#475569] dark:text-[#CBD5E1]">
                                      License {request.licenseNumber} · {request.city}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={inspectEntry}
                                  className="bh-btn-primary bh-btn-tactical min-h-[36px] px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
                                >
                                  Inspect
                                </button>
                                <button
                                  type="button"
                                  disabled={busyHospitalId === uid}
                                  onClick={() => void handleApproveVerifyHospital(entry)}
                                  className="bh-btn-primary min-h-[36px] px-3.5 py-1.5 bg-[#0F766E] hover:bg-[#115E59] border border-[#115E59] text-white text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                                >
                                  {busyHospitalId === uid ? 'Approving...' : 'Approve & Verify'}
                                </button>
                                <button
                                  type="button"
                                  disabled={busyHospitalId === uid}
                                  onClick={() => void handleRevokeOrDeclineHospital(entry)}
                                  className="bh-btn-primary bh-btn-crimson min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                                >
                                  Reject
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}

        {/* USER DIRECTORY TAB */}
        {activeTab === 'users' && (
          <section key="users" className="space-y-4">
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-4 space-y-3">
                <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="search"
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      placeholder="Search by user name, Blood Bank name, email, phone, or city..."
                      className="bh-input w-full min-h-[42px] pl-10 pr-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                      {(
                        [
                          { id: 'all', label: `All (${users.length})` },
                          { id: 'personal', label: `Personal (${stats.personalUsersCount})` },
                          { id: 'blood_bank', label: `Blood Banks (${stats.bloodBankUsersCount})` },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setRoleFilter(opt.id)}
                          className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                            roleFilter === opt.id
                              ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                              : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <select
                      aria-label="Filter by blood type"
                      value={bloodTypeFilter}
                      onChange={(e) => setBloodTypeFilter(e.target.value as 'all' | BloodType)}
                      className="bh-input min-h-[40px] px-3 py-1.5 text-xs font-semibold bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                    >
                      <option value="all">All Blood Types</option>
                      {BLOOD_TYPES.map((bt) => (
                        <option key={bt} value={bt}>
                          {bt}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="Filter by status"
                      value={userStatusFilter}
                      onChange={(e) => setUserStatusFilter(e.target.value as UserStatusFilter)}
                      className="bh-input min-h-[40px] px-3 py-1.5 text-xs font-semibold bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                    >
                      <option value="all">All Statuses</option>
                      <option value="verified_bank">Verified Blood Banks</option>
                      <option value="pending_bank">Pending Blood Banks</option>
                      <option value="cooldown">On 90d Cooldown</option>
                    </select>

                    <select
                      aria-label="Sort users"
                      value={userSortOrder}
                      onChange={(e) => setUserSortOrder(e.target.value as UserSortOrder)}
                      className="bh-input min-h-[40px] px-3 py-1.5 text-xs font-semibold bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg text-[#0F172A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                    >
                      <option value="newest">Newest Joined</option>
                      <option value="name">Name (A–Z)</option>
                      <option value="activity">Most Active</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B] dark:text-[#94A3B8] font-mono-tabular">
                  <span>
                    Showing {pagedUsers.length} of {filteredUsers.length} matching account
                    {filteredUsers.length === 1 ? '' : 's'} · Click any row for full inventory &amp; history
                  </span>
                  {(userSearch || roleFilter !== 'all' || bloodTypeFilter !== 'all' || userStatusFilter !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setUserSearch('');
                        setRoleFilter('all');
                        setBloodTypeFilter('all');
                        setUserStatusFilter('all');
                      }}
                      className="font-sans font-semibold text-[#DC2626] dark:text-[#F87171] hover:underline"
                    >
                      Clear all filters
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden">
                {loadingUsers ? (
                  <div className="p-8 text-center text-sm text-[#64748B] dark:text-[#94A3B8]">
                    Loading registered users...
                  </div>
                ) : filteredUsers.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      No matching users found
                    </p>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8]">
                      Try adjusting your search or role filters.
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[#E2E8F0] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#171C24] text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                            <th className="py-3 px-4">User / Blood Bank</th>
                            <th className="py-3 px-4">Account Type</th>
                            <th className="py-3 px-4">Blood / Stock</th>
                            <th className="py-3 px-4">Activity</th>
                            <th className="py-3 px-4">Contact</th>
                            <th className="py-3 px-4">Joined</th>
                            <th className="py-3 px-4 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] text-xs">
                          {pagedUsers.map((u) => {
                            const isBank = isBloodBankRole(u.role);
                            const isVerifiedBank = isBank && Boolean(verifiedHospitals[u.uid]);
                            const isRejectedBank =
                              isBank &&
                              !isVerifiedBank &&
                              verificationRequests[u.uid]?.status === 'rejected';
                            const bankRec = isBank ? bloodBanks[u.uid] : null;
                            const totalBankUnits = bankRec
                              ? BLOOD_TYPES.reduce((sum, bt) => sum + (bankRec.inventory?.[bt]?.units ?? 0), 0)
                              : 0;
                            const stockedTypesCount = bankRec
                              ? BLOOD_TYPES.filter((bt) => (bankRec.inventory?.[bt]?.units ?? 0) > 0).length
                              : 0;
                            const cdDays = cooldowns[u.uid]
                              ? getCooldownDaysRemaining(cooldowns[u.uid].cooldownUntil)
                              : 0;
                            const act = userActivityStats[u.uid] || {
                              requests: 0,
                              donations: 0,
                              orders: 0,
                            };

                            return (
                              <tr
                                key={u.uid}
                                onClick={() => setSelectedUser(u)}
                                className="hover:bg-[#F8FAFC] dark:hover:bg-[#171C24] cursor-pointer transition-colors duration-200"
                              >
                                <td className="py-3.5 px-4">
                                  <div className="font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                    {isBank ? u.hospitalName?.trim() || u.fullName : u.fullName}
                                  </div>
                                  {isBank && u.hospitalName && (
                                    <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                                      Coordinator: {u.fullName}
                                    </div>
                                  )}
                                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                    {isBank && isVerifiedBank && (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-[10px] font-semibold text-[#047857] dark:text-[#34D399]">
                                        Verified Bank
                                      </span>
                                    )}
                                    {isBank && !isVerifiedBank && !isRejectedBank && (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-[10px] font-semibold text-[#B45309] dark:text-[#FBBF24]">
                                        Pending Verification
                                      </span>
                                    )}
                                    {isBank && isRejectedBank && (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] text-[10px] font-semibold text-[#DC2626] dark:text-[#F87171]">
                                        Rejected
                                      </span>
                                    )}
                                    {!isBank && cdDays > 0 && (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-[10px] font-mono-tabular font-semibold text-[#B45309] dark:text-[#FBBF24]">
                                        {cdDays}d Cooldown
                                      </span>
                                    )}
                                  </div>
                                </td>

                                <td className="py-3.5 px-4 whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                                      isBank
                                        ? 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#343E4E] text-[#0F172A] dark:text-[#F8FAFC]'
                                        : 'bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]'
                                    }`}
                                  >
                                    {getDisplayRoleLabel(u.role)}
                                  </span>
                                </td>

                                <td className="py-3.5 px-4 whitespace-nowrap">
                                  {isBank ? (
                                    <span className="font-mono-tabular font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                                      {totalBankUnits}u ({stockedTypesCount}/8 types)
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-md bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] text-xs font-extrabold text-white font-display">
                                      {u.bloodType}
                                    </span>
                                  )}
                                </td>

                                <td className="py-3.5 px-4 font-mono-tabular text-[#475569] dark:text-[#94A3B8] whitespace-nowrap">
                                  {isBank
                                    ? `${act.orders} orders · ${act.requests} alerts`
                                    : `${act.donations} don · ${act.orders} ord · ${act.requests} req`}
                                </td>

                                <td className="py-3.5 px-4">
                                  <div className="font-mono-tabular text-[#0F172A] dark:text-[#F8FAFC] whitespace-nowrap">
                                    {u.phoneNumber}
                                  </div>
                                  <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] truncate max-w-[200px]">
                                    {u.email || 'Email not synced'}
                                  </div>
                                </td>

                                <td className="py-3.5 px-4 font-mono-tabular text-[#64748B] dark:text-[#94A3B8] whitespace-nowrap">
                                  {formatDateLabel(u.createdAt)}
                                </td>

                                <td
                                  className="py-3.5 px-4 text-right whitespace-nowrap"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setSelectedUser(u)}
                                      className="bh-btn-primary bh-btn-tactical min-h-[34px] px-2.5 py-1 rounded-lg inline-flex items-center gap-1 font-semibold"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                      <span>View</span>
                                    </button>

                                    {isBank && !isVerifiedBank && !isRejectedBank && (
                                      <button
                                        type="button"
                                        disabled={busyHospitalId === u.uid}
                                        onClick={() => void handleApproveVerifyHospital(buildEntryFromUser(u))}
                                        className="bh-btn-primary min-h-[34px] px-2.5 py-1 bg-[#0F766E] hover:bg-[#115E59] border border-[#115E59] text-white rounded-lg font-semibold disabled:opacity-60"
                                      >
                                        Verify
                                      </button>
                                    )}

                                    {u.uid !== adminUid && (
                                      <button
                                        type="button"
                                        onClick={() => setDeleteTarget(u)}
                                        aria-label={`Delete ${u.fullName}`}
                                        className="bh-btn-primary bh-btn-crimson min-h-[34px] px-2.5 py-1 rounded-lg inline-flex items-center gap-1 font-semibold"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        <span>Delete</span>
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {totalUserPages > 1 && (
                      <div className="px-4 py-3 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-between gap-3 text-xs">
                        <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                          Page {safeUserPage} of {totalUserPages}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={safeUserPage <= 1}
                            onClick={() => setUserPage((p) => Math.max(1, p - 1))}
                            className="bh-btn-primary bh-btn-neutral min-h-[32px] px-2.5 py-1 rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                            <span>Prev</span>
                          </button>
                          <button
                            type="button"
                            disabled={safeUserPage >= totalUserPages}
                            onClick={() => setUserPage((p) => Math.min(totalUserPages, p + 1))}
                            className="bh-btn-primary bh-btn-neutral min-h-[32px] px-2.5 py-1 rounded-lg inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <span>Next</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </section>
        )}

        {/* BLOOD BANKS TAB */}
        {activeTab === 'hospitals' && (
          <section key="hospitals" className="space-y-4">
            <div className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                    Blood Bank Verifications &amp; Live Stock Overview
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1 leading-relaxed">
                    Approving activates a Blood Bank&rsquo;s account and live 8-type stock board in the Blood Banks marketplace.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl shrink-0">
                  {(
                    [
                      { id: 'all', label: `All (${stats.hospitalUsersCount})` },
                      { id: 'pending', label: `Pending (${stats.unverifiedHospitalUsersCount})` },
                      { id: 'verified', label: `Verified (${stats.verifiedHospitalUsersCount})` },
                      { id: 'rejected', label: `Rejected (${stats.rejectedHospitalUsersCount})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setHospitalFilter(tab.id)}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                        hospitalFilter === tab.id
                          ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                          : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {hospitalAccounts.length === 0 ? (
              <div className="bh-bezel">
                <div className="bh-card-shell rounded-[13px] p-8 text-center">
                  <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    No Blood Banks in this filter
                  </p>
                </div>
              </div>
            ) : (
              <div className="grid gap-4">
                {hospitalAccounts.map((entry) => {
                  const {
                    uid,
                    user: hUser,
                    verified,
                    request,
                    bank,
                    isRejected,
                    displayName,
                    contactName,
                    contactEmail,
                    phoneNumber,
                  } = entry;
                  const isBusy = busyHospitalId === uid;
                  const inspectEntry = () => {
                    if (hUser) setSelectedUser(hUser);
                    else setSelectedHospitalEntry(entry);
                  };
                  const bankTotalUnits = bank
                    ? BLOOD_TYPES.reduce((s, bt) => s + (bank.inventory?.[bt]?.units ?? 0), 0)
                    : 0;
                  const bankOrdersCount = bloodOrders.filter((o) => o.bloodBankId === uid).length;

                  return (
                    <div key={uid} className="bh-bezel">
                      <div className="bh-card-shell bh-card-hover rounded-[13px] overflow-hidden flex items-stretch">
                        <div
                          className={`w-2.5 sm:w-3 shrink-0 ${
                            verified
                              ? 'bg-gradient-to-b from-[#14B8A6] via-[#0F766E] to-[#115E59]'
                              : isRejected
                                ? 'bg-gradient-to-b from-[#E11D48] via-[#DC2626] to-[#B91C1C]'
                                : 'bg-gradient-to-b from-[#F59E0B] via-[#D97706] to-[#B45309]'
                          }`}
                        />

                        <div className="min-w-0 flex-1 flex flex-col">
                          <div className="p-4 sm:p-5 space-y-2.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={inspectEntry}
                                className="text-base sm:text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] text-left"
                              >
                                {displayName}
                              </button>
                              {verified ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]">
                                  <CheckCircle2 className="w-3 h-3" />
                                  Verified Blood Bank
                                </span>
                              ) : isRejected ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]">
                                  <XCircle className="w-3 h-3" />
                                  Rejected
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]">
                                  <Clock className="w-3 h-3" />
                                  Awaiting Approval
                                </span>
                              )}
                              {bank && (
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-mono-tabular font-semibold text-[#0F766E] dark:text-[#2DD4BF]">
                                  {bankTotalUnits} units stocked · {bankOrdersCount} orders
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                                Coordinator: <strong className="ml-1 text-[#0F172A] dark:text-[#F8FAFC]">{contactName}</strong>
                              </span>
                              <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#334155] dark:text-[#CBD5E1]">
                                {contactEmail || 'Email not provided'}
                              </span>
                              {phoneNumber && (
                                <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] font-mono-tabular text-[#334155] dark:text-[#CBD5E1]">
                                  {phoneNumber}
                                </span>
                              )}
                              {request && request.licenseNumber !== 'N/A' && (
                                <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] font-mono-tabular text-[#334155] dark:text-[#CBD5E1]">
                                  License {request.licenseNumber} · {request.city}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="px-4 sm:px-5 py-3 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-between gap-2.5">
                            <span className="text-[11px] font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                              {bank?.stockUpdatedAt
                                ? `Stock updated ${formatTimeAgo(bank.stockUpdatedAt)}`
                                : request && request.licenseNumber !== 'N/A'
                                  ? `Submitted ${formatDateLabel(request.createdAt)}`
                                  : 'Blood Bank Account'}
                            </span>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={inspectEntry}
                                className="bh-btn-primary bh-btn-tactical min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap"
                              >
                                View Stock &amp; Info
                              </button>

                              {verified ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleRevokeOrDeclineHospital(entry)}
                                  className="bh-btn-primary bh-btn-crimson min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                                >
                                  {isBusy ? 'Updating...' : 'Revoke Verification'}
                                </button>
                              ) : isRejected ? (
                                <span className="text-xs font-semibold text-[#B91C1C] dark:text-[#FCA5A5] px-2 whitespace-nowrap">
                                  Verification Permanently Declined
                                </span>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleApproveVerifyHospital(entry)}
                                    className="bh-btn-primary min-h-[36px] px-4 py-1.5 bg-[#0F766E] hover:bg-[#115E59] border border-[#115E59] text-white text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                                  >
                                    {isBusy ? 'Approving...' : 'Approve & Verify'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleRevokeOrDeclineHospital(entry)}
                                    className="bh-btn-primary bh-btn-crimson min-h-[36px] px-3.5 py-1.5 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* ORDERS & ALERTS TAB */}
        {activeTab === 'activity' && (
          <div key="activity" className="space-y-6">
            <section className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden">
                <div className="px-5 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex items-center gap-1 p-1 bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                      <button
                        type="button"
                        onClick={() => setActivityMode('orders')}
                        className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                          activityMode === 'orders'
                            ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                            : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                        }`}
                      >
                        Blood Bank Orders ({bloodOrders.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setActivityMode('requests')}
                        className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                          activityMode === 'requests'
                            ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                            : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                        }`}
                      >
                        Emergency Alerts ({bloodRequests.length})
                      </button>
                    </div>

                    <div className="relative w-full sm:w-80">
                      <Search className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="search"
                        value={activitySearch}
                        onChange={(e) => setActivitySearch(e.target.value)}
                        placeholder={
                          activityMode === 'orders'
                            ? 'Search code, buyer, bank, or blood type...'
                            : 'Search hospital, ref code, or patient...'
                        }
                        className="bh-input w-full min-h-[40px] pl-10 pr-3.5 py-1.5 text-xs sm:text-sm bg-white dark:bg-[#0D1117] border border-[#CBD5E1] dark:border-[#2B3340] text-[#0F172A] dark:text-[#F8FAFC] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 focus:border-[#DC2626]"
                      />
                    </div>
                  </div>

                  {activityMode === 'orders' ? (
                    <div className="flex flex-wrap items-center gap-1 p-1 w-fit bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                      {(
                        [
                          { id: 'all', label: `All (${bloodOrders.length})` },
                          {
                            id: 'active',
                            label: `Active (${stats.reservedOrdersCount + stats.pendingSwapsCount})`,
                          },
                          { id: 'buy', label: 'Buy Holds' },
                          { id: 'exchange', label: 'Exchanges' },
                          { id: 'completed', label: `Completed (${stats.completedOrdersCount})` },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setOrderStatusFilter(tab.id)}
                          className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                            orderStatusFilter === tab.id
                              ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                              : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1 p-1 w-fit bg-[#E6EAF0]/80 dark:bg-[#0D1117] border border-[#CFD7E2] dark:border-[#232A35] rounded-xl">
                      {(
                        [
                          { id: 'all', label: `All (${bloodRequests.length})` },
                          { id: 'active', label: `Active (${stats.activeAlertsCount})` },
                          { id: 'fulfilled', label: `Fulfilled (${stats.fulfilledRequestsCount})` },
                          { id: 'cancelled', label: `Cancelled (${stats.cancelledRequestsCount})` },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setActivityFilter(tab.id)}
                          className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                            activityFilter === tab.id
                              ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                              : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-5">
                  {activityMode === 'orders' ? (
                    filteredOrders.length === 0 ? (
                      <p className="text-xs text-[#64748B] dark:text-[#94A3B8] py-4 text-center">
                        No Buy or Exchange orders match your current filter.
                      </p>
                    ) : (
                      <div className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] rounded-xl overflow-hidden">
                        {filteredOrders.map((order) => (
                          <div
                            key={order.id}
                            className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-white dark:hover:bg-[#171C24] transition-colors"
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="px-2 py-0.5 rounded bg-white dark:bg-[#1B212A] border border-[#CBD5E1] dark:border-[#2B3340] font-mono-tabular font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                  {order.orderCode}
                                </span>
                                <span className="px-2 py-0.5 rounded bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] font-bold text-white">
                                  {order.bloodTypeRequested}
                                </span>
                                <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                  {order.units} unit{order.units === 1 ? '' : 's'}
                                </span>
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[11px] font-semibold text-[#334155] dark:text-[#CBD5E1]">
                                  {order.orderType === 'buy' ? (
                                    <>
                                      <ShoppingBag className="w-3 h-3 text-[#DC2626]" />
                                      Buy ({formatCurrencyPkr(order.totalPrice)})
                                    </>
                                  ) : (
                                    <>
                                      <ArrowLeftRight className="w-3 h-3 text-[#0F766E]" />
                                      Exchange ({order.replacementDonorBloodType})
                                    </>
                                  )}
                                </span>
                              </div>
                              <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
                                Buyer: <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{order.buyerName}</strong> → Blood Bank:{' '}
                                <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{order.bloodBankName}</strong> ·{' '}
                                {formatTimeAgo(order.createdAt)}
                              </div>
                            </div>

                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-md border text-[11px] font-semibold capitalize shrink-0 ${
                                order.status === 'completed'
                                  ? 'bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]'
                                  : order.status === 'reserved' || order.status === 'pending_swap'
                                    ? 'bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]'
                                    : 'bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#64748B] dark:text-[#94A3B8]'
                              }`}
                            >
                              {order.status.replace('_', ' ')}
                            </span>
                          </div>
                        ))}
                      </div>
                    )
                  ) : filteredActivityRequests.length === 0 ? (
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] py-4 text-center">
                      No emergency blood alerts match the selected filter.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] rounded-xl overflow-hidden">
                      {filteredActivityRequests.map((req) => {
                        const reqPledges = allPledges.filter((p) => p.requestId === req.id);
                        const completedCount = reqPledges.filter((p) => p.status === 'completed').length;
                        const unitsSupplied =
                          typeof req.unitsFulfilled === 'number' && Number.isFinite(req.unitsFulfilled)
                            ? Math.max(0, Math.min(req.unitsRequired, req.unitsFulfilled))
                            : completedCount;
                        const requesterUser = users.find((u) => u.uid === req.requesterId) || null;
                        return (
                          <div
                            key={req.id}
                            className={`p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-white dark:hover:bg-[#171C24] border-l-4 transition-colors duration-200 ${
                              req.status === 'active'
                                ? 'border-l-[#DC2626]'
                                : req.status === 'fulfilled'
                                  ? 'border-l-[#0F766E]'
                                  : 'border-l-[#64748B]'
                            }`}
                          >
                            <div className="space-y-1.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                  Ref {formatRequestCode(req)}
                                </span>
                                <span className="inline-flex items-center px-2 py-0.5 rounded bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] font-bold text-white">
                                  {req.bloodTypeNeeded}
                                </span>
                                <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] font-medium text-[#334155] dark:text-[#CBD5E1]">
                                  {req.urgencyLevel}
                                </span>
                                <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] font-mono-tabular font-medium text-[#334155] dark:text-[#CBD5E1]">
                                  {unitsSupplied}/{req.unitsRequired} donated
                                </span>
                                <span className="text-[#64748B] dark:text-[#94A3B8] px-1">
                                  {formatTimeAgo(req.createdAt)}
                                </span>
                              </div>

                              <div className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC] flex flex-wrap items-center gap-2">
                                <span>{req.hospitalName}</span>
                                {req.isVerifiedHospital && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]">
                                    Verified Blood Bank
                                  </span>
                                )}
                              </div>

                              <div className="text-xs text-[#475569] dark:text-[#94A3B8]">
                                Requested by{' '}
                                {requesterUser ? (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedUser(requesterUser)}
                                    className="font-semibold text-[#0F172A] dark:text-[#F8FAFC] hover:text-[#DC2626] dark:hover:text-[#F87171] hover:underline"
                                  >
                                    {req.requesterName}
                                  </button>
                                ) : (
                                  <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                                    {req.requesterName}
                                  </span>
                                )}{' '}
                                · {req.locationAddress}
                              </div>
                            </div>

                            <div className="text-xs font-semibold shrink-0">
                              {req.status === 'active' && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]">
                                  <AlertCircle className="w-3.5 h-3.5" />
                                  Active ({req.unitsRemaining} left)
                                </span>
                              )}
                              {req.status === 'fulfilled' && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Fulfilled
                                </span>
                              )}
                              {req.status === 'cancelled' && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#64748B] dark:text-[#94A3B8]">
                                  <XCircle className="w-3.5 h-3.5" />
                                  Cancelled
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* Administrative Data Maintenance */}
            <section className="bh-bezel">
              <div className="bh-card-shell rounded-[13px] overflow-hidden flex items-stretch">
                <div className="w-2 shrink-0 bg-gradient-to-b from-[#E11D48] via-[#DC2626] to-[#B91C1C]" />
                <div className="min-w-0 flex-1">
                  <div className="p-5 sm:p-6">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#DC2626] dark:text-[#F87171] mb-1">
                      Maintenance Control
                    </div>
                    <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                      Reset App Activity Data
                    </h2>
                    <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1 leading-relaxed">
                      Clears all blood requests, donor pledges, Buy/Exchange orders, and 90-day cooldowns while preserving user profiles and Blood Bank verifications.
                    </p>
                  </div>

                  <div className="px-5 sm:px-6 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-end gap-2">
                    {!confirmResetOpen ? (
                      <button
                        type="button"
                        onClick={() => setConfirmResetOpen(true)}
                        className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Reset Activity Data</span>
                      </button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={resettingData}
                          onClick={() => void handleResetAppActivityData()}
                          className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                        >
                          {resettingData ? 'Clearing Data...' : 'Confirm Clear All Activity'}
                        </button>
                        <button
                          type="button"
                          disabled={resettingData}
                          onClick={() => setConfirmResetOpen(false)}
                          className="bh-btn-primary bh-btn-neutral min-h-[40px] px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}
        </main>
      </div>

      {/* Sticky Bottom Mobile Navigation Bar */}
      <nav
        aria-label="Mobile Admin Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#F8FAFC] dark:bg-[#0F131A] border-t border-[#E2E8F0] dark:border-[#232A35] px-2 py-2 flex items-center gap-1 transition-colors duration-150"
      >
        {navTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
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
              <span>{tab.mobileLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* CLICKED USER INFO DRAWER */}
      <AnimatedModal
        item={selectedUser && selectedUserActivity ? { user: selectedUser, activity: selectedUserActivity } : null}
        variant="drawer"
        zIndexClass="z-40"
        onClose={() => setSelectedUser(null)}
        ariaLabelledBy="admin-user-detail-title"
      >
        {({ user: activeUser, activity: activeActivity }) => (
          <aside className="w-full h-full bg-white dark:bg-[#11151B] border-l border-[#DCE2EC] dark:border-[#232A35] flex flex-col shadow-2xl transition-colors duration-200">
            <div className="px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-4 shrink-0">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                  {activeActivity.isBank ? 'Blood Bank Record' : 'Personal Account Record'}
                </div>
                <h2
                  id="admin-user-detail-title"
                  className="text-xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] mt-0.5 truncate"
                >
                  {activeActivity.isBank
                    ? activeUser.hospitalName?.trim() || activeUser.fullName
                    : activeUser.fullName}
                </h2>
                <div className="text-xs text-[#475569] dark:text-[#94A3B8] mt-1 flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    {getDisplayRoleLabel(activeUser.role)}
                  </span>
                  <span aria-hidden="true">·</span>
                  {activeActivity.isBank ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#0F766E] dark:text-[#2DD4BF] font-semibold">
                      {activeActivity.bankRecord
                        ? `${BLOOD_TYPES.reduce(
                            (s, bt) => s + (activeActivity.bankRecord?.inventory?.[bt]?.units ?? 0),
                            0
                          )} units in stock`
                        : 'Stock board pending'}
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-gradient-to-b from-[#EF4444] via-[#DC2626] to-[#B91C1C] border border-[#B91C1C] font-bold text-white">
                      {activeUser.bloodType}
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedUser(null)}
                aria-label="Close user details"
                className="bh-btn-primary bh-btn-neutral min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Profile Info */}
              <div className="space-y-3 text-xs">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                  Profile &amp; Contact Information
                </h3>
                <div className="bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] rounded-xl divide-y divide-[#E2E8F0] dark:divide-[#232A35]">
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8] inline-flex items-center gap-1.5">
                      <Mail className="w-3.5 h-3.5" /> Email
                    </span>
                    <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC] break-all text-right">
                      {activeUser.email || 'Not synced yet'}
                    </span>
                  </div>
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8] inline-flex items-center gap-1.5">
                      <Phone className="w-3.5 h-3.5" /> Phone
                    </span>
                    <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      {activeUser.phoneNumber}
                    </span>
                  </div>
                  {activeUser.hospitalName && (
                    <div className="p-3 flex items-center justify-between gap-3">
                      <span className="text-[#64748B] dark:text-[#94A3B8] inline-flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5" /> Blood Bank Name
                      </span>
                      <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC] text-right">
                        {activeUser.hospitalName}
                      </span>
                    </div>
                  )}
                  {activeUser.hospitalLocationAddress && (
                    <div className="p-3 flex items-center justify-between gap-3">
                      <span className="text-[#64748B] dark:text-[#94A3B8]">Address</span>
                      <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC] text-right">
                        {activeUser.hospitalLocationAddress}
                      </span>
                    </div>
                  )}
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Joined</span>
                    <span className="font-mono-tabular text-[#475569] dark:text-[#CBD5E1]">
                      {formatDateTimeLabel(activeUser.createdAt)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Blood Bank Verification & Inventory */}
              {activeActivity.isBank && (
                <>
                  <div className="p-4 rounded-xl border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                        Blood Bank Verification
                      </div>
                      {activeActivity.verified ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#ECFDF5] dark:bg-[#0F2A24] border-[#A7F3D0] dark:border-[#1E4D40] text-[#047857] dark:text-[#34D399]">
                          <CheckCircle2 className="w-3 h-3" /> Verified
                        </span>
                      ) : activeActivity.verificationReq?.status === 'rejected' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]">
                          <XCircle className="w-3 h-3" /> Rejected
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#FFFBEB] dark:bg-[#241B0B] border-[#FDE68A] dark:border-[#5C4114] text-[#B45309] dark:text-[#FBBF24]">
                          Pending
                        </span>
                      )}
                    </div>

                    {activeActivity.verified ? (
                      <button
                        type="button"
                        disabled={busyHospitalId === activeUser.uid}
                        onClick={() => void handleRevokeOrDeclineHospital(buildEntryFromUser(activeUser))}
                        className="bh-btn-primary bh-btn-crimson w-full min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-60"
                      >
                        {busyHospitalId === activeUser.uid
                          ? 'Updating Verification...'
                          : 'Revoke Blood Bank Verification'}
                      </button>
                    ) : activeActivity.verificationReq?.status === 'rejected' ? (
                      <p className="text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                        This Blood Bank application was rejected.
                      </p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busyHospitalId === activeUser.uid}
                          onClick={() => void handleApproveVerifyHospital(buildEntryFromUser(activeUser))}
                          className="bh-btn-primary flex-1 min-h-[40px] px-4 py-2 bg-[#0F766E] hover:bg-[#115E59] border border-[#115E59] text-white text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                        >
                          {busyHospitalId === activeUser.uid
                            ? 'Updating...'
                            : 'Approve & Verify Blood Bank'}
                        </button>
                        <button
                          type="button"
                          disabled={busyHospitalId === activeUser.uid}
                          onClick={() => void handleRevokeOrDeclineHospital(buildEntryFromUser(activeUser))}
                          className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>

                  {activeActivity.bankRecord && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                          Live Blood Bank Stock Board
                        </span>
                        <span className="font-mono-tabular text-[#64748B] dark:text-[#94A3B8]">
                          Updated {formatTimeAgo(activeActivity.bankRecord.stockUpdatedAt)}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {BLOOD_TYPES.map((bt) => {
                          const entry = activeActivity.bankRecord?.inventory?.[bt];
                          const units = entry?.units ?? 0;
                          const st = getStockStatus(units);
                          return (
                            <div
                              key={bt}
                              className="p-2.5 rounded-lg border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117]"
                            >
                              <div className="flex items-center justify-between text-xs font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                                <span>{bt}</span>
                                <span className="font-mono-tabular">{units}u</span>
                              </div>
                              <div
                                className={`inline-flex px-1.5 py-0.5 rounded border text-[10px] font-semibold mt-1 ${getStockBadgeStyle(
                                  st
                                )}`}
                              >
                                {st}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Activity Summary */}
              <div className="space-y-3">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                  Activity Summary
                </h3>
                <div className="grid grid-cols-3 gap-2.5 text-xs">
                  <div className="p-3 rounded-xl border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117]">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                      Alerts
                    </div>
                    <div className="text-lg font-bold text-[#0F172A] dark:text-[#F8FAFC] font-mono-tabular mt-0.5">
                      {activeActivity.postedRequests.length}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117]">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                      Bank Orders
                    </div>
                    <div className="text-lg font-bold text-[#0F766E] dark:text-[#2DD4BF] font-mono-tabular mt-0.5">
                      {activeActivity.userOrders.length}
                    </div>
                  </div>
                  <div className="p-3 rounded-xl border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117]">
                    <div className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                      Donated
                    </div>
                    <div className="text-lg font-bold text-[#DC2626] dark:text-[#F87171] font-mono-tabular mt-0.5">
                      {activeActivity.pledgesByUser.filter((p) => p.status === 'completed').length}
                    </div>
                  </div>
                </div>

                {activeActivity.cooldown &&
                  getCooldownDaysRemaining(activeActivity.cooldown.cooldownUntil) > 0 && (
                    <div className="p-3 rounded-lg bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-xs text-[#B45309] dark:text-[#FBBF24] flex items-center gap-2 font-mono-tabular">
                      <HeartHandshake className="w-4 h-4 shrink-0" />
                      <span>
                        90-day recovery cooldown active (
                        {getCooldownDaysRemaining(activeActivity.cooldown.cooldownUntil)} days left)
                      </span>
                    </div>
                  )}

                {activeActivity.userOrders.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                      Recent Blood Bank Orders
                    </div>
                    <div className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] rounded-xl overflow-hidden">
                      {activeActivity.userOrders.slice(0, 5).map((o) => (
                        <div key={o.id} className="p-2.5 text-xs flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-mono-tabular font-bold text-[#0F172A] dark:text-[#F8FAFC]">
                              {o.orderCode}
                            </span>{' '}
                            <span className="font-bold text-[#DC2626] dark:text-[#F87171]">
                              {o.bloodTypeRequested}
                            </span>{' '}
                            <span className="text-[#475569] dark:text-[#94A3B8]">
                              ({o.units}u · {o.orderType === 'buy' ? formatCurrencyPkr(o.totalPrice) : 'Swap'})
                            </span>
                          </div>
                          <span className="text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] capitalize shrink-0">
                            {o.status.replace('_', ' ')}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeActivity.postedRequests.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                      Recent Emergency Alerts
                    </div>
                    <div className="divide-y divide-[#E2E8F0] dark:divide-[#232A35] border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] rounded-xl overflow-hidden">
                      {activeActivity.postedRequests.slice(0, 5).map((r) => (
                        <div key={r.id} className="p-2.5 text-xs flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-bold text-[#DC2626] dark:text-[#F87171]">
                              {r.bloodTypeNeeded}
                            </span>{' '}
                            <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC] truncate">
                              at {r.hospitalName}
                            </span>
                            <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] font-mono-tabular">
                              Ref {formatRequestCode(r)} · {r.unitsRemaining}/{r.unitsRequired} left
                            </div>
                          </div>
                          <span className="text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8] capitalize shrink-0">
                            {r.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {activeUser.uid !== adminUid && (
                <div className="pt-4 border-t border-[#E2E8F0] dark:border-[#232A35]">
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(activeUser)}
                    className="bh-btn-primary bh-btn-crimson w-full min-h-[42px] px-4 py-2 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-2"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Delete Account from Database</span>
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}
      </AnimatedModal>

      {/* PENDING / REJECTED BLOOD BANK APPLICATION DRAWER */}
      <AnimatedModal
        item={selectedHospitalEntry && !selectedHospitalEntry.user ? selectedHospitalEntry : null}
        variant="drawer"
        zIndexClass="z-40"
        onClose={() => setSelectedHospitalEntry(null)}
        ariaLabelledBy="admin-hospital-app-title"
      >
        {(activeEntry) => (
          <aside className="w-full h-full bg-white dark:bg-[#11151B] border-l border-[#DCE2EC] dark:border-[#232A35] flex flex-col shadow-2xl transition-colors duration-200">
            <div className="px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start justify-between gap-4 shrink-0">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#B45309] dark:text-[#FBBF24]">
                  Blood Bank Application · Account Not Created Yet
                </div>
                <h2
                  id="admin-hospital-app-title"
                  className="text-xl font-semibold text-[#0F172A] dark:text-[#F8FAFC] mt-0.5 truncate"
                >
                  {activeEntry.displayName}
                </h2>
                <div className="text-xs text-[#475569] dark:text-[#94A3B8] mt-1">
                  Status:{' '}
                  <strong
                    className={
                      activeEntry.isRejected
                        ? 'text-[#B91C1C] dark:text-[#FCA5A5]'
                        : 'text-[#B45309] dark:text-[#FBBF24]'
                    }
                  >
                    {activeEntry.isRejected ? 'Rejected' : 'Pending Admin Approval'}
                  </strong>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedHospitalEntry(null)}
                aria-label="Close Blood Bank application details"
                className="bh-btn-primary bh-btn-neutral min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              <div className="bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] rounded-xl divide-y divide-[#E2E8F0] dark:divide-[#232A35] text-xs">
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">Blood Bank</span>
                  <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC] text-right">
                    {activeEntry.displayName}
                  </span>
                </div>
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">Medical License #</span>
                  <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    {activeEntry.request?.licenseNumber || '—'}
                  </span>
                </div>
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">City</span>
                  <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                    {activeEntry.request?.city || '—'}
                  </span>
                </div>
                {activeEntry.request?.hospitalLocationAddress && (
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Address</span>
                    <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC] text-right">
                      {activeEntry.request.hospitalLocationAddress}
                    </span>
                  </div>
                )}
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">Coordinator</span>
                  <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC]">
                    {activeEntry.contactName}
                  </span>
                </div>
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">Email</span>
                  <span className="font-medium text-[#0F172A] dark:text-[#F8FAFC] break-all text-right">
                    {activeEntry.contactEmail || '—'}
                  </span>
                </div>
                <div className="p-3 flex items-center justify-between gap-3">
                  <span className="text-[#64748B] dark:text-[#94A3B8]">Phone</span>
                  <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                    {activeEntry.phoneNumber || '—'}
                  </span>
                </div>
              </div>

              {activeEntry.isRejected ? (
                <div className="p-4 rounded-lg border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] bg-[#F8FAFC] dark:bg-[#171C24] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                  This Blood Bank application has been rejected.
                </div>
              ) : (
                <div className="p-4 rounded-xl border border-[#DCE2EC] dark:border-[#232A35] bg-[#F8FAFC] dark:bg-[#0D1117] space-y-3">
                  <p className="text-xs text-[#475569] dark:text-[#94A3B8] leading-relaxed">
                    Approving creates the Blood Bank user profile, marks it verified, and initializes its 8-blood-type inventory board.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyHospitalId === activeEntry.uid}
                      onClick={() => void handleApproveVerifyHospital(activeEntry)}
                      className="bh-btn-primary flex-1 min-h-[40px] px-4 py-2 bg-[#0F766E] hover:bg-[#115E59] border border-[#115E59] text-white text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                    >
                      {busyHospitalId === activeEntry.uid
                        ? 'Approving...'
                        : 'Approve & Activate Blood Bank'}
                    </button>
                    <button
                      type="button"
                      disabled={busyHospitalId === activeEntry.uid}
                      onClick={() => void handleRevokeOrDeclineHospital(activeEntry)}
                      className="bh-btn-primary bh-btn-crimson min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg disabled:opacity-60 whitespace-nowrap"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </AnimatedModal>

      {/* DELETE USER CONFIRMATION MODAL (5-Second Silent Delay) */}
      <AnimatedModal
        item={deleteTarget}
        variant="dialog"
        zIndexClass="z-50"
        closeDisabled={deletingUser}
        onClose={() => !deletingUser && setDeleteTarget(null)}
        ariaLabelledBy="delete-user-modal-title"
      >
        {(activeDeleteTarget) => (
          <div className="bh-bezel w-full max-w-md shadow-2xl">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start gap-3">
                <div className="w-10 h-10 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="delete-user-modal-title"
                    className="text-base sm:text-lg font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                  >
                    Delete Account from Database
                  </h2>
                  <p className="text-xs text-[#64748B] dark:text-[#94A3B8] mt-1 leading-relaxed">
                    Permanently removes this user&rsquo;s Firestore profile, inventory, orders, pledges, cooldowns, and alerts.
                  </p>
                </div>
              </div>

              <div className="p-6">
                <div className="bg-[#F8FAFC] dark:bg-[#0D1117] border border-[#DCE2EC] dark:border-[#232A35] rounded-xl divide-y divide-[#E2E8F0] dark:divide-[#232A35] text-xs">
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Name</span>
                    <span className="font-bold text-[#0F172A] dark:text-[#F8FAFC] text-right">
                      {activeDeleteTarget.fullName}
                    </span>
                  </div>
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Account Type</span>
                    <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">
                      {getDisplayRoleLabel(activeDeleteTarget.role)}
                    </span>
                  </div>
                  <div className="p-3 flex items-center justify-between gap-3">
                    <span className="text-[#64748B] dark:text-[#94A3B8]">Phone</span>
                    <span className="font-mono-tabular text-[#0F172A] dark:text-[#F8FAFC]">
                      {activeDeleteTarget.phoneNumber}
                    </span>
                  </div>
                </div>
              </div>

              <div className="px-6 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={deletingUser}
                  onClick={() => setDeleteTarget(null)}
                  className="bh-btn-primary bh-btn-neutral min-h-[40px] px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!deleteReady || deletingUser}
                  onClick={() => void handleConfirmDeleteUser()}
                  className={`min-h-[40px] px-5 py-2 text-xs font-semibold rounded-lg border transition-colors duration-200 whitespace-nowrap ${
                    !deleteReady
                      ? 'bg-[#E2E8F0] dark:bg-[#232A35] text-[#64748B] border-[#CBD5E1] dark:border-[#2B3340] cursor-not-allowed'
                      : 'bh-btn-primary bh-btn-crimson cursor-pointer disabled:opacity-60'
                  }`}
                >
                  {deletingUser ? 'Deleting Account...' : 'Confirm Delete Account'}
                </button>
              </div>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}
