// Timed slot plans are always entered and shown in IST, whatever the device timezone is

export const formatIST = (iso) =>
  iso
    ? new Date(iso).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      })
    : '—'

/** ISO string -> value for <input type="datetime-local"> in IST */
export const toISTInput = (iso) =>
  iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }).slice(0, 16).replace(' ', 'T') : ''

/** datetime-local value (IST) -> ISO string */
export const fromISTInput = (value) => new Date(`${value}:00+05:30`).toISOString()
