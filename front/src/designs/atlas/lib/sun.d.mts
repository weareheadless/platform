export interface TulumMoment {
	year: number;
	month: number;
	day: number;
	hours: number;
	minutes: number;
	utc: Date;
	sun: { azimuth: number; elevation: number; declination: number; equationOfTime: number };
	label: string;
	forced: boolean;
}

export declare const TULUM: { lat: number; lon: number; utcOffsetMinutes: number; timeZone: string };

export declare function solarPosition(
	date: Date,
	lat?: number,
	lon?: number,
): { azimuth: number; elevation: number; declination: number; equationOfTime: number };

export declare function tulumClockToUtc(year: number, month: number, day: number, hours: number, minutes?: number): Date;

export declare function parseClock(text: string | null | undefined): { hours: number; minutes: number } | null;

export declare function tulumNow(now?: Date): { year: number; month: number; day: number; hours: number; minutes: number };

export declare function resolveMoment(search?: string, now?: Date): TulumMoment;
