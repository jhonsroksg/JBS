// La URI otpauth contiene el secreto del factor. No enviarla a servicios externos.
export function localMfaQr(value) {
  return typeof value === 'string' && /^data:image\/(?:svg\+xml|png)[;,]/i.test(value) ? value : null;
}
