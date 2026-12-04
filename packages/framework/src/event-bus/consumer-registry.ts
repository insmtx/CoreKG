import type { EventEnvelope, EventType } from "@corekg/contracts";

export type EventHandler = (event: EventEnvelope) => Promise<void>;

export interface RegisteredConsumer {
  consumer: string;
  handler: EventHandler;
}

/** In-process consumers keyed by event type. Delivery markers live in event_consumer_inbox. */
export class ConsumerRegistry {
  private readonly handlers = new Map<EventType, RegisteredConsumer[]>();

  register(eventType: EventType, consumer: string, handler: EventHandler): void {
    const list = this.handlers.get(eventType) ?? [];
    list.push({ consumer, handler });
    this.handlers.set(eventType, list);
  }

  consumersFor(eventType: string): readonly RegisteredConsumer[] {
    return this.handlers.get(eventType as EventType) ?? [];
  }

  get size(): number {
    let total = 0;
    for (const list of this.handlers.values()) {
      total += list.length;
    }
    return total;
  }
}
