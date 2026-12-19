import type { PageContentBlock } from "../../../../../emdash-env";

/** The visit page copy as code (SITE-STANDARD rule 1). */
export const VISIT_PAGE = {
	title: "Visit",
	content: [
		{
				_type: "hearth_page_hero",
				_version: 1,
				_key: "hearth-hero",
				eyebrow: "Visit & menu",
				headline: "Come say",
				headline_accent: "hello",
				text: "Everything we bake, what it costs and when we're open. If you need something special, give us a call.",
				image: {
						id: "01MA5Y051BTNC7ND3PSNYE5757",
						src: "/_emdash/api/media/file/01MA5Y04S1HFGN25CJHS4VCXFC.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "A bakery counter piled with bread and pastries",
						dominantColor: "#260c0c",
						filename: "unsplash-H3jp35HOi6Q.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y04S1HFGN25CJHS4VCXFC.jpg",
								photographer: "Arlind Photography",
								photographerUrl: "https://unsplash.com/@arlindphotography",
								photoUrl: "https://unsplash.com/photos/bakery-display-with-fresh-bread-and-pastries-H3jp35HOi6Q"
						}
				},
				cta_label: "Get directions",
				cta_url: "/visit#visit"
		},
		{
				_type: "hearth_menu",
				_version: 1,
				_key: "hearth-menu",
				eyebrow: "The menu",
				headline: "Baked here, every morning",
				text: "Prices for one. Most things sell out by early afternoon.",
				note: "Our kitchen handles wheat, rye, nuts, eggs, milk and sesame. Ask us about any allergy; we're happy to help.",
				anchor_id: "menu"
		},
		{
				_type: "hearth_visit",
				_version: 1,
				_key: "hearth-visit",
				eyebrow: "Visit us",
				headline: "Come in, the oven's on",
				text: "Pull up a stool by the window or take a warm loaf home. Cake orders need two days' notice.",
				address: "",
				hours: "",
				phone: "",
				email: "",
				image: {
						id: "01MA5Y07YDGNXT0GTK3Q3A4N5G",
						src: "/_emdash/api/media/file/01MA5Y07PSPXH219ZWAE3TSW14.jpg",
						provider: "unsplash",
						width: 2000,
						height: 2042,
						alt: "A bakery storefront with chairs stacked outside the window",
						dominantColor: "#262626",
						filename: "unsplash-GGq1li58aJI.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y07PSPXH219ZWAE3TSW14.jpg",
								photographer: "T",
								photographerUrl: "https://unsplash.com/@tanyabarrow",
								photoUrl: "https://unsplash.com/photos/stacked-chairs-outside-a-french-bakery-storefront-GGq1li58aJI"
						}
				},
				form_enabled: true,
				form_heading: "Send us a message",
				form_button_label: "Send",
				form_success: "Thank you. We will get back to you soon.",
				anchor_id: "visit"
		},
		{
				_type: "hearth_questions",
				_version: 1,
				_key: "hearth-questions",
				eyebrow: "Good to know",
				headline: "Questions, answered",
				text: "Anything else? Call us, or ask at the counter.",
				anchor_id: "questions"
		}
] as unknown as PageContentBlock[],
};
