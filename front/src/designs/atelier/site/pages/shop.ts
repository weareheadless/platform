import type { PageContentBlock } from "../../../../../emdash-env";

/** The shop page copy as code (SITE-STANDARD rule 1). */
export const SHOP_PAGE = {
	title: "Shop",
	content: [
		{
				_type: "atelier_shop",
				_version: 1,
				_key: "atelier-shop",
				eyebrow: "Shop",
				headline: "The collection",
				text: "Thrown, glazed and fired by hand, in small batches."
		},
		{
				_type: "atelier_promises",
				_version: 1,
				_key: "atelier-promises",
				items: [
						{
								title: "Wrapped by hand",
								text: "Packed in recycled paper and wool."
						},
						{
								title: "Free returns",
								text: "Change your mind within 30 days."
						},
						{
								title: "Secure checkout",
								text: "Pay safely by card through Stripe."
						}
				]
		},
		{
				_type: "atelier_contact",
				_version: 1,
				_key: "atelier-contact",
				eyebrow: "Questions about a piece?",
				headline: "We are happy to help",
				email: "",
				cta_label: "Write to us",
				cta_url: "",
				form_enabled: true,
				form_heading: "Send a message",
				form_button_label: "Send",
				form_success: "Thank you. We will reply within a day.",
				anchor_id: "contact"
		}
] as unknown as PageContentBlock[],
};
