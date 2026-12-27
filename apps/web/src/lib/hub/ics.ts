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

/**
 * The one visitor address that may be shown as an attendee or used as `Reply-To`.
 *
 * A calendar property line is `ATTENDEE;RSVP=FALSE:mailto:<address>`, so the address must not
 * contain a line break, a property or parameter separator, or a URI separator. This accepts
 * ordinary addresses, including plus-addressing, and returns null for anything else rather than
 * trying to repair it.
 */
export function validVisitorEmail(value: string | null | undefined): string | null {
  const email = (value ?? "").trim();
  if (!email || email.length > 254) return null;
  // Printable ASCII only: no control characters, no CR/LF and no whitespace.
  if (/[^\x21-\x7e]/.test(email)) return null;
  // A colon, semicolon, comma, angle bracket or quote could add a parameter, header or line.
  if (/[;:,<>"'\\()[\]]/.test(email)) return null;
  const at = email.lastIndexOf("@");
  if (at < 1 || at > email.length - 4) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64) return null;
  // Letters, digits, dot, underscore, hyphen and plus only: safe in a mailto URI and a property value.
  if (!/^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*$/.test(local)) return null;
  const labels = domain.split(".");
  if (labels.length < 2) return null;
  if (labels[labels.length - 1]!.length < 2) return null;
  if (!labels.every((label) => label.length <= 63 && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label))) return null;
  return email;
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

export function bookingIcs(input: { uid: string; now: Date; booking: BookingRequest; summary: string; description: string; attendee?: string | null }): string {
  const { uid, now, booking } = input;
  const attendee = validVisitorEmail(input.attendee);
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
    // Methodless RFC 5545: there is no METHOD, so this is a calendar object the owner imports
    // locally. RFC 5546 PUBLISH forbids ATTENDEE, and REQUEST would ask the visitor to RSVP.
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//weareheadless//hub//EN", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", `UID:${escapeText(uid)}`, `DTSTAMP:${stampTime}`, ...dateLines,
    `SUMMARY:${escapeText(input.summary)}`, `DESCRIPTION:${escapeText(input.description)}`, "STATUS:TENTATIVE", "TRANSP:OPAQUE",
    ...(attendee ? [`ATTENDEE;RSVP=FALSE:mailto:${attendee}`] : []),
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
