import PDFDocument from 'pdfkit';
import { GST_RATE, type Booking } from '../shared/domain.ts';
import { istDate, istTime, type Ctx } from './lib.ts';

// The built-in PDF fonts have no rupee sign, so amounts are written as INR.
const inr = (paise: number) => `INR ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const latin = (s: string) => s.replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '?');

export function receiptPdf(ctx: Ctx, b: Booking, customer: { name: string; phone: string }): Promise<Buffer> {
  const { company } = ctx.config;
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: `Zapstation ${b.ref}` } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));

  const energyCost = b.session?.costPaise ?? 0;
  const total = energyCost + b.feePaise;
  const base = Math.round(total / (1 + GST_RATE));
  // Only a business with a GSTIN may call this a tax invoice.
  doc.fillColor('#0F1720').font('Helvetica-Bold').fontSize(22).text(latin(company.name));
  doc.fontSize(12).font('Helvetica').fillColor('#2E3A47').text(company.gstin ? `Tax invoice   GSTIN ${company.gstin}` : 'Charging receipt');
  doc.moveDown(1.5);

  const row = (label: string, value: string, bold = false) => {
    const y = doc.y;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(11).fillColor('#2E3A47').text(latin(label), 56, y, { width: 200 });
    const h1 = doc.y;
    doc.fillColor('#0F1720').text(latin(value), 260, y, { width: 279, align: 'right' });
    doc.y = Math.max(h1, doc.y) + 7;
  };
  const rule = () => { doc.moveTo(56, doc.y + 2).lineTo(539, doc.y + 2).strokeColor('#D5DDE5').stroke(); doc.y += 14; };

  row(company.gstin ? 'Invoice number' : 'Receipt number', b.ref);
  row('Date', `${istDate(b.session?.endedAt ?? b.startAt)} ${new Date(b.startAt).getUTCFullYear()}`);
  row('Customer', `${customer.name}, +91 ${customer.phone}`);
  row('Station', `${b.station.name}, ${b.station.address}`);
  row('Port', `${b.port.label}, ${b.port.powerKw} kW`);
  row('Vehicle', `${b.vehicle.name}, ${b.vehicle.regNo}`);
  rule();
  if (b.session) {
    row('Charged from', `${istTime(b.session.startedAt)}, ${istDate(b.session.startedAt)}`);
    row('Energy', `${(b.session.energyWh / 1000).toFixed(2)} kWh`);
    row('Rate, including GST', `${inr(b.tariffPaise)} per kWh`);
    row('Energy cost', inr(energyCost));
  }
  if (b.feePaise) row(b.status === 'no_show' ? 'Missed slot fee' : 'Late cancellation fee', inr(b.feePaise));
  rule();
  row('Amount before GST', inr(base));
  row(`GST at ${GST_RATE * 100}%`, inr(total - base));
  row('Total', inr(total), true);
  rule();
  row('Paid when booking', inr(b.amountPaise));
  row('Returned to wallet', inr(b.refundPaise));
  doc.moveDown(2).font('Helvetica').fontSize(9).fillColor('#5B6875').text(latin(`Questions? ${company.supportEmail}`), 56);
  doc.end();
  return done;
}

export function calendar(ctx: Ctx, b: Booking): string {
  const t = (n: number) => new Date(n).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const esc = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Zapstation//Booking//EN', 'BEGIN:VEVENT', `UID:${b.ref}@zapstation`, `DTSTAMP:${t(ctx.now())}`,
    `DTSTART:${t(b.startAt)}`, `DTEND:${t(b.endAt)}`, `SUMMARY:${esc(`EV charging at ${b.station.name}`)}`,
    `LOCATION:${esc(b.station.address)}`, `DESCRIPTION:${esc(`Booking ${b.ref}, ${b.port.label}. ${ctx.config.appUrl}/bookings/${b.id}`)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:EV charging soon', 'TRIGGER:-PT30M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}
