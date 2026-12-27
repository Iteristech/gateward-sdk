export interface SendEventInput {
  /** Namespaced event type, e.g. `app.checkout.completed` (must contain a `.`). */
  eventType: string;
  /** Optional user the event is about — must be in the key's identity pool. */
  userId?: string;
  metadata?: Record<string, unknown>;
}

export interface ListEventsQuery {
  eventType?: string;
  userId?: string;
  limit?: number;
  offset?: number;
}

export interface MetricsQuery {
  /** Today included. 1 to 30, 7 when missing. */
  days?: number;
  /** Where a day starts, like `America/Mexico_City`. UTC when missing. */
  timezone?: string;
}
