# Astrocartography API contract — `astro-lines` Edge Function

## Endpoint

```
POST {SUPABASE_URL}/functions/v1/astro-lines
Authorization: Bearer <user access token (JWT)>
apikey: <anon key>
Content-Type: application/json
```

Auth is required. The function runs with the **anon key + the caller's JWT**
(all DB access goes through RLS as the user; no service-role key), and it
verifies the `astrocartography` entitlement server-side before computing.
A client-side feature flag is never trusted.

## Request body

```jsonc
{
  "birth": {
    // Option A (preferred): resolved UTC instant
    "utc": "1994-11-01T13:47:00Z",

    // Option B: civil date/time + zone (function resolves DST via tzdb)
    "date": "1994-11-01",          // YYYY-MM-DD
    "time": "07:47",               // 24h HH:MM
    "timezone": "America/Chicago", // IANA name
    // ...or an explicit offset instead of timezone:
    "utc_offset_minutes": -360,

    // Birthplace (always required)
    "lat": 43.0731,
    "lon": -89.4012                // east positive
  },
  "chart_id": "6b2f…",             // optional: link to a human_design_charts row
  "orb_degrees": 5                 // optional; default 5, clamped to [0.5, 10]
}
```

Precedence within `birth`: `utc` → `timezone` → `utc_offset_minutes`.

## Response `200`

```jsonc
{
  "id": "a1b2…",                    // astro_lines row id
  "created_at": "2026-07-02T18:30:00.000Z",
  "orb_degrees": 5,
  "birth_utc": "1994-11-01T13:47:00.000Z",
  "gst_deg": 247.37,                // Greenwich apparent sidereal time, degrees
  "positions": [                    // apparent geocentric RA/Dec, equator of date
    { "planet": "Jupiter", "raDeg": 229.4518, "decDeg": -17.4018 },
    // … Sun, Moon, Mercury, Venus, Mars, Jupiter, Saturn, Uranus,
    //   Neptune, Pluto, NorthNode (true node)
  ],
  "cities": [
    {
      "city": "Austin", "state": "TX", "lat": 30.2672, "lon": -97.7431,
      "lines": [                    // only lines within orb, sorted by orb asc
        { "planet": "Jupiter", "angle": "ASC", "orb_degrees": 0.364, "category": "benefic" }
      ]
    },
    { "city": "Madison", "state": "WI", "lat": 43.0731, "lon": -89.4012,
      "lines": [
        { "planet": "Saturn", "angle": "IC", "orb_degrees": 0.28, "category": "challenge" }
      ]
    }
    // … 60 US cities total; a city with no line within orb has "lines": []
  ]
}
```

Field vocabulary:

- `angle`: `"MC" | "IC" | "ASC" | "DSC"`
- `category`: `"benefic"` (Sun, Moon, Venus, Jupiter) · `"challenge"` (Saturn,
  Pluto) · `"growth"` (NorthNode) · `"other"` (Mercury, Mars, Uranus, Neptune)
- `orb_degrees`: longitude separation between the city and the line, rounded
  to 3 decimals. ASC/DSC line longitudes are evaluated at the city's latitude.
- Circumpolar cases (body never rises/sets at a city's latitude) simply have
  no ASC/DSC entries for that body — this matters for Anchorage, AK.

## Errors

| Status | Meaning |
| --- | --- |
| `400` | Invalid body: missing/invalid birth data, lat/lon out of range, unknown timezone |
| `401` | Missing/invalid JWT |
| `403` | No active `astrocartography` entitlement |
| `405` | Non-POST method |
| `500` | Entitlement lookup or insert failure (details in `error`) |

Error bodies are `{ "error": "<message>" }`.

## Reading stored results

Results are persisted to `public.astro_lines` (one row per computation; not
unique per user). Latest ready result for the signed-in user:

```sql
select id, results, orb_degrees, created_at
from astro_lines
where user_id = auth.uid() and status = 'ready'
order by created_at desc
limit 1;
```

RLS: owners can `select`/`insert`/`delete` their own rows; no `update` policy
(results are immutable — recompute inserts a new row); `anon` has no access.
