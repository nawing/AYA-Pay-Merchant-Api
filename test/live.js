// Live check against AYA (with merchant login). Fill .env, then: bun run build && bun test/live.js
const { AYAPayMerchantApi, AYAPayError } = require('../dist/cjs/index');
require('dotenv').config();

const required = ['BASE_URL', 'PREFIX_URL', 'CONSUMER_KEY', 'CONSUMER_SECRET', 'DECRYPTION_KEY', 'SERVICE_CODE', 'MERCHANT_PHONE', 'MERCHANT_PASSWORD'];
const missing = required.filter(k => !process.env[k]);
if (missing.length) {
  console.error(`Missing env vars: ${missing.join(', ')}`);
  process.exit(1);
}

// Log each AYA request (URL + which auth headers were sent), never the token values
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const headers = Object.keys(init.headers || {}).filter(h => h !== 'Content-Type');
  const res = await realFetch(url, init);
  console.log(`  -> ${String(url).replace(process.env.BASE_URL, '<BASE_URL>')} [${headers.join(', ')}] HTTP ${res.status}`);
  return res;
};

const aya = AYAPayMerchantApi({
  baseUrl: process.env.BASE_URL,
  prefixUrl: process.env.PREFIX_URL,
  consumerKey: process.env.CONSUMER_KEY,
  consumerSecret: process.env.CONSUMER_SECRET,
  decryptionKey: process.env.DECRYPTION_KEY,
  phone: process.env.MERCHANT_PHONE,
  password: process.env.MERCHANT_PASSWORD,
});

const qrOnce = async label => {
  const t = performance.now();
  const qr = await aya.requestQR({
    amount: 1000,
    currency: 'MMK',
    externalTransactionId: 'TEST-' + Date.now(),
    serviceCode: process.env.SERVICE_CODE,
    MMQR: true,
    timelimit: 5,
  });
  console.log(JSON.stringify(qr, null, 2));
  console.log(`${label}: err=${qr.err} message=${qr.message} ref=${qr.data?.referenceNumber} (${(performance.now() - t).toFixed(0)} ms)`);
  return qr;
};

(async () => {
  try {
    console.log('requestQR #1 (expect /token, login, then requestQR):');
    const qr = await qrOnce('  result');
    console.log('requestQR #2 (expect no /token or login, cached):');
    await qrOnce('  result');
    console.log('paymentStatusQR:');
    const st = await aya.paymentStatusQR({
      referenceNumber: qr.data?.referenceNumber,
      externalTransactionId: qr.data?.externalTransactionId,
    });
    console.log(`  result: err=${st.err} message=${st.message} status=${st.data?.status ?? st.status}`);
  } catch (e) {
    if (e instanceof AYAPayError) console.error('FAILED:', e.message);
    else console.error('FAILED:', e);
    process.exit(1);
  }
})();
