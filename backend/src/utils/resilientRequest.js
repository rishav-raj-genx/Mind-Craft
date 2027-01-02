const sleep = (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds));

const getProviderStatus = (error) => {
  const raw = error?.providerStatus ?? error?.status ?? error?.response?.status ?? error?.statusCode ?? null;
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
};

const isTimeoutCode = (error) => (
  error?.code === 'PROVIDER_TIMEOUT'
  || error?.code === 'SARVAM_TIMEOUT'
  || error?.code === 'ECONNABORTED'
  || error?.code === 'ETIMEDOUT'
  || error?.name === 'AbortError'
  || error?.cause?.name === 'AbortError'
);

const isRetryableError = (error) => {
  const status = getProviderStatus(error);
  // Do NOT retry permanent 4xx client errors (bad request, auth failure, forbidden, not found, payload too large)
  if (status && [400, 401, 403, 404, 413, 415].includes(status)) {
    return false;
  }
  if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return false;
  }
  if (isTimeoutCode(error)) {
    return true;
  }
  if (!status) {
    const code = error?.code || error?.cause?.code || '';
    const msg = String(error?.message || '').toLowerCase();
    return Boolean(
      error?.request
      || code === 'ERR_NETWORK'
      || code === 'ECONNRESET'
      || code === 'UND_ERR_CONNECT_TIMEOUT'
      || msg.includes('fetch failed'),
    );
  }
  return status === 408 || status === 429 || status >= 500;
};

const normalizeProviderError = (error, {
  provider = 'external-provider',
  operation = 'request',
} = {}) => {
  const status = getProviderStatus(error);
  const timedOut = isTimeoutCode(error)
    || Boolean(error?.message?.toLowerCase().includes('timeout'))
    || Boolean(error?.message?.toLowerCase().includes('timed out'));
  const responseBody = error?.response?.data;
  const providerMessage = responseBody?.message || responseBody?.error;

  const normalized = new Error(
    timedOut
      ? `${provider} ${operation} timed out`
      : providerMessage || error?.message || `${provider} ${operation} failed`,
  );
  normalized.name = 'ProviderRequestError';
  normalized.provider = provider;
  normalized.operation = operation;
  normalized.statusCode = timedOut ? 504 : (status >= 500 || !status ? 503 : status);
  normalized.providerStatus = status;
  normalized.retryable = isRetryableError(error);
  normalized.code = timedOut ? 'PROVIDER_TIMEOUT' : (error?.code || `PROVIDER_HTTP_${status || 'NETWORK'}`);
  normalized.cause = error;
  return normalized;
};

async function requestWithRetry(operation, options = {}) {
  const {
    attempts = 1,
    baseDelayMs = 250,
    maxDelayMs = 3000,
    provider = 'external-provider',
    operationName = 'request',
    shouldRetry = isRetryableError,
  } = options;

  let lastError;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = normalizeProviderError(error, {
        provider,
        operation: operationName,
      });

      if (attempt >= attempts || !shouldRetry(lastError)) {
        lastError.attempts = attempt;
        throw lastError;
      }

      const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * (2 ** (attempt - 1)));
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exponentialDelay * 0.25)));
      await sleep(exponentialDelay + jitter);
    }
  }

  throw lastError;
}

const isTimeoutError = (error) => isTimeoutCode(error);

const withAxiosTimeout = (config, timeoutMs) => ({
  ...config,
  timeout: timeoutMs,
});

module.exports = {
  isRetryableError,
  isTimeoutError,
  normalizeProviderError,
  requestWithRetry,
  withAxiosTimeout,
};
