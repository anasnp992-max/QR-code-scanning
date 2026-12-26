import React, { useMemo, useState } from 'react';
import { APIProvider, AdvancedMarker, Map as GoogleMap, Pin } from '@vis.gl/react-google-maps';
import { Crosshair, ExternalLink, MapPin, Navigation } from 'lucide-react';
import { haversineDistanceKm } from '../lib/fulfillment.ts';

interface DeliveryMapPickerProps {
  branchName: string;
  branchLat: number;
  branchLng: number;
  deliveryRadiusKm: number;
  selectedLat?: number;
  selectedLng?: number;
  onSelectLocation: (lat: number, lng: number) => void;
}

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';

export const DeliveryMapPicker: React.FC<DeliveryMapPickerProps> = ({
  branchName,
  branchLat,
  branchLng,
  deliveryRadiusKm,
  selectedLat,
  selectedLng,
  onSelectLocation,
}) => {
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState('');

  const pinLat = selectedLat ?? branchLat;
  const pinLng = selectedLng ?? branchLng;

  const distanceKm = useMemo(
    () => (selectedLat != null && selectedLng != null ? haversineDistanceKm(branchLat, branchLng, selectedLat, selectedLng) : null),
    [branchLat, branchLng, selectedLat, selectedLng],
  );
  const insideRadius = distanceKm == null ? true : distanceKm <= deliveryRadiusKm;

  const handleUseCurrentLocation = () => {
    setGeoError('');
    if (!navigator.geolocation) {
      setGeoError('Geolocation is not supported in this browser. Enter coordinates below.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        onSelectLocation(Number(pos.coords.latitude.toFixed(6)), Number(pos.coords.longitude.toFixed(6)));
        setLocating(false);
      },
      () => {
        setGeoError('Unable to fetch GPS location. Allow location permission or set coordinates manually.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const mapsLink = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${pinLat},${pinLng}`)}`;

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
          <MapPin className="h-3.5 w-3.5 text-sky-600" />
          <span>Delivery Pin Location</span>
          {distanceKm != null && (
            <span
              className={`ml-1 rounded px-1.5 py-0.5 text-[10px] font-bold border ${
                insideRadius
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-red-50 text-red-700 border-red-200'
              }`}
            >
              {distanceKm.toFixed(1)} km · {insideRadius ? 'Within range' : `Max ${deliveryRadiusKm} km`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleUseCurrentLocation}
            disabled={locating}
            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-sky-700 hover:bg-sky-50 disabled:opacity-60"
          >
            <Crosshair className="h-3 w-3" />
            {locating ? 'Locating…' : 'Use GPS'}
          </button>
          <a
            href={mapsLink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
          >
            <ExternalLink className="h-3 w-3" />
            Maps
          </a>
        </div>
      </div>

      {MAPS_API_KEY ? (
        <div className="h-52 w-full overflow-hidden rounded-lg border border-slate-200">
          <APIProvider apiKey={MAPS_API_KEY}>
            <GoogleMap
              defaultCenter={{ lat: pinLat, lng: pinLng }}
              defaultZoom={13}
              mapId="DEMO_MAP_ID"
              gestureHandling="greedy"
              disableDefaultUI={false}
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              onClick={(ev) => {
                const ll = ev.detail.latLng;
                if (ll) {
                  onSelectLocation(Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)));
                }
              }}
              className="h-full w-full"
            >
              <AdvancedMarker position={{ lat: branchLat, lng: branchLng }} title={`${branchName} (Branch)`}>
                <Pin background="#0f172a" glyphColor="#ffffff" borderColor="#ffffff" />
              </AdvancedMarker>
              <AdvancedMarker
                position={{ lat: pinLat, lng: pinLng }}
                draggable
                title="Drop-off pin (drag to adjust)"
                onDragEnd={(ev) => {
                  const lat = ev.latLng?.lat();
                  const lng = ev.latLng?.lng();
                  if (typeof lat === 'number' && typeof lng === 'number') {
                    onSelectLocation(Number(lat.toFixed(6)), Number(lng.toFixed(6)));
                  }
                }}
              >
                <Pin background="#0284c7" glyphColor="#ffffff" borderColor="#e0f2fe" />
              </AdvancedMarker>
            </GoogleMap>
          </APIProvider>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-sky-200 bg-white px-3 py-2.5 text-[11px] text-slate-600 flex items-start gap-2">
          <Navigation className="h-4 w-4 text-sky-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-slate-800">
              Location pin ready for {branchName} ({deliveryRadiusKm} km radius)
            </p>
            <p className="mt-0.5 text-slate-500">
              Click <strong>Use GPS</strong> or adjust coordinates below. Adding <code className="rounded bg-slate-100 px-1 py-0.5 text-[10px]">VITE_GOOGLE_MAPS_API_KEY</code> enables the interactive embedded Google Map.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="text-[10px] font-semibold text-slate-500">
          Latitude
          <input
            type="number"
            step="0.0001"
            value={selectedLat ?? ''}
            placeholder={branchLat.toFixed(4)}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= -90 && v <= 90) {
                onSelectLocation(v, pinLng);
              }
            }}
            className="mt-0.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800"
          />
        </label>
        <label className="text-[10px] font-semibold text-slate-500">
          Longitude
          <input
            type="number"
            step="0.0001"
            value={selectedLng ?? ''}
            placeholder={branchLng.toFixed(4)}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v) && v >= -180 && v <= 180) {
                onSelectLocation(pinLat, v);
              }
            }}
            className="mt-0.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800"
          />
        </label>
      </div>

      {geoError && <p className="text-[11px] font-medium text-amber-700">{geoError}</p>}
    </div>
  );
};
