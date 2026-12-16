import { useState, type FormEvent } from 'react';
import { doc, getDoc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { geohashForLocation } from 'geofire-common';
import { Building2, MapPin } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { UserProfile } from '../types.ts';
import { VALIDATION_LIMITS } from '../utils/bloodCompatibility.ts';
import { isWithinPakistan, searchAddressNominatim } from '../utils/geolocation.ts';
import { ClinicLocationPicker, type ClinicLocationValue } from './ClinicLocationPicker.tsx';
import { AnimatedModal } from './AnimatedModal.tsx';

interface HospitalLocationSetupModalProps {
  open: boolean;
  profile: UserProfile;
  onDismiss: () => void;
}

export function HospitalLocationSetupModal({
  open,
  profile,
  onDismiss,
}: HospitalLocationSetupModalProps) {
  const initialHospitalCoords =
    typeof profile.hospitalLatitude === 'number' &&
    typeof profile.hospitalLongitude === 'number' &&
    isWithinPakistan({ lat: profile.hospitalLatitude, lng: profile.hospitalLongitude })
      ? { lat: profile.hospitalLatitude, lng: profile.hospitalLongitude }
      : null;

  const [locationValue, setLocationValue] = useState<ClinicLocationValue>({
    address: profile.hospitalLocationAddress || '',
    coords: initialHospitalCoords,
  });
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    let cleanAddress = locationValue.address.trim();
    let finalCoords = locationValue.coords;

    if (cleanAddress.length < 2 && !finalCoords) {
      setErrorMsg('Please select your blood bank location on the map or type its address.');
      return;
    }

    if (finalCoords && !isWithinPakistan(finalCoords)) {
      setErrorMsg('Blood bank location pin must be inside Pakistan.');
      return;
    }

    setSaving(true);
    try {
      if (cleanAddress.length >= 2 && !finalCoords) {
        try {
          const matched = await searchAddressNominatim(cleanAddress);
          if (matched && isWithinPakistan(matched.coords)) {
            finalCoords = matched.coords;
          }
        } catch {
          // Proceed with typed address only
        }
      }

      if (cleanAddress.length < 2 && finalCoords) {
        cleanAddress = `Pinned blood bank (${finalCoords.lat.toFixed(4)}, ${finalCoords.lng.toFixed(4)})`;
      }

      const payload: Record<string, unknown> = {
        hospitalLocationAddress: cleanAddress.slice(0, VALIDATION_LIMITS.locationAddressMax),
        hospitalLocationPromptSeen: true,
        updatedAt: serverTimestamp(),
      };

      if (finalCoords) {
        payload.hospitalLatitude = finalCoords.lat;
        payload.hospitalLongitude = finalCoords.lng;
      }

      await updateDoc(doc(db, 'users', profile.uid), payload);

      const bankRef = doc(db, 'blood_banks', profile.uid);
      const bankSnap = await getDoc(bankRef).catch(() => null);
      if (bankSnap?.exists()) {
        const bankUpdate: Record<string, unknown> = {
          locationAddress: cleanAddress.slice(0, VALIDATION_LIMITS.locationAddressMax),
          updatedAt: serverTimestamp(),
        };
        if (finalCoords) {
          bankUpdate.latitude = finalCoords.lat;
          bankUpdate.longitude = finalCoords.lng;
          bankUpdate.geohash = geohashForLocation([finalCoords.lat, finalCoords.lng]);
        }
        await updateDoc(bankRef, bankUpdate).catch(() => {});
      }

      onDismiss();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Could not save blood bank location: ${err.message}`
          : 'Could not save blood bank location. Please try again.'
      );
      try {
        handleFirestoreError(err, OperationType.UPDATE, `users/${profile.uid}`);
      } catch {
        // Logged
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    setSaving(true);
    setErrorMsg('');
    try {
      await updateDoc(doc(db, 'users', profile.uid), {
        hospitalLocationPromptSeen: true,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Fall back to local dismissal via onDismiss
    } finally {
      setSaving(false);
      onDismiss();
    }
  };

  return (
    <AnimatedModal
      item={open ? profile : null}
      onClose={handleSkip}
      closeDisabled={saving}
      ariaLabelledBy="hospital-location-setup-title"
    >
      {(activeProfile) => (
        <div className="bh-bezel max-w-xl w-full shadow-2xl">
          <div className="bh-card-shell rounded-[13px] overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-5 sm:px-6 py-4 bg-[#F8FAFC] dark:bg-[#171C24] border-b border-[#E2E8F0] dark:border-[#232A35] flex items-start gap-3 shrink-0">
              <div className="w-10 h-10 rounded-lg bg-[#F1F5F9] dark:bg-[#1B212A] border border-[#E2E8F0] dark:border-[#2B3340] text-[#DC2626] dark:text-[#F87171] flex items-center justify-center shrink-0">
                <Building2 className="w-5 h-5" />
              </div>
              <div>
                <h2
                  id="hospital-location-setup-title"
                  className="text-base sm:text-lg font-semibold text-[#0F172A] dark:text-[#F8FAFC]"
                >
                  Set Your Blood Bank Location
                </h2>
                <p className="text-xs text-[#64748B] dark:text-[#94A3B8] leading-relaxed mt-1">
                  Pin <strong className="text-[#0F172A] dark:text-[#F8FAFC]">{activeProfile.hospitalName || activeProfile.fullName}</strong> on
                  the map or type its address once so nearby users see your blood bank and urgent alerts pre-fill cleanly.
                </p>
              </div>
            </div>

            <form onSubmit={handleSave} className="flex flex-col flex-1 min-h-0">
              <div className="p-5 sm:p-6 space-y-4 overflow-y-auto">
                <ClinicLocationPicker
                  value={locationValue}
                  onChange={setLocationValue}
                  label="Blood Bank Street Address & Map Pin"
                  helperText="Click the map, choose a nearby pin, or type your address and click Find."
                  mapHeightClass="h-[250px]"
                  autoDetectGpsOnMount
                  inputId="modal-clinic-location-address"
                />

                {errorMsg && (
                  <div className="p-3 rounded-lg bg-[#F8FAFC] dark:bg-[#171C24] border border-[#CBD5E1] dark:border-[#2B3340] border-l-4 border-l-[#DC2626] text-xs text-[#B91C1C] dark:text-[#FCA5A5]">
                    {errorMsg}
                  </div>
                )}
              </div>

              <div className="px-5 sm:px-6 py-3.5 bg-[#F8FAFC] dark:bg-[#171C24] border-t border-[#E2E8F0] dark:border-[#232A35] flex flex-wrap items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSkip()}
                  className="bh-btn-primary bh-btn-neutral min-h-[40px] px-4 py-2 text-xs sm:text-sm font-medium rounded-lg disabled:opacity-60"
                >
                  Skip for now
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="bh-btn-primary bh-btn-crimson min-h-[40px] px-5 py-2 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  <MapPin className="w-4 h-4" />
                  <span>{saving ? 'Saving Location...' : 'Save Blood Bank Location'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AnimatedModal>
  );
}
