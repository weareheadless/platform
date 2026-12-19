import type { PageContentBlock } from "../../../../../emdash-env";

/** The shop page copy as code (SITE-STANDARD rule 1). */
export const SHOP_PAGE = {
	title: "Shop",
	content: [
		{
				_type: "volt_shop",
				_version: 1,
				_key: "volt-shop",
				number: "01",
				eyebrow: "Drop 07 · Shop",
				headline: "The lineup",
				text: "Every pair in the current run. Filter by drop, new or last pairs."
		},
		{
				_type: "volt_perks",
				_version: 1,
				_key: "volt-perks",
				items: [
						{
								title: "Free shipping",
								text: "On every order over $100."
						},
						{
								title: "30-day returns",
								text: "Unworn and boxed, free."
						},
						{
								title: "Secure checkout",
								text: "Pay safely through Stripe."
						}
				]
		},
		{
				_type: "volt_questions",
				_version: 1,
				_key: "volt-questions",
				number: "02",
				eyebrow: "Help",
				headline: "Sizing, stock, swaps",
				text: "The things people ask before ordering."
		},
		{
				_type: "volt_contact",
				_version: 1,
				_key: "volt-contact",
				number: "03",
				eyebrow: "Need a hand?",
				headline: "Ask us anything",
				text: "Sizing, stock or a pair you cannot find: write and we answer within a day.",
				email: "",
				cta_label: "Write to us",
				cta_url: "/#contact",
				form_enabled: true,
				form_heading: "Ask us anything",
				form_button_label: "Send",
				form_success: "Thank you. We will reply within a day.",
				anchor_id: "contact"
		}
] as unknown as PageContentBlock[],
};
