// Exact decimal parsing and fixed-point arithmetic. No floating point anywhere in the model.

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

/** Parse a decimal string into an exact { num, den } fraction. */
export function parseDecimal(value) {
  const text = typeof value === "string" ? value.trim() : String(value);
  if (!DECIMAL.test(text)) throw new Error(`not a decimal: ${text}`);
  const negative = text.startsWith("-");
  const body = negative ? text.slice(1) : text;
  const [whole, frac = ""] = body.split(".");
  const num = BigInt(whole + frac);
  const den = 10n ** BigInt(frac.length);
  return { num: negative ? -num : num, den };
}

export function mulDiv(a, b, c) {
  if (c === 0n) throw new Error("division by zero");
  return (a * b) / c;
}

/** floor(a * num / den) for non-negative a. */
export function scaleFloor(a, fraction) {
  return (a * fraction.num) / fraction.den;
}

export function formatUnits(raw, decimals, places = 6) {
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = abs % base;
  const fracText = frac.toString().padStart(decimals, "0").slice(0, places).padEnd(places, "0");
  const sign = negative ? "-" : "";
  return places === 0 ? `${sign}${whole}` : `${sign}${whole}.${fracText}`;
}

export function toUnits(amount, decimals) {
  return amount * 10n ** BigInt(decimals);
}

/** Format with rounding half up, for display only. */
export function formatUnitsRounded(raw, decimals, places = 2) {
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const scale = 10n ** BigInt(places);
  const scaled = (abs * scale + base / 2n) / base;
  const whole = scaled / scale;
  const frac = (scaled % scale).toString().padStart(places, "0");
  return `${negative ? "-" : ""}${whole}${places ? `.${frac}` : ""}`;
}
