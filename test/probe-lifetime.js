// One /token + one login; print the lifetimes AYA reports (no token values).
require('dotenv').config({ quiet: true });
const { BASE_URL, PREFIX_URL, CONSUMER_KEY, CONSUMER_SECRET, MERCHANT_PHONE, MERCHANT_PASSWORD } = process.env;
const form = o => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));
(async () => {
  const basic = Buffer.from(`${CONSUMER_KEY}:${CONSUMER_SECRET}`).toString('base64');
  const tj = await (await fetch(`${BASE_URL}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${basic}` }, body: form({ grant_type: 'client_credentials' }) })).json();
  console.log(`key token: expires_in=${tj.expires_in}s (${(tj.expires_in / 60).toFixed(0)} min)`);
  const lj = await (await fetch(`${BASE_URL}/${PREFIX_URL}/1.0.0/thirdparty/merchant/login`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Token: `Bearer ${tj.access_token}` }, body: form({ phone: MERCHANT_PHONE, password: MERCHANT_PASSWORD }) })).json();
  const exp = lj?.token?.expiredAt;
  console.log(`login: err=${lj.err} message=${lj.message} expiredAt=${exp} -> ${exp ? ((Date.parse(exp) - Date.now()) / 60000).toFixed(1) + ' min from now' : 'n/a'}`);
  console.log('login response keys:', Object.keys(lj), 'token keys:', Object.keys(lj.token || {}));
})();
