'use strict';
// AWS Signature Version 4, for S3-compatible storage. No dependencies.
const crypto = require('node:crypto');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
// S3 path encoding: unreserved characters stay, everything else is percent-encoded; "/" separates segments
const encPath = (p) => p.split('/').map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');

// Returns the headers to send (Host, x-amz-date, x-amz-content-sha256, Authorization).
// opts: method, url (URL object), region, service, accessKey, secretKey, payloadHash (hex or 'UNSIGNED-PAYLOAD'),
//       s3Header (true to send and sign x-amz-content-sha256), date (Date, optional), extraHeaders (optional, signed too).
function sign(opts) {
  const { method, url, region, service, accessKey, secretKey, payloadHash } = opts;
  const now = opts.date || new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ''); // 20150830T123600Z
  const dateStamp = amzDate.slice(0, 8);
  const headers = { host: url.host, 'x-amz-date': amzDate, ...(opts.s3Header ? { 'x-amz-content-sha256': payloadHash } : {}), ...(opts.extraHeaders || {}) };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonicalHeaders = names.map((n) => `${n}:${String(headers[n]).trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const query = [...url.searchParams.entries()].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonicalRequest = [method, encPath(url.pathname || '/'), query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonicalRequest)].join('\n');
  const kDate = hmac('AWS4' + secretKey, dateStamp), kRegion = hmac(kDate, region), kService = hmac(kRegion, service), kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  const out = { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
  return out;
}
module.exports = { sign, encPath };
