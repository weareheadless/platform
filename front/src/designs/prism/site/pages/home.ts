import type { PageContentBlock } from "../../../../../emdash-env";

/** The home page copy as code (SITE-STANDARD rule 1). */
export const HOME_PAGE = {
	title: "Home",
	content: [
		{
				_type: "prism_hero",
				_version: 1,
				_key: "prism-hero",
				eyebrow: "Booking projects for spring",
				headline: "We design and build what comes next",
				text: "A small studio for brands, products and websites. Strategy, design and code from one team, so nothing gets lost between them.",
				cta_label: "Start a project",
				cta_url: "/contact",
				secondary_label: "How we work",
				secondary_url: "/#process",
				tags: [
						{
								text: "Brand identity"
						},
						{
								text: "Product design"
						},
						{
								text: "Websites"
						},
						{
								text: "Motion"
						}
				],
				image: {
						id: "01MA5WHFT87EQ53CPA6NW30E98",
						src: "/_emdash/api/media/file/01MA5WHFN5PTFAS7EBGMTAGGZF.jpg",
						provider: "unsplash",
						width: 2000,
						height: 725,
						alt: "Mirrored glass rings catching coloured light on black",
						dominantColor: "#8c8c8c",
						filename: "unsplash-SS7y9ZtOYvc.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5WHFN5PTFAS7EBGMTAGGZF.jpg",
								photographer: "Default Cameraman",
								photographerUrl: "https://unsplash.com/@default_cameraman",
								photoUrl: "https://unsplash.com/photos/mirrored-abstract-shapes-reflecting-colorful-light-against-a-dark-background-SS7y9ZtOYvc"
						}
				}
		},
		{
				_type: "prism_marquee",
				_version: 1,
				_key: "prism-tools",
				label: "Tools",
				items: [
						{
								text: "Figma"
						},
						{
								text: "Astro"
						},
						{
								text: "React"
						},
						{
								text: "TypeScript"
						},
						{
								text: "Blender"
						},
						{
								text: "After Effects"
						},
						{
								text: "Framer"
						},
						{
								text: "WebGL"
						}
				]
		},
		{
				_type: "prism_services",
				_version: 1,
				_key: "prism-services",
				eyebrow: "Services",
				headline: "Four ways to work with us",
				text: "Fixed scopes, clear prices, one team from the first call to launch.",
				limit: 4,
				link_label: "Details",
				anchor_id: "services"
		},
		{
				_type: "prism_about",
				_version: 1,
				_key: "prism-studio",
				eyebrow: "The studio",
				headline: "A small team, on purpose",
				body: "We are designers and developers who sit at the same table. The person who draws your homepage is the person who builds it.\n\nWe take on a handful of projects at a time, so you always talk to the people doing the work.",
				image: {
						id: "01MA5WHHHA18HWNK21GZW92S19",
						src: "/_emdash/api/media/file/01MA5WHHBRJ75DAWDVCQFDGSP1.jpg",
						provider: "unsplash",
						width: 2000,
						height: 1370,
						alt: "A dark desk with a monitor, keyboard and a plant in low light",
						dominantColor: "#0c2626",
						filename: "unsplash-OVbeSXRk_9E.jpg",
						mimeType: "image/jpeg",
						meta: {
								storageKey: "01MA5WHHBRJ75DAWDVCQFDGSP1.jpg",
								photographer: "Nikita Kachanovsky",
								photographerUrl: "https://unsplash.com/@nkachanovskyyy",
								photoUrl: "https://unsplash.com/photos/a-desk-with-a-computer-monitor-and-keyboard-on-it-OVbeSXRk_9E"
						}
				},
				stats: [
						{
								value: "4",
								label: "People in the studio"
						},
						{
								value: "48",
								suffix: "h",
								label: "To a first reply"
						},
						{
								value: "6",
								suffix: "wk",
								label: "A typical website"
						},
						{
								value: "1",
								label: "Team, brief to launch"
						}
				],
				anchor_id: "studio"
		},
		{
				_type: "prism_process",
				_version: 1,
				_key: "prism-process",
				eyebrow: "Process",
				headline: "From first call to launch",
				text: "Four steps, the same on every project. You always know what happens this week.",
				steps: [
						{
								title: "Discover",
								text: "A workshop with your team to understand the business, the audience and what success looks like.",
								meta: "Week 1"
						},
						{
								title: "Define",
								text: "We turn what we heard into a direction: structure, tone and a first visual route for you to react to.",
								meta: "Week 2"
						},
						{
								title: "Design and build",
								text: "Design and code move together in weekly reviews. You see real pages early, not static pictures.",
								meta: "Weeks 3 to 6"
						},
						{
								title: "Launch and grow",
								text: "We launch, measure and refine. Then you take the keys, and we stay a message away.",
								meta: "Ongoing"
						}
				],
				anchor_id: "process"
		},
		{
				_type: "prism_work",
				_version: 1,
				_key: "prism-work",
				eyebrow: "Work and notes",
				headline: "Recent work",
				limit: 3,
				link_label: "All posts",
				anchor_id: "work"
		},
		{
				_type: "prism_questions",
				_version: 1,
				_key: "prism-questions",
				eyebrow: "Good to know",
				headline: "Questions, answered",
				text: "Anything else? Write to us; we reply within two working days.",
				anchor_id: "questions"
		},
		{
				_type: "prism_contact",
				_version: 1,
				_key: "prism-contact",
				eyebrow: "Start a project",
				headline: "Tell us what you are building",
				text: "A short call is the fastest way to see if we are a fit. No preparation needed: bring the idea, we bring the questions.",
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
		}
] as unknown as PageContentBlock[],
};
