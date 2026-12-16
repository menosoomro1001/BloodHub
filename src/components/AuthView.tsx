import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowDown,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  HeartPulse,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { auth, googleProvider } from '../firebase.ts';
import { isValidPhoneNumber, VALIDATION_LIMITS } from '../utils/bloodCompatibility.ts';
import {
  getPendingHospitalApplication,
  savePendingHospitalApplication,
  submitHospitalVerificationApplication,
  type PendingHospitalApplicationData,
} from '../utils/pendingHospitalApplication.ts';
import { isWithinPakistan, searchAddressNominatim } from '../utils/geolocation.ts';
import { BrandLogo } from './BrandLogo.tsx';
import { ClinicLocationPicker, type ClinicLocationValue } from './ClinicLocationPicker.tsx';
import { ThemeToggle } from '../utils/theme.tsx';
import welcomeClinicCareImg from '../assets/images/welcome_clinic_care_1796104909155.jpg';

interface AuthViewProps {
  unverifiedUser: User | null;
  onVerifiedRefresh: () => Promise<void>;
}

type AuthMode = 'signin' | 'signup' | 'reset';
type SignupKind = 'personal' | 'hospital';

export function AuthView({ unverifiedUser, onVerifiedRefresh }: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [signupKind, setSignupKind] = useState<SignupKind>('personal');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Separated Hospital Account Application fields (only used on Sign Up page)
  const [hospitalName, setHospitalName] = useState('');
  const [licenseNumber, setLicenseNumber] = useState('');
  const [city, setCity] = useState('');
  const [applicantName, setApplicantName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [clinicLocation, setClinicLocation] = useState<ClinicLocationValue>({
    address: '',
    coords: null,
  });

  const [busy, setBusy] = useState(false);
  const [syncingHospitalApp, setSyncingHospitalApp] = useState(false);
  const [hospitalSyncError, setHospitalSyncError] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [hospitalSubmittedTick, setHospitalSubmittedTick] = useState(0);
  const authSectionRef = useRef<HTMLDivElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!unverifiedUser) {
      setHospitalSyncError('');
      return;
    }
    const pending = getPendingHospitalApplication(unverifiedUser.uid);
    if (!pending || pending.submittedToFirestore) {
      setHospitalSyncError('');
      return;
    }

    let cancelled = false;
    setSyncingHospitalApp(true);
    void submitHospitalVerificationApplication(unverifiedUser.uid, {
      ...pending,
      applicantEmail: unverifiedUser.email || pending.applicantEmail,
    })
      .then(() => {
        if (cancelled) return;
        savePendingHospitalApplication(unverifiedUser.uid, {
          ...pending,
          applicantEmail: unverifiedUser.email || pending.applicantEmail,
          submittedToFirestore: true,
        });
        setHospitalSyncError('');
        setHospitalSubmittedTick((n) => n + 1);
      })
      .catch(() => {
        if (cancelled) return;
        setHospitalSyncError(
          'Your application is saved in this browser, but could not upload to the server yet. Retry below before verifying from another device.'
        );
      })
      .finally(() => {
        if (!cancelled) setSyncingHospitalApp(false);
      });

    return () => {
      cancelled = true;
    };
  }, [unverifiedUser]);

  const isHospitalSignup = mode === 'signup' && signupKind === 'hospital';

  const scrollToAuthSection = () => {
    authSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => {
      emailInputRef.current?.focus({ preventScroll: true });
    }, 350);
  };

  const mapFirebaseAuthError = (err: unknown): string => {
    const code = (err as { code?: string })?.code || '';
    switch (code) {
      case 'auth/operation-not-allowed':
        return 'Email/Password sign-in is not enabled in this Firebase project yet. Please sign in with Google below, or enable Email/Password under Firebase Console → Authentication → Sign-in method.';
      case 'auth/invalid-credential':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
        return 'We could not match that email and password. Please double-check your details or try Google Sign-In.';
      case 'auth/email-already-in-use':
        return 'An account already exists with this email address. Try signing in instead.';
      case 'auth/weak-password':
        return 'Please choose a password with at least 6 characters.';
      case 'auth/popup-closed-by-user':
        return 'Google Sign-In window was closed before completing. Feel free to try again.';
      case 'auth/too-many-requests':
        return 'Too many attempts in a short time. Please pause a moment and try again.';
      default:
        return (err as Error)?.message || 'Authentication could not be completed. Please try again.';
    }
  };

  const validateHospitalFields = (): PendingHospitalApplicationData | null => {
    const cleanHospital = hospitalName.trim();
    const cleanLicense = licenseNumber.trim();
    const cleanCity = city.trim();
    const cleanApplicant = applicantName.trim();
    const cleanPhone = phoneNumber.trim();

    if (cleanHospital.length < 2 || cleanHospital.length > VALIDATION_LIMITS.hospitalNameMax) {
      setErrorMsg('Please enter your blood bank name (2 to 140 characters).');
      return null;
    }
    if (cleanLicense.length < VALIDATION_LIMITS.licenseMin || cleanLicense.length > VALIDATION_LIMITS.licenseMax) {
      setErrorMsg('Please enter a valid medical license or blood bank registration number.');
      return null;
    }
    if (cleanCity.length < VALIDATION_LIMITS.cityMin || cleanCity.length > VALIDATION_LIMITS.cityMax) {
      setErrorMsg('Please enter your blood bank city.');
      return null;
    }
    if (cleanApplicant.length < VALIDATION_LIMITS.fullNameMin || cleanApplicant.length > VALIDATION_LIMITS.fullNameMax) {
      setErrorMsg('Please enter the coordinator or representative full name.');
      return null;
    }
    if (!isValidPhoneNumber(cleanPhone)) {
      setErrorMsg('Please enter a valid blood bank phone number with at least 6 digits (e.g. +92 300-1234567).');
      return null;
    }

    const cleanAddress = clinicLocation.address.trim();
    const hasCoords = clinicLocation.coords !== null;
    if (cleanAddress.length < 2 && !hasCoords) {
      setErrorMsg('Please enter your blood bank address or pin your location in Pakistan on the map.');
      return null;
    }
    if (clinicLocation.coords && !isWithinPakistan(clinicLocation.coords)) {
      setErrorMsg('Blood bank location pin must be inside Pakistan.');
      return null;
    }

    const resolvedAddress =
      cleanAddress.length >= 2
        ? cleanAddress.slice(0, VALIDATION_LIMITS.locationAddressMax)
        : clinicLocation.coords
          ? `Pinned clinic (${clinicLocation.coords.lat.toFixed(4)}, ${clinicLocation.coords.lng.toFixed(4)})`
          : '';

    return {
      hospitalName: cleanHospital,
      licenseNumber: cleanLicense,
      city: cleanCity,
      applicantName: cleanApplicant,
      applicantEmail: email.trim(),
      phoneNumber: cleanPhone,
      hospitalLocationAddress: resolvedAddress,
      ...(clinicLocation.coords
        ? {
            hospitalLatitude: clinicLocation.coords.lat,
            hospitalLongitude: clinicLocation.coords.lng,
          }
        : {}),
    };
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');

    let validatedHospitalData: PendingHospitalApplicationData | null = null;
    if (isHospitalSignup) {
      validatedHospitalData = validateHospitalFields();
      if (!validatedHospitalData) return;
    }

    setBusy(true);
    try {
      const trimmedEmail = email.trim();
      if (mode === 'reset') {
        await sendPasswordResetEmail(auth, trimmedEmail);
        setInfoMsg('Password reset instructions have been sent to your email.');
      } else if (mode === 'signup') {
        if (
          isHospitalSignup &&
          validatedHospitalData &&
          validatedHospitalData.hospitalLatitude === undefined &&
          validatedHospitalData.hospitalLocationAddress
        ) {
          try {
            const lookupQuery = validatedHospitalData.city
              ? `${validatedHospitalData.hospitalLocationAddress}, ${validatedHospitalData.city}`
              : validatedHospitalData.hospitalLocationAddress;
            const matched = await searchAddressNominatim(lookupQuery);
            if (matched && isWithinPakistan(matched.coords)) {
              validatedHospitalData = {
                ...validatedHospitalData,
                hospitalLatitude: matched.coords.lat,
                hospitalLongitude: matched.coords.lng,
              };
            }
          } catch {
            // Continue with typed address if geocoder is unavailable
          }
        }
        const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
        let hospitalSubmitted = false;
        if (isHospitalSignup && validatedHospitalData) {
          const payload: PendingHospitalApplicationData = {
            ...validatedHospitalData,
            applicantEmail: cred.user.email || trimmedEmail,
          };
          for (let attempt = 0; attempt < 2 && !hospitalSubmitted; attempt++) {
            try {
              await submitHospitalVerificationApplication(cred.user.uid, payload);
              hospitalSubmitted = true;
            } catch {
              hospitalSubmitted = false;
            }
          }
          savePendingHospitalApplication(cred.user.uid, {
            ...payload,
            submittedToFirestore: hospitalSubmitted,
          });
          setHospitalSubmittedTick((n) => n + 1);
        }
        await sendEmailVerification(cred.user);
        setInfoMsg(
          isHospitalSignup
            ? hospitalSubmitted
              ? 'Blood bank application submitted to the administrator! Please check your inbox to verify your email.'
              : 'Account created! Use "Retry Sync Application" below so your blood bank details upload to the server before switching devices.'
            : 'Account created! Please check your inbox for a verification link.'
        );
      } else {
        await signInWithEmailAndPassword(auth, trimmedEmail, password);
      }
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRetryHospitalSync = async () => {
    if (!unverifiedUser) return;
    const pending = getPendingHospitalApplication(unverifiedUser.uid);
    if (!pending) return;

    setErrorMsg('');
    setHospitalSyncError('');
    setSyncingHospitalApp(true);
    try {
      await submitHospitalVerificationApplication(unverifiedUser.uid, {
        ...pending,
        applicantEmail: unverifiedUser.email || pending.applicantEmail,
      });
      savePendingHospitalApplication(unverifiedUser.uid, {
        ...pending,
        applicantEmail: unverifiedUser.email || pending.applicantEmail,
        submittedToFirestore: true,
      });
      setHospitalSubmittedTick((n) => n + 1);
      setInfoMsg('Your blood bank application is now synced to the administrator review queue.');
    } catch {
      setHospitalSyncError(
        'Still unable to upload your blood bank application to the server. Please check your connection and try again.'
      );
    } finally {
      setSyncingHospitalApp(false);
    }
  };

  const handleResendVerification = async () => {
    if (!unverifiedUser) return;
    setErrorMsg('');
    setInfoMsg('');
    setBusy(true);
    try {
      await sendEmailVerification(unverifiedUser);
      setInfoMsg('A fresh verification email is on its way. Please check your inbox and spam folder.');
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCheckVerified = async () => {
    setErrorMsg('');
    setBusy(true);
    try {
      await onVerifiedRefresh();
    } catch (err) {
      setErrorMsg(mapFirebaseAuthError(err));
    } finally {
      setBusy(false);
    }
  };

  if (unverifiedUser) {
    void hospitalSubmittedTick;
    const pendingHospital = getPendingHospitalApplication(unverifiedUser.uid);
    return (
      <div className="min-h-screen bg-[#F1F5F9] dark:bg-[#0B0E13] flex flex-col transition-colors duration-150">
        <header className="bg-white dark:bg-[#11151B] border-b border-[#DCE2EC] dark:border-[#232A35] px-6 py-4 flex items-center justify-between gap-8 transition-colors duration-150">
          <BrandLogo />
          <ThemeToggle />
        </header>
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="bh-bezel max-w-md w-full">
            <div className="bh-card-shell rounded-[13px] overflow-hidden">
              <div className="px-6 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-center justify-between gap-3">
                <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                  Email Confirmation
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-[#F1F5F9] dark:bg-[#1B212A] border-[#CBD5E1] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171]">
                  Action Required
                </span>
              </div>

              <div className="p-6 sm:p-8">
                <div className="w-12 h-12 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] flex items-center justify-center mb-5">
                  {pendingHospital ? <Building2 className="w-6 h-6" /> : <Mail className="w-6 h-6" />}
                </div>
                <h1 className="text-2xl font-bold text-[#0F172A] dark:text-[#F8FAFC] mb-2">
                  {pendingHospital
                    ? 'Verify your email for your blood bank application'
                    : 'Verify your email to join Blood Hub'}
                </h1>
                <p className="text-sm text-[#475569] dark:text-[#94A3B8] leading-relaxed mb-6">
                  We sent a confirmation link to{' '}
                  <span className="font-semibold text-[#0F172A] dark:text-[#F8FAFC]">{unverifiedUser.email}</span>.
                  {pendingHospital
                    ? pendingHospital.submittedToFirestore
                      ? ` Your blood bank request for ${pendingHospital.hospitalName} has been sent to an administrator for review. Verify your email below so your blood bank account can activate once approved.`
                      : ` Once verified, your application for ${pendingHospital.hospitalName} will be reviewed by an administrator. Your blood bank account will not be created until approved.`
                    : ' Verifying your email keeps donor, requester, and blood bank contact details safe for everyone.'}
                </p>

                {pendingHospital && !pendingHospital.submittedToFirestore && (
                  <div className="mb-4 p-3.5 rounded-lg bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-xs text-[#B45309] dark:text-[#FBBF24] space-y-2.5 leading-relaxed">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        {hospitalSyncError ||
                          'Your application is saved locally on this browser and waiting to sync to the server. Stay on this browser or sync now before verifying on another device.'}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={syncingHospitalApp || busy}
                      onClick={() => void handleRetryHospitalSync()}
                      className="w-full min-h-[38px] px-3 py-1.5 bg-[#B45309] hover:bg-[#92400E] text-white text-xs font-semibold rounded-lg disabled:opacity-60 inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingHospitalApp ? 'animate-spin' : ''}`} />
                      <span>{syncingHospitalApp ? 'Syncing Application...' : 'Retry Sync Application'}</span>
                    </button>
                  </div>
                )}

                {errorMsg && (
                  <div className="mb-4 p-3.5 rounded-lg bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5] leading-relaxed">
                    {errorMsg}
                  </div>
                )}
                {infoMsg && (
                  <div className="mb-4 p-3.5 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399] leading-relaxed">
                    {infoMsg}
                  </div>
                )}

                <div className="space-y-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleCheckVerified}
                    className="bh-btn-primary bh-btn-crimson w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold rounded-lg flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {busy ? 'Checking status...' : "I've Verified — Continue"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleResendVerification}
                    className="bh-btn-primary bh-btn-neutral w-full min-h-[44px] px-4 py-2.5 text-sm font-medium rounded-lg flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <RefreshCw className="w-4 h-4" />
                    Resend Verification Email
                  </button>
                  <button
                    type="button"
                    onClick={() => signOut(auth)}
                    className="w-full min-h-[44px] px-4 py-2 text-[#64748B] dark:text-[#94A3B8] text-sm font-medium hover:text-[#0F172A] dark:hover:text-[#F8FAFC] transition-colors"
                  >
                    Sign out and use another account
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden bg-[#F6F2EC] dark:bg-[#080A0E] flex flex-col justify-between transition-colors duration-200">
      <header className="sticky top-0 z-30 bg-[#FAF8F6]/95 dark:bg-[#0D1015]/95 backdrop-blur-sm border-b border-[#E6DFD6] dark:border-[#1E242E] transition-colors duration-200 shrink-0">
        <div className="max-w-[1360px] mx-auto w-full px-5 sm:px-6 lg:px-6 py-3 flex items-center justify-between gap-6">
          <BrandLogo />
          <div className="flex items-center gap-2.5 shrink-0">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setSignupKind('personal');
                setErrorMsg('');
                setInfoMsg('');
                scrollToAuthSection();
              }}
              className="bh-btn-primary bh-btn-crimson px-3.5 py-2 text-xs sm:text-sm font-semibold rounded-lg whitespace-nowrap shrink-0 min-h-[40px] inline-flex items-center gap-1.5"
            >
              <span>Sign In</span>
              <ArrowDown className="w-3.5 h-3.5 lg:hidden" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 min-h-0 max-w-[1360px] w-full mx-auto px-5 sm:px-6 lg:px-6 py-8 sm:py-10 lg:py-4 grid lg:grid-cols-12 gap-9 lg:gap-10 items-center">
        <div className="lg:col-span-7 flex flex-col">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#15803D] border border-[#166534] shadow-[0_1px_2px_rgba(21,128,61,0.28),inset_0_1px_0_rgba(255,255,255,0.16)] mb-3">
              <span className="relative flex h-2 w-2" aria-hidden="true">
                <span className="animate-ping motion-reduce:animate-none absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
              </span>
              <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-white">
                A PROMISE BETWEEN STRANGERS
              </span>
            </div>

            <h1 className="font-editorial text-3xl sm:text-4xl lg:text-4xl xl:text-[42px] font-bold text-[#141210] dark:text-[#F8FAFC] tracking-tight leading-[1.12] [text-wrap:balance]">
              One hour of your day. Someone else’s whole tomorrow.
            </h1>

            <p className="text-base sm:text-[17px] lg:text-[15px] xl:text-base text-[#4E463F] dark:text-[#A1AAB8] leading-relaxed max-w-xl mt-3 mb-5">
              Join a verified network connecting everyday donors and local blood banks to emergencies in real time.
            </p>
          </div>

          {/* Side-by-side Clinic Photo (left) & Stacked Human Promise Cards (right) on Desktop */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            {/* Clinic Care Visual & Editorial Quote Card */}
            <div className="lg:col-span-7 rounded-2xl border border-[#E5DDD3] dark:border-[#232A35] bg-[#FAF8F6] dark:bg-[#0D1015] overflow-hidden shadow-[0_12px_32px_-14px_rgba(20,18,16,0.12)] dark:shadow-[0_16px_38px_-14px_rgba(0,0,0,0.65)] transition-colors duration-200 flex flex-col">
              <div className="relative w-full overflow-hidden bg-[#F4EFE9] dark:bg-[#12161D] lg:flex-1 lg:min-h-56">
                <img
                  src={welcomeClinicCareImg}
                  alt="Blood donor welcomed at a local clinic reception desk"
                  className="w-full h-auto block lg:h-full lg:object-cover lg:object-top"
                />
              </div>

              {/* Warm quote anchored along the bottom of the card */}
              <div className="px-4 py-2.5 bg-[#F4EFE9]/80 dark:bg-[#12161D] border-t border-[#E6DFD6] dark:border-[#1F2530] text-center shrink-0">
                <p className="font-editorial italic text-xs sm:text-sm text-[#4E463F] dark:text-[#CBD5E1]">
                  &ldquo;You don’t need a cape to save someone’s family today.&rdquo;
                </p>
              </div>
            </div>

            {/* Two compact Human Promise cards */}
            <div className="lg:col-span-5 flex flex-col sm:grid sm:grid-cols-2 lg:flex lg:flex-col lg:justify-evenly gap-3 lg:gap-0">
              <div className="rounded-xl p-3.5 bg-[#FAF8F6] dark:bg-[#0D1015] border border-[#E5DDD3] dark:border-[#232A35] transition-colors duration-150">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-[#157A4F]/12 dark:bg-[#46B985]/14 border-[1.5px] border-[#157A4F]/45 dark:border-[#46B985]/45 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-[22px] h-[22px] text-[#157A4F] dark:text-[#46B985]" strokeWidth={2.2} aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-[#141210] dark:text-[#F8FAFC] mb-0.5">
                      Zero Exposure
                    </h2>
                    <p className="text-xs text-[#574F47] dark:text-[#94A3B8] leading-relaxed">
                      Your location stays on your device. Your number is shared only when you step up.
                    </p>
                  </div>
                </div>
              </div>

              <div className="rounded-xl p-3.5 bg-[#FAF8F6] dark:bg-[#0D1015] border border-[#E5DDD3] dark:border-[#232A35] transition-colors duration-150">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg bg-[#A91D22]/12 dark:bg-[#E15B60]/14 border-[1.5px] border-[#A91D22]/45 dark:border-[#E15B60]/45 flex items-center justify-center shrink-0">
                    <HeartPulse className="w-[22px] h-[22px] text-[#A91D22] dark:text-[#E15B60]" strokeWidth={2.2} aria-hidden="true" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-[#141210] dark:text-[#F8FAFC] mb-0.5">
                      Donor First
                    </h2>
                    <p className="text-xs text-[#574F47] dark:text-[#94A3B8] leading-relaxed">
                      An automatic 90-day recovery lock ensures generosity never costs your health.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div ref={authSectionRef} id="auth-section" className="lg:col-span-5 flex items-center justify-center scroll-mt-20">
          <div className={`bh-bezel w-full ${isHospitalSignup ? 'max-w-lg' : 'max-w-[484px]'}`}>
            <div className="bh-card-shell rounded-[13px] overflow-hidden lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto">
              <div className="px-5 sm:px-6 py-3.5 bg-[#FAF8F6] dark:bg-[#141820] border-b border-[#E6DFD6] dark:border-[#232A35]">
                <div className="flex items-center gap-1 p-1 bg-[#EAE3DA]/75 dark:bg-[#0B0E13] border border-[#DBD2C7] dark:border-[#232A35] rounded-xl transition-colors duration-200">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('signin');
                      setSignupKind('personal');
                      setErrorMsg('');
                      setInfoMsg('');
                    }}
                    className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                      mode === 'signin'
                        ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                        : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                    }`}
                  >
                    Sign In
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('signup');
                      setErrorMsg('');
                      setInfoMsg('');
                    }}
                    className={`flex-1 min-h-[38px] px-3 py-1.5 text-xs sm:text-sm font-semibold rounded-lg transition-colors duration-150 whitespace-nowrap ${
                      mode === 'signup'
                        ? 'bg-[#0F172A] dark:bg-[#F8FAFC] text-white dark:text-[#0F172A] border border-[#0F172A] dark:border-[#E2E8F0] shadow-xs'
                        : 'border border-transparent text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC]'
                    }`}
                  >
                    Create Account
                  </button>
                </div>
              </div>

              <div className="p-5 sm:p-6">
                {/* Separated Account Type Section — ONLY visible on Sign Up page */}
                {mode === 'signup' && (
                  <div className="mb-4 pb-4 border-b border-[#E6DFD6] dark:border-[#232A35]">
                    <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#574F47] dark:text-[#94A3B8] mb-2">
                      Select Registration Type
                    </span>
                    <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        aria-pressed={signupKind === 'personal'}
                        onClick={() => {
                          setSignupKind('personal');
                          setErrorMsg('');
                          setInfoMsg('');
                        }}
                        className={`rounded-xl text-left transition-colors duration-150 ${
                          signupKind === 'personal'
                            ? 'px-[11px] py-[10px] border-2 border-[#C81E1E] dark:border-[#EF4444] bg-[rgba(220,38,38,0.08)] dark:bg-[rgba(239,68,68,0.12)] text-[#141210] dark:text-[#F8FAFC] shadow-xs'
                            : 'px-3 py-[11px] border border-[#DCE2EC] dark:border-[#232A35] bg-[#FAF8F6] dark:bg-[#0D1117] text-[#475569] dark:text-[#CBD5E1] hover:border-[#94A3B8] dark:hover:border-[#343E4E]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 text-xs font-bold leading-snug">
                            <UserCheck
                              className={`w-3.5 h-3.5 shrink-0 ${
                                signupKind === 'personal' ? 'text-[#C81E1E] dark:text-[#F87171]' : 'text-[#64748B] dark:text-[#94A3B8]'
                              }`}
                            />
                            <span className="whitespace-nowrap">Personal Account</span>
                          </div>
                          {signupKind === 'personal' && (
                            <span className="w-4 h-4 rounded-full bg-[#C81E1E] dark:bg-[#EF4444] text-white flex items-center justify-center shrink-0" aria-hidden="true">
                              <Check className="w-2.5 h-2.5 stroke-[3]" />
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#574F47] dark:text-[#94A3B8] mt-1 leading-snug">
                          Donate, request &amp; find stock
                        </p>
                      </button>

                      <button
                        type="button"
                        aria-pressed={signupKind === 'hospital'}
                        onClick={() => {
                          setSignupKind('hospital');
                          setErrorMsg('');
                          setInfoMsg('');
                        }}
                        className={`rounded-xl text-left transition-colors duration-150 ${
                          signupKind === 'hospital'
                            ? 'px-[11px] py-[10px] border-2 border-[#C81E1E] dark:border-[#EF4444] bg-[rgba(220,38,38,0.08)] dark:bg-[rgba(239,68,68,0.12)] text-[#141210] dark:text-[#F8FAFC] shadow-xs'
                            : 'px-3 py-[11px] border border-[#DCE2EC] dark:border-[#232A35] bg-[#FAF8F6] dark:bg-[#0D1117] text-[#475569] dark:text-[#CBD5E1] hover:border-[#94A3B8] dark:hover:border-[#343E4E]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 text-xs font-bold leading-snug">
                            <Building2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                signupKind === 'hospital' ? 'text-[#C81E1E] dark:text-[#F87171]' : 'text-[#64748B] dark:text-[#94A3B8]'
                              }`}
                            />
                            <span className="whitespace-nowrap">Blood Bank</span>
                          </div>
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase tracking-[0.04em] bg-[#ECFDF5] dark:bg-[#0F2A24] text-[#047857] dark:text-[#34D399] border border-[#A7F3D0] dark:border-[#1E4D40] shrink-0">
                            Verified
                          </span>
                        </div>
                        <p className="text-[11px] text-[#574F47] dark:text-[#94A3B8] mt-1 leading-snug">
                          Inventory &amp; shortage alerts
                        </p>
                      </button>
                    </div>
                  </div>
                )}

                <div key={`${mode}-${signupKind}`}>
                  <h2 className="text-xl font-bold text-[#141210] dark:text-[#F8FAFC] mb-1">
                    {mode === 'signin' && 'Step onto the radar.'}
                    {mode === 'signup' && signupKind === 'personal' && 'Be the reason someone goes home.'}
                    {mode === 'signup' && signupKind === 'hospital' && 'Blood Bank Application'}
                    {mode === 'reset' && 'Reset your password'}
                  </h2>
                  <p className="text-sm text-[#574F47] dark:text-[#94A3B8] mb-4 leading-relaxed">
                    {mode === 'signin' && 'Sign in to view live requests or manage blood bank stock.'}
                    {mode === 'signup' &&
                      signupKind === 'personal' &&
                      'Quick verification keeps emergency requests real and donors safe.'}
                    {mode === 'signup' &&
                      signupKind === 'hospital' &&
                      'Submit your blood bank details for review. Blood bank accounts activate once approved by an administrator.'}
                    {mode === 'reset' && 'Enter your email address and we will send you a reset link.'}
                  </p>

                  {isHospitalSignup && (
                    <div className="mb-4 p-3 rounded-lg bg-[#FFFBEB] dark:bg-[#241B0B] border border-[#FDE68A] dark:border-[#5C4114] text-xs text-[#B45309] dark:text-[#FBBF24] flex items-start gap-2 leading-relaxed">
                      <Clock className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        Your blood bank account remains inactive and will not go live until an administrator reviews and approves your application.
                      </span>
                    </div>
                  )}

                  {errorMsg && (
                    <div className="mb-4 p-3.5 rounded-lg bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5] leading-relaxed">
                      {errorMsg}
                    </div>
                  )}
                  {infoMsg && (
                    <div className="mb-4 p-3.5 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399] leading-relaxed">
                      {infoMsg}
                    </div>
                  )}

                  {/* Personal User Google Button appears at top when NOT in Hospital Application form */}
                  {!isHospitalSignup && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleGoogleSignIn}
                        className="bh-btn-primary bh-btn-tactical w-full min-h-[42px] px-4 py-2 text-sm font-semibold rounded-lg flex items-center justify-center gap-2.5 disabled:opacity-60"
                      >
                        <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#EA4335"
                            d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.9-5.4 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"
                          />
                        </svg>
                        <span>Continue with Google</span>
                      </button>

                      <div className="relative my-3.5 flex items-center">
                        <div className="flex-1 border-t border-[#E2E8F0] dark:border-[#232A35]" />
                        <span className="px-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#64748B] dark:text-[#94A3B8]">
                          or with email
                        </span>
                        <div className="flex-1 border-t border-[#E2E8F0] dark:border-[#232A35]" />
                      </div>
                    </>
                  )}

                  <form onSubmit={handleEmailSubmit} className="space-y-3">
                    {isHospitalSignup && (
                      <div className="space-y-3 pb-3 border-b border-[#E2E8F0] dark:border-[#232A35]">
                        <div>
                          <label htmlFor="hosp-name" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1">
                            Blood Bank Name
                          </label>
                          <input
                            id="hosp-name"
                            type="text"
                            required
                            minLength={2}
                            maxLength={140}
                            value={hospitalName}
                            onChange={(e) => setHospitalName(e.target.value)}
                            placeholder="Al-Khidmat Blood Bank Islamabad"
                            className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label htmlFor="hosp-license" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1">
                              License / Reg #
                            </label>
                            <input
                              id="hosp-license"
                              type="text"
                              required
                              minLength={2}
                              maxLength={80}
                              value={licenseNumber}
                              onChange={(e) => setLicenseNumber(e.target.value)}
                              placeholder="BB-48210"
                              className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                            />
                          </div>
                          <div>
                            <label htmlFor="hosp-city" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1">
                              City
                            </label>
                            <input
                              id="hosp-city"
                              type="text"
                              required
                              minLength={2}
                              maxLength={100}
                              value={city}
                              onChange={(e) => setCity(e.target.value)}
                              placeholder="Islamabad"
                              className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                            />
                          </div>
                        </div>

                        <div>
                          <label htmlFor="hosp-applicant" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1">
                            Coordinator Full Name
                          </label>
                          <input
                            id="hosp-applicant"
                            type="text"
                            required
                            minLength={2}
                            maxLength={100}
                            value={applicantName}
                            onChange={(e) => setApplicantName(e.target.value)}
                            placeholder="Dr. Ayesha Khan"
                            className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                          />
                        </div>

                        <div>
                          <label htmlFor="hosp-phone" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1">
                            Blood Bank Phone
                          </label>
                          <input
                            id="hosp-phone"
                            type="tel"
                            required
                            value={phoneNumber}
                            onChange={(e) => setPhoneNumber(e.target.value)}
                            placeholder="+92 300-1234567"
                            className="bh-input w-full min-h-[42px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                          />
                        </div>

                        <div className="pt-1">
                          <ClinicLocationPicker
                            value={clinicLocation}
                            onChange={setClinicLocation}
                            onSelectClinicName={(name) => {
                              if (!hospitalName.trim()) {
                                setHospitalName(name.slice(0, VALIDATION_LIMITS.hospitalNameMax));
                              }
                            }}
                            cityHint={city}
                            label="Blood Bank Location (Select on Map or Type Address)"
                            helperText="Type your address or tap the map so donors and recipients can find your blood bank."
                            mapHeightClass="h-[200px]"
                            inputId="hosp-clinic-location"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <label htmlFor="auth-email" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1.5">
                        {isHospitalSignup ? 'Official Blood Bank Email' : 'Email Address'}
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2" />
                        <input
                          ref={emailInputRef}
                          id="auth-email"
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder={isHospitalSignup ? 'bloodbank@clinic.org' : 'you@example.com'}
                          className="bh-input w-full min-h-[44px] pl-10 pr-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                        />
                      </div>
                    </div>

                    {mode !== 'reset' && (
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label htmlFor="auth-password" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8]">
                            Password
                          </label>
                          {mode === 'signin' && (
                            <button
                              type="button"
                              onClick={() => {
                                setMode('reset');
                                setSignupKind('personal');
                                setErrorMsg('');
                                setInfoMsg('');
                              }}
                              className="text-xs font-medium text-[#DC2626] dark:text-[#F87171] hover:underline"
                            >
                              Forgot password?
                            </button>
                          )}
                        </div>
                        <div className="relative">
                          <Lock className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            id="auth-password"
                            type={showPassword ? 'text' : 'password'}
                            required
                            minLength={6}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder={mode === 'signup' ? 'At least 6 characters' : 'Enter your password'}
                            className="bh-input w-full min-h-[44px] pl-10 pr-11 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword((prev) => !prev)}
                            aria-label={showPassword ? 'Hide password' : 'Show password'}
                            aria-pressed={showPassword}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 flex items-center justify-center rounded-md text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] hover:bg-[#E2E8F0]/60 dark:hover:bg-[#1E2530] transition-colors"
                          >
                            {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                          </button>
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={busy}
                      className={`bh-btn-primary w-full min-h-[44px] px-4 py-2.5 text-sm font-semibold rounded-lg disabled:opacity-60 ${
                        isHospitalSignup ? 'bh-btn-tactical' : 'bh-btn-crimson'
                      }`}
                    >
                      {busy
                        ? 'Please wait...'
                        : mode === 'signin'
                          ? 'Sign In with Email'
                          : isHospitalSignup
                            ? 'Submit Blood Bank Application'
                            : mode === 'signup'
                              ? 'Create Account'
                              : 'Send Reset Link'}
                    </button>

                    {mode === 'reset' && (
                      <button
                        type="button"
                        onClick={() => setMode('signin')}
                        className="w-full min-h-[40px] text-xs font-medium text-[#64748B] dark:text-[#94A3B8] hover:text-[#0F172A] dark:hover:text-[#F8FAFC] transition-colors"
                      >
                        Back to Sign In
                      </button>
                    )}
                  </form>
                </div>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
