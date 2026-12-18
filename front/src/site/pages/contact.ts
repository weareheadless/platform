import type { PageContentBlock } from "../../../emdash-env";

export const CONTACT_PAGE = {
	title: "Contact",
	description: "Questions, a demo, or a building you want us to look at? Email the team that can help and include any useful context.",
	content: [
		{
			_type: "marketing_hero",
			_version: 1,
			_key: "contact-hero",
			headline: "Talk to the Halden team",
			subheadline:
				"Questions, a demo, or a building you want us to look at? Email the team that can help and include any useful context. We reply within one working day.",
			centered: true,
		},
		{
			_type: "marketing_contact",
			_version: 1,
			_key: "contact-options",
			options: [
				{
					icon: "email",
					title: "General questions",
					description: "Ask about Halden, partnerships, press, or a building you’d like us to look at.",
					link_label: "hello@halden.example",
					link_url: "mailto:hello@halden.example",
				},
				{
					icon: "support",
					title: "Customer support",
					description: "Get help with your account, a meter integration, or a building that’s already connected.",
					link_label: "support@halden.example",
					link_url: "mailto:support@halden.example",
				},
				{
					icon: "sales",
					title: "Sales",
					description: "Talk through pricing, a pilot, procurement or a security review for your portfolio.",
					link_label: "sales@halden.example",
					link_url: "mailto:sales@halden.example",
				},
			],
		},
	] as PageContentBlock[],
};
