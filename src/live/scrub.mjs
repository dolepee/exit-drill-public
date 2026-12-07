// Error text that leaves this process carries no endpoint, key material or
// provider detail. Every public field that can hold an upstream message goes
// through here first — including coverage and discovery attempts.

export function scrub(message) {
  return String(message)
    .replace(/https?:\/\/\S+/gi, "[endpoint]")
    .replace(/(api[_-]?key|token|secret|password)=[^&\s]+/gi, "$1=[redacted]")
    .replace(/\b[a-zA-Z0-9_-]{32,}\b(?=[^"]*key)/gi, "[redacted]")
    .slice(0, 300);
}
