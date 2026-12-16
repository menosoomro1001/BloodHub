import { useEffect, useRef, useState } from 'react';
import { Crosshair, MapPin, Search } from 'lucide-react';
import type { Coordinates, NearbyClinic } from '../types.ts';
import { VALIDATION_LIMITS } from '../utils/bloodCompatibility.ts';
import {
  detectBrowserLocation,
  fetchNearbyClinics,
  getCoordsDistanceKm,
  isWithinPakistan,
  PAKISTAN_CENTER,
  PAKISTAN_DEFAULT_ZOOM,
  reverseGeocodeNominatim,
  searchPlacesNominatim,
  type GeolocationErrorInfo,
  type PlaceSearchResult,
} from '../utils/geolocation.ts';
import { RadarMap } from './RadarMap.tsx';

export interface ClinicLocationValue {
  address: string;
  coords: Coordinates | null;
}

interface ClinicLocationPickerProps {
  value: ClinicLocationValue;
  onChange: (next: ClinicLocationValue) => void;
  onSelectClinicName?: (name: string) => void;
  cityHint?: string;
  label?: string;
  helperText?: string;
  mapHeightClass?: string;
  autoDetectGpsOnMount?: boolean;
  inputId?: string;
}

export function ClinicLocationPicker({
  value,
  onChange,
  onSelectClinicName,
  cityHint = '',
  label = 'Clinic / Hospital Location',
  helperText = 'Type your facility street address in Pakistan or click on the map to pin your clinic.',
  mapHeightClass = 'h-[220px]',
  autoDetectGpsOnMount = false,
  inputId = 'clinic-location-address',
}: ClinicLocationPickerProps) {
  const initialValidCoords = isWithinPakistan(value.coords) ? value.coords : null;
  const [mapCenter, setMapCenter] = useState<Coordinates>(initialValidCoords || PAKISTAN_CENTER);
  const [mapZoom, setMapZoom] = useState<number>(initialValidCoords ? 15 : PAKISTAN_DEFAULT_ZOOM);
  const [recenterKey, setRecenterKey] = useState(0);
  const [detectingGps, setDetectingGps] = useState(false);
  const [searchingAddress, setSearchingAddress] = useState(false);
  const [searchResults, setSearchResults] = useState<PlaceSearchResult[]>([]);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [nearbyClinics, setNearbyClinics] = useState<NearbyClinic[]>([]);
  const [selectedClinicId, setSelectedClinicId] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const gpsAbortRef = useRef<AbortController | null>(null);
  const geocodeAbortRef = useRef<AbortController | null>(null);
  const lastClinicCenterRef = useRef<Coordinates | null>(null);
  const lastInternalCoordsRef = useRef<Coordinates | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      gpsAbortRef.current?.abort();
      geocodeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!isWithinPakistan(value.coords)) {
      lastInternalCoordsRef.current = null;
      return;
    }
    const prev = lastInternalCoordsRef.current;
    const isInternalPick =
      prev !== null &&
      Math.abs(prev.lat - value.coords.lat) < 1e-7 &&
      Math.abs(prev.lng - value.coords.lng) < 1e-7;
    setMapCenter(value.coords);
    if (!isInternalPick) {
      setMapZoom(15);
      setRecenterKey((k) => k + 1);
    }
  }, [value.coords?.lat, value.coords?.lng]);

  const loadClinicsNear = (center: Coordinates) => {
    if (
      lastClinicCenterRef.current &&
      getCoordsDistanceKm(lastClinicCenterRef.current, center) <= 1.5
    ) {
      return;
    }
    lastClinicCenterRef.current = center;
    void fetchNearbyClinics(center, 4000).then((list) => {
      if (isMountedRef.current) {
        setNearbyClinics(list);
      }
    });
  };

  const handleUseGps = async () => {
    gpsAbortRef.current?.abort();
    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    gpsAbortRef.current = controller;

    setDetectingGps(true);
    setStatusNotice(null);

    try {
      const result = await detectBrowserLocation(controller.signal);
      if (!isMountedRef.current || controller.signal.aborted) return;

      if (!isWithinPakistan(result.coords)) {
        setStatusNotice(
          'Your device GPS appears outside Pakistan. Blood Hub operates in Pakistan only — search a Pakistani city or tap inside Pakistan on the map.'
        );
        return;
      }

      setMapCenter(result.coords);
      setMapZoom(15);
      setRecenterKey((k) => k + 1);
      setSelectedClinicId(null);
      loadClinicsNear(result.coords);

      let nextAddress = latestValueRef.current.address;
      if (!nextAddress.trim()) {
        const geoController = new AbortController();
        geocodeAbortRef.current = geoController;
        const resolved = await reverseGeocodeNominatim(result.coords, geoController.signal);
        if (resolved && isMountedRef.current && !geoController.signal.aborted) {
          nextAddress = resolved.slice(0, VALIDATION_LIMITS.locationAddressMax);
        }
      }

      if (!isMountedRef.current || controller.signal.aborted) return;
      onChange({
        address: nextAddress,
        coords: result.coords,
      });
      setStatusNotice(
        result.accuracyMeters !== null
          ? `GPS pin placed (±${result.accuracyMeters} m). Tap a + clinic or drag the pin to adjust.`
          : 'GPS pin placed. Tap a + clinic or drag the pin to adjust.'
      );
    } catch (err) {
      if (
        !isMountedRef.current ||
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      const geoErr = err as GeolocationErrorInfo;
      setStatusNotice(
        geoErr?.message || 'Unable to detect GPS. Type your clinic address or tap directly on the map.'
      );
    } finally {
      if (isMountedRef.current && !controller.signal.aborted) {
        setDetectingGps(false);
      }
    }
  };

  useEffect(() => {
    if (autoDetectGpsOnMount && !isWithinPakistan(value.coords)) {
      void handleUseGps();
    } else if (isWithinPakistan(value.coords)) {
      loadClinicsNear(value.coords);
    }
  }, []);

  const handleSearchAddress = async () => {
    const raw = value.address.trim();
    const combined =
      cityHint.trim() && !raw.toLowerCase().includes(cityHint.trim().toLowerCase())
        ? `${raw}, ${cityHint.trim()}`
        : raw;
    if (combined.length < 2) {
      setStatusNotice('Enter at least 2 characters in the address box before searching.');
      return;
    }

    geocodeAbortRef.current?.abort();
    const controller = new AbortController();
    geocodeAbortRef.current = controller;
    setSearchingAddress(true);
    setStatusNotice(null);

    try {
      const results = await searchPlacesNominatim(combined, {
        limit: 5,
        signal: controller.signal,
      });
      if (!isMountedRef.current || controller.signal.aborted) return;

      if (results.length === 0) {
        setSearchResults([]);
        setStatusNotice('No exact match found in Pakistan. Keep your typed address or tap inside Pakistan on the map.');
        return;
      }

      if (results.length === 1) {
        const top = results[0];
        setSearchResults([]);
        setMapCenter(top.coords);
        setMapZoom(15);
        setRecenterKey((k) => k + 1);
        setSelectedClinicId(null);
        loadClinicsNear(top.coords);
        onChange({
          address: (top.displayName || value.address).slice(0, VALIDATION_LIMITS.locationAddressMax),
          coords: top.coords,
        });
        if (top.placeName) {
          onSelectClinicName?.(top.placeName);
        }
        setStatusNotice(`Pinned "${top.title}" on the map.`);
      } else {
        setSearchResults(results);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (isMountedRef.current && !controller.signal.aborted) {
        setSearchResults([]);
        setStatusNotice(
          err instanceof Error && err.message
            ? err.message
            : 'Could not look up that address right now. You can still keep your typed address or tap the map.'
        );
      }
    } finally {
      if (isMountedRef.current && !controller.signal.aborted) {
        setSearchingAddress(false);
      }
    }
  };

  const handleSelectSearchResult = (item: PlaceSearchResult) => {
    lastInternalCoordsRef.current = null;
    setSearchResults([]);
    setSelectedClinicId(null);
    setMapCenter(item.coords);
    setMapZoom(15);
    setRecenterKey((k) => k + 1);
    loadClinicsNear(item.coords);
    onChange({
      address: item.displayName.slice(0, VALIDATION_LIMITS.locationAddressMax),
      coords: item.coords,
    });
    if (item.placeName) {
      onSelectClinicName?.(item.placeName);
    }
    setStatusNotice(`Pinned "${item.title}" on the map.`);
  };

  const handleMapPick = (picked: Coordinates) => {
    if (!isWithinPakistan(picked)) {
      setStatusNotice('Please place your clinic pin inside Pakistan.');
      return;
    }
    gpsAbortRef.current?.abort();
    geocodeAbortRef.current?.abort();
    lastInternalCoordsRef.current = picked;
    setSearchResults([]);
    setSelectedClinicId(null);
    setMapCenter(picked);
    loadClinicsNear(picked);
    onChange({
      address: latestValueRef.current.address,
      coords: picked,
    });
    setStatusNotice('Clinic pin placed on map.');

    const geoController = new AbortController();
    geocodeAbortRef.current = geoController;
    void reverseGeocodeNominatim(picked, geoController.signal).then((place) => {
      if (!isMountedRef.current || geoController.signal.aborted) return;
      const currentAddr = latestValueRef.current.address.trim();
      if (place && (!currentAddr || currentAddr.startsWith('Pinned location ('))) {
        lastInternalCoordsRef.current = picked;
        onChange({
          address: place.slice(0, VALIDATION_LIMITS.locationAddressMax),
          coords: picked,
        });
      }
    });
  };

  const handleSelectNearbyClinic = (clinic: NearbyClinic) => {
    gpsAbortRef.current?.abort();
    geocodeAbortRef.current?.abort();
    setSearchResults([]);
    setSelectedClinicId(clinic.id);
    setMapCenter(clinic.coords);
    setMapZoom(15);
    setRecenterKey((k) => k + 1);
    onSelectClinicName?.(clinic.name);

    if (clinic.address) {
      onChange({
        address: clinic.address.slice(0, VALIDATION_LIMITS.locationAddressMax),
        coords: clinic.coords,
      });
      setStatusNotice(`Selected ${clinic.name} on map.`);
    } else {
      onChange({
        address: latestValueRef.current.address || clinic.name.slice(0, VALIDATION_LIMITS.locationAddressMax),
        coords: clinic.coords,
      });
      setStatusNotice(`Selected ${clinic.name} on map.`);
      const geoController = new AbortController();
      geocodeAbortRef.current = geoController;
      void reverseGeocodeNominatim(clinic.coords, geoController.signal).then((place) => {
        if (place && isMountedRef.current && !geoController.signal.aborted) {
          onChange({
            address: place.slice(0, VALIDATION_LIMITS.locationAddressMax),
            coords: clinic.coords,
          });
        }
      });
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={inputId} className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-[#475569] dark:text-[#94A3B8]">
          {label}
        </label>
        <button
          type="button"
          disabled={detectingGps}
          onClick={() => void handleUseGps()}
          className="bh-btn-primary bh-btn-neutral text-[11px] font-semibold inline-flex items-center gap-1 px-2.5 py-1 rounded-lg disabled:opacity-60"
        >
          <Crosshair className="w-3 h-3 text-[#DC2626] dark:text-[#F87171]" />
          <span>{detectingGps ? 'Locating...' : 'Use Current GPS'}</span>
        </button>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <MapPin className="w-4 h-4 text-[#64748B] dark:text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id={inputId}
            type="text"
            maxLength={VALIDATION_LIMITS.locationAddressMax}
            value={value.address}
            onChange={(e) => {
              setSearchResults([]);
              onChange({
                address: e.target.value,
                coords: value.coords,
              });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleSearchAddress();
              }
            }}
            placeholder="Type street address in Pakistan (e.g. Blue Area, Islamabad)"
            className="bh-input w-full min-h-[42px] pl-9 pr-3 py-2 text-sm bg-[#F8FAFC] dark:bg-[#0D1117] text-[#0F172A] dark:text-[#F8FAFC] placeholder:text-[#94A3B8] dark:placeholder:text-[#64748B] border border-[#CBD5E1] dark:border-[#2B3340] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#DC2626]/20 dark:focus:ring-[#EF4444]/30 focus:border-[#DC2626] dark:focus:border-[#EF4444]"
          />
        </div>
        <button
          type="button"
          disabled={searchingAddress}
          onClick={() => void handleSearchAddress()}
          className="bh-btn-primary bh-btn-neutral min-h-[42px] px-3.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          <Search className="w-3.5 h-3.5" />
          <span>{searchingAddress ? 'Finding...' : 'Find'}</span>
        </button>
      </div>

      {searchResults.length > 0 && (
        <div className="bh-card-shell max-h-36 overflow-y-auto divide-y divide-[#E2E8F0] dark:divide-[#232A35] rounded-xl">
          {searchResults.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectSearchResult(item)}
              className="w-full text-left px-3 py-2 text-xs hover:bg-[#F8FAFC] dark:hover:bg-[#171C24] transition-colors"
            >
              <div className="font-semibold text-[#0F172A] dark:text-[#F8FAFC] truncate">{item.title}</div>
              <div className="text-[11px] text-[#64748B] dark:text-[#94A3B8] truncate">{item.subtitle}</div>
            </button>
          ))}
        </div>
      )}

      <RadarMap
        mode="picker"
        center={mapCenter}
        recenterKey={recenterKey}
        targetZoom={mapZoom}
        pickerCoordinates={value.coords ?? undefined}
        onPickLocation={handleMapPick}
        nearbyClinics={nearbyClinics}
        selectedClinicId={selectedClinicId}
        onSelectClinic={handleSelectNearbyClinic}
        heightClass={mapHeightClass}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
        <span>{statusNotice || helperText}</span>
        {value.coords && (
          <span className="font-mono-tabular text-[#475569] dark:text-[#94A3B8] shrink-0">
            {value.coords.lat.toFixed(4)}, {value.coords.lng.toFixed(4)}
          </span>
        )}
      </div>
    </div>
  );
}
