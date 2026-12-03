"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AYAPayError = void 0;
exports.AYAPayMerchantApi = AYAPayMerchantApi;
exports.sessionIdFor = sessionIdFor;
const buffer_1 = require("buffer");
const crypto_1 = __importDefault(require("crypto"));
/**
 * @AYAPayMerchantApi
 * @param {InstanceOptions} options
 * @returns {AYAPayMerchantClass} A status message string.
 */
function AYAPayMerchantApi(options) {
    return new AYAPayMerchantClass({
        baseUrl: options.baseUrl,
        prefixUrl: options.prefixUrl,
        consumerKey: options.consumerKey,
        consumerSecret: options.consumerSecret,
        decryptionKey: options.decryptionKey,
        phone: options.phone,
        password: options.password,
        redis: options.redis,
        redisKeyPrefix: options.redisKeyPrefix,
    });
}
/**
 * @AYAPayError
 * Thrown for any failed call to AYA. Carries the step that failed,
 * the HTTP status and AYA's own response so the cause is visible.
 */
class AYAPayError extends Error {
    step;
    status;
    ayaCode;
    ayaMessage;
    responseBody;
    constructor(step, detail, info = {}) {
        const body = info.body;
        const ayaMessage = body && typeof body === 'object'
            ? (body.message ?? body.error_description ?? body.error ?? body.fault?.message)
            : undefined;
        const ayaCode = body && typeof body === 'object' ? (body.err ?? body.code ?? body.fault?.code) : undefined;
        const parts = [`[AYA ${step}] ${detail}`];
        if (info.status !== undefined)
            parts.push(`HTTP ${info.status}`);
        if (ayaCode !== undefined)
            parts.push(`code=${ayaCode}`);
        if (ayaMessage)
            parts.push(`message="${ayaMessage}"`);
        else if (typeof body === 'string' && body)
            parts.push(`body="${body.slice(0, 300)}"`);
        super(parts.join(' | '), info.cause !== undefined ? { cause: info.cause } : undefined);
        this.name = 'AYAPayError';
        this.step = step;
        this.status = info.status;
        this.ayaCode = ayaCode;
        this.ayaMessage = ayaMessage;
        this.responseBody = body;
    }
}
exports.AYAPayError = AYAPayError;
const REQUEST_TIMEOUT_MS = 15_000;
// Refresh tokens this long before AYA says they expire
const TOKEN_EXPIRY_MARGIN_MS = 60_000;
// Used only when AYA doesn't report an expiry (it reports 60 min for the key token, 7 days for the login)
const KEY_TOKEN_FALLBACK_MS = 50 * 60_000;
const API_TOKEN_FALLBACK_MS = 24 * 60 * 60_000;
// How many times to ask for a token when AYA answers without one
const TOKEN_ATTEMPTS = 3;
const TOKEN_RETRY_DELAY_MS = 500;
// AYA gateway throttle (HTTP 429, code 900803): wait this long (or Retry-After, capped) and retry once
const THROTTLE_RETRY_DELAY_MS = 1_000;
const THROTTLE_RETRY_MAX_DELAY_MS = 3_000;
// Shared session (Redis): how long a login lock is held, and how long other instances wait for it
const LOCK_TTL_MS = 15_000;
const LOCK_WAIT_MS = 10_000;
const LOCK_POLL_MS = 250;
const AUTH_ERROR_PATTERN = /token|unauthori[sz]ed|expired|invalid.?credential|not.?authenticated|login again/i;
// AYA error codes meaning the merchant session is gone (returned with HTTP 200)
const AUTH_ERROR_CODES = new Set(['8013']);
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
/**
 * AYA allows one session per merchant login, so the shared session is named after the account
 * (consumer key + merchant phone) and nothing else. URLs are left out on purpose: services that
 * spell the same AYA endpoint differently (trailing slash, http/https) must still share one
 * session, or each one's login ends the others' (err 8013). Phone numbers are compared by their
 * national digits, so 09..., 959... and +959... are the same account.
 */
