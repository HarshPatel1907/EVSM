/** Charging curve used in demo mode: full power to 80%, then tapering to a fifth of it at 100%. */
export function simulate(startSoc: number, batteryKwh: number, maxKw: number, seconds: number) {
  const step = 10;
  let soc = startSoc, energyWh = 0, kw = 0;
  for (let t = 0; t < seconds && soc < 100; t += step) {
    kw = soc < 80 ? maxKw : maxKw * (1 - (0.8 * (soc - 80)) / 20);
    const dt = Math.min(step, seconds - t);
    const wh = Math.min((kw * 1000 * dt) / 3600, ((100 - soc) / 100) * batteryKwh * 1000);
    energyWh += wh;
    soc += (wh / (batteryKwh * 1000)) * 100;
    if (soc > 99.95) soc = 100;
  }
  return { soc, energyWh, powerKw: soc >= 100 ? 0 : kw || maxKw };
}
