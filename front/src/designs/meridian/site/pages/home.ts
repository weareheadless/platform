import type { PageContentBlock } from "../../../../../emdash-env";

/** The home page copy as code (SITE-STANDARD rule 1). */
export const HOME_PAGE = {
	title: "Home",
	content: [
		{
				_type: "meridian_hero",
				_version: 1,
				_key: "meridian-hero",
				eyebrow: "Physiotherapy & rehabilitation",
				headline: "Move well again, with a clear plan",
				text: "Assessment, hands-on treatment and guided exercise for pain, injury and recovery after surgery.",
				cta_label: "Book an appointment",
				cta_url: "#book",
				phone: "",
				note: "Same-week appointments, early mornings and Saturdays.",
				image: {
						id: "01MA5Y0TZYMVAJB25RHMDTWS0N",
						src: "/_emdash/api/media/file/01MA5Y0TSM8H8MZBZQ14X6BBQ2.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "Sunlit stone staircase in a quiet white building",
						dominantColor: "#d9d9d9",
						filename: "unsplash-0B7ijYKaKcE.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y0TSM8H8MZBZQ14X6BBQ2.jpg",
								photographer: "Alesia Kazantceva",
								photographerUrl: "https://unsplash.com/@alesiaskaz",
								photoUrl: "https://unsplash.com/photos/minimalist-concrete-staircase-with-vase-0B7ijYKaKcE"
						}
				}
		},
		{
				_type: "meridian_facts",
				_version: 1,
				_key: "meridian-facts",
				eyebrow: "The practice",
				statement: "A calm, unhurried clinic where every visit starts by listening and ends with a plan you understand.",
				items: [
						{
								value: "60",
								unit: "min",
								label: "for a first assessment"
						},
						{
								value: "15",
								unit: "years",
								label: "in practice"
						},
						{
								value: "6",
								unit: "days",
								label: "open every week"
						},
						{
								value: "3",
								unit: "rooms",
								label: "and a Pilates studio"
						}
				]
		},
		{
				_type: "meridian_services",
				_version: 1,
				_key: "meridian-services",
				eyebrow: "Services",
				headline: "Treatment built around how you move",
				text: "Every plan begins with an assessment. From there, hands-on care and exercise in the proportion your body needs.",
				limit: 6,
				cta_label: "Book this",
				cta_url: "#book",
				anchor_id: "services"
		},
		{
				_type: "meridian_approach",
				_version: 1,
				_key: "meridian-approach",
				eyebrow: "Your first visit",
				headline: "What happens when you come in",
				text: "Sixty minutes, one physiotherapist, and no rush.",
				image: {
						id: "01MA5Y0Y21G1T49YN5XSD2CRC0",
						src: "/_emdash/api/media/file/01MA5Y0XVVERRXGQ0HTRP39ESQ.jpg",
						provider: "unsplash",
						width: 2000,
						height: 1333,
						alt: "Bright rehabilitation studio with Pilates reformers and plants",
						dominantColor: "#d9d9d9",
						filename: "unsplash-a1IhqqW8JQE.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y0XVVERRXGQ0HTRP39ESQ.jpg",
								photographer: "Ahmet Kurt",
								photographerUrl: "https://unsplash.com/@ahmetkurt",
								photoUrl: "https://unsplash.com/photos/a-gym-with-a-row-of-machines-and-mirrors-a1IhqqW8JQE"
						}
				},
				steps: [
						{
								title: "A proper conversation",
								text: "Your history, your work and what you want to get back to."
						},
						{
								title: "A thorough assessment",
								text: "Movement, strength and joint tests show where the problem starts."
						},
						{
								title: "Treatment on day one",
								text: "Most people leave their first visit with less pain and a clear diagnosis."
						},
						{
								title: "A plan you can follow",
								text: "A few simple exercises, sent to your phone, and a realistic timeline."
						}
				],
				anchor_id: "approach"
		},
		{
				_type: "meridian_questions",
				_version: 1,
				_key: "meridian-questions",
				eyebrow: "Good to know",
				headline: "Before your first visit",
				text: "Something else on your mind? Call or write: we answer the same day.",
				link_label: "Contact the clinic",
				link_url: "/contact",
				anchor_id: "questions"
		},
		{
				_type: "meridian_booking",
				_version: 1,
				_key: "meridian-booking",
				eyebrow: "Book a visit",
				headline: "Book your first assessment",
				text: "Choose a time online, or call and we will find one with you. Appointments start at 7am on weekdays.",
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
		}
] as unknown as PageContentBlock[],
};
