import { useEffect, useRef, type ReactNode } from 'react';
import L from 'leaflet';
import type { BloodRequest, BloodType, Coordinates, NearbyClinic, UrgencyLevel } from '../types.ts';
import {
  formatDistanceKm,
  formatScheduledDateTime,
  isDonorCompatible,
  type ClinicRequestGroup,
} from '../utils/bloodCompatibility.ts';
import {
  clampToPakistan,
  isWithinPakistan,
  PAKISTAN_BOUNDS,
  PAKISTAN_CENTER,
  PAKISTAN_DEFAULT_ZOOM,
} from '../utils/geolocation.ts';

const PAKISTAN_LEAFLET_BOUNDS = L.latLngBounds(
  [PAKISTAN_BOUNDS.south, PAKISTAN_BOUNDS.west],
  [PAKISTAN_BOUNDS.north, PAKISTAN_BOUNDS.east]
);

interface RadarPin extends BloodRequest {
  distanceKm: number | null;
}

interface RadarMapProps {
  mode: 'radar' | 'picker';
  center: Coordinates;
  recenterKey?: number;
  targetZoom?: number;
  donorLocation?: Coordinates | null;
  requests?: RadarPin[];
  clinicGroups?: ClinicRequestGroup<RadarPin>[];
  selectedRequestId?: string | null;
  selectedClinicKey?: string | null;
  onSelectRequest?: (id: string) => void;
  onSelectClinicGroup?: (clinicKey: string) => void;
  donorBloodType?: BloodType;
  pickerCoordinates?: Coordinates;
  onPickLocation?: (coords: Coordinates) => void;
  nearbyClinics?: NearbyClinic[];
  selectedClinicId?: string | null;
  onSelectClinic?: (clinic: NearbyClinic) => void;
  allowRadarPinClick?: boolean;
  suppressClusterPopup?: boolean;
  mapOverlay?: ReactNode;
  heightClass?: string;
  zoomPosition?: 'topleft' | 'topright';
  fillDesktopHeight?: boolean;
}

const URGENCY_COLORS = {
  Critical: { bg: '#DC2626', ring: 'rgba(220, 38, 38, 0.38)' },
  Urgent: { bg: '#D97706', ring: 'rgba(217, 119, 6, 0.35)' },
  Scheduled: { bg: '#0F172A', ring: 'rgba(15, 23, 42, 0.28)' },
} as const;

