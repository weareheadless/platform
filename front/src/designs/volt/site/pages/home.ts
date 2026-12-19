import type { PageContentBlock } from "../../../../../emdash-env";

/** The home page copy as code (SITE-STANDARD rule 1). */
export const HOME_PAGE = {
	title: "Home",
	content: [
		{
				_type: "volt_hero",
				_version: 1,
				_key: "volt-hero",
				number: "00",
				eyebrow: "Drop 07 · Spring",
				headline: "Own the street",
				highlight: "street",
				text: "Small-run sneakers designed in the city and released in numbered drops.",
				image: {
						id: "01MA5Y1NHGPT0Y37A6YC8FY80V",
						src: "/_emdash/api/media/file/01MA5Y1NAT5WYE41G2TMJT9P8X.jpg",
						provider: "unsplash",
						width: 2000,
						height: 1333,
						alt: "Two white leather sneakers on a bright orange background",
						dominantColor: "#EFEFEF",
						filename: "unsplash-36MiHf2KKr8.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y1NAT5WYE41G2TMJT9P8X.jpg",
								photographer: "Sanju Pandita",
								photographerUrl: "https://unsplash.com/@spxclicks",
								photoUrl: "https://unsplash.com/photos/a-pair-of-white-nike-sneakers-on-a-red-background-36MiHf2KKr8"
						}
				},
				image_label: "Shot in the studio",
				side_text: "Spring 2027 · Vol. 07",
				sticker: "New drop",
				cta_label: "Shop the drop",
				cta_url: "/shop",
				secondary_label: "How drops work",
				secondary_url: "/#drops",
				drop_label: "Next drop in",
				drop_date: "2027-03-05 18:00"
		},
		{
				_type: "volt_ticker",
				_version: 1,
				_key: "volt-ticker",
				items: [
						{
								text: "Numbered drops"
						},
						{
								text: "Free returns"
						},
						{
								text: "Ships in 48h"
						},
						{
								text: "Designed in-house"
						},
						{
								text: "Free size swaps"
						}
				]
		},
		{
				_type: "volt_rail",
				_version: 1,
				_key: "volt-rail",
				number: "01",
				eyebrow: "Drop 07",
				headline: "Fresh off the line",
				text: "Seven silhouettes, one run each. When a size is gone, it is gone.",
				outline_text: "Drop 07",
				limit: 7,
				link_label: "Shop all",
				link_url: "/shop",
				anchor_id: "drop"
		},
		{
				_type: "volt_feature",
				_version: 1,
				_key: "volt-feature",
				number: "02",
				eyebrow: "How drops work",
				headline: "Small runs. No restocks.",
				body: "Every model is made once, in a numbered run. We announce the date here, open the drop at 6pm, and close it when the last pair is gone.\n\nNo bots, no raffles: one pair per size per customer.",
				image: {
						id: "01MA5Y1QYX9Y0NYB00HN5YR71D",
						src: "/_emdash/api/media/file/01MA5Y1QNT8ZJBP32TYEPBAVQ2.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "Someone lacing white sneakers on an asphalt street",
						dominantColor: "#73738c",
						filename: "unsplash-8SThzS8Iye0.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y1QNT8ZJBP32TYEPBAVQ2.jpg",
								photographer: "Brandon Webb",
								photographerUrl: "https://unsplash.com/@dirfoxxcalledmoon",
								photoUrl: "https://unsplash.com/photos/boy-in-orange-hoodie-and-blue-denim-jeans-sitting-on-gray-concrete-floor-8SThzS8Iye0"
						}
				},
				image_small: {
						id: "01MA5Y1V2P950HR9KZWCZCSX5W",
						src: "/_emdash/api/media/file/01MA5Y1TSVPGCPPT51K3GBVYVV.jpg",
						provider: "unsplash",
						width: 2000,
						height: 2500,
						alt: "Close-up of white laces and a numbered tongue label",
						dominantColor: "#d9d9d9",
						filename: "unsplash-Xc-Da7mzw7A.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y1TSVPGCPPT51K3GBVYVV.jpg",
								photographer: "mojtaba mosayebzadeh",
								photographerUrl: "https://unsplash.com/@mojiw",
								photoUrl: "https://unsplash.com/photos/a-pair-of-white-sneakers-with-a-label-on-them-Xc-Da7mzw7A"
						}
				},
				specs: [
						{
								label: "Run size",
								value: "300 pairs"
						},
						{
								label: "Release",
								value: "First Friday, 6pm"
						},
						{
								label: "Limit",
								value: "One per size"
						},
						{
								label: "Restocks",
								value: "Never"
						}
				],
				cta_label: "Get the next drop",
				cta_url: "/#contact",
				anchor_id: "drops"
		},
		{
				_type: "volt_index",
				_version: 1,
				_key: "volt-index",
				number: "03",
				eyebrow: "The full line",
				headline: "Every pair, one list",
				limit: 7,
				link_label: "Shop all",
				link_url: "/shop"
		},
		{
				_type: "volt_perks",
				_version: 1,
				_key: "volt-perks",
				items: [
						{
								title: "Free shipping",
								text: "On every order over $100, tracked to your door."
						},
						{
								title: "30-day returns",
								text: "Unworn and boxed? Send it back, free."
						},
						{
								title: "Free size swaps",
								text: "Wrong size? We swap it while stock lasts."
						},
						{
								title: "Secure checkout",
								text: "Pay by card or wallet, through Stripe."
						}
				]
		},
		{
				_type: "volt_questions",
				_version: 1,
				_key: "volt-questions",
				number: "04",
				eyebrow: "Help",
				headline: "Before you cop",
				text: "Still unsure? Write to us, we answer within a day.",
				anchor_id: "questions"
		},
		{
				_type: "volt_contact",
				_version: 1,
				_key: "volt-contact",
				number: "05",
				eyebrow: "Drop alerts",
				headline: "Never miss a drop",
				text: "Write to us for sizing help, wholesale, or to get on the list for the next release.",
				email: "",
				address: "",
				hours: "",
				cta_label: "Join the drop list",
				cta_url: "/#questions",
				image: {
						id: "01MA5Y1XZRD9PBKKXJMH5YKZ1K",
						src: "/_emdash/api/media/file/01MA5Y1XQJZ0X6F7GM55QTTZD2.jpg",
						provider: "unsplash",
						width: 2000,
						height: 2910,
						alt: "Young man in a black tee against a red wall",
						dominantColor: "#f32626",
						filename: "unsplash-K4L-tHqCYnA.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5Y1XQJZ0X6F7GM55QTTZD2.jpg",
								photographer: "Superr",
								photographerUrl: "https://unsplash.com/@superr",
								photoUrl: "https://unsplash.com/photos/young-man-with-dreadlocks-and-jewelry-poses-K4L-tHqCYnA"
						}
				},
				form_enabled: true,
				form_heading: "Ask us anything",
				form_button_label: "Send",
				form_success: "Thank you. We will reply within a day.",
				anchor_id: "contact"
		}
] as unknown as PageContentBlock[],
};
