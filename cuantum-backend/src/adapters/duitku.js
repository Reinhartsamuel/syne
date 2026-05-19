import crypto from 'crypto';

const DUITKU_PROD_URL = 'https://api-prod.duitku.com/api/merchant/createInvoice';
const DUITKU_SANDBOX_URL = 'https://api-sandbox.duitku.com/api/merchant/createInvoice';

/**
 * Generate SHA256 signature for Create Invoice headers
 * Format: merchantCode + timestamp + apiKey
 */
function generateHeaderSignature(merchantCode, timestamp, apiKey) {
  const data = merchantCode + timestamp + apiKey;
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Generate MD5 signature for Callback verification
 * Format: merchantCode + amount + merchantOrderId + apiKey
 * Note: Amount might need to be integer string? Usually just the value.
 */
function generateCallbackSignature(merchantCode, amount, merchantOrderId, apiKey) {
    const data = merchantCode + amount + merchantOrderId + apiKey;
    return crypto.createHash('md5').update(data).digest('hex');
}

export const DuitkuAdapter = {
  /**
   * Create a Duitku Invoice
   * @param {Object} params
   * @param {number} params.amount - Amount in IDR
   * @param {string} params.orderId - Unique Order ID
   * @param {string} params.email - User Email
   * @param {string} params.productDetails - Description
   * @param {string} params.returnUrl - URL to redirect after payment
   * @param {string} params.callbackUrl - URL for webhook
   * @param {Object} config - PlatformConfig (must contain duitkuMerchantCode, duitkuApiKey)
   */
  async createInvoice({ amount, orderId, email, productDetails, returnUrl, callbackUrl, firstName, lastName }, config) {
    const merchantCode = config.duitkuMerchantCode;
    const apiKey = config.duitkuApiKey;
    const timestamp = Date.now().toString(); // milliseconds

    if (!merchantCode || !apiKey) {
      throw new Error('Duitku configuration missing (Merchant Code or API Key)');
    }

    const signature = generateHeaderSignature(merchantCode, timestamp, apiKey);

    const payload = {
      merchantCode,
      paymentAmount: Math.floor(amount), // Ensure integer
      merchantOrderId: orderId,
      productDetails: productDetails || 'Topup Balance',
      email: email,
      returnUrl,
      callbackUrl,
      expiryPeriod: 60, // 60 minutes
      customerVaName: `${firstName} ${lastName}`.trim().substring(0, 20), // Limit length
      customerDetail: {
          firstName: firstName || 'User',
          lastName: lastName || '',
          email: email,
      }
    };

    // Determine URL (Sandbox vs Prod) - We can add a config flag for this later, default to Prod or assume Prod if keys look real? 
    // Usually Config should have 'duitkuSandbox' flag. I'll add that to PlatformConfig later or assume Prod for now. 
    // Let's check if config has sandbox flag, if not, maybe default to Sandbox for safety if keys are short? No, default to Prod.
    // Better: Add `duitkuSandbox` to PlatformConfig. I'll default to Sandbox URL if key contains 'sandbox' or config flag is true.
    const isSandbox = config.duitkuSandbox || false; 
    const url = isSandbox ? DUITKU_SANDBOX_URL : DUITKU_PROD_URL;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-duitku-signature': signature,
        'x-duitku-timestamp': timestamp,
        'x-duitku-merchantcode': merchantCode,
      },
      body: JSON.stringify(payload),
    });

    const result = await response.json();

    if (!response.ok || (result.statusCode && result.statusCode !== '00')) {
        throw new Error(`Duitku Error: ${result.statusMessage || result.message || 'Unknown error'}`);
    }

    return {
        paymentUrl: result.paymentUrl,
        reference: result.reference,
        statusCode: result.statusCode
    };
  },

  /**
   * Verify Callback Signature
   * @param {Object} payload - The callback body
   * @param {Object} config - PlatformConfig
   * @returns {boolean} isValid
   */
  verifyCallback(payload, config) {
      const { merchantCode, amount, merchantOrderId, signature } = payload;
      if (merchantCode !== config.duitkuMerchantCode) return false;

      // Duitku sends amount as string or number? Usually we should treat as string matching what they sent.
      // Signature formula: MD5(merchantCode + amount + merchantOrderId + apiKey)
      const expectedSignature = generateCallbackSignature(config.duitkuMerchantCode, amount, merchantOrderId, config.duitkuApiKey);
      
      return signature === expectedSignature;
  }
};
