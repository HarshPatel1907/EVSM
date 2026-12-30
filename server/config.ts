export interface Config {
  production: boolean; demo: boolean; port: number; database: string; appUrl: string; simSpeed: number;
  razorpay: { keyId: string; keySecret: string; webhookSecret: string; api: string } | null;
  msg91: { authKey: string; templateId: string; api: string } | null;
  company: { name: string; gstin: string | null; supportEmail: string; supportPhone: string };
  adminPhones: string[]; trustProxy: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';
  const demo = env.DEMO_MODE ? env.DEMO_MODE === 'true' : !production;
  const razorpay = env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET ? {
    keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET ?? '', api: env.RAZORPAY_API ?? 'https://api.razorpay.com',
  } : null;
  const msg91 = env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID ? {
    authKey: env.MSG91_AUTH_KEY, templateId: env.MSG91_TEMPLATE_ID, api: env.MSG91_API ?? 'https://control.msg91.com',
  } : null;
  const appUrl = (env.APP_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:5173').replace(/\/$/, '');

  // Outside demo mode nothing is simulated, so refuse to start half-configured.
  if (!demo) {
    const missing = [
      !razorpay && 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET',
      razorpay && !razorpay.webhookSecret && 'RAZORPAY_WEBHOOK_SECRET',
      !msg91 && 'MSG91_AUTH_KEY and MSG91_TEMPLATE_ID',
      !(env.APP_URL || env.RENDER_EXTERNAL_URL) && 'APP_URL',
    ].filter(Boolean);
    if (missing.length) throw new Error(`Live mode needs: ${missing.join(', ')}. Set them, or set DEMO_MODE=true.`);
  }
  // The built-in database is a folder on this machine, which most hosts wipe on every deploy.
  if (production && !env.DATABASE_URL) throw new Error('Set DATABASE_URL to your Supabase connection string. In the Supabase dashboard: Connect, then Session pooler.');
  return {
    production, demo, razorpay, msg91, appUrl,
    port: Number(env.PORT || 4000),
    database: env.DATABASE_URL || 'data/postgres',
    simSpeed: Number(env.SIM_SPEED || 60),
    company: {
      name: env.COMPANY_NAME || 'Zapstation', gstin: env.COMPANY_GSTIN || null,
      supportEmail: env.SUPPORT_EMAIL || 'support@example.com', supportPhone: env.SUPPORT_PHONE ?? '',
    },
    adminPhones: (env.ADMIN_PHONES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: Number(env.TRUST_PROXY || (production ? 1 : 0)),
  };
}
