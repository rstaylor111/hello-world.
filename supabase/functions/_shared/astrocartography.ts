/**
 * Astrocartography line computation.
 *
 * Pure, runtime-agnostic module (runs under Node 22+ and Deno / Supabase Edge).
 * Given a birth instant (UTC), computes MC / IC / ASC / DSC line longitudes for
 * the classical planets + True North Node, and the nearest lines (by longitude
 * orb) for a list of cities.
 *
 * Math (in-mundo lines, equator of date, apparent geocentric positions):
 *   MC  line longitude:  lambda = RA - GST
 *   IC  line longitude:  lambda = MC + 180
 *   ASC line (latitude-dependent): cos(H0) = -tan(dec) * tan(lat)
 *       rising:  lambda = RA - H0 - GST
 *   DSC line:    setting: lambda = RA + H0 - GST
 *   All longitudes normalized to (-180, +180], east positive.
 *   Circumpolar (|tan(dec) * tan(lat)| > 1): no ASC/DSC line at that latitude.
 */

import * as A from "astronomy-engine";

export const ENGINE_VERSION = "astronomy-engine@2.1.19";

export type Angle = "MC" | "IC" | "ASC" | "DSC";

export type Planet =
  | "Sun"
  | "Moon"
  | "Mercury"
  | "Venus"
  | "Mars"
  | "Jupiter"
  | "Saturn"
  | "Uranus"
  | "Neptune"
  | "Pluto"
  | "NorthNode";

export type Category = "benefic" | "challenge" | "growth" | "other";

export interface PlanetPosition {
  planet: Planet;
  /** Apparent geocentric right ascension, equator of date, degrees [0, 360). */
  raDeg: number;
  /** Apparent geocentric declination, equator of date, degrees. */
  decDeg: number;
}

export interface CityInput {
  city: string;
  state: string;
  lat: number;
  lon: number;
}

export interface CityLine {
  planet: Planet;
  angle: Angle;
  orb_degrees: number;
  category: Category;
}

export interface CityResult extends CityInput {
  lines: CityLine[];
}

export interface ChartLines {
  /** Greenwich apparent sidereal time at birth, degrees. */
  gstDeg: number;
  positions: PlanetPosition[];
}

export const PLANETS: Planet[] = [
  "Sun",
  "Moon",
  "Mercury",
  "Venus",
  "Mars",
  "Jupiter",
  "Saturn",
  "Uranus",
  "Neptune",
  "Pluto",
  "NorthNode",
];

const BENEFIC: ReadonlySet<Planet> = new Set(["Sun", "Moon", "Venus", "Jupiter"]);
const CHALLENGE: ReadonlySet<Planet> = new Set(["Saturn", "Pluto"]);

export function categoryOf(planet: Planet): Category {
  if (BENEFIC.has(planet)) return "benefic";
  if (CHALLENGE.has(planet)) return "challenge";
  if (planet === "NorthNode") return "growth";
  return "other";
}

const D2R = Math.PI / 180;

/** Normalize an angle in degrees to (-180, +180]. */
export function norm180(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 180) d -= 360;
  return d;
}

/** Absolute longitude separation between two longitudes, degrees in [0, 180]. */
export function lonSeparation(a: number, b: number): number {
  return Math.abs(norm180(a - b));
}

const BODY_MAP: Record<Exclude<Planet, "NorthNode">, A.Body> = {
  Sun: A.Body.Sun,
  Moon: A.Body.Moon,
  Mercury: A.Body.Mercury,
  Venus: A.Body.Venus,
  Mars: A.Body.Mars,
  Jupiter: A.Body.Jupiter,
  Saturn: A.Body.Saturn,
  Uranus: A.Body.Uranus,
  Neptune: A.Body.Neptune,
  Pluto: A.Body.Pluto,
};

/**
 * Apparent geocentric RA/Dec referred to the equator of date.
 * GeoVector applies light-time and aberration; Rotation_EQJ_EQD applies
 * precession + nutation.
 */
function geocentricEquatorOfDate(body: A.Body, time: A.AstroTime): { raDeg: number; decDeg: number } {
  const vecJ2000 = A.GeoVector(body, time, true);
  const vecOfDate = A.RotateVector(A.Rotation_EQJ_EQD(time), vecJ2000);
  const eq = A.EquatorFromVector(vecOfDate);
  return { raDeg: ((eq.ra * 15) % 360 + 360) % 360, decDeg: eq.dec };
}

/**
 * True (osculating) lunar North Node.
 *
 * astronomy-engine has no Body for the node, so it is derived from the Moon's
 * geocentric state vector: rotate position and velocity into the true ecliptic
 * of date (ECT), take the orbital angular momentum h = r x v, and the
 * ascending node direction n = z-hat x h = (-h_y, h_x, 0). The node's ecliptic
 * longitude is atan2(n_y, n_x); that ecliptic point (latitude 0) is then
 * rotated back to the equator of date for RA/Dec.
 */
