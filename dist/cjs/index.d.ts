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
     * Reuses cached tokens until they are close to expiry. Concurrent callers share one login.
     */
    authenticate(force?: boolean): Promise<void>;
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
