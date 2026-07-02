import { test } from "node:test";
import assert from "node:assert/strict";
import * as A from "astronomy-engine";
import {
  ascDscLongitudes,
  categoryOf,
  computeAstrocartography,
  computeChartLines,
  icLongitude,
  linesForCity,
  lonSeparation,
  mcLongitude,
  norm180,
  trueNorthNode,
  zonedCivilToUtc,
} from "../supabase/functions/_shared/astrocartography.ts";
import { US_CITIES } from "../supabase/functions/_shared/cities.ts";

// ---------------------------------------------------------------------------
// Ephemeris validation: trust astronomy-engine only after checking its
// apparent RA/Dec output against externally known values.
// ---------------------------------------------------------------------------

test("Sun apparent RA/Dec at 2024 March equinox is ~ (0h, 0deg)", () => {
  // Equinox instant (USNO/IMCCE): 2024-03-20 03:06 UTC. By definition the
  // Sun's apparent equator-of-date coordinates are RA 0h, Dec 0 there.
  const chart = computeChartLines(new Date("2024-03-20T03:06:21Z"));
  const sun = chart.positions.find((p) => p.planet === "Sun")!;
  assert.ok(lonSeparation(sun.raDeg, 0) < 0.02, `Sun RA ${sun.raDeg} deg, expected ~0`);
  assert.ok(Math.abs(sun.decDeg) < 0.01, `Sun Dec ${sun.decDeg} deg, expected ~0`);
});

test("Sun apparent RA/Dec at 2024 June solstice is ~ (6h, +23.44deg)", () => {
  // Solstice instant: 2024-06-20 20:51 UTC. RA = 90 deg, Dec = +obliquity.
  const chart = computeChartLines(new Date("2024-06-20T20:51:00Z"));
  const sun = chart.positions.find((p) => p.planet === "Sun")!;
  assert.ok(lonSeparation(sun.raDeg, 90) < 0.02, `Sun RA ${sun.raDeg} deg, expected ~90`);
  assert.ok(Math.abs(sun.decDeg - 23.44) < 0.01, `Sun Dec ${sun.decDeg} deg, expected ~23.44`);
});

test("true node longitude matches Moon position at an exact node crossing", () => {
  // When the Moon's ecliptic latitude is exactly zero, the Moon sits on the
  // osculating node line, so the computed node longitude must equal the
  // Moon's ecliptic longitude (ascending) or its antipode (descending).
  let time = A.MakeTime(new Date("2024-01-01T00:00:00Z"));
  for (let i = 0; i < 4; i++) {
    const event = A.SearchMoonNode(time);
    const moon = A.EclipticGeoMoon(event.time);
    const node = trueNorthNode(event.time);
    const expected = event.kind === A.NodeEventKind.Ascending ? moon.lon : moon.lon + 180;
    assert.ok(
      lonSeparation(node.eclLonDeg, expected) < 0.01,
      `node ${node.eclLonDeg} vs moon-derived ${expected} at ${event.time.toString()}`,
    );
    time = event.time.AddDays(1);
  }
});

test("true node stays within osculation range of the Meeus mean node", () => {
  // The true (osculating) node oscillates around the mean node by < ~1.75 deg.
  const time = A.MakeTime(new Date("1994-11-01T13:47:00Z"));
  const T = time.tt / 36525;
  const meanNode =
    ((125.0445479 - 1934.1362891 * T + 0.0020754 * T * T + (T * T * T) / 467441 - (T * T * T * T) / 60616000) % 360 +
      360) %
    360;
  const node = trueNorthNode(time);
  assert.ok(
    lonSeparation(node.eclLonDeg, meanNode) < 1.75,
    `true node ${node.eclLonDeg} vs mean node ${meanNode}`,
  );
});

// ---------------------------------------------------------------------------
// Angle math
// ---------------------------------------------------------------------------

test("norm180 normalizes to (-180, 180]", () => {
  assert.equal(norm180(190), -170);
  assert.equal(norm180(-190), 170);
  assert.equal(norm180(540), 180);
  assert.equal(norm180(-180), 180);
  assert.equal(norm180(0), 0);
});

test("IC is the antipode of MC", () => {
  const mc = mcLongitude(229.45, 247.37);
  const ic = icLongitude(229.45, 247.37);
  assert.ok(Math.abs(lonSeparation(mc, ic) - 180) < 1e-9);
});

