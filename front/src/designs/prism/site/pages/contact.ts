import type { PageContentBlock } from "../../../../../emdash-env";

/** The contact page copy as code (SITE-STANDARD rule 1). */
export const CONTACT_PAGE = {
	title: "Contact",
	content: [
		{
				_type: "prism_page_hero",
				_version: 1,
				_key: "prism-hero",
				eyebrow: "Contact",
				headline: "Let's build something precise",
				text: "Tell us about the project, the timing and the budget you have in mind. We reply within two working days."
		},
		{
				_type: "prism_contact",
				_version: 1,
				_key: "prism-contact",
				eyebrow: "Book a call",
				headline: "Twenty minutes, no slides",
				text: "Pick a time that suits you, or write to us if you prefer. Either way you talk to the people who will do the work.",
				cta_label: "Book a call",
				cta_url: "",
				email: "",
				address: "",
				hours: "",
				form_enabled: true,
				form_heading: "Tell us about your project",
				form_button_label: "Send",
				form_success: "Thank you. We will reply within two working days.",
				anchor_id: "contact"
		},
		{
				_type: "prism_questions",
				_version: 1,
				_key: "prism-questions",
				eyebrow: "Before you write",
				headline: "Questions, answered",
				anchor_id: "questions"
		}
] as unknown as PageContentBlock[],
};
