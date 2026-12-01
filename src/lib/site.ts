/** Public URLs shared by server and client components (kept out of "use client" files on purpose). */
export const REPO_URL = "https://github.com/SakifAzwad/MeetReady-V2";
/**
 * The Android app's latest release (Day 37). The release PAGE, not the APK: a visitor needs the install notes
 * (installing from outside Google Play) and the checksums before the file. Mobile releases are the repo's only
 * releases, so "latest" is always the app's newest.
 */
export const ANDROID_RELEASE_URL = `${REPO_URL}/releases/latest`;
export const V1_URL = "https://github.com/SakifAzwad/Meet-Ready";

/** Shown on the privacy and terms pages, and the support email on Google's consent screen. */
export const CONTACT_EMAIL = "sakifazwad18@gmail.com";

/** When the privacy policy and terms last changed. A fixed string: these pages are static and read no clock. */
export const POLICIES_UPDATED = "30 November 2026";
