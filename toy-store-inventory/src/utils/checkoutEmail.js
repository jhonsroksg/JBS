// La compra ya está registrada. Una respuesta ambigua nunca confirma el envío.
export async function requestCheckoutEmail(url, key, payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    if (!response.ok) return false;
    const result = await response.json();
    return result?.success === true && result?.email_sent === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
