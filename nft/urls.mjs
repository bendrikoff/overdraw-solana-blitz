export function publicUrl(value, field) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Provide a public HTTPS URL in ${field}.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash ||
      !url.hostname.includes('.') || /(?:\.local(?:host)?|\.internal)$/.test(url.hostname) ||
      /^(?:127|10|0)\.|^192\.168\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\./.test(url.hostname)) {
    throw new Error(`${field} requires a public HTTPS URL without credentials or a fragment.`);
  }
  return url.href;
}
