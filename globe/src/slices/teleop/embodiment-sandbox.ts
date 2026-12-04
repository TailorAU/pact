import type { EmbodimentProfile } from "../../ports/embodiment-profile.js";

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TWO_PI = 2 * Math.PI;

export const UNITREE_H1_REFERENCE_PROFILE: EmbodimentProfile = Object.freeze({
  profileId: "unitree-h1",
  displayName: "Unitree H1 (Reference)",
  maxVxMps: 0.3,
  maxVyRatio: 0.45,
  maxYawRadPerSec: 0.6,
  defaultGeofenceRadiusM: 50,
  sandboxOrigin: Object.freeze({ lat: -35.2809, lon: 149.13 }),
});

const PROFILE_REGISTRY: ReadonlyMap<string, EmbodimentProfile> = new Map<string, EmbodimentProfile>([
  [UNITREE_H1_REFERENCE_PROFILE.profileId, UNITREE_H1_REFERENCE_PROFILE],
]);

export function getEmbodimentProfile(profileId: string): EmbodimentProfile | null {
  if (typeof profileId !== "string") {
    return null;
  }
  return PROFILE_REGISTRY.get(profileId.trim()) ?? null;
}

export function listEmbodimentProfiles(): readonly EmbodimentProfile[] {
  return [...PROFILE_REGISTRY.values()];
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function wrapLon(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return normalizeZero(wrapped);
}

/**
 * Integrates one bounded sandbox teleop step anchored at a strictly public sandbox origin.
 * Mounts exclusively on top-level `/globe` (never on `/globe/embed`), enforces EmbodimentProfile
 * velocity & geofence limits, and guarantees zero idle drift when velocity or dt is zero (REQ-PG-TELEOP-001).
 */
export function stepSandboxEmbodiment(
  profile: EmbodimentProfile,
  vx: number,
  yaw: number,
  dtSec: number,
  route: "/globe" | "/globe/embed",
): { readonly mounted: boolean; readonly lat: number; readonly lon: number; readonly vx: number } {
  const originLat = normalizeZero(
    Number.isFinite(profile.sandboxOrigin.lat) ? clamp(profile.sandboxOrigin.lat, -90, 90) : 0,
  );
  const originLon = Number.isFinite(profile.sandboxOrigin.lon) ? wrapLon(profile.sandboxOrigin.lon) : 0;

  if (route !== "/globe") {
    return {
      mounted: false,
      lat: originLat,
      lon: originLon,
      vx: 0,
    };
  }

  const maxVx = Number.isFinite(profile.maxVxMps) && profile.maxVxMps > 0 ? profile.maxVxMps : 0;
  const maxYaw = Number.isFinite(profile.maxYawRadPerSec) && profile.maxYawRadPerSec > 0 ? profile.maxYawRadPerSec : 0;
  const fenceM =
    Number.isFinite(profile.defaultGeofenceRadiusM) && profile.defaultGeofenceRadiusM > 0
      ? profile.defaultGeofenceRadiusM
      : 0;

  if (!Number.isFinite(vx) || !Number.isFinite(yaw) || !Number.isFinite(dtSec) || dtSec <= 0 || maxVx === 0) {
    return {
      mounted: true,
      lat: originLat,
      lon: originLon,
      vx: 0,
    };
  }

  const clampedVx = normalizeZero(clamp(vx, -maxVx, maxVx));
  const clampedYaw = normalizeZero(clamp(yaw, -maxYaw, maxYaw));
  if (clampedVx === 0) {
    return {
      mounted: true,
      lat: originLat,
      lon: originLon,
      vx: 0,
    };
  }

  const rawDistM = clampedVx * dtSec;
  const boundedDistM = Number.isFinite(rawDistM) ? clamp(rawDistM, -fenceM, fenceM) : Math.sign(clampedVx) * fenceM;
  const rawHeading = clampedYaw * dtSec;
  const headingRad = Number.isFinite(rawHeading) ? rawHeading % TWO_PI : 0;
  const northM = boundedDistM * Math.cos(headingRad);
  const eastM = boundedDistM * Math.sin(headingRad);

  const deltaLat = (northM / EARTH_RADIUS_M) * RAD_TO_DEG;
  const nextLat = clamp(originLat + deltaLat, -90, 90);
  const cosLat = Math.cos(originLat * DEG_TO_RAD);
  const deltaLon = Math.abs(cosLat) > 1e-6 ? (eastM / (EARTH_RADIUS_M * cosLat)) * RAD_TO_DEG : 0;
  const nextLon = wrapLon(originLon + deltaLon);

  return {
    mounted: true,
    lat: normalizeZero(nextLat),
    lon: normalizeZero(nextLon),
    vx: clampedVx,
  };
}
