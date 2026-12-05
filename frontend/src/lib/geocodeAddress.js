/**
 * Returns coordinates that belong to the given address, or null when they cannot be determined.
 * Already-known coordinates are kept; typing an address clears them, so they are looked up again here.
 */
export async function ensureCoords(address, lat, lng) {
  if (lat && lng) return { lat, lng }
  const text = String(address || '').trim()
  if (!text || !window.google?.maps?.Geocoder) return null
  try {
    const { results } = await new window.google.maps.Geocoder().geocode({
      address: text,
      componentRestrictions: { country: 'IN' },
    })
    const location = results?.[0]?.geometry?.location
    return location ? { lat: location.lat(), lng: location.lng() } : null
  } catch {
    return null
  }
}

export const LOCATION_NOT_FOUND_MESSAGE =
  'We could not locate this address on the map. Pick a suggestion, a saved address or your current location.'
