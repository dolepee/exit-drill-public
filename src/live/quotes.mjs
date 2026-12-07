// Verified quote tokens. Marks come from CoinGecko when listed, otherwise from a
// GeckoTerminal pool-trade reference, always with the trade's own timestamp.

export const QUOTES = [
  { symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, coingeckoId: "usd-coin" },
  { symbol: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6, coingeckoId: "tether" },
];

export function quoteFor(mint) {
  return QUOTES.find((q) => q.mint === mint) ?? null;
}

export function allQuoteMints() {
  return QUOTES.map((q) => q.mint);
}
