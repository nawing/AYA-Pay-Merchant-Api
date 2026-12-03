# 📘 AYA Pay Merchant API Integration Documentation (APIM)

An unofficial, personal-use TypeScript API integration package for connecting AYAPay Merchant's MMQR functionalities into Node.js applications.
It provides a simple class-based wrapper around the AYAPay REST API, handling authentication, token management, dynamic QR generation, status checking, and refunds.

> **Disclaimer:** This is an unofficial, community-driven integration package intended for personal reuse. It is not affiliated with, endorsed by, or maintained by AYA Bank.

## 🚀 Installation

Install the package via npm:

```bash
npm install @mmpay/aya-mmqr --save
```


## Implementation IDEA
```javascript
import { AYAPayMerchantApi, InstanceOptions } from '@mmpay/aya-mmqr';

const options: InstanceOptions = {
  baseUrl: 'https://sandboxxxxx.aya-payx.com/api', // <<< Request AYA Team. I cannot disclose here for security reasons
  prefixUrl: 'xxx',  // <<< Request AYA Team. I cannot disclose here for security reasons
  consumerKey: 'YOUR_CONSUMER_KEY',
  consumerSecret: 'YOUR_CONSUMER_SECRET',
  decryptionKey: 'YOUR_DECRYPTION_KEY_32_BYTES',
  phone: 'MERCHANT_APP_PHONE_NUMBER',
  password: 'MERCHANT_APP_PASSWORD', // Password Or Pincode
};

const ayaPayClient = AYAPayMerchantApi(options);

// DEVELOPMENT QR
const qrResponse = await ayaPayClient.requestQR({
  amount: 5000,
  currency: 'MMK',
  externalTransactionId: 'ORD-' + new Date().getTime(),
  serviceCode: 'xxx-qr', // << I cannot disclose all of these ENUM for security reasons, Please ask merchant onboarding teams
  // externalAdditionalData: optional
})
console.log(qrResponse)

const qrStatusResponse = await ayaPayClient.paymentStatusQR({
  referenceNumber: qrResponse.data.referenceNumber,
  externalTransactionId: qrResponse.data.externalTransactionId,
})
console.log(qrStatusResponse)


const omResponse = await ayaPayClient.requestPush({
  amount: 5000,
  currency: 'MMK',
  externalTransactionId: 'ORD-' + new Date().getTime(),
  serviceCode: 'xxx-om', // << I cannot disclose all of these ENUM for security reasons, Please ask merchant onboarding teams
  // externalAdditionalData: optional
})
console.log(omResponse)

const omStatusResponse = await ayaPayClient.paymentStatusPush({
  referenceNumber: omResponse.data.referenceNumber,
  externalTransactionId: omResponse.data.externalTransactionId,
})
console.log(omStatusResponse)
```

## 📝 SDK Configuration

### `InstanceOptions`

| Property | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `baseUrl` | `string` | **Yes** | AYA Pay API base URL (ask the AYA team). |
| `prefixUrl` | `string` | **Yes** | API path prefix (ask the AYA team). |
| `consumerKey` | `string` | **Yes** | Merchant consumer key (used for the Basic token). |
| `consumerSecret` | `string` | **Yes** | Merchant consumer secret (used for the Basic token). |
| `decryptionKey` | `string` | **Yes** | 32-byte AES-256-ECB key for decrypting callbacks. |
| `phone` | `string` | **Yes** | Merchant app phone number. |
| `password` | `string` | **Yes** | Merchant app password or PIN. |
| `redis` | `SharedRedis` | No | Redis client (ioredis / `@fastify/redis`) to share one AYA session across instances. See below. |
| `redisKeyPrefix` | `string` | No | Prefix for the Redis keys (default `aya-mmqr`). |

Create **one client per merchant account** and reuse it; it caches tokens internally.

---

## 🔑 Authentication and Token Management

Authentication is automatic. You never call `getToken` or `login` yourself (they are private).
Every payment / status call:

1. Gets a **Key Token** (`/token`, client credentials → `Token` header) and logs in for an **API Token** (`/thirdparty/merchant/login` → `Authorization` header) when needed.
2. Caches both tokens until 1 minute before AYA's reported expiry: the Key Token lasts **60 minutes**, the login **7 days**.
   When the Key Token expires only `/token` is called again; a new Key Token does **not** need a new login.
   The SDK logs in again only when the login expires or AYA rejects it (e.g. `8013`, after another login on the same merchant account).
3. Retries token / login requests up to **3 times** (0.5 s, 1 s backoff) if AYA fails or answers without a token.
4. If a call fails because the session is gone, it logs in again and retries the call. If that is rejected too, it logs in once more without reusing the shared session, and retries a last time. This covers HTTP `401`/`403`, AYA error code `8013` ("Your session has expired, please login again.", returned with HTTP 200) and messages mentioning token / expired / unauthorized.
5. Concurrent calls share a single login.
6. If AYA's gateway throttles a request (HTTP `429`, code `900803` "Message throttled out"), the SDK waits 1 s (or `Retry-After`, max 3 s) and retries it **once**. The throttle quota is per consumer key, so every service using the same key shares it.

To force a fresh login manually:

```javascript
await ayaPayClient.authenticate(true);
```

### Running several instances on one key

