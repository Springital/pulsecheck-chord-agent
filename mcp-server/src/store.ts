export type BookingStatus =
  | "PENDING_PAYMENT"
  | "CONFIRMED"
  | "PAYMENT_FAILED"
  | "AMOUNT_MISMATCH"
  | "CANCELLED"
  | "REFUNDED"
  | "EXPIRED";

export interface BookingRecord {
  bookingId: string;
  serviceId: string;
  serviceName: string;
  date: string; // YYYY-MM-DD
  timeSlot: string; // HH:MM WAT
  patientName: string;
  patientEmail: string;
  patientPhone?: string;
  totalNgn: number;
  depositNgn: number;
  expectedKobo: number;
  paystackReference: string;
  authorizationUrl: string;
  status: BookingStatus;
  confirmationCode?: string;
  gatewayResponse?: string | null;
  paidAt?: string | null;
  refundId?: string | number;
  createdAt: string;
  expiresAt: string;
  updatedAt: string;
}

export interface BookingStore {
  listAll(): Promise<BookingRecord[]>;
  getById(bookingId: string): Promise<BookingRecord | null>;
  getByReference(reference: string): Promise<BookingRecord | null>;
  save(booking: BookingRecord): Promise<void>;
}

const BOOKING_INDEX_KEY = "pulsecheck:bookings:v1";

/**
 * In-memory booking store (used for local dev, Node/Render, and automated tests).
 */
export class MemoryBookingStore implements BookingStore {
  private readonly items = new Map<string, BookingRecord>();

  async listAll(): Promise<BookingRecord[]> {
    return Array.from(this.items.values());
  }

  async getById(bookingId: string): Promise<BookingRecord | null> {
    return this.items.get(bookingId.trim().toUpperCase()) ?? null;
  }

  async getByReference(reference: string): Promise<BookingRecord | null> {
    const target = reference.trim().toLowerCase();
    for (const item of this.items.values()) {
      if (item.paystackReference.toLowerCase() === target) {
        return item;
      }
    }
    return null;
  }

  async save(booking: BookingRecord): Promise<void> {
    this.items.set(booking.bookingId.toUpperCase(), { ...booking });
  }
}

/**
 * Optional Cloudflare KV-backed store for durable multi-isolate persistence.
 */
export class KvBookingStore implements BookingStore {
  constructor(private readonly kv: KVNamespace) {}

  private async readMap(): Promise<Record<string, BookingRecord>> {
    const raw = await this.kv.get(BOOKING_INDEX_KEY, "json");
    if (!raw || typeof raw !== "object") return {};
    return raw as Record<string, BookingRecord>;
  }

  async listAll(): Promise<BookingRecord[]> {
    const map = await this.readMap();
    return Object.values(map);
  }

  async getById(bookingId: string): Promise<BookingRecord | null> {
    const map = await this.readMap();
    return map[bookingId.trim().toUpperCase()] ?? null;
  }

  async getByReference(reference: string): Promise<BookingRecord | null> {
    const map = await this.readMap();
    const target = reference.trim().toLowerCase();
    return (
      Object.values(map).find(
        (b) => b.paystackReference.toLowerCase() === target
      ) ?? null
    );
  }

  async save(booking: BookingRecord): Promise<void> {
    const map = await this.readMap();
    map[booking.bookingId.toUpperCase()] = { ...booking };
    await this.kv.put(BOOKING_INDEX_KEY, JSON.stringify(map));
  }
}

export function isSlotActivelyHeld(
  booking: BookingRecord,
  now = new Date()
): boolean {
  if (booking.status === "CONFIRMED") return true;
  if (
    booking.status === "PENDING_PAYMENT" ||
    booking.status === "PAYMENT_FAILED"
  ) {
    return new Date(booking.expiresAt).getTime() > now.getTime();
  }
  return false;
}
