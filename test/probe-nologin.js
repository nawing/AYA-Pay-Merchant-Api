// One /token request, then requestQR with that token in different header layouts. No merchant login.
require('dotenv').config({ quiet: true });
const { BASE_URL, PREFIX_URL, CONSUMER_KEY, CONSUMER_SECRET, SERVICE_CODE } = process.env;

const form = o => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));

(async () => {
  const basic = Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString('base64');
  const tr = await fetch(`${BASE_URL}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basic}` },
    body: form({ grant_type: 'client_credentials' }),
  });
  const tj = await tr.json();
  console.log(`/token HTTP ${tr.status}: token_type=${tj.token_type} expires_in=${tj.expires_in} scope=${tj.scope} access_token=${tj.access_token ? '<received>' : 'MISSING'}`);
  if (!tj.access_token) return console.log(tj);
  const t = tj.access_token;

  const variants = {
    'Token only': { Token: `Bearer ${t}` },
    'Authorization only': { Authorization: `Bearer ${t}` },
    'Token + Authorization': { Token: `Bearer ${t}`, Authorization: `Bearer ${t}` },
  };
  for (const [name, h] of Object.entries(variants)) {
    const r = await fetch(`${BASE_URL}/${PREFIX_URL}/1.0.0/thirdparty/merchant/v2/requestQRPayment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...h },
      body: form({ amount: 1000, currency: 'MMK', externalTransactionId: 'TEST-' + Date.now(), serviceCode: SERVICE_CODE, MMQR: true, timelimit: 5 }),
    });
    const text = await r.text();
    console.log(`\n=== requestQR [${name}] HTTP ${r.status} ===\n${text}`);
  }
})();
