import { useState, type FormEvent } from 'react';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { geohashForLocation } from 'geofire-common';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import {
  BLOOD_TYPES,
  isBloodBankRole,
  type BloodType,
  type UserProfile,
  type UserRole,
} from '../types.ts';
import { isValidPhoneNumber, VALIDATION_LIMITS } from '../utils/bloodCompatibility.ts';
import { isWithinPakistan, searchAddressNominatim } from '../utils/geolocation.ts';
import { ClinicLocationPicker, type ClinicLocationValue } from './ClinicLocationPicker.tsx';

interface ProfileFormProps {
  uid: string;
  defaultName?: string;
  existingProfile?: UserProfile | null;
  hasActivePledge?: boolean;
  onSaved?: () => void;
}

export function ProfileForm({
  uid,
  defaultName = '',
  existingProfile = null,
  hasActivePledge = false,
  onSaved,
}: ProfileFormProps) {
  const isBloodBankAccount = isBloodBankRole(existingProfile?.role);
  const [fullName, setFullName] = useState(existingProfile?.fullName || defaultName);
  const [phoneNumber, setPhoneNumber] = useState(existingProfile?.phoneNumber || '');
  const [bloodType, setBloodType] = useState<BloodType>(existingProfile?.bloodType || 'O+');
  const [hospitalName, setHospitalName] = useState(existingProfile?.hospitalName || '');
  const initialHospitalCoords =
    typeof existingProfile?.hospitalLatitude === 'number' &&
    typeof existingProfile?.hospitalLongitude === 'number' &&
    isWithinPakistan({
      lat: existingProfile.hospitalLatitude,
      lng: existingProfile.hospitalLongitude,
    })
      ? {
          lat: existingProfile.hospitalLatitude,
          lng: existingProfile.hospitalLongitude,
        }
      : null;
  const [clinicLocation, setClinicLocation] = useState<ClinicLocationValue>({
    address: existingProfile?.hospitalLocationAddress || '',
    coords: initialHospitalCoords,
  });
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [savedToast, setSavedToast] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSavedToast('');

    const cleanName = fullName.trim();
    const cleanPhone = phoneNumber.trim();
    const cleanHospital = hospitalName.trim();
    const effectiveRole: UserRole = isBloodBankAccount ? 'blood_bank' : 'personal';

    if (cleanName.length < VALIDATION_LIMITS.fullNameMin || cleanName.length > VALIDATION_LIMITS.fullNameMax) {
      setErrorMsg('Please enter your full name (2 to 100 characters).');
      return;
    }
    if (!isValidPhoneNumber(cleanPhone)) {
      setErrorMsg('Please enter a valid phone number (6 to 30 characters with at least 6 digits, like +92 300-1234567).');
      return;
    }
    if (isBloodBankAccount && cleanHospital.length < 2) {
      setErrorMsg('Please enter your blood bank name.');
      return;
    }
    if (
      isBloodBankAccount &&
      clinicLocation.coords &&
      !isWithinPakistan(clinicLocation.coords)
    ) {
      setErrorMsg('Blood bank location pin must be inside Pakistan.');
      return;
    }

    if (existingProfile && hasActivePledge && !isBloodBankAccount && bloodType !== existingProfile.bloodType) {
      setErrorMsg(
        'You cannot change your blood type while you have an active pledge. Complete or withdraw it first.'
      );
      return;
    }

    setSaving(true);
    const path = `users/${uid}`;
    try {
      const resolvedBloodType: BloodType = isBloodBankAccount ? (existingProfile?.bloodType || 'O+') : bloodType;
      const payload: Record<string, unknown> = {
        uid,
        role: effectiveRole,
        fullName: cleanName.slice(0, VALIDATION_LIMITS.fullNameMax),
        phoneNumber: cleanPhone.slice(0, 30),
        bloodType: resolvedBloodType,
        isAlsoDonor: !isBloodBankAccount,
        updatedAt: serverTimestamp(),
      };

      let cleanLocAddr = clinicLocation.address.trim();
      let resolvedCoords = clinicLocation.coords;

      if (isBloodBankAccount && cleanHospital) {
        payload.hospitalName = cleanHospital.slice(0, VALIDATION_LIMITS.hospitalNameMax);

        if (cleanLocAddr.length >= 2 && !resolvedCoords) {
          try {
            const matched = await searchAddressNominatim(cleanLocAddr);
            if (matched && isWithinPakistan(matched.coords)) {
              resolvedCoords = matched.coords;
            }
          } catch {
            // Save typed address without coordinates
          }
        }
        if (cleanLocAddr.length < 2 && resolvedCoords) {
          cleanLocAddr = `Pinned blood bank (${resolvedCoords.lat.toFixed(4)}, ${resolvedCoords.lng.toFixed(4)})`;
        }
        if (cleanLocAddr.length >= 2) {
          payload.hospitalLocationAddress = cleanLocAddr.slice(
            0,
            VALIDATION_LIMITS.locationAddressMax
          );
          payload.hospitalLocationPromptSeen = true;
        }
        if (resolvedCoords) {
          payload.hospitalLatitude = resolvedCoords.lat;
          payload.hospitalLongitude = resolvedCoords.lng;
          payload.hospitalLocationPromptSeen = true;
        }
      }
      const userEmail = auth.currentUser?.email?.trim();
      if (userEmail) {
        payload.email = userEmail.slice(0, 254);
      }

      const userRef = doc(db, 'users', uid);
      const userSnap = existingProfile ? null : await getDoc(userRef).catch(() => null);

      if (existingProfile || userSnap?.exists()) {
        await updateDoc(userRef, payload);
        if (isBloodBankAccount) {
          const bankRef = doc(db, 'blood_banks', uid);
          const bankSnap = await getDoc(bankRef).catch(() => null);
          if (bankSnap?.exists()) {
            const bankUpdate: Record<string, unknown> = {
              bankName: cleanHospital.slice(0, VALIDATION_LIMITS.hospitalNameMax),
              phoneNumber: cleanPhone.slice(0, 30),
              updatedAt: serverTimestamp(),
            };
            if (cleanLocAddr.length >= 2) {
              bankUpdate.locationAddress = cleanLocAddr.slice(0, VALIDATION_LIMITS.locationAddressMax);
            }
            if (resolvedCoords) {
              bankUpdate.latitude = resolvedCoords.lat;
              bankUpdate.longitude = resolvedCoords.lng;
              bankUpdate.geohash = geohashForLocation([resolvedCoords.lat, resolvedCoords.lng]);
            }
            await updateDoc(bankRef, bankUpdate).catch(() => {});
          }
        }
        setSavedToast('Profile updated safely.');
      } else {
        await setDoc(userRef, {
          ...payload,
          createdAt: serverTimestamp(),
        });
      }
      onSaved?.();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Could not save profile: ${err.message}`
          : 'Could not save profile. Please verify your details and try again.'
      );
      try {
        handleFirestoreError(err, existingProfile ? OperationType.UPDATE : OperationType.CREATE, path);
      } catch {
        // Structured error logged
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <label htmlFor="profile-fullname" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1.5">
            {isBloodBankAccount ? 'Coordinator Full Name' : 'Full Name'}
          </label>
          <input
            id="profile-fullname"
            type="text"
            required
            minLength={2}
            maxLength={100}
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder={isBloodBankAccount ? 'Dr. Ayesha Khan' : 'Bilal Ahmed'}
            className="bh-input w-full min-h-[44px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
          />
        </div>

        <div>
          <label htmlFor="profile-phone" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1.5">
            Phone Number (kept private)
          </label>
          <input
            id="profile-phone"
            type="tel"
            required
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
            placeholder="+92 300-1234567"
            className="bh-input w-full min-h-[44px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
          />
          <p className="text-[11px] text-[#64748B] dark:text-[#94A3B8] mt-1">
            {isBloodBankAccount
              ? 'Displayed on your verified blood bank stock listing and urgent alerts.'
              : 'Shared only when you pledge to donate or place a blood bank order.'}
          </p>
        </div>
      </div>

      {isBloodBankAccount && (
        <div className="space-y-5">
          <div>
            <label htmlFor="profile-hospital" className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-1.5">
              Blood Bank Name
            </label>
            <input
              id="profile-hospital"
              type="text"
              required
              minLength={2}
              maxLength={140}
              value={hospitalName}
              onChange={(e) => setHospitalName(e.target.value)}
              placeholder="Al-Khidmat Blood Bank, Islamabad"
              className="bh-input w-full min-h-[44px] px-3.5 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
            />
          </div>

          <ClinicLocationPicker
            value={clinicLocation}
            onChange={setClinicLocation}
            onSelectClinicName={(name) => {
              if (!hospitalName.trim()) {
                setHospitalName(name.slice(0, VALIDATION_LIMITS.hospitalNameMax));
              }
            }}
            label="Blood Bank Location (Updates Directory & Urgent Alerts)"
            helperText="Saved address and map pin automatically update your Blood Bank directory pin and pre-fill urgent alerts."
            mapHeightClass="h-[240px]"
            inputId="profile-clinic-location"
          />
        </div>
      )}

      {!isBloodBankAccount && (
        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8] mb-2">
            Your Blood Type
          </label>
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-2">
            {BLOOD_TYPES.map((bt) => {
              const active = bloodType === bt;
              return (
                <button
                  key={bt}
                  type="button"
                  disabled={Boolean(existingProfile && hasActivePledge)}
                  onClick={() => setBloodType(bt)}
                  className={`min-h-[44px] rounded-lg border text-sm font-bold transition-colors duration-150 font-display disabled:opacity-65 disabled:cursor-not-allowed ${
                    active
                      ? 'border-[#B91C1C] bg-gradient-to-br from-[#EF4444] to-[#DC2626] text-white shadow-sm'
                      : 'border-[#CBD5E1] dark:border-[#2B3340] bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] hover:border-[#94A3B8] dark:hover:border-[#343E4E]'
                  }`}
                >
                  {bt}
                </button>
              );
            })}
          </div>
          {existingProfile && hasActivePledge && (
            <p className="text-[11px] text-[#B45309] dark:text-[#FBBF24] mt-1.5">
              Blood type is locked while you have an active pledge so recipients see accurate donor records.
            </p>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="p-3.5 rounded-lg bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
          {errorMsg}
        </div>
      )}
      {savedToast && (
        <div className="p-3.5 rounded-lg bg-[#ECFDF5] dark:bg-[#0F2A24] border border-[#A7F3D0] dark:border-[#1E4D40] text-xs text-[#047857] dark:text-[#34D399]">
          {savedToast}
        </div>
      )}

      <div className="pt-2">
        <button
          type="submit"
          disabled={saving}
          className="bh-btn-primary bh-btn-crimson w-full sm:w-auto min-h-[44px] px-6 py-2.5 text-sm font-semibold rounded-lg disabled:opacity-60"
        >
          {saving
            ? 'Saving Profile...'
            : existingProfile
              ? 'Save Profile Changes'
              : 'Complete Setup & Enter Blood Hub'}
        </button>
      </div>
    </form>
  );
}
