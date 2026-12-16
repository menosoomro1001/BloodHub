import { distanceBetween } from 'geofire-common';
import type { Coordinates, NearbyClinic } from '../types.ts';

export interface GeolocationResult {
  coords: Coordinates;
  accuracyMeters: number | null;
}

export interface GeolocationErrorInfo {
  code: 'PERMISSION_DENIED' | 'POSITION_UNAVAILABLE' | 'TIMEOUT' | 'UNSUPPORTED';
  message: string;
}

export const PAKISTAN_CENTER: Coordinates = { lat: 30.3753, lng: 69.3451 };
export const PAKISTAN_DEFAULT_ZOOM = 5;
export const PAKISTAN_BOUNDS = {
  south: 23.5,
  north: 37.2,
  west: 60.8,
  east: 77.9,
} as const;

export function isWithinPakistan(coords: Coordinates | null | undefined): coords is Coordinates {
  if (!coords) return false;
  return (
    Number.isFinite(coords.lat) &&
    Number.isFinite(coords.lng) &&
    coords.lat >= PAKISTAN_BOUNDS.south &&
    coords.lat <= PAKISTAN_BOUNDS.north &&
    coords.lng >= PAKISTAN_BOUNDS.west &&
    coords.lng <= PAKISTAN_BOUNDS.east
  );
}

export function clampToPakistan(coords: Coordinates): Coordinates {
  return {
    lat: Number(
      Math.min(PAKISTAN_BOUNDS.north, Math.max(PAKISTAN_BOUNDS.south, coords.lat)).toFixed(6)
    ),
    lng: Number(
      Math.min(PAKISTAN_BOUNDS.east, Math.max(PAKISTAN_BOUNDS.west, coords.lng)).toFixed(6)
    ),
  };
}

function requestPosition(options: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

function toResult(pos: GeolocationPosition): GeolocationResult {
  return {
    coords: {
      lat: Number(pos.coords.latitude.toFixed(6)),
      lng: Number(pos.coords.longitude.toFixed(6)),
    },
    accuracyMeters: Number.isFinite(pos.coords.accuracy)
      ? Math.round(pos.coords.accuracy)
      : null,
  };
}

function toGeoError(err: GeolocationPositionError): GeolocationErrorInfo {
  if (err?.code === 1) {
    return {
      code: 'PERMISSION_DENIED',
      message:
        'Location permission is blocked in your browser. Allow location access in site settings to auto-lock, or search/pin your location below.',
    };
  }
  if (err?.code === 3) {
    return {
      code: 'TIMEOUT',
      message:
        'Location detection timed out. Waiting for GPS signal — you can also search or tap the map below.',
    };
  }
  return {
    code: 'POSITION_UNAVAILABLE',
    message:
      'Unable to determine your exact location yet. Turn on device location or search/tap the map below.',
  };
}

export function getCoordsDistanceKm(a: Coordinates, b: Coordinates): number {
  return distanceBetween([a.lat, a.lng], [b.lat, b.lng]);
}

/**
 * Detects live browser GPS with maximumAge: 0 (never stale cached positions),
 * trying high-accuracy GPS first and falling back to network/Wi-Fi location on timeout/unavailable.
 */
export async function detectBrowserLocation(signal?: AbortSignal): Promise<GeolocationResult> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
    throw {
      code: 'UNSUPPORTED',
      message: 'Your browser does not support automatic location detection. Please search your city or tap the map.',
    } satisfies GeolocationErrorInfo;
  }

  if (signal?.aborted) {
    throw new DOMException('Location request aborted', 'AbortError');
  }

  try {
    const pos = await requestPosition({
      enableHighAccuracy: true,
      timeout: 8000,
      maximumAge: 0,
    });
    if (signal?.aborted) {
      throw new DOMException('Location request aborted', 'AbortError');
    }
    return toResult(pos);
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException('Location request aborted', 'AbortError');
    }
    const geoErr = err as GeolocationPositionError;
    if (geoErr?.code === 1) {
      throw toGeoError(geoErr);
    }

    try {
      const fallbackPos = await requestPosition({
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 0,
      });
      if (signal?.aborted) {
        throw new DOMException('Location request aborted', 'AbortError');
      }
      return toResult(fallbackPos);
    } catch (fallbackErr) {
      if (signal?.aborted) {
        throw new DOMException('Location request aborted', 'AbortError');
      }
      throw toGeoError(fallbackErr as GeolocationPositionError);
    }
  }
}

