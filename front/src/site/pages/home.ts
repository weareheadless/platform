import type { PageContentBlock } from "../../../emdash-env";

/** The home page copy as code (SITE-STANDARD rule 1). */
export const HOME_PAGE = {
	title: "Home",
	description: "Halden connects to the meters and systems you already have, finds the waste, and fixes it automatically.",
	content: [
		{
			_type: "marketing_hero",
			_version: 1,
			_key: "hero",
			eyebrow: "New: automated CSRD and GRESB reporting",
			eyebrow_url: "/#planning",
			headline: "Every building, running at its best.",
			subheadline:
				"Halden connects to the meters and systems you already have, finds the waste, and fixes it automatically, across one building or ten thousand.",
			primary_cta_label: "Book a demo",
			primary_cta_url: "/contact",
			secondary_cta_label: "See how it works",
			secondary_cta_url: "/#platform",
		},
		{
			_type: "marketing_logos",
			_version: 1,
			_key: "logos",
			headline: "Trusted by property, hospitality and campus teams",
			logos: [
				{ name: "Oakline" },
				{ name: "Arden Hotels" },
				{ name: "Calder" },
				{ name: "Westmere" },
				{ name: "Kestrel" },
				{ name: "Northfield" },
			],
		},
		{
			_type: "marketing_features",
			_version: 1,
			_key: "platform",
			anchor_id: "platform",
			eyebrow: "Platform",
			headline: "One platform for every building.",
			subheadline: "Meters, controls and reports, finally in one place.",
			features: [
				{
					icon: "gauge",
					title: "Every meter, one view",
					description: "Electricity, gas, water and heat from every site, normalised and live.",
				},
				{
					icon: "zap",
					title: "Fixes that run themselves",
					description: "When a building drifts, Halden adjusts schedules and setpoints, then shows what it saved.",
				},
				{
					icon: "file",
					title: "Reports in minutes",
					description: "CSRD, GRESB and ENERGY STAR submissions from the same data, ready for your auditor.",
				},
				{
					icon: "chart",
					title: "Benchmarks that mean something",
					description: "Compare buildings by type, climate and occupancy, not just floor area.",
				},
				{
					icon: "plug",
					title: "Works with what you have",
					description: "Connects to your existing BMS, meters and utility accounts. No rip and replace.",
				},
				{
					icon: "trend",
					title: "Budgets you can trust",
					description: "Forecast spend and carbon a year ahead, with weather and tariffs built in.",
				},
			],
		},
		{
			_type: "marketing_split",
			_version: 1,
			_key: "monitoring",
			anchor_id: "monitoring",
			eyebrow: "Monitoring",
			headline: "See every kilowatt, room by room.",
			body: "Halden reads your meters every fifteen minutes and learns how each building should behave. When a chiller runs overnight or a floor heats an empty office, you know before the bill does.",
			points:
				"Live data from 400+ meter and BMS integrations\nAlerts ranked by cost, not by noise\nEvery fix logged with the saving it made",
			cta_label: "Book a walkthrough",
			cta_url: "/contact",
		},
		{
			_type: "marketing_stats",
			_version: 1,
			_key: "results",
			headline: "What customers see in their first year.",
			subheadline: "Measured across 4,800 connected buildings.",
			stats: [
				{ value: "23%", label: "Lower energy spend, on average" },
				{ value: "4,800", label: "Buildings connected across 14 countries" },
				{ value: "9 mo", label: "Average payback period" },
				{ value: "99.98%", label: "Data uptime over the last 12 months" },
			],
		},
		{
			_type: "marketing_cta",
			_version: 1,
			_key: "cta",
			headline: "See what your buildings could save.",
			body: "Book a 30-minute walkthrough with a building engineer. Bring a utility bill and we will bring the numbers.",
			primary_cta_label: "Book a demo",
			primary_cta_url: "/contact",
		},
	] as PageContentBlock[],
};