export function trueNorthNode(time: A.AstroTime): { raDeg: number; decDeg: number; eclLonDeg: number } {
  const stateJ2000 = A.GeoMoonState(time);
  const s = A.RotateState(A.Rotation_EQJ_ECT(time), stateJ2000);
  const hx = s.y * s.vz - s.z * s.vy;
  const hy = s.z * s.vx - s.x * s.vz;
  const eclLonDeg = ((Math.atan2(hx, -hy) / D2R) % 360 + 360) % 360;
  const nodeVec = new A.Vector(Math.cos(eclLonDeg * D2R), Math.sin(eclLonDeg * D2R), 0, time);
  const eqd = A.RotateVector(A.Rotation_ECT_EQD(time), nodeVec);
  const eq = A.EquatorFromVector(eqd);
  return { raDeg: ((eq.ra * 15) % 360 + 360) % 360, decDeg: eq.dec, eclLonDeg };
}

/** Compute GST and apparent geocentric positions for all supported points. */
export function computeChartLines(birthUtc: Date): ChartLines {
  const time = A.MakeTime(birthUtc);
  const gstDeg = A.SiderealTime(time) * 15;
  const positions: PlanetPosition[] = PLANETS.map((planet) => {
    if (planet === "NorthNode") {
      const n = trueNorthNode(time);
      return { planet, raDeg: n.raDeg, decDeg: n.decDeg };
    }
    const p = geocentricEquatorOfDate(BODY_MAP[planet], time);
    return { planet, raDeg: p.raDeg, decDeg: p.decDeg };
  });
  return { gstDeg, positions };
}

/** MC line longitude (constant for all latitudes). */
export function mcLongitude(raDeg: number, gstDeg: number): number {
  return norm180(raDeg - gstDeg);
}

/** IC line longitude (constant for all latitudes). */
export function icLongitude(raDeg: number, gstDeg: number): number {
  return norm180(raDeg - gstDeg + 180);
}

/**
 * ASC/DSC line longitudes at a given latitude, or null when the body is
 * circumpolar (never rises/sets) at that latitude.
 */
export function ascDscLongitudes(
  raDeg: number,
  decDeg: number,
  latDeg: number,
  gstDeg: number,
): { asc: number; dsc: number } | null {
  const x = -Math.tan(decDeg * D2R) * Math.tan(latDeg * D2R);
  if (Math.abs(x) > 1) return null;
  const h0 = Math.acos(x) / D2R;
  return {
    asc: norm180(raDeg - h0 - gstDeg),
    dsc: norm180(raDeg + h0 - gstDeg),
  };
}

/**
 * Lines within `orbDeg` of a city, sorted by orb ascending
 * (ties broken by planet order, then angle).
 */
export function linesForCity(chart: ChartLines, city: CityInput, orbDeg: number): CityLine[] {
  const lines: CityLine[] = [];
  for (const pos of chart.positions) {
    const category = categoryOf(pos.planet);
    const candidates: Array<[Angle, number | null]> = [
      ["MC", mcLongitude(pos.raDeg, chart.gstDeg)],
      ["IC", icLongitude(pos.raDeg, chart.gstDeg)],
    ];
    const ad = ascDscLongitudes(pos.raDeg, pos.decDeg, city.lat, chart.gstDeg);
    candidates.push(["ASC", ad ? ad.asc : null], ["DSC", ad ? ad.dsc : null]);
    for (const [angle, lineLon] of candidates) {
      if (lineLon === null) continue;
      const orb = lonSeparation(city.lon, lineLon);
      if (orb <= orbDeg) {
        lines.push({ planet: pos.planet, angle, orb_degrees: Math.round(orb * 1000) / 1000, category });
      }
    }
  }
  lines.sort((a, b) => a.orb_degrees - b.orb_degrees);
  return lines;
}

export interface ComputeOptions {
  /** Orb in degrees; callers should clamp to a sane range before passing. */
  orbDeg?: number;
}

export const DEFAULT_ORB_DEG = 5;

/** Full result: nearest lines for every city. */
export function computeAstrocartography(
  birthUtc: Date,
  cities: CityInput[],
  options: ComputeOptions = {},
): { gstDeg: number; positions: PlanetPosition[]; cities: CityResult[] } {
  const orbDeg = options.orbDeg ?? DEFAULT_ORB_DEG;
  const chart = computeChartLines(birthUtc);
  return {
    gstDeg: chart.gstDeg,
    positions: chart.positions,
    cities: cities.map((c) => ({ ...c, lines: linesForCity(chart, c, orbDeg) })),
  };
}

/**
 * Convert a civil wall-clock time in an IANA time zone to a UTC Date, using
 * the Intl API (no tz database dependency; works in Deno Edge and Node).
 * Fixed-point iteration handles DST offsets, including historical rules.
 * Note: wall times that fall inside a spring-forward gap resolve to the
 * nearest valid instant; ambiguous fall-back times resolve to one of the two
 * valid instants (implementation-defined, typically the earlier).
 */
export function zonedCivilToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const parts: Record<string, number> = {};
    for (const p of dtf.formatToParts(new Date(guess))) {
      if (p.type !== "literal") parts[p.type] = Number(p.value);
    }
    const asUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour % 24,
      parts.minute,
      parts.second,
    );
    if (asUtc === target) break;
    guess += target - asUtc;
  }
  return new Date(guess);
}
