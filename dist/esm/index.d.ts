import { CallbackDecoded, CallbackEncoded, getTokenResponse, loginResponse, PaymentCreateRequest, PaymentCreateResponse, PaymentStatusRequest, PaymentStatusResponse } from './types';
export { CallbackDecoded, CallbackEncoded, getTokenResponse, loginResponse, PaymentCreateRequest, PaymentCreateResponse, PaymentStatusRequest, PaymentStatusResponse };
/**
 * @InstanceOptions
 */
export interface InstanceOptions {
    baseUrl: string;
    prefixUrl: string;
    consumerKey: string;
    consumerSecret: string;
    decryptionKey: string;
    phone: string;
    password: string;
    /**
     * Optional Redis client (ioredis / @fastify/redis) to share one AYA session across instances
     * that use the same consumer key + merchant login. Without it each instance logs in on its own,
     * and AYA's single-session rule makes them expire each other (err 8013).
     */
    redis?: SharedRedis;
    /** Prefix for the Redis keys. Default 'aya-mmqr'. */
    redisKeyPrefix?: string;
}
/** Minimal Redis surface the SDK needs (ioredis-compatible). */
export interface SharedRedis {
    get(key: string): Promise<string | null>;
    set(key: string, value: string, ...args: any[]): Promise<unknown>;
    del(key: string): Promise<unknown>;
}
/**
 * @AYAPayMerchantApi
 * @param {InstanceOptions} options
 * @returns {AYAPayMerchantClass} A status message string.
 */
export declare function AYAPayMerchantApi(options: InstanceOptions): AYAPayMerchantClass;
/**
 * @AYAPayError
 * Thrown for any failed call to AYA. Carries the step that failed,
 * the HTTP status and AYA's own response so the cause is visible.
 */
export declare class AYAPayError extends Error {
    readonly step: string;
    readonly status?: number;
    readonly ayaCode?: number | string;
    readonly ayaMessage?: string;
    readonly responseBody?: unknown;
    constructor(step: string, detail: string, info?: {
        status?: number;
        body?: unknown;
        cause?: unknown;
    });
}
/**
 * AYA allows one session per merchant login, so the shared session is named after the account
 * (consumer key + merchant phone) and nothing else. URLs are left out on purpose: services that
 * spell the same AYA endpoint differently (trailing slash, http/https) must still share one
 * session, or each one's login ends the others' (err 8013). Phone numbers are compared by their
 * national digits, so 09..., 959... and +959... are the same account.
 */
export declare function sessionIdFor(consumerKey: string, phone: string): string;
interface RejectedTokens {
    keyToken?: string;
    apiToken?: string;
}
/**
 * @AYAPayMerchantClass
 */
declare class AYAPayMerchantClass {
    #private;
    constructor(options: InstanceOptions);
    /**
     * basicToken
     * @returns
     */
    private basicToken;
    /**
     * post: form-encoded POST with timeout, HTTP status check and safe JSON parsing.
     */
    private post;
    private postOnce;
    /**
     * getToken
     * @returns {Promise<getTokenResponse>}
     */
    private getToken;
    /**
     * login
     * @returns {Promise<loginResponse>}
     */
    private login;
    /**
     * invalidate cached tokens so the next call authenticates again
     */
    private invalidateTokens;
    /**
     * authenticate
     * Reuses cached tokens until they are close to expiry. Concurrent callers share one refresh.
     * The key token (~60 min) is refreshed on its own; the merchant login (~7 days) is only redone
     * when it expires or AYA rejects it.
     */
    authenticate(force?: boolean, rejected?: RejectedTokens, skipShared?: boolean): Promise<void>;
    private keyTokenValid;
    private apiTokenValid;
    private localSessionValid;
    /**
     * Take whatever valid tokens the shared session holds (skipping ones AYA just rejected).
     * Returns true when we now have a complete session.
     */
    private adoptShared;
    private refreshSession;
    /** Fetch only what is missing: a new key token does not need a new login. */
    private refreshMissing;
    private publishShared;
    private releaseLock;
    /**
     * authedPost: authenticated call. On 401/403 it re-authenticates once and retries.
     */
    private isAuthError;
    private authedPost;
    /**
     * requestQR
     * @param {PaymentCreateRequest} options
     * ...
     * @returns {Promise<PaymentCreateResponse>}
     */
    requestQR(options: PaymentCreateRequest): Promise<PaymentCreateResponse>;
    /**
     * paymentStatusQR
     * ...
     */
    paymentStatusQR(options: PaymentStatusRequest): Promise<PaymentStatusResponse>;
    /**
     * requestPush
     * ...
     */
    requestPush(options: PaymentCreateRequest): Promise<PaymentCreateResponse>;
    /**
     * paymentStatusPush
     * ...
     */
    paymentStatusPush(options: PaymentStatusRequest): Promise<PaymentStatusResponse>;
    /**
     * verifyCallback
     * ...
     */
    verifyCallback(options: CallbackEncoded): Promise<CallbackDecoded>;
    /**
     * verifyCallbackRefund
     * ...
     */
    verifyCallbackRefund(options: CallbackEncoded): Promise<CallbackDecoded>;
}
