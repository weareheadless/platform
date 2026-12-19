import type { PageContentBlock } from "../../../../../emdash-env";

/** The contact page copy as code (SITE-STANDARD rule 1). */
export const CONTACT_PAGE = {
	title: "Contact",
	content: [
		{
				_type: "meridian_page_hero",
				_version: 1,
				_key: "meridian-hero",
				eyebrow: "Contact",
				headline: "Book a visit or ask a question",
				text: "Call, write or come by the clinic. If you are not sure which appointment you need, ask: we will tell you honestly.",
				image: {
						id: "01MA5Y10FBYZKBZGNM9JFE4GG1",
						src: "/_emdash/api/media/file/01MA5Y109AAGA6DQAJ50X7NV66.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "Warm hallway with framed prints and a lamp",
						dominantColor: "#a67359",
						filename: "unsplash-mISkLiMzypI.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y109AAGA6DQAJ50X7NV66.jpg",
								photographer: "Enio Pereira da Silva",
								photographerUrl: "https://unsplash.com/@eniooficial_2026",
								photoUrl: "https://unsplash.com/photos/hallway-with-paneled-walls-and-art-mISkLiMzypI"
						}
				}
		},
		{
				_type: "meridian_booking",
				_version: 1,
				_key: "meridian-booking",
				eyebrow: "Appointments",
				headline: "Choose a time that suits you",
				text: "First assessments last sixty minutes; follow-up visits thirty to forty-five.",
				cta_label: "Book an appointment",
				cta_url: "",
				phone: "",
				email: "",
				address: "",
				hours: "",
				note: "Step-free entrance and a lift to the second floor.",
				form_enabled: true,
				form_heading: "Request an appointment",
				form_button_label: "Request",
				form_success: "Thank you. We will confirm your appointment by email.",
				anchor_id: "book"
		},
		{
				_type: "meridian_questions",
				_version: 1,
				_key: "meridian-questions",
				eyebrow: "Good to know",
				headline: "Before your first visit",
				text: "Something else on your mind? Call or write: we answer the same day.",
				anchor_id: "questions"
		}
] as unknown as PageContentBlock[],
};