export function RadarMap({
  mode,
  center,
  recenterKey = 0,
  targetZoom,
  donorLocation,
  requests = [],
  clinicGroups,
  selectedRequestId = null,
  selectedClinicKey = null,
  onSelectRequest,
  onSelectClinicGroup,
  donorBloodType,
  pickerCoordinates,
  onPickLocation,
  nearbyClinics = [],
  selectedClinicId = null,
  onSelectClinic,
  allowRadarPinClick = false,
  suppressClusterPopup = false,
  mapOverlay,
  heightClass = 'h-[440px]',
  zoomPosition = 'topleft',
  fillDesktopHeight = false,
}: RadarMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  const donorMarkerEntryRef = useRef<{ marker: L.Marker; draggable: boolean } | null>(null);
  const pickerMarkerRef = useRef<L.Marker | null>(null);
  const clinicMarkersRef = useRef<Map<string, { marker: L.Marker; visualSig: string; tooltipText: string }>>(
    new Map()
  );
  const radarMarkersRef = useRef<
    Map<
      string,
      {
        marker: L.Marker;
        visualSig: string;
        popupSig: string;
        kind: 'single' | 'cluster';
      }
    >
  >(new Map());
  const lastSelectionKeyRef = useRef<string | null>(null);

  const onPickLocationRef = useRef(onPickLocation);
  const onSelectRequestRef = useRef(onSelectRequest);
  const onSelectClinicGroupRef = useRef(onSelectClinicGroup);
  const onSelectClinicRef = useRef(onSelectClinic);
  const allowRadarPinClickRef = useRef(allowRadarPinClick);
  const lastRecenterKeyRef = useRef(recenterKey);

  onPickLocationRef.current = onPickLocation;
  onSelectRequestRef.current = onSelectRequest;
  onSelectClinicGroupRef.current = onSelectClinicGroup;
  onSelectClinicRef.current = onSelectClinic;
  allowRadarPinClickRef.current = allowRadarPinClick;

  // Initialize map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const safeInitialCenter = isWithinPakistan(center) ? center : PAKISTAN_CENTER;
    const safeInitialZoom = Math.max(
      PAKISTAN_DEFAULT_ZOOM,
      targetZoom ?? (mode === 'picker' ? 14 : 12)
    );

    const map = L.map(containerRef.current, {
      center: [safeInitialCenter.lat, safeInitialCenter.lng],
      zoom: safeInitialZoom,
      minZoom: PAKISTAN_DEFAULT_ZOOM,
      maxZoom: 19,
      maxBounds: PAKISTAN_LEAFLET_BOUNDS,
      maxBoundsViscosity: 1.0,
      zoomControl: false,
    });

    L.control.zoom({ position: zoomPosition }).addTo(map);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    const handleMapClick = (e: L.LeafletMouseEvent) => {
      if (mode === 'picker' || allowRadarPinClickRef.current) {
        const picked = {
          lat: Number(e.latlng.lat.toFixed(6)),
          lng: Number(e.latlng.lng.toFixed(6)),
        };
        if (!isWithinPakistan(picked)) return;
        onPickLocationRef.current?.(picked);
      }
    };

    map.on('click', handleMapClick);

    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 150);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && containerRef.current
        ? new ResizeObserver(() => {
            map.invalidateSize({ pan: false });
          })
        : null;
    if (resizeObserver && containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      window.clearTimeout(resizeTimer);
      resizeObserver?.disconnect();
      map.off('click', handleMapClick);
      map.stop();
      group.eachLayer((layer) => layer.off());
      group.clearLayers();
      donorMarkerEntryRef.current = null;
      pickerMarkerRef.current = null;
      clinicMarkersRef.current.clear();
      radarMarkersRef.current.clear();
      lastSelectionKeyRef.current = null;
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [mode, zoomPosition]);

  // Smooth pan on live GPS updates; apply targetZoom on explicit recenter / selection changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const safeCenter = isWithinPakistan(center) ? center : PAKISTAN_CENTER;
    const recenterTriggered = recenterKey !== lastRecenterKeyRef.current;
    lastRecenterKeyRef.current = recenterKey;

    if (recenterTriggered) {
      const zoom = Math.max(PAKISTAN_DEFAULT_ZOOM, targetZoom ?? map.getZoom());
      map.setView([safeCenter.lat, safeCenter.lng], zoom, { animate: true });
    } else {
      map.panTo([safeCenter.lat, safeCenter.lng], { animate: true });
    }
  }, [center.lat, center.lng, recenterKey, targetZoom]);

  // Incrementally reconcile markers by stable key so markers and pulse animations never flicker
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    const clearLayerEntry = (marker: L.Marker) => {
      marker.off();
      group.removeLayer(marker);
    };

    if (mode === 'picker') {
      // Clear any radar-mode markers if mode switched
      if (donorMarkerEntryRef.current) {
        clearLayerEntry(donorMarkerEntryRef.current.marker);
        donorMarkerEntryRef.current = null;
      }
      radarMarkersRef.current.forEach(({ marker }) => clearLayerEntry(marker));
      radarMarkersRef.current.clear();
      lastSelectionKeyRef.current = null;

      // Reconcile nearby clinics (Pakistan only)
      const activeClinicIds = new Set<string>();
      nearbyClinics
        .filter((clinic) => isWithinPakistan(clinic.coords))
        .forEach((clinic) => {
        activeClinicIds.add(clinic.id);
        const isSelected = clinic.id === selectedClinicId;
        const visualSig = `${clinic.coords.lat},${clinic.coords.lng}|${isSelected ? 1 : 0}`;
        const tooltipText = `${clinic.name} (${clinic.kind})`;

        const existing = clinicMarkersRef.current.get(clinic.id);
        const buildIcon = () =>
          L.divIcon({
            className: 'lifeline-clinic-wrapper',
            html: `
              <div style="width:30px;height:30px;border-radius:8px;background:${isSelected ? '#DC2626' : 'var(--bh-popup-bg, #FFFFFF)'};color:${isSelected ? '#FFFFFF' : 'var(--bh-popup-verified, #0F766E)'};border:2px solid ${isSelected ? '#FFFFFF' : 'var(--bh-popup-verified, #0F766E)'};box-shadow:${isSelected ? '0 0 0 3px rgba(220,38,38,0.35),0 4px 10px rgba(0,0,0,0.35)' : '0 2px 8px rgba(15,23,42,0.28)'};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px;font-family:'DM Sans',sans-serif;cursor:pointer;">
                +
              </div>
            `,
            iconSize: [30, 30],
            iconAnchor: [15, 15],
          });

        if (existing) {
          existing.marker.off('click');
          existing.marker.on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            onSelectClinicRef.current?.(clinic);
          });
          if (existing.visualSig !== visualSig) {
            existing.marker.setLatLng([clinic.coords.lat, clinic.coords.lng]);
            existing.marker.setIcon(buildIcon());
            existing.marker.setZIndexOffset(isSelected ? 450 : 120);
            existing.visualSig = visualSig;
          }
          if (existing.tooltipText !== tooltipText) {
            existing.marker.setTooltipContent(tooltipText);
            existing.tooltipText = tooltipText;
          }
        } else {
          const clinicMarker = L.marker([clinic.coords.lat, clinic.coords.lng], {
            icon: buildIcon(),
            zIndexOffset: isSelected ? 450 : 120,
          }).addTo(group);

          clinicMarker.bindTooltip(tooltipText, { direction: 'top', offset: [0, -14] });
          clinicMarker.on('click', (e) => {
            L.DomEvent.stopPropagation(e);
            onSelectClinicRef.current?.(clinic);
          });

          clinicMarkersRef.current.set(clinic.id, {
            marker: clinicMarker,
            visualSig,
            tooltipText,
          });
        }
      });

      clinicMarkersRef.current.forEach((entry, id) => {
        if (!activeClinicIds.has(id)) {
          clearLayerEntry(entry.marker);
          clinicMarkersRef.current.delete(id);
        }
      });

      // Reconcile picker pin in-place so dragging/clicking never flashes the marker
      const validPickerCoords = isWithinPakistan(pickerCoordinates) ? pickerCoordinates : null;
      if (validPickerCoords) {
        if (pickerMarkerRef.current) {
          const currentPos = pickerMarkerRef.current.getLatLng();
          if (
            Math.abs(currentPos.lat - validPickerCoords.lat) > 1e-7 ||
            Math.abs(currentPos.lng - validPickerCoords.lng) > 1e-7
          ) {
            pickerMarkerRef.current.setLatLng([validPickerCoords.lat, validPickerCoords.lng]);
          }
        } else {
          const pickerIcon = L.divIcon({
            className: 'lifeline-pin-wrapper',
            html: `
              <div style="position:relative;width:36px;height:36px;display:flex;align-items:center;justify-content:center;">
                <span class="lifeline-radar-pulse" style="position:absolute;width:30px;height:30px;border-radius:9999px;background:rgba(220,38,38,0.35);"></span>
                <span style="position:relative;width:18px;height:18px;border-radius:9999px;background:#DC2626;border:3px solid #FFFFFF;box-shadow:0 2px 8px rgba(15,23,42,0.35);"></span>
              </div>
            `,
            iconSize: [36, 36],
            iconAnchor: [18, 18],
          });

          const marker = L.marker([validPickerCoords.lat, validPickerCoords.lng], {
            icon: pickerIcon,
            draggable: true,
            zIndexOffset: 600,
          }).addTo(group);

          marker.on('dragend', () => {
            const pos = marker.getLatLng();
            const rawCoords = {
              lat: Number(pos.lat.toFixed(6)),
              lng: Number(pos.lng.toFixed(6)),
            };
            const finalCoords = isWithinPakistan(rawCoords) ? rawCoords : clampToPakistan(rawCoords);
            if (!isWithinPakistan(rawCoords)) {
              marker.setLatLng([finalCoords.lat, finalCoords.lng]);
            }
            onPickLocationRef.current?.(finalCoords);
          });
          pickerMarkerRef.current = marker;
        }
      } else if (pickerMarkerRef.current) {
        clearLayerEntry(pickerMarkerRef.current);
        pickerMarkerRef.current = null;
      }
      return;
    }

    // Clear picker-mode markers if switched to radar mode
    clinicMarkersRef.current.forEach(({ marker }) => clearLayerEntry(marker));
    clinicMarkersRef.current.clear();
    if (pickerMarkerRef.current) {
      clearLayerEntry(pickerMarkerRef.current);
      pickerMarkerRef.current = null;
    }

    // Reconcile donor location marker (Pakistan only)
    const validDonorCoords = isWithinPakistan(donorLocation) ? donorLocation : null;
    if (validDonorCoords) {
      const existingDonor = donorMarkerEntryRef.current;
      if (existingDonor && existingDonor.draggable === allowRadarPinClick) {
        const pos = existingDonor.marker.getLatLng();
        if (
          Math.abs(pos.lat - validDonorCoords.lat) > 1e-7 ||
          Math.abs(pos.lng - validDonorCoords.lng) > 1e-7
        ) {
          existingDonor.marker.setLatLng([validDonorCoords.lat, validDonorCoords.lng]);
        }
      } else {
        if (existingDonor) {
          clearLayerEntry(existingDonor.marker);
          donorMarkerEntryRef.current = null;
        }
        const donorIcon = L.divIcon({
          className: 'lifeline-pin-wrapper',
          html: `
            <div style="position:relative;width:34px;height:34px;display:flex;align-items:center;justify-content:center;">
              <span class="lifeline-radar-pulse" style="position:absolute;width:28px;height:28px;border-radius:9999px;background:rgba(37,99,235,0.28);"></span>
              <span style="position:relative;width:14px;height:14px;border-radius:9999px;background:#2563EB;border:3px solid #FFFFFF;box-shadow:0 2px 6px rgba(15,23,42,0.35);"></span>
            </div>
          `,
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        });

        const donorMarker = L.marker([validDonorCoords.lat, validDonorCoords.lng], {
          icon: donorIcon,
          draggable: allowRadarPinClick,
        })
          .bindPopup('<div style="font-size:12px;font-weight:600;color:var(--bh-popup-title, #0F172A);">Your Current Location</div>')
          .addTo(group);

        if (allowRadarPinClick) {
          donorMarker.on('dragend', () => {
            const pos = donorMarker.getLatLng();
            const rawCoords = {
              lat: Number(pos.lat.toFixed(6)),
              lng: Number(pos.lng.toFixed(6)),
            };
            const finalCoords = isWithinPakistan(rawCoords) ? rawCoords : clampToPakistan(rawCoords);
            if (!isWithinPakistan(rawCoords)) {
              donorMarker.setLatLng([finalCoords.lat, finalCoords.lng]);
            }
            onPickLocationRef.current?.(finalCoords);
          });
        }
        donorMarkerEntryRef.current = { marker: donorMarker, draggable: allowRadarPinClick };
      }
    } else if (donorMarkerEntryRef.current) {
      clearLayerEntry(donorMarkerEntryRef.current.marker);
      donorMarkerEntryRef.current = null;
    }

    const escapeHtml = (value: string) =>
      value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const desiredSelectionKey = selectedClinicKey
      ? `cluster:${selectedClinicKey}`
      : selectedRequestId
        ? `single:${selectedRequestId}`
        : null;
    const selectionChanged = desiredSelectionKey !== lastSelectionKeyRef.current;
    lastSelectionKeyRef.current = desiredSelectionKey;

    const activeKeys = new Set<string>();

    const upsertSingleRequestMarker = (req: RadarPin, groupClinicKey?: string) => {
      if (!isWithinPakistan({ lat: req.latitude, lng: req.longitude })) return;
      const markerKey = `single:${req.id}`;
      activeKeys.add(markerKey);
      const palette = URGENCY_COLORS[req.urgencyLevel];
      const isSelected =
        req.id === selectedRequestId ||
        Boolean(groupClinicKey && groupClinicKey === selectedClinicKey);

      const visualSig = `${req.latitude},${req.longitude}|${req.urgencyLevel}|${req.bloodTypeNeeded}|${isSelected ? 1 : 0}`;

      const safeHospital = escapeHtml(req.hospitalName);
      const safeAlertCode = escapeHtml(req.alertCode || `LR-${req.id.slice(0, 4).toUpperCase()}`);
      const safePatientName = req.patientName ? escapeHtml(req.patientName) : '';
      const safeArrivalNote = req.arrivalNote ? escapeHtml(req.arrivalNote) : '';
      const verifiedTag = req.isVerifiedHospital
        ? '<div style="font-size:11px;color:var(--bh-popup-verified, #047857);font-weight:600;margin-bottom:2px;">✓ Verified Clinic/Hospital</div>'
        : '';
      const distLine =
        req.distanceKm !== null
          ? `<div style="font-size:11px;color:var(--bh-popup-muted, #64748B);margin-top:3px;">${formatDistanceKm(req.distanceKm)} away · Ref ${safeAlertCode}</div>`
          : `<div style="font-size:11px;color:var(--bh-popup-muted, #64748B);margin-top:3px;">Ref ${safeAlertCode}</div>`;
      const respondingLine =
        (req.pledgedCount ?? 0) > 0
          ? `<div style="font-size:11px;color:var(--bh-popup-verified, #047857);font-weight:600;margin-top:2px;">${req.pledgedCount} donor${req.pledgedCount === 1 ? '' : 's'} responding</div>`
          : '';
      const patientLine = safePatientName
        ? `<div style="font-size:11px;color:var(--bh-popup-note, #334155);margin-top:3px;">Patient: <strong>${safePatientName}</strong></div>`
        : '';
      const arrivalLine = safeArrivalNote
        ? `<div style="font-size:11px;color:var(--bh-popup-note, #334155);margin-top:3px;">Check-in: ${safeArrivalNote}</div>`
        : '';
      const rawScheduled = req.urgencyLevel === 'Scheduled' ? formatScheduledDateTime(req.scheduledFor) : null;
      const scheduledLine = rawScheduled
        ? `<div style="font-size:11px;color:var(--bh-popup-title, #0F172A);font-weight:600;margin-top:3px;">Scheduled: ${escapeHtml(rawScheduled)}</div>`
        : '';

      const popupHtml = `
        <div style="min-width:205px;padding:3px 2px;font-family:'DM Sans',sans-serif;">
          ${verifiedTag}
          <div style="font-weight:700;font-size:13px;color:var(--bh-popup-title, #0F172A);margin-bottom:5px;">${safeHospital}</div>
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-bottom:4px;">
            <span style="display:inline-flex;align-items:center;padding:2px 7px;border-radius:6px;background:${palette.bg};color:#FFFFFF;font-weight:800;font-size:11px;">${req.bloodTypeNeeded}</span>
            <span style="display:inline-flex;align-items:center;padding:2px 7px;border-radius:6px;border:1px solid var(--bh-popup-border, #E2E8F0);color:var(--bh-popup-body, #334155);font-weight:600;font-size:11px;">${req.urgencyLevel}</span>
            <span style="font-family:'JetBrains Mono',monospace;font-size:11px;color:var(--bh-popup-body, #334155);">${req.unitsRemaining} left</span>
          </div>
          ${patientLine}
          ${scheduledLine}
          ${respondingLine}
          ${arrivalLine}
          ${distLine}
        </div>
      `;

      const buildIcon = () =>
        L.divIcon({
          className: 'lifeline-request-pin-wrapper',
          html: `
            <div style="position:relative;width:48px;height:44px;display:flex;align-items:center;justify-content:center;">
              <span class="lifeline-radar-pulse" style="position:absolute;width:36px;height:36px;border-radius:9999px;background:${palette.ring};"></span>
              <div style="position:relative;min-width:38px;height:26px;padding:0 8px;border-radius:8px;background:${palette.bg};color:#FFFFFF;border:2px solid #FFFFFF;box-shadow:${isSelected ? `0 0 0 3px ${palette.ring}, 0 4px 12px rgba(0,0,0,0.45)` : '0 3px 10px rgba(15,23,42,0.32)'};display:flex;align-items:center;justify-content:center;gap:4px;font-weight:800;font-size:11px;font-family:'DM Sans',sans-serif;">
                <svg viewBox="0 0 12 16" width="9" height="12" aria-hidden="true" style="flex-shrink:0;"><path d="M6 1C6 1 1.5 6.8 1.5 10.2C1.5 12.85 3.51 15 6 15C8.49 15 10.5 12.85 10.5 10.2C10.5 6.8 6 1 6 1Z" fill="rgba(255,255,255,0.92)"/></svg>
                <span>${req.bloodTypeNeeded}</span>
              </div>
            </div>
          `,
          iconSize: [48, 44],
          iconAnchor: [24, 22],
        });

      const singlePopupHtml = suppressClusterPopup ? '' : popupHtml;

      const existing = radarMarkersRef.current.get(markerKey);
      let marker: L.Marker;
      if (existing && existing.kind === 'single') {
        marker = existing.marker;
        if (existing.visualSig !== visualSig) {
          marker.setLatLng([req.latitude, req.longitude]);
          marker.setIcon(buildIcon());
          existing.visualSig = visualSig;
        }
        if (existing.popupSig !== singlePopupHtml) {
          if (singlePopupHtml) {
            if (marker.getPopup()) {
              marker.setPopupContent(singlePopupHtml);
            } else {
              marker.bindPopup(singlePopupHtml);
            }
          } else if (marker.getPopup()) {
            marker.closePopup();
            marker.unbindPopup();
          }
          existing.popupSig = singlePopupHtml;
        }
      } else {
        if (existing) clearLayerEntry(existing.marker);
        marker = L.marker([req.latitude, req.longitude], { icon: buildIcon() }).addTo(group);
        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          marker.closePopup();
          onSelectRequestRef.current?.(req.id);
        });
        if (singlePopupHtml) {
          marker.bindPopup(singlePopupHtml);
        }
        radarMarkersRef.current.set(markerKey, {
          marker,
          visualSig,
          popupSig: singlePopupHtml,
          kind: 'single',
        });
      }

      if (singlePopupHtml && isSelected && selectionChanged && !marker.isPopupOpen()) {
        marker.openPopup();
      }
    };

    const upsertClusterMarker = (clinicGroup: ClinicRequestGroup<RadarPin>) => {
      if (!isWithinPakistan({ lat: clinicGroup.latitude, lng: clinicGroup.longitude })) return;
      const markerKey = `cluster:${clinicGroup.clinicKey}`;
      activeKeys.add(markerKey);
      const palette = URGENCY_COLORS[clinicGroup.highestUrgency];
      const isSelected =
        clinicGroup.clinicKey === selectedClinicKey ||
        clinicGroup.requests.some((r) => r.id === selectedRequestId);

      const pinLabel =
        clinicGroup.bloodTypesSummary.length === 1
          ? `${clinicGroup.requests.length}× ${clinicGroup.bloodTypesSummary[0]}`
          : `${clinicGroup.requests.length} Alerts`;

      const visualSig = `${clinicGroup.latitude},${clinicGroup.longitude}|${clinicGroup.highestUrgency}|${pinLabel}|${isSelected ? 1 : 0}`;

      let popupHtml = '';
      if (!suppressClusterPopup) {
        const safeHospital = escapeHtml(clinicGroup.hospitalName);
        const verifiedTag = clinicGroup.isVerifiedHospital
          ? '<div style="font-size:11px;color:var(--bh-popup-verified, #047857);font-weight:600;margin-bottom:2px;">✓ Verified Clinic/Hospital</div>'
          : '';

        const statusOrder: UrgencyLevel[] = ['Critical', 'Urgent', 'Scheduled'];
        const statusLines = statusOrder
          .map((status) => {
            const matching = clinicGroup.requests.filter((r) => r.urgencyLevel === status);
            if (matching.length === 0) return '';
            const types = Array.from(new Set(matching.map((r) => r.bloodTypeNeeded)))
              .map((bt) => {
                const isCompat = donorBloodType ? isDonorCompatible(donorBloodType, bt) : false;
                return isCompat ? `<strong>${escapeHtml(bt)}</strong>` : escapeHtml(bt);
              })
              .join(', ');
            const scheduledLabels =
              status === 'Scheduled'
                ? matching
                    .map((r) => formatScheduledDateTime(r.scheduledFor))
                    .filter((label): label is string => Boolean(label))
                    .slice(0, 2)
                : [];
            const scheduledSuffix =
              scheduledLabels.length > 0
                ? `<div style="font-size:11px;color:var(--bh-popup-title, #0F172A);font-weight:600;margin-top:2px;">Scheduled: ${scheduledLabels.map((l) => escapeHtml(l)).join(' · ')}</div>`
                : '';
            return `<div style="font-size:11px;color:var(--bh-popup-body, #475569);margin-top:2px;"><strong>${status}</strong> (${matching.length}): ${types}</div>${scheduledSuffix}`;
          })
          .filter(Boolean)
          .join('');

        const distLine =
          clinicGroup.distanceKm !== null
            ? `<div style="font-size:11px;color:var(--bh-popup-muted, #64748B);margin-top:4px;">${formatDistanceKm(clinicGroup.distanceKm)} away · ${clinicGroup.totalUnitsRemaining} unit${clinicGroup.totalUnitsRemaining === 1 ? '' : 's'} left</div>`
            : `<div style="font-size:11px;color:var(--bh-popup-muted, #64748B);margin-top:4px;">${clinicGroup.totalUnitsRemaining} unit${clinicGroup.totalUnitsRemaining === 1 ? '' : 's'} left</div>`;

        popupHtml = `
          <div style="min-width:205px;padding:2px;">
            ${verifiedTag}
            <div style="font-weight:700;font-size:13px;color:var(--bh-popup-title, #0F172A);margin-bottom:3px;">${safeHospital}</div>
            <div style="font-size:11px;font-weight:600;color:var(--bh-popup-title, #0F172A);margin-bottom:3px;">${clinicGroup.requests.length} requests arranged by status &amp; blood type</div>
            ${statusLines}
            ${distLine}
          </div>
        `;
      }

      const buildIcon = () =>
        L.divIcon({
          className: 'lifeline-request-pin-wrapper',
          html: `
            <div style="position:relative;min-width:74px;height:44px;display:flex;align-items:center;justify-content:center;">
              <span class="lifeline-radar-pulse" style="position:absolute;width:48px;height:36px;border-radius:10px;background:${palette.ring};"></span>
              <div style="position:relative;height:28px;padding:0 9px;border-radius:8px;background:var(--bh-popup-bg, #FFFFFF);color:var(--bh-popup-title, #0F172A);border:1.5px solid ${isSelected ? '#DC2626' : 'var(--bh-popup-border, #CBD5E1)'};box-shadow:${isSelected ? `0 0 0 3px ${palette.ring}, 0 4px 12px rgba(0,0,0,0.45)` : '0 3px 10px rgba(15,23,42,0.28)'};display:flex;align-items:center;justify-content:center;gap:5px;font-weight:800;font-size:11px;font-family:'DM Sans',sans-serif;white-space:nowrap;">
                <span style="width:7px;height:14px;border-radius:3px;background:${palette.bg};display:inline-block;flex-shrink:0;"></span>
                <span>${escapeHtml(pinLabel)}</span>
              </div>
            </div>
          `,
          iconSize: [82, 44],
          iconAnchor: [41, 22],
        });

      const existing = radarMarkersRef.current.get(markerKey);
      let marker: L.Marker;
      if (existing && existing.kind === 'cluster') {
        marker = existing.marker;
        if (existing.visualSig !== visualSig) {
          marker.setLatLng([clinicGroup.latitude, clinicGroup.longitude]);
          marker.setIcon(buildIcon());
          marker.setZIndexOffset(isSelected ? 400 : 150);
          existing.visualSig = visualSig;
        }
        if (existing.popupSig !== popupHtml) {
          if (popupHtml) {
            if (marker.getPopup()) {
              marker.setPopupContent(popupHtml);
            } else {
              marker.bindPopup(popupHtml);
            }
          } else if (marker.getPopup()) {
            marker.closePopup();
            marker.unbindPopup();
          }
          existing.popupSig = popupHtml;
        }
      } else {
        if (existing) clearLayerEntry(existing.marker);
        marker = L.marker([clinicGroup.latitude, clinicGroup.longitude], {
          icon: buildIcon(),
          zIndexOffset: isSelected ? 400 : 150,
        }).addTo(group);

        marker.on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          marker.closePopup();
          onSelectClinicGroupRef.current?.(clinicGroup.clinicKey);
        });

        if (popupHtml) {
          marker.bindPopup(popupHtml);
        }

        radarMarkersRef.current.set(markerKey, {
          marker,
          visualSig,
          popupSig: popupHtml,
          kind: 'cluster',
        });
      }

      if (popupHtml && isSelected && selectionChanged && !marker.isPopupOpen()) {
        marker.openPopup();
      }
    };

    if (clinicGroups) {
      clinicGroups.forEach((clinicGroup) => {
        if (clinicGroup.requests.length === 1) {
          upsertSingleRequestMarker(clinicGroup.requests[0], clinicGroup.clinicKey);
        } else {
          upsertClusterMarker(clinicGroup);
        }
      });
    } else {
      requests.forEach((req) => upsertSingleRequestMarker(req));
    }

    radarMarkersRef.current.forEach((entry, key) => {
      if (!activeKeys.has(key)) {
        clearLayerEntry(entry.marker);
        radarMarkersRef.current.delete(key);
      }
    });
  }, [
    mode,
    donorLocation,
    requests,
    clinicGroups,
    selectedRequestId,
    selectedClinicKey,
    donorBloodType,
    pickerCoordinates,
    nearbyClinics,
    selectedClinicId,
    allowRadarPinClick,
    suppressClusterPopup,
  ]);

  return (
    <div className={`bh-bezel w-full ${fillDesktopHeight ? 'lg:h-full' : ''}`}>
      <div
        className={`w-full ${heightClass} rounded-[13px] overflow-hidden border border-[#DCE2EC] dark:border-[#232A35] bg-[#F1F5F9] dark:bg-[#0B0E13] transition-colors duration-250 relative z-0 ${
          allowRadarPinClick ? 'cursor-crosshair' : ''
        }`}
      >
        <div ref={containerRef} className="w-full h-full" />
        {mapOverlay}
      </div>
    </div>
  );
}
