/** Sample stations for demo mode. The places are real parts of Ahmedabad; the stations, operators and reviews are made up. */
import type { Amenity, Connector } from '../shared/domain.ts';
import type { Ctx } from './lib.ts';

type P = [connector: Connector, kw: number, rupeesPerKwh: number, inService?: boolean];
const STATIONS: { name: string; landmark: string; address: string; lat: number; lng: number; operator: string; hours?: [number, number]; amenities: Amenity[]; ports: P[] }[] = [
  { name: 'EV Port, Jawahar Chowk', landmark: 'Opposite Jalaram Plaza', address: 'Jawahar Chowk, Maninagar, Ahmedabad 380008', lat: 22.9971, lng: 72.6031, operator: 'EV Port', amenities: ['parking', 'cafe', 'restroom', 'security'], ports: [['CCS2', 60, 21], ['CCS2', 60, 21], ['TYPE2', 7.4, 14]] },
  { name: 'Riverfront Fast Charge', landmark: 'Near Ellis Bridge', address: 'Sabarmati Riverfront Road West, Ahmedabad 380006', lat: 23.0236, lng: 72.5714, operator: 'Riverfront Energy', amenities: ['parking', 'restroom', 'accessible', 'security'], ports: [['CCS2', 120, 24], ['CCS2', 120, 24], ['CCS2', 50, 20], ['CHADEMO', 50, 20], ['TYPE2', 22, 15]] },
  { name: 'SG Highway Hub', landmark: 'Beside Thaltej underpass', address: 'Sarkhej-Gandhinagar Highway, Thaltej, Ahmedabad 380054', lat: 23.0497, lng: 72.5117, operator: 'Hub Mobility', amenities: ['parking', 'cafe', 'restroom', 'wifi', 'covered'], ports: [['CCS2', 180, 26], ['CCS2', 180, 26], ['CCS2', 60, 21], ['CCS2', 60, 21], ['TYPE2', 11, 14], ['TYPE2', 11, 14]] },
  { name: 'Vastrapur Lake Parking', landmark: 'Gate 2, lake side', address: 'Vastrapur Lake Road, Ahmedabad 380015', lat: 23.0384, lng: 72.5290, operator: 'City Park & Charge', hours: [360, 1380], amenities: ['parking', 'shopping', 'accessible'], ports: [['TYPE2', 7.4, 12], ['TYPE2', 7.4, 12], ['LECCS', 3.3, 11], ['LECCS', 3.3, 11]] },
  { name: 'Navrangpura Charge Point', landmark: 'Behind the bus stand', address: 'CG Road, Navrangpura, Ahmedabad 380009', lat: 23.0365, lng: 72.5611, operator: 'EV Port', amenities: ['cafe', 'wifi', 'shopping'], ports: [['CCS2', 30, 18], ['TYPE2', 7.4, 13]] },
  { name: 'Maninagar Station East', landmark: 'Railway station exit', address: 'Station Road, Maninagar East, Ahmedabad 380008', lat: 22.9985, lng: 72.6120, operator: 'City Park & Charge', amenities: ['parking', 'security'], ports: [['GBT', 15, 15], ['CCS2', 30, 18, false]] },
  { name: 'Bopal Crossroads', landmark: 'Next to the ring road flyover', address: 'Bopal Circle, SP Ring Road, Ahmedabad 380058', lat: 23.0333, lng: 72.4634, operator: 'Hub Mobility', hours: [420, 1320], amenities: ['parking', 'restroom', 'covered'], ports: [['CCS2', 60, 19], ['TYPE2', 22, 14]] },
  { name: 'Airport Road Plaza', landmark: 'Five minutes from Terminal 1', address: 'Airport Road, Hansol, Ahmedabad 380003', lat: 23.0680, lng: 72.6180, operator: 'Riverfront Energy', amenities: ['parking', 'cafe', 'restroom', 'wifi', 'security', 'accessible'], ports: [['CCS2', 120, 25], ['CCS2', 60, 22], ['CHADEMO', 50, 21]] },
];
const REVIEWS: [station: number, name: string, rating: number, comment: string][] = [
  [1, 'Aditya Shah', 5, 'Port was free at the exact time I booked. In and out before work.'],
  [1, 'Rina Desai', 4, 'Good café next door. The bay markings could be clearer at night.'],
  [2, 'Karan Mehta', 5, 'Took the Nexon from 20 to 80 while we walked along the river.'],
  [3, 'Rina Desai', 5, 'Fast, covered, and there is a clean restroom. My usual stop.'],
  [3, 'Meera Iyer', 4, 'Busy on Sunday evenings, so book ahead.'],
  [5, 'Karan Mehta', 3, 'Works fine but there are only two ports.'],
];

export function seedDemo(ctx: Ctx): void {
  const { db } = ctx;
  if (db.prepare('SELECT 1 FROM stations').get()) return;
  db.transaction(() => {
    STATIONS.forEach((s, i) => {
      const sid = db.prepare(`INSERT INTO stations (name, landmark, address, city, lat, lng, operator, phone, open_min, close_min, amenities, created_at, photo)
        VALUES (?, ?, ?, 'Ahmedabad', ?, ?, ?, '', ?, ?, ?, ?, ?)`).run(s.name, s.landmark, s.address, s.lat, s.lng, s.operator, s.hours?.[0] ?? null, s.hours?.[1] ?? null, JSON.stringify(s.amenities), ctx.now(), i % 2 ? '/demo/station-2.webp' : '/demo/station-1.webp').lastInsertRowid;
      s.ports.forEach(([connector, kw, price, ok = true], j) => {
        // Fixed, guessable codes such as DEMQ12, so the demo can be driven without a printed sticker.
        db.prepare('INSERT INTO ports (station_id, label, connector, power_kw, tariff_paise, in_service, code) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(sid, `Port ${j + 1}`, connector, kw, price * 100, ok ? 1 : 0, `DEMQ${i + 1}${j + 1}`);
      });
    });
    const users = new Map<string, number>();
    REVIEWS.forEach(([sid, name, rating, comment], i) => {
      if (!users.has(name)) users.set(name, Number(db.prepare('INSERT INTO users (phone, name, created_at) VALUES (NULL, ?, ?)').run(name, ctx.now()).lastInsertRowid));
      db.prepare('INSERT INTO reviews (user_id, station_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?)').run(users.get(name), sid, rating, comment, ctx.now() - (i + 2) * 86_400_000);
    });
  })();
}
