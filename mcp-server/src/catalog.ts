export interface ClinicService {
  id: string;
  name: string;
  totalNgn: number;
  depositNgn: number;
  depositPercent: number;
  durationMins: number;
  prepInstructions: string;
}

export const CLINIC_SERVICES: ClinicService[] = [
  {
    id: "fbc",
    name: "Full Blood Count (FBC)",
    totalNgn: 12000,
    depositNgn: 6000,
    depositPercent: 50,
    durationMins: 20,
    prepInstructions: "No fasting required. Drink plenty of water before arrival.",
  },
  {
    id: "malaria_typhoid",
    name: "Malaria & Typhoid Rapid Panel",
    totalNgn: 10000,
    depositNgn: 10000,
    depositPercent: 100,
    durationMins: 20,
    prepInstructions: "No fasting required. Results are ready in 45 minutes.",
  },
  {
    id: "exec_check",
    name: "Executive Health Screening",
    totalNgn: 85000,
    depositNgn: 42500,
    depositPercent: 50,
    durationMins: 60,
    prepInstructions:
      "8–10 hours overnight fasting required (water only). Avoid alcohol 24 hours prior.",
  },
  {
    id: "dental_scaling",
    name: "Dental Scaling & Polishing",
    totalNgn: 30000,
    depositNgn: 15000,
    depositPercent: 50,
    durationMins: 45,
    prepInstructions:
      "Brush normally before your visit. Arrive 10 minutes early for intake.",
  },
  {
    id: "ultrasound",
    name: "Abdominal / Pelvic Ultrasound",
    totalNgn: 25000,
    depositNgn: 12500,
    depositPercent: 50,
    durationMins: 30,
    prepInstructions:
      "Drink 3–4 glasses of water 1 hour prior (full bladder needed for pelvic scan).",
  },
];

export const DAILY_TIME_SLOTS = [
  "08:30",
  "09:30",
  "10:30",
  "11:30",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
] as const;

export function findService(input: string): ClinicService | undefined {
  const norm = input.trim().toLowerCase();
  return CLINIC_SERVICES.find(
    (s) =>
      s.id === norm ||
      s.name.toLowerCase() === norm ||
      s.name.toLowerCase().includes(norm)
  );
}

export function formatNgn(amountNgn: number): string {
  return `₦${amountNgn.toLocaleString("en-NG")}`;
}

export function isValidIsoDate(dateStr: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && !Number.isNaN(Date.parse(`${dateStr}T00:00:00Z`));
}

export function isSunday(dateStr: string): boolean {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return d.getUTCDay() === 0;
}

export function getTomorrowWatDate(now = new Date()): string {
  // Lagos WAT is UTC+1
  const watMs = now.getTime() + 60 * 60 * 1000 + 24 * 60 * 60 * 1000;
  const d = new Date(watMs);
  // If tomorrow is Sunday, advance to Monday
  if (d.getUTCDay() === 0) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

export function hoursUntilAppointment(
  dateStr: string,
  timeSlot: string,
  now = new Date()
): number {
  // Interpret clinic slot in WAT (UTC+1)
  const apptUtc = new Date(`${dateStr}T${timeSlot}:00+01:00`);
  return (apptUtc.getTime() - now.getTime()) / (1000 * 60 * 60);
}