export interface PlaceSearchResult {
  id: string;
  title: string;
  subtitle: string;
  displayName: string;
  placeName?: string;
  isMedicalPoi: boolean;
  coords: Coordinates;
  distanceKm?: number;
}

export class GeocodingServiceError extends Error {
  status?: number;
  isRateLimited: boolean;

  constructor(message: string, status?: number, isRateLimited = false) {
    super(message);
    this.name = 'GeocodingServiceError';
    this.status = status;
    this.isRateLimited = isRateLimited;
  }
}

export async function searchPlacesNominatim(
  queryText: string,
  options?: {
    biasCoords?: Coordinates | null;
    limit?: number;
    signal?: AbortSignal;
  }
): Promise<PlaceSearchResult[]> {
  const clean = queryText.trim();
  if (clean.length < 2) return [];

  const limit = options?.limit ?? 7;
  const bias = isWithinPakistan(options?.biasCoords) ? options.biasCoords : null;
  const fetchLimit = bias ? Math.min(25, Math.max(limit * 3, 20)) : limit;
  const params = new URLSearchParams({
    format: 'jsonv2',
    addressdetails: '1',
    countrycodes: 'pk',
    limit: String(fetchLimit),
    q: clean,
  });

  if (bias) {
    const left = Math.max(PAKISTAN_BOUNDS.west, bias.lng - 0.35);
    const right = Math.min(PAKISTAN_BOUNDS.east, bias.lng + 0.35);
    const top = Math.min(PAKISTAN_BOUNDS.north, bias.lat + 0.35);
    const bottom = Math.max(PAKISTAN_BOUNDS.south, bias.lat - 0.35);
    const viewbox = `${left},${top},${right},${bottom}`;
    params.set('viewbox', viewbox);
  }

  let resp: Response;
  try {
    resp = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new GeocodingServiceError(
      'Unable to reach address lookup right now. You can keep your typed address or tap the map directly.'
    );
  }

  if (!resp.ok) {
    if (resp.status === 429) {
      throw new GeocodingServiceError(
        'Address lookup is temporarily rate-limited. Wait a few seconds or tap the map directly.',
        resp.status,
        true
      );
    }
    throw new GeocodingServiceError(
      'Address lookup service is temporarily unavailable. You can keep your typed address or tap the map directly.',
      resp.status,
      false
    );
  }

  const rows = (await resp.json()) as {
    place_id: number;
    lat: string;
    lon: string;
    display_name: string;
    name?: string;
    category?: string;
    type?: string;
    address?: {
      hospital?: string;
      clinic?: string;
      country_code?: string;
    };
  }[];

  const mapped: PlaceSearchResult[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    const lat = Number(Number(row.lat).toFixed(6));
    const lng = Number(Number(row.lon).toFixed(6));
    const coords = { lat, lng };
    if (!isWithinPakistan(coords)) continue;
    if (row.address?.country_code && row.address.country_code.toLowerCase() !== 'pk') {
      continue;
    }

    const isMedicalPoi =
      row.type === 'hospital' ||
      row.type === 'clinic' ||
      row.type === 'doctors' ||
      row.category === 'healthcare' ||
      Boolean(row.address?.hospital) ||
      Boolean(row.address?.clinic);

    const medicalName = row.address?.hospital || row.address?.clinic || (isMedicalPoi ? row.name : undefined);
    const title = (medicalName || row.name || row.display_name.split(',')[0] || '').trim();
    if (!title) continue;

    const parts = row.display_name.split(',').map((p) => p.trim()).filter(Boolean);
    const subtitleParts = parts[0]?.toLowerCase() === title.toLowerCase() ? parts.slice(1) : parts;
    const subtitle = subtitleParts.slice(0, 4).join(', ');

    const dedupeKey = `${title.toLowerCase()}|${lat.toFixed(3)},${lng.toFixed(3)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    mapped.push({
      id: `place-${row.place_id}`,
      title,
      subtitle: subtitle || row.display_name,
      displayName: row.display_name,
      ...(medicalName ? { placeName: medicalName } : {}),
      isMedicalPoi,
      coords,
      ...(bias ? { distanceKm: getCoordsDistanceKm(bias, coords) } : {}),
    });
  }

  if (bias) {
    mapped.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
  }

  return mapped.slice(0, limit);
}

export async function searchAddressNominatim(
  queryText: string
): Promise<{ coords: Coordinates; displayName: string; placeName?: string } | null> {
  const results = await searchPlacesNominatim(queryText, { limit: 1 });
  if (results.length === 0) return null;
  const top = results[0];
  return {
    coords: top.coords,
    displayName: top.displayName,
    ...(top.placeName ? { placeName: top.placeName } : {}),
  };
}

export async function reverseGeocodeNominatim(
  coords: Coordinates,
  signal?: AbortSignal
): Promise<string | null> {
  if (!isWithinPakistan(coords)) return null;
  try {
    const resp = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${coords.lat}&lon=${coords.lng}`,
      { signal }
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as {
      address?: {
        country_code?: string;
        suburb?: string;
        neighbourhood?: string;
        city?: string;
        town?: string;
        village?: string;
        state?: string;
      };
      display_name?: string;
    };
    const addr = data.address;
    if (addr?.country_code && addr.country_code.toLowerCase() !== 'pk') {
      return null;
    }
    if (addr) {
      const locality = addr.city || addr.town || addr.village || addr.suburb || addr.neighbourhood;
      if (locality && addr.state) return `${locality}, ${addr.state}`;
      if (locality) return locality;
    }
    return data.display_name ? data.display_name.split(',').slice(0, 2).join(',').trim() : null;
  } catch {
    return null;
  }
}

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