test("ASC/DSC are symmetric about the meridian and circumpolar cases return null", () => {
  const gst = 100;
  const ra = 50;
  const dec = 20;
  const ad = ascDscLongitudes(ra, dec, 40, gst)!;
  assert.ok(ad !== null);
  // asc = RA - H0 - GST and dsc = RA + H0 - GST, with
  // H0 = acos(-tan(dec) * tan(lat)): check both identities directly.
  const h0 = (Math.acos(-Math.tan((dec * Math.PI) / 180) * Math.tan((40 * Math.PI) / 180)) * 180) / Math.PI;
  assert.ok(lonSeparation(ad.asc, ra - h0 - gst) < 1e-9);
  assert.ok(lonSeparation(ad.dsc, ra + h0 - gst) < 1e-9);
  assert.ok(lonSeparation(norm180(ad.dsc - ad.asc), 2 * h0) < 1e-9);
  // dec 20 at lat 75: |tan(20) * tan(75)| = 1.36 > 1 -> circumpolar.
  assert.equal(ascDscLongitudes(ra, 20, 75, gst), null);
  assert.equal(ascDscLongitudes(ra, -20, 75, gst), null);
  // Equator: never circumpolar regardless of declination < 90.
  assert.ok(ascDscLongitudes(ra, 89, 0, gst) !== null);
});

test("category tags", () => {
  for (const p of ["Sun", "Moon", "Venus", "Jupiter"] as const) assert.equal(categoryOf(p), "benefic");
  for (const p of ["Saturn", "Pluto"] as const) assert.equal(categoryOf(p), "challenge");
  assert.equal(categoryOf("NorthNode"), "growth");
  for (const p of ["Mercury", "Mars", "Uranus", "Neptune"] as const) assert.equal(categoryOf(p), "other");
});

// ---------------------------------------------------------------------------
// Timezone conversion
// ---------------------------------------------------------------------------

test("zonedCivilToUtc handles CST and DST correctly", () => {
  // 1994-11-01 07:47 America/Chicago was CST (UTC-6) -> 13:47 UTC.
  assert.equal(
    zonedCivilToUtc(1994, 11, 1, 7, 47, "America/Chicago").toISOString(),
    "1994-11-01T13:47:00.000Z",
  );
  // 1994-07-01 07:47 was CDT (UTC-5) -> 12:47 UTC.
  assert.equal(
    zonedCivilToUtc(1994, 7, 1, 7, 47, "America/Chicago").toISOString(),
    "1994-07-01T12:47:00.000Z",
  );
});

// ---------------------------------------------------------------------------
// Acceptance test: reference chart 1994-11-01 07:47 CST, Madison WI.
// Expected (from an independent astrocartography source):
//   Jupiter ASC ~0.4 deg from Austin TX; Saturn IC ~0.3 deg from Madison WI.
// ---------------------------------------------------------------------------

const BIRTH_UTC = new Date("1994-11-01T13:47:00Z");

test("reference chart: Jupiter ASC passes ~0.4 deg from Austin TX", () => {
  const result = computeAstrocartography(BIRTH_UTC, US_CITIES, { orbDeg: 5 });
  const austin = result.cities.find((c) => c.city === "Austin")!;
  const line = austin.lines.find((l) => l.planet === "Jupiter" && l.angle === "ASC");
  assert.ok(line, "expected a Jupiter ASC line within orb of Austin");
  assert.ok(Math.abs(line!.orb_degrees - 0.4) < 0.15, `orb ${line!.orb_degrees}, expected ~0.4`);
  assert.equal(line!.category, "benefic");
});

test("reference chart: Saturn IC passes ~0.3 deg from Madison WI", () => {
  const result = computeAstrocartography(BIRTH_UTC, US_CITIES, { orbDeg: 5 });
  const madison = result.cities.find((c) => c.city === "Madison")!;
  const line = madison.lines.find((l) => l.planet === "Saturn" && l.angle === "IC");
  assert.ok(line, "expected a Saturn IC line within orb of Madison");
  assert.ok(Math.abs(line!.orb_degrees - 0.3) < 0.15, `orb ${line!.orb_degrees}, expected ~0.3`);
  assert.equal(line!.category, "challenge");
});

test("lines are filtered by orb and sorted ascending", () => {
  const chart = computeChartLines(BIRTH_UTC);
  for (const city of US_CITIES) {
    const lines = linesForCity(chart, city, 5);
    for (let i = 1; i < lines.length; i++) {
      assert.ok(lines[i - 1].orb_degrees <= lines[i].orb_degrees, `${city.city} not sorted`);
    }
    for (const l of lines) assert.ok(l.orb_degrees <= 5, `${city.city} line beyond orb`);
  }
});

test("city list has 60 entries including the test cities", () => {
  assert.equal(US_CITIES.length, 60);
  assert.ok(US_CITIES.some((c) => c.city === "Austin" && c.state === "TX"));
  assert.ok(US_CITIES.some((c) => c.city === "Madison" && c.state === "WI"));
});

test("orb parameter is respected", () => {
  const wide = computeAstrocartography(BIRTH_UTC, US_CITIES, { orbDeg: 10 });
  const narrow = computeAstrocartography(BIRTH_UTC, US_CITIES, { orbDeg: 1 });
  const count = (r: typeof wide) => r.cities.reduce((n, c) => n + c.lines.length, 0);
  assert.ok(count(wide) > count(narrow));
  for (const c of narrow.cities) for (const l of c.lines) assert.ok(l.orb_degrees <= 1);
});
