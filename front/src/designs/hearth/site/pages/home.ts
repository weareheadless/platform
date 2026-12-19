import type { PageContentBlock } from "../../../../../emdash-env";

/** The home page copy as code (SITE-STANDARD rule 1). */
export const HOME_PAGE = {
	title: "Home",
	content: [
		{
				_type: "hearth_hero",
				_version: 1,
				_key: "hearth-hero",
				eyebrow: "Neighbourhood bakery & café",
				headline: "Bread worth",
				headline_accent: "getting up for",
				text: "Sourdough, croissants and good coffee, baked on Linden Street since 2009. Come early for the warm ones.",
				image: {
						id: "01MA5XZMQ7XNQWKYR0FK96EX75",
						src: "/_emdash/api/media/file/01MA5XZMEME86HV0Z582VNN26M.jpg",
						provider: "unsplash",
						width: 1856,
						height: 2784,
						alt: "Round sourdough loaves dusted with flour on a jute cloth",
						dominantColor: "#595940",
						filename: "unsplash-kU7TkW9FIJY.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5XZMEME86HV0Z582VNN26M.jpg",
								photographer: "Maria Orlova",
								photographerUrl: "https://unsplash.com/@orlovamaria",
								photoUrl: "https://unsplash.com/photos/view-of-baked-bread-on-jute-kU7TkW9FIJY"
						}
				},
				hours_line: "",
				sticker: "Baked fresh this morning",
				cta_label: "See what's baking",
				cta_url: "/#menu",
				secondary_label: "Call to order",
				secondary_url: ""
		},
		{
				_type: "hearth_ribbon",
				_version: 1,
				_key: "hearth-ribbon",
				text: "Fresh every morning ✦ Open Tuesday to Sunday",
				sticker_1: "Since 2009",
				sticker_2: "Hot from the oven"
		},
		{
				_type: "hearth_deck",
				_version: 1,
				_key: "hearth-deck",
				eyebrow: "Out of the oven",
				headline: "Today, on the counter",
				text: "A few favourites from the shelves. The full menu changes a little every season.",
				count_label: "on the counter",
				limit: 5,
				link_label: "See the whole menu",
				link_url: "/visit#menu",
				anchor_id: "menu"
		},
		{
				_type: "hearth_story",
				_version: 1,
				_key: "hearth-story",
				eyebrow: "Who bakes it",
				headline: "Flour, water, salt and a very early alarm",
				body: "We light the oven at four. The sourdough has been rising since the day before yesterday, and the croissant dough has been folded six times.\n\nWe are a family bakery, and the neighbours keep us honest: the same loaf, every day, as good as we can make it.",
				image: {
						id: "01MA5XZQJCVPR9WADFSEKXESE1",
						src: "/_emdash/api/media/file/01MA5XZQ8JQ236WV1NW53XJP2Y.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "Hands shaping a ball of dough on a floured table",
						dominantColor: "#260c0c",
						filename: "unsplash-2uiZDQYTHBM.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5XZQ8JQ236WV1NW53XJP2Y.jpg",
								photographer: "Skyler Ewing",
								photographerUrl: "https://unsplash.com/@skylerewing",
								photoUrl: "https://unsplash.com/photos/a-person-kneading-a-ball-of-dough-on-top-of-a-table-2uiZDQYTHBM"
						}
				},
				image_small: {
						id: "01MA5XZTE4VS1KKWFC2NX93RXS",
						src: "/_emdash/api/media/file/01MA5XZT3W85MSJ40A0RB20CAF.jpg",
						provider: "unsplash",
						width: 2000,
						height: 3000,
						alt: "Flour being sprinkled over baguettes",
						dominantColor: "#262626",
						filename: "unsplash-SEb14_nBjc4.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5XZT3W85MSJ40A0RB20CAF.jpg",
								photographer: "Maite Paternain",
								photographerUrl: "https://unsplash.com/@maite_paternain",
								photoUrl: "https://unsplash.com/photos/a-person-in-an-apron-sprinkling-flour-on-a-table-SEb14_nBjc4"
						}
				},
				signature: "Mara & the early shift",
				facts: [
						{
								value: "4am",
								label: "the oven goes on"
						},
						{
								value: "36 h",
								label: "for every sourdough"
						},
						{
								value: "2009",
								label: "on Linden Street"
						}
				],
				anchor_id: "story"
		},
		{
				_type: "hearth_snapshots",
				_version: 1,
				_key: "hearth-snapshots",
				eyebrow: "Around the bakery",
				headline: "A little look inside",
				items: [
						{
								image: {
										id: "01MA5XZWRK37F91E9TMDHW9BTC",
										src: "/_emdash/api/media/file/01MA5XZWHTEX4DWZWYDYGN9PFF.jpg",
										provider: "unsplash",
										width: 2000,
										height: 1915,
										alt: "Shelves of loaves with chalk labels and prices",
										dominantColor: "#262626",
										filename: "unsplash-BxsGyQwjwaw.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XZWHTEX4DWZWYDYGN9PFF.jpg",
												photographer: "Mae Mu",
												photographerUrl: "https://unsplash.com/@picoftasty",
												photoUrl: "https://unsplash.com/photos/baked-breads-BxsGyQwjwaw"
										}
								},
								caption: "The bread wall"
						},
						{
								image: {
										id: "01MA5XZYT1FG6HBK35SMWTJ4MM",
										src: "/_emdash/api/media/file/01MA5XZYJBBX72CK8Z5H3XXM21.jpg",
										provider: "unsplash",
										width: 2000,
										height: 1333,
										alt: "A tray of freshly baked croissants",
										dominantColor: "#73260c",
										filename: "unsplash-sqkXyyj4WdE.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5XZYJBBX72CK8Z5H3XXM21.jpg",
												photographer: "Conor Brown",
												photographerUrl: "https://unsplash.com/@commonboxturtle",
												photoUrl: "https://unsplash.com/photos/a-bunch-of-croissants-that-are-on-a-table-sqkXyyj4WdE"
										}
								},
								caption: "First tray, 6:40am"
						},
						{
								image: {
										id: "01MA5Y00N88PPMD33B2NABNF7Y",
										src: "/_emdash/api/media/file/01MA5Y00BMH2BHWQ11ST10KTBM.jpg",
										provider: "unsplash",
										width: 2000,
										height: 1333,
										alt: "A latte with a heart on a dark wooden table",
										dominantColor: "#260c0c",
										filename: "unsplash-q7hlaoiKsQo.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5Y00BMH2BHWQ11ST10KTBM.jpg",
												photographer: "Lex Sirikiat",
												photographerUrl: "https://unsplash.com/@pundalex",
												photoUrl: "https://unsplash.com/photos/coffee-latte-on-white-ceramic-coffee-cup-q7hlaoiKsQo"
										}
								},
								caption: "Coffee, made slowly"
						},
						{
								image: {
										id: "01MA5Y02QZ0TEQ6HMD3SFSY7AZ",
										src: "/_emdash/api/media/file/01MA5Y02FTAKB9ASM7C9XB4255.jpg",
										provider: "unsplash",
										width: 2000,
										height: 3000,
										alt: "Loaves cooling on metal racks",
										dominantColor: "#262626",
										filename: "unsplash-UVNguozJOPE.jpg",
										mimeType: "image/jpeg",
										meta: {
												storageKey: "01MA5Y02FTAKB9ASM7C9XB4255.jpg",
												photographer: "Maite Paternain",
												photographerUrl: "https://unsplash.com/@maite_paternain",
												photoUrl: "https://unsplash.com/photos/a-bunch-of-breads-that-are-on-a-rack-UVNguozJOPE"
										}
								},
								caption: "Cooling racks"
						},
						{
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
								caption: "The counter at 8"
						}
				]
		},
		{
				_type: "hearth_banner",
				_version: 1,
				_key: "hearth-banner",
				eyebrow: "Birthdays, weddings, Sunday lunch",
				headline: "Order a cake, a tart or a big box of pastries",
				text: "Tell us the day and how many people. We need two days' notice and will call you back to confirm.\n\nCakes & tarts\nFrom $28\nTwo days' notice",
				cta_label: "Call to order",
				cta_url: "",
				sticker: "Made to order"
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
		}
] as unknown as PageContentBlock[],
};