function buildOsmAddress(tags?: Record<string, string>): string | undefined {
  if (!tags) return undefined;
  const streetLine = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ').trim();
  const cityLine = tags['addr:city'] || tags['addr:town'] || tags['addr:suburb'] || '';
  const combined = [streetLine, cityLine].filter(Boolean).join(', ').trim();
  return combined || tags['addr:full'] || undefined;
}

function normalizeClinicsList(items: NearbyClinic[], center: Coordinates): NearbyClinic[] {
  const seen = new Set<string>();
  const deduped: NearbyClinic[] = [];

  for (const item of items) {
    const key = `${item.name.trim().toLowerCase()}|${item.coords.lat.toFixed(3)},${item.coords.lng.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      ...item,
      distanceKm: getCoordsDistanceKm(center, item.coords),
    });
  }

  return deduped
    .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0))
    .slice(0, 25);
}

async function fetchClinicsViaNominatim(
  center: Coordinates,
  signal?: AbortSignal
): Promise<NearbyClinic[]> {
  if (signal?.aborted || !isWithinPakistan(center)) return [];
  const latDelta = 0.06;
  const lngDelta = 0.07;
  const left = Math.max(PAKISTAN_BOUNDS.west, center.lng - lngDelta);
  const right = Math.min(PAKISTAN_BOUNDS.east, center.lng + lngDelta);
  const top = Math.min(PAKISTAN_BOUNDS.north, center.lat + latDelta);
  const bottom = Math.max(PAKISTAN_BOUNDS.south, center.lat - latDelta);
  const viewbox = `${left},${top},${right},${bottom}`;

  const queries = ['hospital', 'clinic'];
  const collected: NearbyClinic[] = [];

  await Promise.all(
    queries.map(async (q) => {
      try {
        const resp = await fetch(
          `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=pk&bounded=1&viewbox=${encodeURIComponent(viewbox)}&limit=12&q=${q}`,
          { signal }
        );
        if (!resp.ok) return;
        const rows = (await resp.json()) as {
          place_id: number;
          lat: string;
          lon: string;
          name?: string;
          display_name: string;
          type?: string;
          address?: {
            country_code?: string;
          };
        }[];
        rows.forEach((row) => {
          const name = (row.name || row.display_name.split(',')[0] || '').trim();
          if (name.length < 2) return;
          const lat = Number(Number(row.lat).toFixed(6));
          const lng = Number(Number(row.lon).toFixed(6));
          const rowCoords = { lat, lng };
          if (!isWithinPakistan(rowCoords)) return;
          if (row.address?.country_code && row.address.country_code.toLowerCase() !== 'pk') {
            return;
          }
          const address = row.display_name
            .split(',')
            .slice(1, 4)
            .join(',')
            .trim();
          collected.push({
            id: `nom-${row.place_id}`,
            name,
            kind: row.type === 'hospital' || q === 'hospital' ? 'Hospital' : 'Clinic',
            ...(address ? { address } : {}),
            coords: rowCoords,
          });
        });
      } catch {
        // Ignore single Nominatim query error
      }
    })
  );

  return normalizeClinicsList(collected, center);
}

/**
 * Discovers named hospitals and clinics near the specified coordinates using OpenStreetMap Overpass,
 * falling back to bounded Nominatim search if Overpass is unavailable or returns empty.
 */
export async function fetchNearbyClinics(
  center: Coordinates,
  radiusMeters = 5000,
  signal?: AbortSignal
): Promise<NearbyClinic[]> {
  if (signal?.aborted || !isWithinPakistan(center)) return [];
  const query = `[out:json][timeout:8];(nwr["amenity"~"^(hospital|clinic)$"]["name"](around:${radiusMeters},${center.lat},${center.lng});nwr["healthcare"~"^(hospital|clinic|centre)$"]["name"](around:${radiusMeters},${center.lat},${center.lng}););out center 30;`;

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), 8500);

  try {
    const resp = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: controller.signal,
    });

    if (resp.ok) {
      const payload = (await resp.json()) as { elements?: OverpassElement[] };
      const elements = payload.elements || [];
      const clinics: NearbyClinic[] = [];

      elements.forEach((el) => {
        const name = el.tags?.name?.trim();
        const lat = el.lat ?? el.center?.lat;
        const lng = el.lon ?? el.center?.lon;
        if (!name || name.length < 2 || typeof lat !== 'number' || typeof lng !== 'number') {
          return;
        }
        const clinicCoords = {
          lat: Number(lat.toFixed(6)),
          lng: Number(lng.toFixed(6)),
        };
        if (!isWithinPakistan(clinicCoords)) {
          return;
        }
        const isHospital =
          el.tags?.amenity === 'hospital' || el.tags?.healthcare === 'hospital';
        const address = buildOsmAddress(el.tags);
        clinics.push({
          id: `${el.type}-${el.id}`,
          name,
          kind: isHospital ? 'Hospital' : 'Clinic',
          ...(address ? { address } : {}),
          coords: clinicCoords,
        });
      });

      const normalized = normalizeClinicsList(clinics, center);
      if (normalized.length > 0) {
        return normalized;
      }
    }
  } catch {
    if (signal?.aborted) return [];
    // Fall through to Nominatim bounded search
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  if (signal?.aborted) return [];
  return fetchClinicsViaNominatim(center, signal);
}
