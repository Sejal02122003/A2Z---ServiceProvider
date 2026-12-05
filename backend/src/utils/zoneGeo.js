// Geographic zone resolution. A zone with a center + radius is matched ONLY by coordinates.
// Zones without that boundary still fall back to matching the city / zone name in the address text.

function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function isValidCoords(lat, lng) {
  return (
    Number.isFinite(lat) && Number.isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  )
}

export function hasGeofence(zone) {
  return Number.isFinite(zone?.center?.lat) && Number.isFinite(zone?.center?.lng) && zone?.radiusKm > 0
}

/** Nearest geofenced zone containing the point, or null. */
export function findZoneByCoords(zones, lat, lng) {
  if (!isValidCoords(lat, lng)) return null
  let best = null
  let bestKm = Infinity
  for (const zone of zones) {
    if (!hasGeofence(zone)) continue
    const km = haversineKm(lat, lng, zone.center.lat, zone.center.lng)
    if (km <= zone.radiusKm && km < bestKm) {
      best = zone
      bestKm = km
    }
  }
  return best
}

export function resolveBookingZone(zones, { lat, lng, locationText }) {
  const byCoords = findZoneByCoords(zones, lat, lng)
  if (byCoords) return byCoords
  const text = String(locationText || '').toLowerCase()
  return (
    zones.find(
      (z) =>
        !hasGeofence(z) &&
        ((z.city && text.includes(z.city.toLowerCase())) || (z.name && text.includes(z.name.toLowerCase())))
    ) || null
  )
}
