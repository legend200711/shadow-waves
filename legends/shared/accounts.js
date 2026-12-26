/**
 * accounts.js — which profiles belong to LEGENDS. Plain data rules, shared by the app and the Worker.
 *
 * Accounts are shared with the older Shadow Nexus Social site. Signing in there makes a profile of its own
 * (users/snx_social_…, linkedToShadowNexusSocial), so somebody can have a LEGENDS account and an old copy.
 */
/** Joining LEGENDS sets legendsVersion (services/auth.js); opening it signed in sets lastActiveAt (/legends/ping). */
export const usedLegends = u => !!(u?.legendsVersion || u?.lastActiveAt);
/** A profile the older site made that never used LEGENDS: hidden from lists and search, never deleted. */
export const oldSiteCopy = u => !!u?.linkedToShadowNexusSocial && !usedLegends(u);
