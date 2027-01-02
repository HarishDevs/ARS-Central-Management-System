// v1.132.0 (D-860): a person's mobile number as stored on their user record
// (users.whatsapp_number: digits only, with the country code, D-025), shown
// as text and as a tel: link. Anything that isn't 8–15 digits is treated as
// missing, so a bad value never becomes a link.
const DIGITS = /^\d{8,15}$/;

export function mobileDigits(value: string | null | undefined): string | null {
  const digits = (value ?? "").replace(/[\s()+-]/g, "");
  return DIGITS.test(digits) ? digits : null;
}

// "+91 98765 43210" for an Indian mobile (91 + 10 digits), else "+<digits>".
export function mobileText(value: string | null | undefined): string | null {
  const digits = mobileDigits(value);
  if (!digits) return null;
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return `+${digits}`;
}

export function mobileHref(value: string | null | undefined): string | null {
  const digits = mobileDigits(value);
  return digits ? `tel:+${digits}` : null;
}
