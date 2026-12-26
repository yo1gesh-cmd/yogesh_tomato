import { config } from '../config.js';

const toRad = (deg) => (deg * Math.PI) / 180;

// Straight-line distance in metres between two { lat, lng } points.
export function distanceM(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function travelSeconds(a, b) {
  const metresPerSecond = (config.riderSpeedKmh * 1000) / 3600;
  return (distanceM(a, b) * config.roadFactor) / metresPerSecond;
}

// MongoDB stores points as [lng, lat]. The API uses { lat, lng }.
export const toGeo = ({ lat, lng }) => ({ type: 'Point', coordinates: [lng, lat] });
export const fromGeo = (geo) => ({ lat: geo.coordinates[1], lng: geo.coordinates[0] });

// A random point within maxM metres. Used by the test hook and the simulator.
export function randomNear({ lat, lng }, maxM) {
  const r = maxM * Math.sqrt(Math.random());
  const angle = Math.random() * 2 * Math.PI;
  const newLat = lat + (r * Math.cos(angle)) / 111320;
  const newLng = lng + (r * Math.sin(angle)) / (111320 * Math.max(0.01, Math.cos(toRad(lat))));
  return {
    lat: Math.max(-90, Math.min(90, newLat)),
    lng: ((newLng + 540) % 360) - 180,
  };
}
