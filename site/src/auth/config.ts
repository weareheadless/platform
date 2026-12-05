/**
 * The platform's sign-in settings: identical for every hosted site. The public key's private
 * half is held by app.weareheadless.com only. Rotating it means a new kid here and one
 * template release; per site there is only SITE_ID.
 */
import type { WeareheadlessAuthConfig } from "./weareheadless";

export const platformAuth: WeareheadlessAuthConfig = {
	issuer: "https://app.weareheadless.com",
	publicJwk: {"kty":"EC","crv":"P-256","x":"8afS5BxJeBuqfOUOGAL_ojb64gbNgV6FPrw7TZbHwb0","y":"-qWPC0FxzoHV-gj1jRpAYm1sKUmDej1n-C5uTohjNeI","kid":"wh-site-1","alg":"ES256"},
	// An identity the token does not give a role to is an editor.
	defaultRole: 40,
	autoProvision: true,
	syncRoles: true,
};
