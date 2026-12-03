// Does a login session survive a new key token? token A -> login -> token B -> status call with (B, login)
require('dotenv').config({ quiet: true });
const { BASE_URL, PREFIX_URL, CONSUMER_KEY, CONSUMER_SECRET, MERCHANT_PHONE, MERCHANT_PASSWORD } = process.env;
const form = o => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));
const H = { 'Content-Type': 'application/x-www-form-urlencoded' };
const getKey = async () => (await (await fetch(`${BASE_URL}/token`, { method: 'POST', headers: { ...H, Authorization: `Basic ${Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString('base64')}` }, body: form({ grant_type: 'client_credentials' }) })).json()).access_token;
const status = async (key, api) => (await fetch(`${BASE_URL}/${PREFIX_URL}/1.0.0/thirdparty/merchant/checkQRPayment`, { method: 'POST', headers: { ...H, Token: `Bearer ${key}`, Authorization: `Bearer ${api}` }, body: form({ externalTransactionId: 'PROBE-NONE', referenceNumber: 'PROBE-NONE' }) })).text();
(async () => {
  const a = await getKey();
  const l = await (await fetch(`${BASE_URL}/${PREFIX_URL}/1.0.0/thirdparty/merchant/login`, { method: 'POST', headers: { ...H, Token: `Bearer ${a}` }, body: form({ phone: MERCHANT_PHONE, password: MERCHANT_PASSWORD }) })).json();
  const api = l.token.token;
  console.log('status with key A + login :', await status(a, api));
  const b = await getKey();
  console.log('second /token returned the same token:', a === b);
  console.log('status with key B + login :', await status(b, api));
  console.log('status with key A again   :', await status(a, api));
})();