function sessionIdFor(consumerKey, phone) {
    const digits = String(phone).replace(/\D/g, '');
    const national = digits.replace(/^(?:95|0)+/, '');
    return crypto_1.default.createHash('sha256')
        .update([String(consumerKey).trim(), national].join('|'))
        .digest('hex').slice(0, 16);
}
function expiryFrom(reportedExpiresAt, fallbackMs) {
    const now = Date.now();
    return Number.isFinite(reportedExpiresAt) && reportedExpiresAt - TOKEN_EXPIRY_MARGIN_MS > now
        ? reportedExpiresAt - TOKEN_EXPIRY_MARGIN_MS
        : now + fallbackMs;
}
async function withRetry(fn) {
    let lastError;
    for (let attempt = 1; attempt <= TOKEN_ATTEMPTS; attempt++) {
        try {
            return await fn();
        }
        catch (error) {
            lastError = error;
            // post() already waited and retried a throttle; hammering more only extends it
            if (error instanceof AYAPayError && error.status === 429)
                break;
            if (attempt < TOKEN_ATTEMPTS)
                await sleep(TOKEN_RETRY_DELAY_MS * attempt);
        }
    }
    throw lastError;
}
/**
 * @AYAPayMerchantClass
 */
class AYAPayMerchantClass {
    #baseUrl;
    #prefixUrl;
    #consumerKey;
    #consumerSecret;
    #decryptionKey;
    #phone;
    #password;
    #keyToken = '';
    #keyTokenExpiresAt = 0;
    #apiToken = '';
    #apiTokenExpiresAt = 0;
    #authInFlight = null;
    #redis;
    #sessionKey;
    #lockKey;
    constructor(options) {
        this.#baseUrl = options.baseUrl;
        this.#prefixUrl = options.prefixUrl;
        this.#consumerKey = options.consumerKey;
        this.#consumerSecret = options.consumerSecret;
        this.#decryptionKey = options.decryptionKey;
        this.#phone = options.phone;
        this.#password = options.password;
        this.#redis = options.redis;
        const id = sessionIdFor(options.consumerKey, options.phone);
        const prefix = options.redisKeyPrefix ?? 'aya-mmqr';
        this.#sessionKey = `${prefix}:session:${id}`;
        this.#lockKey = `${prefix}:login-lock:${id}`;
    }
    /**
     * basicToken
     * @returns
     */
    basicToken() {
        const rawString = `${this.#consumerKey}:${this.#consumerSecret}`;
        const buffer = buffer_1.Buffer.from(rawString);
        const base64String = buffer.toString('base64');
        return base64String;
    }
    /**
     * post: form-encoded POST with timeout, HTTP status check and safe JSON parsing.
     */
    async post(step, url, headers, body) {
        try {
            return await this.postOnce(step, url, headers, body);
        }
        catch (error) {
            if (!(error instanceof AYAPayError) || error.status !== 429)
                throw error;
            const retryAfterSec = Number(error.retryAfter);
            const delay = Number.isFinite(retryAfterSec) && retryAfterSec > 0
                ? Math.min(retryAfterSec * 1000, THROTTLE_RETRY_MAX_DELAY_MS)
                : THROTTLE_RETRY_DELAY_MS;
            await sleep(delay);
            return await this.postOnce(step, url, headers, body);
        }
    }
    async postOnce(step, url, headers, body) {
        const formBody = new URLSearchParams();
        Object.entries(body).forEach(([key, value]) => {
            if (value !== undefined)
                formBody.append(key, String(value));
        });
        let response;
        try {
            response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
                body: formBody,
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            });
        }
        catch (error) {
            const reason = error?.name === 'TimeoutError' ? `timed out after ${REQUEST_TIMEOUT_MS}ms` : `network error: ${error?.message ?? error}`;
            throw new AYAPayError(step, reason, { cause: error });
        }
        const text = await response.text();
        let parsed = text;
        try {
            parsed = text ? JSON.parse(text) : undefined;
        }
        catch {
            // keep raw text for the error message
        }
        if (!response.ok) {
            const error = new AYAPayError(step, 'request failed', { status: response.status, body: parsed });
            const retryAfter = response.headers.get('retry-after');
            if (retryAfter)
                Object.assign(error, { retryAfter });
            throw error;
        }
        if (parsed === undefined || typeof parsed !== 'object') {
            throw new AYAPayError(step, 'response is not JSON', { status: response.status, body: parsed });
        }
        return parsed;
    }
    /**
     * getToken
     * @returns {Promise<getTokenResponse>}
     */
    async getToken() {
        const originResponse = await this.post('getToken', `${this.#baseUrl}/token`, {
            'Authorization': `Basic ${this.basicToken()}`
        }, {
            grant_type: 'client_credentials'
        });
        if (!originResponse.access_token) {
            throw new AYAPayError('getToken', 'no access_token in response (check consumerKey/consumerSecret)', { body: originResponse });
        }
        const modifiedResponse = {
            accessToken: originResponse.access_token,
            scope: originResponse.scope,
            tokenType: originResponse.token_type,
            expiresIn: originResponse.expires_in,
        };
        this.#keyToken = modifiedResponse.accessToken;
        this.#keyTokenExpiresAt = expiryFrom(Number(modifiedResponse.expiresIn) > 0 ? Date.now() + Number(modifiedResponse.expiresIn) * 1000 : NaN, KEY_TOKEN_FALLBACK_MS);
        return modifiedResponse;
    }
    /**
     * login
     * @returns {Promise<loginResponse>}
     */
    async login() {
        const loginResponse = await this.post('login', `${this.#baseUrl}/${this.#prefixUrl}/1.0.0/thirdparty/merchant/login`, { 'Token': `Bearer ${this.#keyToken}` }, { phone: this.#phone, password: this.#password });
        if (!loginResponse?.token?.token) {
            throw new AYAPayError('login', 'no token in login response (check merchant phone/password or account status)', { body: loginResponse });
        }
        this.#apiToken = loginResponse.token.token;
        this.#apiTokenExpiresAt = expiryFrom(Date.parse(loginResponse.token.expiredAt), API_TOKEN_FALLBACK_MS);
        return loginResponse;
    }
    /**
     * invalidate cached tokens so the next call authenticates again
     */
    invalidateTokens() {
        this.#keyToken = '';
        this.#keyTokenExpiresAt = 0;
        this.#apiToken = '';
        this.#apiTokenExpiresAt = 0;
    }
    /**
     * authenticate
     * Reuses cached tokens until they are close to expiry. Concurrent callers share one refresh.
     * The key token (~60 min) is refreshed on its own; the merchant login (~7 days) is only redone
     * when it expires or AYA rejects it.
     */
    async authenticate(force = false, rejected, skipShared = false) {
        if (force) {
            rejected ??= { keyToken: this.#keyToken, apiToken: this.#apiToken };
            this.invalidateTokens();
        }
        if (this.localSessionValid())
            return;
        if (!this.#authInFlight) {
            this.#authInFlight = this.refreshSession(rejected, skipShared).finally(() => {
                this.#authInFlight = null;
            });
        }
        return this.#authInFlight;
    }
    keyTokenValid() {
        return !!this.#keyToken && this.#keyTokenExpiresAt > Date.now();
    }
    apiTokenValid() {
        return !!this.#apiToken && this.#apiTokenExpiresAt > Date.now();
    }
    localSessionValid() {
        return this.keyTokenValid() && this.apiTokenValid();
    }
    /**
     * Take whatever valid tokens the shared session holds (skipping ones AYA just rejected).
     * Returns true when we now have a complete session.
     */
    async adoptShared(rejected) {
        if (!this.#redis)
            return false;
        try {
            const raw = await this.#redis.get(this.#sessionKey);
            if (!raw)
                return false;
            const shared = JSON.parse(raw);
            const now = Date.now();
            if (shared.apiToken && shared.apiToken !== rejected?.apiToken && shared.apiTokenExpiresAt > now &&
                shared.apiTokenExpiresAt >= (this.apiTokenValid() ? this.#apiTokenExpiresAt : 0)) {
                this.#apiToken = shared.apiToken;
                this.#apiTokenExpiresAt = shared.apiTokenExpiresAt;
            }
            if (shared.keyToken && shared.keyToken !== rejected?.keyToken && shared.keyTokenExpiresAt > now &&
                shared.keyTokenExpiresAt >= (this.keyTokenValid() ? this.#keyTokenExpiresAt : 0)) {
                this.#keyToken = shared.keyToken;
                this.#keyTokenExpiresAt = shared.keyTokenExpiresAt;
            }
            return this.localSessionValid();
        }
        catch {
            return false; // Redis trouble: fall back to local refresh
        }
    }
    async refreshSession(rejected, skipShared = false) {
        if (!skipShared && await this.adoptShared(rejected))
            return;
        // Only one instance refreshes at a time; the others wait for its session
        let lockOwner = '';
        if (this.#redis) {
            const token = crypto_1.default.randomUUID();
            try {
                const ok = await this.#redis.set(this.#lockKey, token, 'PX', LOCK_TTL_MS, 'NX');
                if (ok) {
                    lockOwner = token;
                }
                else {
                    const deadline = Date.now() + LOCK_WAIT_MS;
                    while (Date.now() < deadline) {
                        await sleep(LOCK_POLL_MS);
                        if (await this.adoptShared(rejected))
                            return;
                    }
                    // lock holder is stuck: refresh ourselves
                }
            }
            catch {
                // Redis trouble: refresh locally
            }
        }
        try {
            // Someone may have published a session while we took the lock
            if (lockOwner && await this.adoptShared(rejected))
                return;
            await this.refreshMissing();
            await this.publishShared();
        }
        finally {
            if (lockOwner)
                await this.releaseLock(lockOwner);
        }
    }
    /** Fetch only what is missing: a new key token does not need a new login. */
    async refreshMissing() {
        if (!this.keyTokenValid())
            await withRetry(() => this.getToken());
        if (!this.apiTokenValid())
            await withRetry(() => this.login());
    }
    async publishShared() {
        if (!this.#redis)
            return;
        // Keep the session for the login's whole life; the key token inside it carries its own expiry
        const ttl = this.#apiTokenExpiresAt - Date.now();
        if (ttl <= 0)
            return;
        const session = {
            keyToken: this.#keyToken,
            keyTokenExpiresAt: this.#keyTokenExpiresAt,
            apiToken: this.#apiToken,
            apiTokenExpiresAt: this.#apiTokenExpiresAt,
        };
        try {
            await this.#redis.set(this.#sessionKey, JSON.stringify(session), 'PX', Math.floor(ttl));
        }
        catch {
            // not fatal: other instances will log in themselves
        }
    }
    async releaseLock(owner) {
        try {
            if (await this.#redis.get(this.#lockKey) === owner)
                await this.#redis.del(this.#lockKey);
        }
        catch {
            // lock expires on its own
        }
    }
    /**
     * authedPost: authenticated call. On 401/403 it re-authenticates once and retries.
     */
    isAuthError(error) {
        if (!(error instanceof AYAPayError))
            return false;
        if (error.status === 401 || error.status === 403)
            return true;
        if (error.ayaCode !== undefined && AUTH_ERROR_CODES.has(String(error.ayaCode)))
            return true;
        return AUTH_ERROR_PATTERN.test(`${error.ayaMessage ?? ''} ${typeof error.responseBody === 'string' ? error.responseBody : ''}`);
    }
    async authedPost(step, path, body) {
        const url = `${this.#baseUrl}/${this.#prefixUrl}/1.0.0/thirdparty/merchant/${path}`;
        const used = {};
        const call = async () => {
            used.keyToken = this.#keyToken;
            used.apiToken = this.#apiToken;
            const result = await this.post(step, url, {
                'Token': `Bearer ${this.#keyToken}`,
                'Authorization': `Bearer ${this.#apiToken}`,
            }, body);
            // AYA reports expired sessions in a 200 body (e.g. err 8013): turn that into an auth error
            const r = result;
            const code = r?.err ?? r?.code;
            if ((code !== undefined && AUTH_ERROR_CODES.has(String(code))) ||
                (typeof r?.message === 'string' && /session.*expired|login again/i.test(r.message))) {
                throw new AYAPayError(step, 'session expired', { status: 200, body: result });
            }
            return result;
        };
        await this.authenticate();
        try {
            return await call();
        }
        catch (error) {
            if (!this.isAuthError(error))
                throw error;
        }
        // Session gone: take a session someone else just logged in with, or log in
        await this.authenticate(true, { ...used });
        try {
            return await call();
        }
        catch (error) {
            if (!this.isAuthError(error))
                throw error;
        }
        // Rejected again (the shared session was stale too): log in ourselves, don't reuse Redis
        await this.authenticate(true, { ...used }, true);
        return await call();
    }
    /**
     * requestQR
     * @param {PaymentCreateRequest} options
     * ...
     * @returns {Promise<PaymentCreateResponse>}
     */
    async requestQR(options) {
        return this.authedPost('requestQR', 'v2/requestQRPayment', {
            amount: options.amount,
            currency: options.currency,
            externalTransactionId: options.externalTransactionId,
            externalAdditionalData: options.externalAdditionalData,
            serviceCode: options.serviceCode,
            MMQR: options.MMQR,
            timelimit: options.timelimit,
        });
    }
    /**
     * paymentStatusQR
     * ...
     */
    async paymentStatusQR(options) {
        return this.authedPost('paymentStatusQR', 'checkQRPayment', {
            externalTransactionId: options.externalTransactionId,
            referenceNumber: options.referenceNumber,
        });
    }
    /**
     * requestPush
     * ...
     */
    async requestPush(options) {
        return this.authedPost('requestPush', 'v2/requestPushPayment', {
            amount: options.amount,
            currency: options.currency,
            externalTransactionId: options.externalTransactionId,
            externalAdditionalData: options.externalAdditionalData,
            serviceCode: options.serviceCode,
        });
    }
    /**
     * paymentStatusPush
     * ...
     */
    async paymentStatusPush(options) {
        return this.authedPost('paymentStatusPush', 'checkRequestPayment', {
            externalTransactionId: options.externalTransactionId,
            referenceNumber: options.referenceNumber,
        });
    }
    /**
     * verifyCallback
     * ...
     */
    async verifyCallback(options) {
        try {
            if (!options.paymentResult)
                throw new Error("paymentResult is missing or undefined");
            const cipherRaw = buffer_1.Buffer.from(options.paymentResult, 'base64');
            const key = buffer_1.Buffer.from(this.#decryptionKey);
            const decipher = crypto_1.default.createDecipheriv('aes-256-ecb', key, null);
            let decrypted = decipher.update(cipherRaw, undefined, 'utf8');
            decrypted += decipher.final('utf8');
            const result = JSON.parse(decrypted);
            return result;
        }
        catch (error) {
            console.error(error);
            throw error;
        }
    }
    /**
     * verifyCallbackRefund
     * ...
     */
    async verifyCallbackRefund(options) {
        try {
            if (!options.refundResult)
                throw new Error("refundResult is missing or undefined");
            const cipherRaw = buffer_1.Buffer.from(options.refundResult, 'base64');
            const key = buffer_1.Buffer.from(this.#decryptionKey);
            const decipher = crypto_1.default.createDecipheriv('aes-256-ecb', key, null);
            let decrypted = decipher.update(cipherRaw, undefined, 'utf8');
            decrypted += decipher.final('utf8');
            const result = JSON.parse(decrypted);
            return result;
        }
        catch (error) {
            console.error(error);
            throw error;
        }
    }
}
