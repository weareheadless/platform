/**
 * The sun over the property, from the clock — not from a slider.
 *
 * One fixed place: Tulum, 20.2110 N, 87.4657 W, America/Cancun (UTC-5 all year; Quintana Roo
 * has no daylight saving). The map asks for the position at load and when the page becomes
 * visible again; it never ticks a light, so a still map stays at zero idle renders.
 *
 * The equations are NOAA's solar calculator (Julian day -> fractional year -> declination and
 * equation of time -> hour angle), accurate to a few tenths of a degree at this latitude. A
 * minute of clock is 0.25 deg of hour angle, so the stills' times are the real local times.
 */

const RAD = Math.PI / 180;
export const TULUM = { lat: 20.211, lon: -87.4657, utcOffsetMinutes: -300, timeZone: "America/Cancun" };

const norm360 = (deg) => ((deg % 360) + 360) % 360;

function julianDay(year, month, day, utcHours) {
	let y = year;
	let m = month;
	if (m <= 2) {
		y -= 1;
		m += 12;
	}
	const a = Math.floor(y / 100);
	const b = 2 - a + Math.floor(a / 4);
	return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + b - 1524.5 + utcHours / 24;
}

/**
 * @param {Date} date a UTC instant
 * @param {number} lat degrees north
 * @param {number} lon degrees east (west is negative)
 * @returns {{ azimuth: number, elevation: number, declination: number, equationOfTime: number }}
 *   azimuth clockwise from north, elevation above the horizon, both degrees.
 */
export function solarPosition(date, lat = TULUM.lat, lon = TULUM.lon) {
	const jd = julianDay(
		date.getUTCFullYear(),
		date.getUTCMonth() + 1,
		date.getUTCDate(),
		date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600,
	);
	const t = (jd - 2451545) / 36525;
	const l0 = norm360(280.46646 + t * (36000.76983 + t * 0.0003032));
	const m = 357.52911 + t * (35999.05029 - 0.0001537 * t);
	const e = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
	const c =
		Math.sin(m * RAD) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
		Math.sin(2 * m * RAD) * (0.019993 - 0.000101 * t) +
		Math.sin(3 * m * RAD) * 0.000289;
	const trueLong = l0 + c;
	const omega = 125.04 - 1934.136 * t;
	const lambda = trueLong - 0.00569 - 0.00478 * Math.sin(omega * RAD);
	const eps0 = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
	const epsilon = eps0 + 0.00256 * Math.cos(omega * RAD);
	const declination = Math.asin(Math.sin(epsilon * RAD) * Math.sin(lambda * RAD)) / RAD;
	const y = Math.tan((epsilon * RAD) / 2) ** 2;
	const equationOfTime =
		(4 *
			(y * Math.sin(2 * l0 * RAD) -
				2 * e * Math.sin(m * RAD) +
				4 * e * y * Math.sin(m * RAD) * Math.cos(2 * l0 * RAD) -
				0.5 * y * y * Math.sin(4 * l0 * RAD) -
				1.25 * e * e * Math.sin(2 * m * RAD))) /
		RAD;
	const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
	const trueSolarMinutes = utcMinutes + equationOfTime + 4 * lon;
	const hourAngle = trueSolarMinutes / 4 - 180;
	const cosZenith =
		Math.sin(lat * RAD) * Math.sin(declination * RAD) +
		Math.cos(lat * RAD) * Math.cos(declination * RAD) * Math.cos(hourAngle * RAD);
	const zenith = Math.acos(Math.min(1, Math.max(-1, cosZenith))) / RAD;
	const elevation = 90 - zenith;
	const azimuth = norm360(
		Math.atan2(
			Math.sin(hourAngle * RAD),
			Math.cos(hourAngle * RAD) * Math.sin(lat * RAD) - Math.tan(declination * RAD) * Math.cos(lat * RAD),
		) /
			RAD +
			180,
	);
	return { azimuth, elevation, declination, equationOfTime };
}

/** A local wall-clock moment in Tulum as a UTC Date. Month is 1-12. */
export function tulumClockToUtc(year, month, day, hours, minutes = 0) {
	return new Date(Date.UTC(year, month - 1, day, hours, minutes) - TULUM.utcOffsetMinutes * 60000);
}

/** `HH:MM` (or `H:MM`) to minutes, or null. */
export function parseClock(text) {
	const m = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? "").trim());
	if (!m) return null;
	const hours = Number(m[1]);
	const minutes = Number(m[2]);
	if (hours > 23 || minutes > 59) return null;
	return { hours, minutes };
}

/** Today's date and time in Tulum, from the browser's own zone database. */
export function tulumNow(now = new Date()) {
	try {
		const parts = new Intl.DateTimeFormat("en-CA", {
			timeZone: TULUM.timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		}).formatToParts(now);
		const get = (type) => Number(parts.find((p) => p.type === type)?.value);
		return { year: get("year"), month: get("month"), day: get("day"), hours: get("hour"), minutes: get("minute") };
	} catch {
		const local = new Date(now.getTime() + TULUM.utcOffsetMinutes * 60000);
		return {
			year: local.getUTCFullYear(),
			month: local.getUTCMonth() + 1,
			day: local.getUTCDate(),
			hours: local.getUTCHours(),
			minutes: local.getUTCMinutes(),
		};
	}
}

/**
 * The moment the map should show: an explicit `?t=HH:MM&date=YYYY-MM-DD` from a still, or the
 * real clock in Tulum. Returns the same shape plus the UTC instant and a label.
 */
