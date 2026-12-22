export interface BackendResponse {
  data?: unknown;
  error?: { message: string; name: string; stack?: string; code?: string };
}

export interface UpdateCheck {
  /** `available`: to be downloaded by hand. `downloading`: installs itself. */
  status: 'latest' | 'available' | 'downloading' | 'offline' | 'failed';
  version?: string;
}
