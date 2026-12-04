/**
 * Asks Ledra's licence server for a GSTIN's registered details. The server
 * holds the paid verification account and caches answers, so customers need
 * no GST portal login or API keys of their own.
 */
import type { GstinLookupResult } from '../regional/in/gstin';

export async function lookupGstinOnline(
  serverUrl: string,
  gstin: string,
  who: { keyHash?: string; machineId?: string },
  fetcher: typeof fetch = fetch
): Promise<GstinLookupResult> {
  if (!serverUrl) {
    return { error: 'online lookup is not set up in this build' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetcher(`${serverUrl}/api/app/gstin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gstin,
        key_hash: who.keyHash,
        machine: who.machineId,
      }),
      signal: controller.signal,
    });
    const data = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    if (!response.ok) {
      return {
        error:
          typeof data.error === 'string'
            ? data.error
            : `the lookup service answered ${response.status}`,
      };
    }
    if (
      data.found === true &&
      data.details &&
      typeof data.details === 'object'
    ) {
      return { found: true, details: data.details as never };
    }
    if (data.found === false) {
      return { found: false, message: String(data.message ?? '') };
    }
    return { error: 'the lookup service gave an unexpected answer' };
  } catch (error) {
    return {
      error:
        (error as Error).name === 'AbortError'
          ? 'no answer within 10 seconds; check the internet connection'
          : 'no internet connection',
    };
  } finally {
    clearTimeout(timer);
  }
}
