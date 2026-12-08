/** A valid French SIREN (Luhn) from a number, so each test client can have its own. */
export function validSiren(seed: number): string {
  const body = String(10_000_000 + (seed % 89_999_999)).padStart(8, "0");
  for (let check = 0; check <= 9; check++) {
    const digits = body + check;
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      let d = Number(digits[8 - i]);
      if (i % 2 === 1) {
        d *= 2;
        if (d > 9) d -= 9;
      }
      sum += d;
    }
    if (sum % 10 === 0) return digits;
  }
  throw new Error("unreachable");
}
