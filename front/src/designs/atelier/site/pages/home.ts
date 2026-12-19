import type { PageContentBlock } from "../../../../../emdash-env";

/** The home page copy as code (SITE-STANDARD rule 1). */
export const HOME_PAGE = {
	title: "Home",
	content: [
		{
				_type: "atelier_hero",
				_version: 1,
				_key: "atelier-hero",
				slides: [
						{
								image: {
										id: "01MA5XPC6EC58Q94P0ACEH9W2J",
										src: "/_emdash/api/media/file/01MA5XPBYE7TVT0XMB3H22VR0F.jpg",
										provider: "unsplash",
										width: 2000,
										height: 2999,
										alt: "Two stoneware vases in warm late sun",
										dominantColor: "#d9c0a6",
										filename: "unsplash-tSkPbVkiCqY.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XPBYE7TVT0XMB3H22VR0F.jpg",
												photographer: "Tamara Harhai",
												photographerUrl: "https://unsplash.com/@toma_ha",
												photoUrl: "https://unsplash.com/photos/a-couple-of-vases-sitting-on-top-of-a-table-tSkPbVkiCqY"
										}
								},
								eyebrow: "New collection",
								headline: "Objects shaped by hand",
								text: "Small-batch ceramics, thrown and fired in our studio."
						},
						{
								image: {
										id: "01MA5XPG6VD75F8T379F0WYB4Z",
										src: "/_emdash/api/media/file/01MA5XPFYA27J8YSAMTCSNRKRF.jpg",
										provider: "unsplash",
										width: 2000,
										height: 2999,
										alt: "Three speckled vases on linen in soft light",
										dominantColor: "#c0a68c",
										filename: "unsplash--cfd9px-GV8.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XPFYA27J8YSAMTCSNRKRF.jpg",
												photographer: "Tamara Harhai",
												photographerUrl: "https://unsplash.com/@toma_ha",
												photoUrl: "https://unsplash.com/photos/a-couple-of-vases-sitting-on-top-of-a-table--cfd9px-GV8"
										}
								},
								eyebrow: "The glazes",
								headline: "Every glaze, a slow fire",
								text: "Ash, iron and salt, layered over days."
						},
						{
								image: {
										id: "01MA5XPK01K79J6W8JP5YG31KF",
										src: "/_emdash/api/media/file/01MA5XPJNWHZ6GQ8P3M81AVED8.jpg",
										provider: "unsplash",
										width: 2000,
										height: 3556,
										alt: "A white vase beside a fold of linen",
										dominantColor: "#8c7373",
										filename: "unsplash-8QIAj5tHDdc.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XPJNWHZ6GQ8P3M81AVED8.jpg",
												photographer: "WARION Taipei",
												photographerUrl: "https://unsplash.com/@wariontaipei",
												photoUrl: "https://unsplash.com/photos/minimalist-photography-of-two-white-ceramic-vases-8QIAj5tHDdc"
										}
								},
								eyebrow: "For the table",
								headline: "Made to be used daily",
								text: "Pieces for long dinners and quiet mornings."
						}
				],
				cta_label: "Shop the collection",
				cta_url: "/shop",
				secondary_label: "Our story",
				secondary_url: "/#story"
		},
		{
				_type: "atelier_marquee",
				_version: 1,
				_key: "atelier-marquee",
				items: [
						{
								text: "Thrown by hand"
						},
						{
								text: "Fired slowly"
						},
						{
								text: "Small batches"
						},
						{
								text: "Made to last"
						},
						{
								text: "Free returns"
						}
				]
		},
		{
				_type: "atelier_products",
				_version: 1,
				_key: "atelier-featured",
				eyebrow: "The collection",
				headline: "Pieces for the everyday table",
				text: "Each one is made in a batch of a few dozen, then never again.",
				limit: 4,
				link_label: "Shop all",
				link_url: "/shop",
				anchor_id: "shop"
		},
		{
				_type: "atelier_story",
				_version: 1,
				_key: "atelier-story",
				eyebrow: "The studio",
				headline: "Clay, fire and a great deal of patience",
				body: "Every piece starts as a block of local clay on the wheel. It is trimmed by hand, dried for a week and fired twice.\n\nWe make in small batches, so glazes shift from one firing to the next. That is the point: no two pieces are quite alike.",
				image: {
						id: "01MA5XPNQE4QG8DE16Q853VJRX",
						src: "/_emdash/api/media/file/01MA5XPN7WMM2TTXADPTFYKXP9.jpg",
						provider: "unsplash",
						width: 2000,
						height: 1333,
						alt: "Hands shaping a bowl on a spinning potter's wheel",
						dominantColor: "#735940",
						filename: "unsplash-iUbsw_VOkbM.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5XPN7WMM2TTXADPTFYKXP9.jpg",
								photographer: "Earl Wilcox",
								photographerUrl: "https://unsplash.com/@earl_plannerzone",
								photoUrl: "https://unsplash.com/photos/person-making-clay-pot-on-white-round-plate-iUbsw_VOkbM"
						}
				},
				image_small: {
						id: "01MA5XPQQJJHX3F43GQ6R2XB4G",
						src: "/_emdash/api/media/file/01MA5XPQGBF1B2TEQCHK02NKFA.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "Trimming tool carving rings into a clay pot",
						dominantColor: "#402626",
						filename: "unsplash-BshM9VkzGw8.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5XPQGBF1B2TEQCHK02NKFA.jpg",
								photographer: "Aedrian Salazar",
								photographerUrl: "https://unsplash.com/@aedrian",
								photoUrl: "https://unsplash.com/photos/person-holding-white-plastic-cup-with-brown-liquid-BshM9VkzGw8"
						}
				},
				signature: "The studio",
				cta_label: "Visit the studio",
				cta_url: "/#contact",
				anchor_id: "story"
		},
		{
				_type: "atelier_lookbook",
				_version: 1,
				_key: "atelier-lookbook",
				eyebrow: "Lookbook",
				headline: "At home with our pieces",
				items: [
						{
								image: {
										id: "01MA5XPT87MCG4SCGR28ZGP13F",
										src: "/_emdash/api/media/file/01MA5XPT12J4998RKFBW77S01W.jpg",
										provider: "unsplash",
										width: 2000,
										height: 2000,
										alt: "Black, rust and blue vases on a ribbed stand",
										dominantColor: "#c0a68c",
										filename: "unsplash-Uo2W75MB8uU.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XPT12J4998RKFBW77S01W.jpg",
												photographer: "OMK",
												photographerUrl: "https://unsplash.com/@whyomywhy",
												photoUrl: "https://unsplash.com/photos/a-stack-of-bowls-and-a-vase-Uo2W75MB8uU"
										}
								},
								caption: "Colour, used sparingly"
						},
						{
								image: {
										id: "01MA5XPWHQM3ZNCPW53T1W7YRV",
										src: "/_emdash/api/media/file/01MA5XPW7G70WQ9T4YC73K7S9P.jpg",
										provider: "unsplash",
										width: 2000,
										height: 1333,
										alt: "A long shelf of mixed ceramic vases",
										dominantColor: "#d9d9d9",
										filename: "unsplash-R0qthXq3jec.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XPW7G70WQ9T4YC73K7S9P.jpg",
												photographer: "Chloe Bolton",
												photographerUrl: "https://unsplash.com/@crystalmind_design",
												photoUrl: "https://unsplash.com/photos/ceramic-vases-on-wooden-surface-R0qthXq3jec"
										}
								},
								caption: "A season of firings"
						},
						{
								image: {
										id: "01MA5XPYGG8S7Q42K8BTDQ9XQC",
										src: "/_emdash/api/media/file/01MA5XPY9M3ASNAY981986HW9H.jpg",
										provider: "unsplash",
										width: 2000,
										height: 1125,
										alt: "Bright orange and blue sculptural vases",
										dominantColor: "#c0c0c0",
										filename: "unsplash-5w9g3iCGSbY.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XPY9M3ASNAY981986HW9H.jpg",
												photographer: "Nigel Hoare",
												photographerUrl: "https://unsplash.com/@dementedpixel",
												photoUrl: "https://unsplash.com/photos/a-group-of-vases-sitting-on-top-of-a-table-5w9g3iCGSbY"
										}
								},
								caption: "Shapes that hold a room"
						},
						{
								image: {
										id: "01MA5XQ0HTZ8HQH0E7T3DVRKA5",
										src: "/_emdash/api/media/file/01MA5XQ09A8DKXE29921FPE7XD.jpg",
										provider: "unsplash",
										width: 2000,
										height: 1333,
										alt: "A cream plate and two brown bowls on white linen",
										dominantColor: "#f3f3f3",
										filename: "unsplash-Vrztewqmi4Q.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XQ09A8DKXE29921FPE7XD.jpg",
												photographer: "Callum Shaw",
												photographerUrl: "https://unsplash.com/@callumshaw",
												photoUrl: "https://unsplash.com/photos/white-tray-and-two-brown-bowls-Vrztewqmi4Q"
										}
								},
								caption: "The everyday set"
						},
						{
								image: {
										id: "01MA5XQ234K8DFXRR2AYS0EZ1S",
										src: "/_emdash/api/media/file/01MA5XQ1WREDCBWCY0G6FKRHT7.jpg",
										provider: "unsplash",
										width: 2000,
										height: 3000,
										alt: "Many small glazed bowls on a pink surface",
										dominantColor: "#d9a6a6",
										filename: "unsplash-ypi0l7vP0Vw.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XQ1WREDCBWCY0G6FKRHT7.jpg",
												photographer: "khloe arledge",
												photographerUrl: "https://unsplash.com/@khloephoto",
												photoUrl: "https://unsplash.com/photos/assorted-bowls-on-brown-surface-ypi0l7vP0Vw"
										}
								},
								caption: "Glaze tests"
						},
						{
								image: {
										id: "01MA5XQ4FZTJX9D93KZYTDYT30",
										src: "/_emdash/api/media/file/01MA5XQ47Q3ZTT4TPGJAWFGRNW.jpg",
										provider: "unsplash",
										width: 2000,
										height: 3000,
										alt: "Celadon bowls on white marble",
										dominantColor: "#c0d9d9",
										filename: "unsplash-X2TRduCQgOQ.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XQ47Q3ZTT4TPGJAWFGRNW.jpg",
												photographer: "Frédéric Dupont",
												photographerUrl: "https://unsplash.com/@fdcdupont",
												photoUrl: "https://unsplash.com/photos/white-and-brown-ceramic-bowl-X2TRduCQgOQ"
										}
								},
								caption: "Celadon, from above"
						}
				]
		},
		{
				_type: "atelier_promises",
				_version: 1,
				_key: "atelier-promises",
				items: [
						{
								title: "Wrapped by hand",
								text: "Every order is packed in recycled paper and wool."
						},
						{
								title: "Free returns",
								text: "Change your mind within 30 days."
						},
						{
								title: "Made to last",
								text: "Food safe, oven safe and dishwasher safe."
						}
				]
		},
		{
				_type: "atelier_journal",
				_version: 1,
				_key: "atelier-journal",
				eyebrow: "Journal",
				headline: "Notes from the studio",
				limit: 3
		},
		{
				_type: "atelier_questions",
				_version: 1,
				_key: "atelier-questions",
				eyebrow: "Good to know",
				headline: "Questions, answered",
				text: "Anything else? Write to us, we answer within a day."
		},
		{
				_type: "atelier_contact",
				_version: 1,
				_key: "atelier-contact",
				eyebrow: "Visit or write",
				headline: "Come and see the kiln",
				text: "The studio shop is open on weekends. Or write to us about a piece, a commission or a wholesale order.",
				email: "",
				address: "",
				hours: "",
				cta_label: "Write to us",
				cta_url: "",
				image: {
						id: "01MA5XQ7HNY3T4D0TB4QK2X56Y",
						src: "/_emdash/api/media/file/01MA5XQ79CRBAX1QMWSQ2PJ3B2.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "Clay trimmings around a bowl on the wheel",
						dominantColor: "#a6a6a6",
						filename: "unsplash-T24w1_pxkqg.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5XQ79CRBAX1QMWSQ2PJ3B2.jpg",
								photographer: "Taylor Heery",
								photographerUrl: "https://unsplash.com/@taylorheeryphoto",
								photoUrl: "https://unsplash.com/photos/brown-powder-in-white-round-container-T24w1_pxkqg"
						}
				},
				form_enabled: true,
				form_heading: "Send a message",
				form_button_label: "Send",
				form_success: "Thank you. We will reply within a day.",
				anchor_id: "contact"
		}
] as unknown as PageContentBlock[],
};
