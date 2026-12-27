import { describe, expect, it } from "vitest";
import { base64Utf8, bookingIcs, bookingRequest, validVisitorEmail } from "@/lib/hub/ics";

describe("booking calendar files", () => {
  it("builds timed and all-day requests, including year boundaries", () => {
    const booking = { date: "2027-12-31", time: "23:30" };
    const timed = bookingIcs({ uid: "u", now: new Date("2027-01-02T03:04:05Z"), booking, summary: "A", description: "B" });
    expect(timed).toContain("DTSTART:20271231T233000\r\nDTEND:20280101T003000\r\n");
    expect(timed).toContain("DTSTAMP:20270102T030405Z\r\n");
    const allDay = bookingIcs({ uid: "u", now: new Date("2027-01-02T03:04:05Z"), booking: { date: "2027-12-31", time: null }, summary: "A", description: "B" });
    expect(allDay).toContain("DTSTART;VALUE=DATE:20271231\r\nDTEND;VALUE=DATE:20280101\r\n");
    expect(timed).toBe("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//weareheadless//hub//EN\r\nCALSCALE:GREGORIAN\r\nBEGIN:VEVENT\r\nUID:u\r\nDTSTAMP:20270102T030405Z\r\nDTSTART:20271231T233000\r\nDTEND:20280101T003000\r\nSUMMARY:A\r\nDESCRIPTION:B\r\nSTATUS:TENTATIVE\r\nTRANSP:OPAQUE\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n");
  });

  it("shows one valid visitor as a non-replying attendee on a methodless calendar", () => {
    const base = { uid: "u", now: new Date("2027-01-02T03:04:05Z"), booking: { date: "2027-01-01", time: "09:30" } as const, summary: "A", description: "B" };
    const calendar = bookingIcs({ ...base, attendee: " ada+booking@example.co.uk " });
    expect(calendar).toContain("ATTENDEE;RSVP=FALSE:mailto:ada+booking@example.co.uk\r\n");
    expect(calendar).toContain("STATUS:TENTATIVE");
    expect(calendar).not.toContain("METHOD:");
    expect(calendar).not.toContain("ORGANIZER");
    expect(calendar).not.toContain("RSVP=TRUE");

    for (const address of [
      undefined,
      null,
      "",
      "bad",
      "ada@example.com\r\nATTENDEE;RSVP=TRUE:mailto:evil@example.com",
      "ada@example.com\nX-Injected: yes",
      "evil@example.com;RSVP=TRUE",
      "evil@example.com:mailto:x@example.com",
      "evil@example.com,other@example.com",
      "evil@example.com?subject=hi",
      "evil@example.com#fragment",
      "<evil@example.com>",
      "evil@example.com\\",
      "ada@b.c",
      `${"a".repeat(65)}@example.com`,
    ]) {
      expect(validVisitorEmail(address)).toBeNull();
      const attacked = bookingIcs({ ...base, attendee: address as string });
      expect(attacked).not.toContain("ATTENDEE");
      expect(attacked.split("\r\n").filter((line) => line.startsWith("ATTENDEE"))).toHaveLength(0);
    }
    expect(validVisitorEmail("ada+booking@example.com")).toBe("ada+booking@example.com");
    expect(validVisitorEmail(" ada.booking_1-test@example.co.uk ")).toBe("ada.booking_1-test@example.co.uk");
  });

  it("validates dates and normalizes times", () => {
    expect(bookingRequest({ date: " 2028-02-29 ", time: "09:30" })).toEqual({ date: "2028-02-29", time: "09:30" });
    for (const date of ["2027-02-29", "2027-13-01", "27-01-05", "1999-01-01", "", "2101-01-01"]) expect(bookingRequest({ date })).toBeNull();
    for (const time of ["24:00", "9:30", "abc", ""]) expect(bookingRequest({ date: "2027-01-01", time })).toEqual({ date: "2027-01-01", time: null });
  });

  it("escapes text and folds UTF-8 without breaking characters", () => {
    const input = { uid: "u", now: new Date("2027-01-02T03:04:05Z"), booking: { date: "2027-01-01", time: null }, summary: "\\;,", description: "a\r\nb\nc\rd" };
    const escaped = bookingIcs(input);
    expect(escaped).toContain("SUMMARY:\\\\\\;\\,");
    expect(escaped).toContain("DESCRIPTION:a\\nb\\nc\\nd");
    const long = bookingIcs({ ...input, summary: "x".repeat(300), description: "é🙂".repeat(150) });
    expect(long.endsWith("\r\n")).toBe(true);
    for (const line of long.split("\r\n").slice(0, -1)) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
      expect(() => new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(line))).not.toThrow();
    }
    expect(long.replace(/\r\n /g, "")).toContain(`SUMMARY:${"x".repeat(300)}\r\n`);
  });

  it("base64 encodes UTF-8", () => {
    const text = "été 🙂";
    expect(new TextDecoder().decode(Uint8Array.from(atob(base64Utf8(text)), (c) => c.charCodeAt(0)))).toBe(text);
  });
});
