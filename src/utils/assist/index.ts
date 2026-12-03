/**
 * Entry point for Scan Bill and Voice Entry. Both features live behind
 * this one switch so an app-wide licence check (or a setting) can turn
 * them on or off in one place.
 */
export function isAssistEnabled(): boolean {
  return true;
}

/** URL of a file shipped by build/scripts/assistAssets.mjs. */
export function assetUrl(file: string): string {
  return new URL(file, `${window.location.origin}/`).href;
}
