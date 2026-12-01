"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.AYAPayError = void 0;
exports.AYAPayMerchantApi = AYAPayMerchantApi;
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
    constructor(options) {
        this.#baseUrl = options.baseUrl;
        this.#prefixUrl = options.prefixUrl;
        this.#consumerKey = options.consumerKey;
        this.#consumerSecret = options.consumerSecret;
        this.#decryptionKey = options.decryptionKey;
        this.#phone = options.phone;
        this.#password = options.password;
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
            throw new AYAPayError(step, 'request failed', { status: response.status, body: parsed });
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
        this.#keyTokenExpiresAt = Number(modifiedResponse.expiresIn) > 0
            ? Date.now() + Number(modifiedResponse.expiresIn) * 1000 - TOKEN_EXPIRY_MARGIN_MS
            : 0;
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
        const expiredAt = Date.parse(loginResponse.token.expiredAt);
        this.#apiTokenExpiresAt = Number.isFinite(expiredAt) ? expiredAt - TOKEN_EXPIRY_MARGIN_MS : 0;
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
     * Reuses cached tokens until they are close to expiry. Concurrent callers share one login.
     */
    async authenticate(force = false) {
        if (force)
            this.invalidateTokens();
        const now = Date.now();
        const keyValid = this.#keyToken && this.#keyTokenExpiresAt > now;
        const apiValid = this.#apiToken && this.#apiTokenExpiresAt > now;
        if (keyValid && apiValid)
            return;
        if (!this.#authInFlight) {
            this.#authInFlight = (async () => {
                try {
                    if (!keyValid) {
                        await this.getToken();
                        // a new key token needs a new login
                        this.#apiToken = '';
                        this.#apiTokenExpiresAt = 0;
                    }
                    await this.login();
                }
                catch (error) {
                    this.invalidateTokens();
                    throw error;
                }
            })().finally(() => {
                this.#authInFlight = null;
            });
        }
        return this.#authInFlight;
    }
    /**
     * authedPost: authenticated call. On 401/403 it re-authenticates once and retries.
     */
    async authedPost(step, path, body) {
        const url = `${this.#baseUrl}/${this.#prefixUrl}/1.0.0/thirdparty/merchant/${path}`;
        const call = () => this.post(step, url, {
            'Token': `Bearer ${this.#keyToken}`,
            'Authorization': `Bearer ${this.#apiToken}`,
        }, body);
        await this.authenticate();
        try {
            return await call();
        }
        catch (error) {
            if (error instanceof AYAPayError && (error.status === 401 || error.status === 403)) {
                await this.authenticate(true);
                return await call();
            }
            throw error;
        }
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
