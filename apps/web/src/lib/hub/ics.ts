export type BookingRequest = { date: string; time: string | null };

export function bookingRequest(fields: Record<string, string>): BookingRequest | null {
  const date = (fields.preferred_date ?? fields.date)?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  if (year < 2000 || year > 2100) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const rawTime = (fields.preferred_time ?? fields.time)?.trim() ?? "";
  return { date, time: /^([01]\d|2[0-3]):[0-5]\d$/.test(rawTime) ? rawTime : null };
}

function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n|\n|\r/g, "\\n").replace(/[\u0000-\u001f\u007f]/g, "");
}

function fold(line: string): string {
  const physical: string[] = [];
  let current = "";
  let bytes = 0;
  for (const char of line) {
    const size = new TextEncoder().encode(char).length;
    if (bytes + size > 75) {
      physical.push(current);
      current = " ";
      bytes = 1;
    }
    current += char;
    bytes += size;
  }
  physical.push(current);
  return physical.join("\r\n");
}

export function bookingIcs(input: { uid: string; now: Date; booking: BookingRequest; summary: string; description: string }): string {
  const { uid, now, booking } = input;
  const [year, month, day] = booking.date.split("-").map(Number) as [number, number, number];
  const stamp = (date: Date) => `${date.getUTCFullYear().toString().padStart(4, "0")}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;
  const stampTime = `${stamp(now)}T${String(now.getUTCHours()).padStart(2, "0")}${String(now.getUTCMinutes()).padStart(2, "0")}${String(now.getUTCSeconds()).padStart(2, "0")}Z`;
  let dateLines: string[];
  if (booking.time) {
    const [hour, minute] = booking.time.split(":").map(Number) as [number, number];
    const start = new Date(Date.UTC(year, month - 1, day, hour, minute));
    const end = new Date(start.getTime() + 60 * 60_000);
    const timed = (date: Date) => `${stamp(date)}T${String(date.getUTCHours()).padStart(2, "0")}${String(date.getUTCMinutes()).padStart(2, "0")}00`;
    dateLines = [`DTSTART:${timed(start)}`, `DTEND:${timed(end)}`];
  } else {
    const start = new Date(Date.UTC(year, month - 1, day));
    dateLines = [`DTSTART;VALUE=DATE:${stamp(start)}`, `DTEND;VALUE=DATE:${stamp(new Date(start.getTime() + 86400000))}`];
  }
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//weareheadless//hub//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT", `UID:${escapeText(uid)}`, `DTSTAMP:${stampTime}`, ...dateLines,
    `SUMMARY:${escapeText(input.summary)}`, `DESCRIPTION:${escapeText(input.description)}`, "STATUS:TENTATIVE", "TRANSP:OPAQUE",
    "END:VEVENT", "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

export function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}