AYA allows one active session per merchant login, so separate instances that each log in keep expiring each other (error `8013`) and multiply token traffic against the per-key throttle.
Pass the same Redis to every instance:

```javascript
import Redis from 'ioredis';

const ayaPayClient = AYAPayMerchantApi({ ...options, redis: new Redis(process.env.REDIS_URI) });
```

- Instances with the same `consumerKey` + merchant `phone` share one session (Redis key `aya-mmqr:session:<hash>`; no secrets in the key). URLs are not part of it, and `09…`, `959…` and `+959…` are the same phone, so differently written settings still share.
- Only one instance logs in at a time (Redis lock, 15 s); the others wait up to 10 s and reuse its tokens.
- After an `8013`, an instance logs in again only if no one has already replaced the rejected token, so a session kill causes one login, not one per instance.
- If Redis is unavailable, each instance falls back to logging in on its own.


### Errors

Every failed AYA call throws `AYAPayError`:

| Property | Description |
| :--- | :--- |
| `step` | Which call failed (`getToken`, `login`, `requestQR`, ...). |
| `status` | HTTP status, if a response arrived. |
| `ayaCode` | AYA's `err` / `code` value. |
| `ayaMessage` | AYA's message. |
| `responseBody` | Raw parsed response. |

Each HTTP request times out after **15 s**.

```javascript
import { AYAPayError } from '@mmpay/aya-mmqr';

try {
  await ayaPayClient.requestQR({ ... });
} catch (e) {
  if (e instanceof AYAPayError) console.error(e.step, e.ayaCode, e.ayaMessage);
}
```

---

## 💳 Payment Methods

### 1. `requestQR(options: PaymentCreateRequest)`

Generates a QR code for a customer to scan and pay.

| Parameter | Type | Description |
| :--- | :--- | :--- |
| `options` | `PaymentCreateRequest` | Object containing payment details. |

### 2. `requestPush(options: PaymentCreateRequest)`

Initiates a payment by sending a push notification request to the customer's payment app.

| Parameter | Type | Description |
| :--- | :--- | :--- |
| `options` | `PaymentCreateRequest` | Object containing payment details. |

#### `PaymentCreateRequest` (Parameters for QR/Push)

| Property | Type | Description |
| :--- | :--- | :--- |
| `amount` | `number` | Transaction amount. |
| `currency` | `string` | Currency code (e.g., `'MMK'`). |
| `externalTransactionId` | `string` | **Unique ID** from the merchant's system. |
| `serviceCode` | `string` | Merchant's service code. |
| `externalAdditionalData` | `string` | Optional field for extra merchant data. |

#### `PaymentCreateResponse` (Success Response)

| Property | Type | Description |
| :--- | :--- | :--- |
| `data.qrdata` | `string` | (QR) Raw QR code string. |
| `data.mmqrdata` | `string` | (QR) Myanmar QR code string. |
| `data.referenceNumber` | `string` | **Unique** transaction reference number from AYA Pay. |
| `data.amount` | `string` | Transaction amount confirmed. |
| `data.expiredAt` | `string` | Timestamp when the payment request expires. |

---

## 🔍 Status Check Methods

### 1. `paymentStatusQR(options: PaymentStatusRequest)`

Checks the status of a previously requested QR payment.

### 2. `paymentStatusPush(options: PaymentStatusRequest)`

Checks the status of a previously requested Push payment.

#### `PaymentStatusRequest` (Parameters for Status Check)

| Property | Type | Description |
| :--- | :--- | :--- |
| `referenceNumber` | `string` | The AYA Pay unique transaction reference number. |
| `externalTransactionId` | `string` | The merchant's unique transaction ID. |

#### `PaymentStatusResponse` (Success Response)

| Property | Type | Description |
| :--- | :--- | :--- |
| `status` | `string` | The transaction status (e.g., `'PENDING'`, `'SUCCESS'`, `'FAILED'`). |
| `transRefId` | `string` | Alias for the AYA Pay transaction ID. |
| `err` | `number` | Error code (0 for success). |

---

## 🔔 Callback Verification

This utility method is used by the merchant's callback endpoint to securely decrypt the transaction result payload sent by the AYA Pay system.

### `verifyCallback(options: CallbackEncoded)`

Decrypts the Base64-encoded, encrypted payload using AES-256-ECB with the configured `decryptionKey`.

| Parameter | Type | Description |
| :--- | :--- | :--- |
| `options.paymentResult` | `string` | The encrypted and Base64-encoded payment payload from the callback body. |
| `options.refundResult` | `string` | The encrypted refund payload (if applicable). |
| `options.externalTransactionId` | `string` | The merchant's unique ID for context. |

| Returns | Type | Description |
| :--- | :--- | :--- |
| `Promise<CallbackDecoded>` | The raw, decrypted JSON string of the transaction result. **Must be parsed** into an object for use. |

### Decryption Example

```javascript
// Example handler for the merchant's callback endpoint (e.g., /api/payment/callback)

async function handleCallback(encodedBody) {
  try {
    const decryptedPayload = await ayaPayClient.verifyCallback(encodedBody);
    // The result is a JSON string, which must be parsed
    const paymentResult = JSON.parse(decryptedPayload as string);
    // Process paymentResult (e.g., update order status)
    console.log('Decrypted Status:', paymentResult.status);

  } catch (error) {
    console.error('Decryption Failed:', error);
  }
}
```