export function resolveMoment(search = "", now = new Date()) {
	const params = new URLSearchParams(search);
	const clock = parseClock(params.get("t"));
	const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(params.get("date") ?? "");
	const current = tulumNow(now);
	let year = current.year;
	let month = current.month;
	let day = current.day;
	if (dateMatch) {
		year = Number(dateMatch[1]);
		month = Number(dateMatch[2]);
		day = Number(dateMatch[3]);
	}
	const hours = clock ? clock.hours : current.hours;
	const minutes = clock ? clock.minutes : current.minutes;
	const utc = tulumClockToUtc(year, month, day, hours, minutes);
	const sun = solarPosition(utc);
	const label = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
	return { year, month, day, hours, minutes, utc, sun, label, forced: Boolean(clock || dateMatch) };
}

/**
 * The moon, low precision (Meeus ch. 47, the six largest periodic terms). Good to ~0.3 deg,
 * which is far finer than a light direction on this map needs. The illuminated fraction comes
 * from the angular distance between the moon and the sun's ecliptic longitude: at new moon the
 * two are together (fraction 0), at full they are opposite (fraction 1).
 */
export function moonPosition(date, lat = TULUM.lat, lon = TULUM.lon) {
	const jd = julianDay(
		date.getUTCFullYear(),
		date.getUTCMonth() + 1,
		date.getUTCDate(),
		date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600,
	);
	const t = (jd - 2451545) / 36525;
	const Lm = norm360(218.316 + 481267.881 * t);
	const Mm = norm360(134.963 + 477198.867 * t);
	const F = norm360(93.272 + 483202.017 * t);
	const D = norm360(297.85 + 445267.111 * t - 0.001881 * t * t);
	const Ms = norm360(357.529 + 35999.05 * t);
	// Ecliptic longitude, degrees. The largest terms only; the error is well under a degree.
	const lambda =
		Lm +
		6.289 * Math.sin(Mm * RAD) +
		1.274 * Math.sin((2 * D - Mm) * RAD) +
		0.658 * Math.sin(2 * D * RAD) +
		0.214 * Math.sin(2 * Mm * RAD) -
		0.186 * Math.sin(Ms * RAD) -
		0.114 * Math.sin(2 * F * RAD);
	const beta =
		5.128 * Math.sin(F * RAD) +
		0.281 * Math.sin((Mm + F) * RAD) -
		0.278 * Math.sin((F - Mm) * RAD) -
		0.173 * Math.sin((2 * D - F) * RAD);
	const eps = (23.439291 - 0.0130042 * t) * RAD;
	// Ecliptic -> equatorial.
	const lr = lambda * RAD;
	const ra = Math.atan2(Math.sin(lr) * Math.cos(eps) - Math.tan(beta * RAD) * Math.sin(eps), Math.cos(lr));
	const dec = Math.asin(Math.sin(beta * RAD) * Math.cos(eps) + Math.cos(beta * RAD) * Math.sin(eps) * Math.sin(lr));
	const raDeg = norm360(ra / RAD);
	const decDeg = dec / RAD;
	// Greenwich mean sidereal time, then local.
	const gmst = norm360(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * t * t);
	const lst = gmst + lon;
	const hourAngle = norm360(lst - raDeg);
	const cosZenith =
		Math.sin(lat * RAD) * Math.sin(decDeg * RAD) +
		Math.cos(lat * RAD) * Math.cos(decDeg * RAD) * Math.cos(hourAngle * RAD);
	const elevation = 90 - Math.acos(Math.min(1, Math.max(-1, cosZenith))) / RAD;
	const azimuth = norm360(
		Math.atan2(
			Math.sin(hourAngle * RAD),
			Math.cos(hourAngle * RAD) * Math.sin(lat * RAD) - Math.tan(decDeg * RAD) * Math.cos(lat * RAD),
		) /
			RAD +
			180,
	);
	// Illuminated fraction: the sun's ecliptic longitude minus the moon's.
	const sunLon = solarPosition(date, lat, lon);
	const sunEcliptic = norm360(280.46646 + (jd - 2451545) * 0.98564736);
	// Phase angle: 180 deg at new moon (elongation 0), 0 at full. Hence the minus sign.
	const phaseAngle = Math.acos(
		Math.min(1, Math.max(-1, -Math.cos((lambda - sunEcliptic) * RAD) * Math.cos(beta * RAD))),
	);
	const fraction = (1 + Math.cos(phaseAngle)) / 2;
	return { azimuth, elevation, declination: decDeg, fraction, phaseAngle: phaseAngle / RAD, sunEcliptic: sunEcliptic };
}

/**
 * The one celestial light the map follows. The sun owns the day; below the horizon the moon
 * becomes the source, scaled by its illuminated fraction. A near-new or below-horizon moon
 * falls back to a dim overhead ambient from above so the town is never pitch black.
 */
export function celestialLight(date, lat = TULUM.lat, lon = TULUM.lon) {
	const sun = solarPosition(date, lat, lon);
	const moon = moonPosition(date, lat, lon);
	const sunUp = sun.elevation > -0.5;
	const moonUp = moon.elevation > 1;
	const moonUsable = moonUp && moon.fraction > 0.06;
	const source = sunUp ? "sun" : moonUsable ? "moon" : "ambient";
	const intensityScale = source === "sun" ? 1 : source === "moon" ? 0.10 + 0.30 * moon.fraction : 0.14;
	const azimuth = source === "sun" ? sun.azimuth : source === "moon" ? moon.azimuth : 0;
	const elevation = source === "sun" ? sun.elevation : source === "moon" ? moon.elevation : 72;
	return { sun, moon, source, azimuth, elevation, intensityScale, sunUp, moonUp };
}
