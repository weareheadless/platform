import type { PageContentBlock } from "../../../emdash-env";

export const PRICING_PAGE = {
	title: "Pricing",
	description: "Start with one building for free. Every plan includes onboarding, live metering and support from energy engineers.",
	content: [
		{
			_type: "marketing_hero",
			_version: 1,
			_key: "pricing-hero",
			headline: "Pricing that pays for itself.",
			subheadline:
				"Start with one building for free. Every plan includes onboarding, live metering and support from energy engineers.",
			centered: true,
		},
		{
			_type: "marketing_pricing",
			_version: 1,
			_key: "pricing-plans",
			plans: [
				{
					name: "Pilot",
					price: "Free",
					period: "for 30 days",
					description: "Prove the savings on one building before you commit.",
					features: "1 building\nLive metering and fault detection\nSavings report at day 30\nEmail support",
					cta_label: "Start a pilot",
					cta_url: "/contact",
				},
				{
					name: "Portfolio",
					price: "$149",
					period: "/building/month",
					description: "For owners and operators running 5 to 500 buildings.",
					features:
						"Unlimited buildings and users\nAutomated BMS control\nCSRD, GRESB and ENERGY STAR reporting\nPortfolio benchmarking\nA dedicated energy engineer",
					cta_label: "Book a demo",
					cta_url: "/contact",
					highlighted: true,
					badge: "Most popular",
				},
				{
					name: "Enterprise",
					price: "Custom",
					description: "For global portfolios with custom integration and security needs.",
					features:
						"Everything in Portfolio\nSSO, SCIM and audit logs\nEU or US data residency\nCustom integrations and API access\n99.9% uptime SLA",
					cta_label: "Talk to sales",
					cta_url: "/contact",
				},
			],
		},
		{
			_type: "marketing_faq",
			_version: 1,
			_key: "pricing-faq",
			headline: "Pricing questions.",
			subheadline: "Still deciding? Talk to an energy engineer before you start a pilot.",
			items: [
				{
					question: "What counts as a building?",
					answer:
						"Any site with its own utility meter or building management system, from a 40-storey office tower to a single retail unit.",
				},
				{
					question: "Are there setup fees?",
					answer:
						"No. Every plan, including the pilot, covers onboarding, connecting your meters and building systems, and training for your team.",
				},
				{
					question: "Is there a discount for annual billing?",
					answer: "Yes. Annual billing takes 15% off the Portfolio price and is invoiced on NET 30 terms.",
				},
			],
		},
		{
			_type: "marketing_cta",
			_version: 1,
			_key: "pricing-cta",
			headline: "Start with one building.",
			body: "Connect a site in an afternoon and see your first savings report in 30 days.",
			primary_cta_label: "Start a pilot",
			primary_cta_url: "/contact",
		},
	] as PageContentBlock[],
};
